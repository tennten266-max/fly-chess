/**
 * Fly Chess — Leaky Integrate-and-Fire (LIF) Spiking Neural Network Simulator.
 *
 * Faithful TypeScript port of `src/lif.rs` from Fly Meijin (fly-shogi),
 * Copyright (C) 2026 nyoki-mtl (GPL-3.0-only).
 * Modifications (2026-12, tennten266-max): Ported from Rust to TypeScript using
 * Float64Array/Int32Array/Uint32Array and exact 64-bit SplitMix64 via BigInt.
 *
 * All biological/numerical parameters are preserved identically:
 * - dt = 0.1 ms, V_rest = -52.0 mV, V_th = -45.0 mV
 * - tau_m = 20.0 ms (am = exp(-0.1/20.0)), tau_g = 5.0 ms (ag = exp(-0.1/5.0))
 * - coupling = (am - ag) / 3.0
 * - synaptic delay = 1.8 ms (18 steps, ring buffer size 19)
 * - refractory period = 2.2 ms (22 steps; 0 for direct input neurons)
 * - contact gain = 0.275, direct stimulus = +68.75 mV
 * - eligibility / preceding DA decay tau = 40.0 ms
 *
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

export interface CsrGraph {
  /** Neuron IDs (body IDs) */
  ids: Uint32Array;
  /** CSR row offsets, length = n + 1 */
  offsets: Uint32Array;
  /** Target neuron indices, length = m */
  targets: Uint32Array;
  /** Signed contact counts; contact_gain (0.275) is applied by simulator */
  weights: Int32Array;
}

export interface SimulationConfig {
  steps: number;
  direct: number[];
  active: boolean[];
  rateHz: number;
  seed: bigint;
  outputs: number[];
  disconnected: boolean;
  events?: number[][];
  trace?: boolean;
}

export interface SimulationResult {
  eligibility: Float64Array;
  precedingDopamineOverlap: Float64Array;
  temporalEligibility: Float64Array;
  temporalPrecedingOverlap: Float64Array;
  counts: Uint32Array;
  temporalCounts: Uint32Array;
  outputMeanV: Float64Array;
  outputZ: Float64Array;
  stimulusEvents: number;
  traceV: number[][];
  traceG: number[][];
  spikes: Array<[number, number]>;
}

const MASK64 = 0xffffffffffffffffn;
const C_WEYL = 0x9e3779b97f4a7c15n;
const C_MUL1 = 0xbf58476d1ce4e5b9n;
const C_MUL2 = 0x94d049bb133111ebn;
const C_STEP = 0xd1342543de82ef95n;
const INV_2_53 = 1.0 / 9007199254740992.0;

/**
 * Exact 64-bit SplitMix64 finalizer matching `lif::mix` in fly-shogi.
 */
export function mix64(x: bigint): bigint {
  let v = (x + C_WEYL) & MASK64;
  v = ((v ^ (v >> 30n)) * C_MUL1) & MASK64;
  v = ((v ^ (v >> 27n)) * C_MUL2) & MASK64;
  return (v ^ (v >> 31n)) & MASK64;
}

/**
 * Deterministic Fisher-Yates subsampling matching `lif::input_map` in fly-shogi.
 */
export function inputMap(pool: readonly number[], seed: bigint, count: number): number[] {
  if (count > pool.length) {
    throw new Error(`inputMap: count (${count}) exceeds pool length (${pool.length})`);
  }
  const map = pool.slice();
  for (let i = map.length - 1; i >= 1; i--) {
    const j = Number(mix64(seed ^ BigInt(i)) % BigInt(i + 1));
    const tmp = map[i];
    map[i] = map[j];
    map[j] = tmp;
  }
  return map.slice(0, count);
}

