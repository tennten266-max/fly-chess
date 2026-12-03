/**
 * Fly Chess — Dopamine-inspired local synaptic plasticity (KC -> MBON).
 *
 * Faithful TypeScript port of `src/dopamine.rs` and `policy-reward` in
 * `src/bin/train-dopamine.rs` from Fly Meijin (fly-shogi),
 * Copyright (C) 2026 nyoki-mtl (GPL-3.0-only).
 *
 * Modifications (2026-12, tennten266-max):
 * - Ported nonnegative early/late dopamine pulses, DAN->MBON targeting projection,
 *   local MBON afferent competition, saturated eligibility traces, and [0.05, 3.0]
 *   weight clamping to TypeScript.
 * - Separated Teacher Reward updates (per-move, using Stockfish MultiPV softmax
 *   probability) and Game Outcome Reward updates (end-of-game, using discounted
 *   episodic eligibility traces so learning works even when Teacher === 'none').
 *
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import { chessMoveCode } from './chessEncoding';
import type { FlyCircuit } from './connectome';
import type { CsrGraph } from './lif';

export const GAIN_MIN = 0.05;
export const GAIN_MAX = 3.0;
export const CONNECTOME_VERSION = 'synthetic-4500-v1';

export interface DopamineSchedule {
  eta: number;
  earlyAmplitudeFactor: number;
  annealSamples: number;
  saturateTrace: boolean;
  centerActionTag: boolean;
  temporalCredit: boolean;
  normalizeDopamine: boolean;
  localCompetition: boolean;
  /** Discount factor per ply for end-of-game episodic outcome credit assignment */
  episodeGamma: number;
  /** Maximum recent Fly Brain plies retained per episode for outcome learning */
  maxEpisodePlies: number;
}

/** Matches `fly-shogi/config/dopamine.json` defaults + chess episodic parameters */
export const DEFAULT_DOPAMINE_SCHEDULE: DopamineSchedule = {
  eta: 0.3,
  earlyAmplitudeFactor: 1.0,
  annealSamples: 10000.0,
  saturateTrace: true,
  centerActionTag: true,
  temporalCredit: true,
  normalizeDopamine: true,
  localCompetition: true,
  episodeGamma: 0.9,
  maxEpisodePlies: 40,
};

/**
 * Snapshot of neural eligibility traces & action policy for one Fly Brain move.
 * Kept strictly in episodic memory and cleared on game end / reset.
 */
export interface MoveEligibilityTrace {
  chosenUci: string;
  turn: 'w' | 'b';
  legalUcis: string[];
  flyPolicy: Array<[string, number]>;
  temporalEligibility: Float64Array;
  temporalPrecedingOverlap: Float64Array;
}

export interface DopamineUpdateMetrics {
  reward: number;
  baseline: number;
  advantage: number;
  danPulses: number;
  modifiedEdgesInStep: number;
  totalChangedEdges: number;
  meanAbsDelta: number;
}

/**
 * Clamp a float32 synaptic gain into the biological/model bounds [0.05, 3.0].
 */
export function clampGain(value: number): number {
  if (!Number.isFinite(value)) return 1.0;
  return Math.fround(Math.min(GAIN_MAX, Math.max(GAIN_MIN, value)));
}

/**
 * Opposing timing windows driven by nonnegative pulses (matches `dopamine::paired`).
 */
export function pairedUpdate(
  gain: number,
  lateTrace: number,
  earlyOverlap: number,
  latePulse: number,
  earlyPulse: number,
  eta: number,
): number {
  return clampGain(gain + eta * (earlyOverlap * earlyPulse - lateTrace * latePulse));
}

/**
 * Precompute total DAN targeting mass per MBON for `normalizeDopamine`.
 */
export function computeDopamineMass(circuit: FlyCircuit): Float64Array {
  const mass = new Float64Array(circuit.mbon.length);
  for (const ch of circuit.channels) {
    for (const [m, w] of ch.targets) {
      mass[m] += w;
    }
  }
  return mass;
}

/**
 * Map a game result into a [0, 1] scalar reward consistent with teacher probability scale:
 * - fly_win:      1.0 (advantage > 0 relative to ~0.5 baseline)
 * - draw:         0.5 (neutral)
 * - opponent_win: 0.0 (advantage < 0 relative to ~0.5 baseline)
 */
export function gameResultToReward(result: 'fly_win' | 'opponent_win' | 'draw'): number {
  if (result === 'fly_win') return 1.0;
  if (result === 'draw') return 0.5;
  return 0.0;
}