export function validateGraph(graph: CsrGraph): void {
  const n = graph.ids.length;
  if (
    n === 0 ||
    graph.offsets.length !== n + 1 ||
    graph.offsets[0] !== 0 ||
    graph.offsets[n] !== graph.targets.length ||
    graph.weights.length !== graph.targets.length
  ) {
    throw new Error('Invalid CSR graph dimensions');
  }
  for (let i = 0; i < n; i++) {
    if (graph.offsets[i] > graph.offsets[i + 1]) {
      throw new Error('Invalid CSR graph: non-monotonic offsets');
    }
  }
  for (let e = 0; e < graph.targets.length; e++) {
    if (graph.targets[e] >= n) {
      throw new Error('Invalid CSR graph: target index out of range');
    }
  }
}

export function getPolicyCounts(result: SimulationResult): Uint32Array {
  return result.temporalCounts.length > 0 ? result.temporalCounts : result.counts;
}

/**
 * Full LIF simulation matching `lif::simulate_gains_window` in fly-shogi.
 */
export function simulateGainsWindow(
  graph: CsrGraph,
  cfg: SimulationConfig,
  gains: Float32Array | null = null,
  bins = 1,
  observationStart = 0,
): SimulationResult {
  if (bins === 0 || observationStart >= cfg.steps || (cfg.steps - observationStart) % bins !== 0) {
    throw new Error('Invalid temporal bins');
  }
  if (gains !== null && gains.length !== graph.weights.length) {
    throw new Error('Gain length mismatch');
  }
  validateGraph(graph);

  const n = graph.ids.length;
  if (
    cfg.steps === 0 ||
    !Number.isFinite(cfg.rateHz) ||
    cfg.rateHz < 0.0 ||
    cfg.rateHz > 10000.0 ||
    cfg.direct.length !== cfg.active.length
  ) {
    throw new Error('Invalid simulation configuration');
  }

  const isDirect = new Uint8Array(n);
  for (const idx of cfg.direct) {
    if (idx < 0 || idx >= n) throw new Error('Direct input index out of range');
    if (isDirect[idx]) throw new Error('Duplicate direct input');
    isDirect[idx] = 1;
  }
  for (const idx of cfg.outputs) {
    if (idx < 0 || idx >= n) throw new Error('Output index out of range');
  }
  if (cfg.events) {
    if (cfg.events.length !== cfg.steps) throw new Error('Events length mismatch');
    for (let t = 0; t < cfg.steps; t++) {
      for (const idx of cfg.events[t]) {
        if (idx < 0 || idx >= n || !isDirect[idx]) {
          throw new Error('Event outside direct pool');
        }
      }
    }
  }

  const v = new Float64Array(n).fill(-52.0);
  const g = new Float64Array(n);
  const ready = new Int32Array(n);
  const queue: number[][] = Array.from({ length: 19 }, () => []);
  const counts = new Uint32Array(n);
  const eligibility = new Float64Array(n);
  const precedingDopamineOverlap = new Float64Array(n);
  const temporalEligibility = new Float64Array(bins * n);
  const temporalPrecedingOverlap = new Float64Array(bins * n);
  const hasTemporal = bins > 1 || observationStart > 0;
  const temporalCounts = hasTemporal ? new Uint32Array(bins * n) : new Uint32Array(0);

  const precedingDecay = new Float64Array(cfg.steps);
  const eligibilityDecay = new Float64Array(cfg.steps);
  for (let t = 0; t < cfg.steps; t++) {
    precedingDecay[t] = Math.exp(-(20.0 + t * 0.1) / 40.0);
    eligibilityDecay[t] = Math.exp(-((cfg.steps - 1 - t) * 0.1) / 40.0);
  }

  const outputSum = new Float64Array(cfg.outputs.length);
  const traceV: number[][] = [];
  const traceG: number[][] = [];
  const spikes: Array<[number, number]> = [];
  let stimulusEvents = 0;

  const am = Math.exp(-0.1 / 20.0);
  const ag = Math.exp(-0.1 / 5.0);
  const coupling = (am - ag) / 3.0;
  const probability = (cfg.rateHz * 0.1) / 1000.0;
  const binWidth = (cfg.steps - observationStart) / bins;

  const offsets = graph.offsets;
  const targets = graph.targets;
  const weights = graph.weights;

  for (let t = 0; t < cfg.steps; t++) {
    const fired: number[] = [];

    // 1. Membrane and synaptic conductance update
    for (let i = 0; i < n; i++) {
      if (t >= ready[i]) {
        const nextV = -52.0 + (v[i] + 52.0) * am + g[i] * coupling;
        v[i] = nextV;
        g[i] *= ag;
        if (nextV > -45.0) {
          fired.push(i);
        }
      }
    }

    // 2. Deliver delayed synaptic events (1.8 ms = 18 steps)
    const slotNow = t % 19;
    const incoming = queue[slotNow];
    if (!cfg.disconnected && incoming.length > 0) {
      for (let k = 0; k < incoming.length; k++) {
        const pre = incoming[k];
        const start = offsets[pre];
        const end = offsets[pre + 1];
        for (let edge = start; edge < end; edge++) {
          const post = targets[edge];
          if (t >= ready[post]) {
            const gain = gains !== null ? gains[edge] : 1.0;
            g[post] += 0.275 * weights[edge] * gain;
          }
        }
      }
    }
    incoming.length = 0;

    // 3. Apply external stimulus events
    if (cfg.events) {
      const ev = cfg.events[t];
      for (let k = 0; k < ev.length; k++) {
        v[ev[k]] += 68.75;
        stimulusEvents++;
      }
    } else {
      const tTerm = (BigInt(t) * C_STEP) & MASK64;
      for (let slot = 0; slot < cfg.direct.length; slot++) {
        if (!cfg.active[slot]) continue;
        const draw = mix64(cfg.seed ^ tTerm ^ ((BigInt(slot) * C_WEYL) & MASK64));
        if (Number(draw >> 11n) * INV_2_53 < probability) {
          v[cfg.direct[slot]] += 68.75;
          stimulusEvents++;
        }
      }
    }

    // 4. Record spikes, update eligibility traces, reset membrane, schedule delay
    const eDecay = eligibilityDecay[t];
    const pDecay = precedingDecay[t];
    const inObs = t >= observationStart;
    const binIdx = inObs ? Math.floor((t - observationStart) / binWidth) : 0;
    const binOffset = binIdx * n;

    for (let k = 0; k < fired.length; k++) {
      const i = fired[k];
      counts[i]++;
      eligibility[i] += eDecay;
      precedingDopamineOverlap[i] += pDecay;
      if (inObs) {
        const idx = binOffset + i;
        temporalEligibility[idx] += eDecay;
        temporalPrecedingOverlap[idx] += pDecay;
        if (hasTemporal) {
          temporalCounts[idx]++;
        }
      }
      v[i] = -52.0;
      g[i] = 0.0;
      ready[i] = t + (isDirect[i] ? 0 : 22);
      if (cfg.trace) {
        spikes.push([t, i]);
      }
    }

    if (!cfg.disconnected && fired.length > 0) {
      const targetSlot = (t + 18) % 19;
      const dest = queue[targetSlot];
      for (let k = 0; k < fired.length; k++) {
        dest.push(fired[k]);
      }
    }

    for (let j = 0; j < cfg.outputs.length; j++) {
      outputSum[j] += v[cfg.outputs[j]];
    }

    if (cfg.trace) {
      traceV.push(Array.from(v));
      traceG.push(Array.from(g));
    }
  }

  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(v[i]) || !Number.isFinite(g[i])) {
      throw new Error('Non-finite neural state');
    }
  }

  const outputMeanV = new Float64Array(cfg.outputs.length);
  const outputZ = new Float64Array(cfg.outputs.length);
  for (let j = 0; j < cfg.outputs.length; j++) {
    const m = outputSum[j] / cfg.steps;
    outputMeanV[j] = m;
    outputZ[j] = counts[cfg.outputs[j]] + (m + 52.0) / 7.0;
  }

  return {
    eligibility,
    precedingDopamineOverlap,
    temporalEligibility,
    temporalPrecedingOverlap,
    counts,
    temporalCounts,
    outputMeanV,
    outputZ,
    stimulusEvents,
    traceV,
    traceG,
    spikes,
  };
}