/**
 * Apply a single dopamine-gated local plasticity update to KC -> MBON synapses.
 *
 * Exact flow from `fly-shogi/src/bin/train-dopamine.rs`:
 * 1. Compute centered action tag: code(action, k) - E_{a ~ flyPolicy}[code(a, k)]
 * 2. Scale by signed advantage: preference[k] = tag[k] * advantage
 * 3. Route through anatomical DAN -> MBON channels into nonnegative `da` (LTD) and `earlyDa` (LTP)
 * 4. Apply local MBON afferent competition, trace saturation t/(1+t), and DAN mass normalization
 * 5. Update `circuit.gains[i]` (and `denseGains[edge]`) clamped to [0.05, 3.0]
 */
export function applyDopamineUpdate(
  circuit: FlyCircuit,
  graph: CsrGraph,
  denseGains: Float32Array,
  trace: MoveEligibilityTrace,
  reward: number,
  baseline: number,
  schedule: DopamineSchedule = DEFAULT_DOPAMINE_SCHEDULE,
  etaScale = 1.0,
): DopamineUpdateMetrics {
  const advantage = reward - baseline;
  const mbonCount = circuit.mbon.length;
  const nNeurons = graph.ids.length;
  const bins = schedule.temporalCredit ? circuit.timeBins : 1;
  const prefLen = bins * mbonCount;

  const effectiveEta =
    (schedule.eta * etaScale) /
    (schedule.annealSamples > 0 ? 1.0 + circuit.samples / schedule.annealSamples : 1.0);

  if (Math.abs(advantage) < 1e-12 || effectiveEta <= 0) {
    let totalChanged = 0;
    for (let i = 0; i < circuit.gains.length; i++) {
      if (circuit.gains[i] !== 1.0) totalChanged++;
    }
    return {
      reward,
      baseline,
      advantage,
      danPulses: 0,
      modifiedEdgesInStep: 0,
      totalChangedEdges: totalChanged,
      meanAbsDelta: 0,
    };
  }

  // 1. Expected action tag under Fly Brain's policy (center_action_tag)
  const expected = new Float64Array(prefLen);
  if (schedule.centerActionTag) {
    for (let k = 0; k < prefLen; k++) {
      let expSum = 0;
      for (let a = 0; a < trace.flyPolicy.length; a++) {
        const [uci, prob] = trace.flyPolicy[a];
        if (prob === 0) continue;
        expSum += prob * chessMoveCode(uci, trace.turn, k, circuit.codeSeed, circuit.structuredCode);
      }
      expected[k] = expSum;
    }
  }

  // 2. Signed preference vector over (bin x MBON)
  const preference = new Float64Array(prefLen);
  for (let k = 0; k < prefLen; k++) {
    const actionTag = chessMoveCode(
      trace.chosenUci,
      trace.turn,
      k,
      circuit.codeSeed,
      circuit.structuredCode,
    );
    preference[k] = (actionTag - expected[k]) * advantage;
  }

  // 3. Project onto DAN channels -> nonnegative late (da) & early (earlyDa) pulses
  const da = new Float64Array(prefLen);
  const earlyDa = new Float64Array(prefLen);
  let danPulses = 0;

  for (let bin = 0; bin < bins; bin++) {
    const offset = bin * mbonCount;
    for (let c = 0; c < circuit.channels.length; c++) {
      const ch = circuit.channels[c];
      let prefSum = 0;
      for (let t = 0; t < ch.targets.length; t++) {
        const [m, w] = ch.targets[t];
        prefSum += preference[offset + m] * w;
      }
      const latePulse = prefSum > 0 ? prefSum : 0;
      const earlyPulse = prefSum < 0 ? -prefSum : 0;
      if (latePulse > 0 || earlyPulse > 0) {
        danPulses++;
      }
      for (let t = 0; t < ch.targets.length; t++) {
        const [m, w] = ch.targets[t];
        da[offset + m] += latePulse * w;
        earlyDa[offset + m] += earlyPulse * w;
      }
    }
  }

  // 4. Local MBON plasticity competition denominators
  const localLate = new Float64Array(prefLen);
  const localEarly = new Float64Array(prefLen);
  if (schedule.localCompetition) {
    for (let bin = 0; bin < bins; bin++) {
      const mOffset = bin * mbonCount;
      const nOffset = bin * nNeurons;
      for (let i = 0; i < circuit.edges.length; i++) {
        const k = mOffset + circuit.groups[i];
        const pre = nOffset + circuit.pres[i];
        const contacts = graph.weights[circuit.edges[i]];
        localLate[k] += contacts * trace.temporalEligibility[pre];
        localEarly[k] += contacts * trace.temporalPrecedingOverlap[pre];
      }
    }
  }

  const dopamineMass = computeDopamineMass(circuit);

  // 5. Local KC -> MBON synaptic gain update
  let modifiedEdgesInStep = 0;
  let totalChangedEdges = 0;
  let sumAbsDelta = 0;

  for (let i = 0; i < circuit.edges.length; i++) {
    const preIdx = circuit.pres[i];
    const mbonIdx = circuit.groups[i];
    const edgeIdx = circuit.edges[i];
    const contacts = graph.weights[edgeIdx];
    const denom = schedule.normalizeDopamine ? Math.max(1.0, dopamineMass[mbonIdx]) : 1.0;

    let delta = 0;
    for (let bin = 0; bin < bins; bin++) {
      const group = bin * mbonCount + mbonIdx;
      const nOff = bin * nNeurons + preIdx;
      let lateTrace = trace.temporalEligibility[nOff];
      let earlyTrace = trace.temporalPrecedingOverlap[nOff];

      if (schedule.localCompetition) {
        lateTrace = localLate[group] > 0 ? (lateTrace * contacts) / localLate[group] : 0;
        earlyTrace = localEarly[group] > 0 ? (earlyTrace * contacts) / localEarly[group] : 0;
      }
      if (schedule.saturateTrace) {
        lateTrace = lateTrace / (1.0 + lateTrace);
        earlyTrace = earlyTrace / (1.0 + earlyTrace);
      }

      const normEarlyDa = Math.min(1.0, earlyDa[group] / denom);
      const normLateDa = Math.min(1.0, da[group] / denom);
      delta +=
        effectiveEta *
        (earlyTrace * schedule.earlyAmplitudeFactor * normEarlyDa - lateTrace * normLateDa);
    }

    const oldGain = circuit.gains[i];
    const nextGain = clampGain(oldGain + delta);
    if (nextGain !== oldGain) {
      circuit.gains[i] = nextGain;
      denseGains[edgeIdx] = nextGain;
      modifiedEdgesInStep++;
      sumAbsDelta += Math.abs(nextGain - oldGain);
    }
    if (nextGain !== 1.0) {
      totalChangedEdges++;
    }
  }

  return {
    reward,
    baseline,
    advantage,
    danPulses,
    modifiedEdgesInStep,
    totalChangedEdges,
    meanAbsDelta: modifiedEdgesInStep > 0 ? sumAbsDelta / modifiedEdgesInStep : 0,
  };
}

/**
 * Apply end-of-game outcome reward across the episode's discounted eligibility traces.
 * Recent moves receive higher credit (`gamma^(T - 1 - step)`).
 */
export function applyOutcomeEpisodeUpdate(
  circuit: FlyCircuit,
  graph: CsrGraph,
  denseGains: Float32Array,
  episodeTraces: readonly MoveEligibilityTrace[],
  outcomeReward: number,
  outcomeBaseline: number,
  schedule: DopamineSchedule = DEFAULT_DOPAMINE_SCHEDULE,
): DopamineUpdateMetrics {
  if (episodeTraces.length === 0) {
    let totalChanged = 0;
    for (let i = 0; i < circuit.gains.length; i++) {
      if (circuit.gains[i] !== 1.0) totalChanged++;
    }
    return {
      reward: outcomeReward,
      baseline: outcomeBaseline,
      advantage: outcomeReward - outcomeBaseline,
      danPulses: 0,
      modifiedEdgesInStep: 0,
      totalChangedEdges: totalChanged,
      meanAbsDelta: 0,
    };
  }

  const count = episodeTraces.length;
  let totalDanPulses = 0;
  let totalModified = 0;
  let totalAbsDelta = 0;

  for (let idx = 0; idx < count; idx++) {
    const stepsFromEnd = count - 1 - idx;
    const discount = Math.pow(schedule.episodeGamma, stepsFromEnd);
    const scale = discount / Math.sqrt(count);
    const stepMetrics = applyDopamineUpdate(
      circuit,
      graph,
      denseGains,
      episodeTraces[idx],
      outcomeReward,
      outcomeBaseline,
      schedule,
      scale,
    );
    totalDanPulses += stepMetrics.danPulses;
    totalModified = Math.max(totalModified, stepMetrics.modifiedEdgesInStep);
    totalAbsDelta += stepMetrics.meanAbsDelta;
  }

  let totalChangedEdges = 0;
  for (let i = 0; i < circuit.gains.length; i++) {
    if (circuit.gains[i] !== 1.0) totalChangedEdges++;
  }

  return {
    reward: outcomeReward,
    baseline: outcomeBaseline,
    advantage: outcomeReward - outcomeBaseline,
    danPulses: totalDanPulses,
    modifiedEdgesInStep: totalModified,
    totalChangedEdges,
    meanAbsDelta: totalAbsDelta / count,
  };
}
