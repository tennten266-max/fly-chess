/**
 * Fly Chess — Circuit execution, MBON readout activity, and legal move decoding.
 *
 * Adapted from `src/plasticity.rs` and `src/bin/fly-shogi-demo.rs` in Fly Meijin (fly-shogi),
 * Copyright (C) 2026 nyoki-mtl (GPL-3.0-only).
 * Modifications (2026-12, tennten266-max): Adapted to chess FEN input, UCI legal move
 * decoding, illegal-move guard, and baseline neural readout for untrained standalone play.
 *
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import { Chess } from 'chess.js';
import { moveToUci } from '../chess/rules';
import { chessMoveCode, encodeChessPosition } from './chessEncoding';
import { buildDenseGains, type BrainAtlas, type FlyCircuit } from './connectome';
import {
  getPolicyCounts,
  inputMap,
  mix64,
  simulateGainsWindow,
  type CsrGraph,
  type SimulationResult,
} from './lif';

const MASK64 = 0xffffffffffffffffn;
const C_STEP = 0xd1342543de82ef95n;
const C_WEYL = 0x9e3779b97f4a7c15n;
const INV_2_53 = 1.0 / 9007199254740992.0;

export interface FlyCandidateMove {
  uci: string;
  san: string;
  score: number;
  probability: number;
}

export interface FlyTelemetry {
  elapsedMs: number;
  simulationMs: number;
  observationStartMs: number;
  neurons: number;
  edges: number;
  plasticEdges: number;
  changedEdges: number;
  activeFeatures: number;
  stimulusEvents: number;
  spikingNeurons: number;
  outputSpikes: number;
  outputActive: number;
  /** Per-time-bin spike counts aligned with `atlas.nodes` order */
  brainActivity: number[][];
  populationActivity: number[];
  candidates: FlyCandidateMove[];
  sourceKind: FlyCircuit['sourceKind'];
  illegalMoveFallback: boolean;
}

export interface FlyDecision {
  uci: string;
  san: string;
  predictedReward: number;
  telemetry: FlyTelemetry;
  /** Raw simulation result kept inside worker for Phase 4 dopamine updates */
  result: SimulationResult;
  legalUcis: string[];
  scores: Map<string, number>;
  flyPolicy: Map<string, number>;
}

/**
 * Run the 40ms LIF simulation for a given chess FEN using the circuit's current gains.
 * Matches `Circuit::run` in `fly-shogi/src/plasticity.rs` (kc_input + categorical + kc_replicas=8).
 */
export function runCircuitForPosition(
  circuit: FlyCircuit,
  graph: CsrGraph,
  fen: string,
  seed: bigint,
  denseGains?: Float32Array,
  repetitionCount = 0,
): { result: SimulationResult; activeFeatures: number } {
  const bits = encodeChessPosition(fen, repetitionCount);
  const dim = bits.length;
  let activeFeatures = 0;

  const map = inputMap(circuit.kc, 29n, circuit.kc.length);
  const events: number[][] = Array.from({ length: circuit.steps }, () => []);
  const stimulusSeed = mix64(seed);
  const prob = 0.045 / circuit.kcReplicas;

  for (let feature = 0; feature < dim; feature++) {
    if (bits[feature] === 0) continue;
    activeFeatures++;
    for (let replica = 0; replica < circuit.kcReplicas; replica++) {
      const target = map[(replica * dim + feature) % map.length];
      const slot = BigInt(feature * circuit.kcReplicas + replica);
      const slotTerm = (slot * C_WEYL) & MASK64;
      for (let t = 0; t < circuit.steps; t++) {
        const draw = mix64(stimulusSeed ^ ((BigInt(t) * C_STEP) & MASK64) ^ slotTerm);
        if (Number(draw >> 11n) * INV_2_53 < prob) {
          events[t].push(target);
        }
      }
    }
  }

  const dense = denseGains ?? buildDenseGains(graph, circuit);
  const result = simulateGainsWindow(
    graph,
    {
      steps: circuit.steps,
      direct: circuit.kc,
      active: new Array(circuit.kc.length).fill(true),
      rateHz: 450.0 / circuit.kcReplicas,
      seed: stimulusSeed,
      outputs: circuit.mbon,
      disconnected: false,
      events,
      trace: false,
    },
    dense,
    circuit.timeBins,
    circuit.observationStart,
  );

  return { result, activeFeatures };
}

/**
 * Compute MBON synaptic drive activity across all (time_bin x MBON) channels.
 *
 * Exact `fly-shogi` plasticity readout:
 *   plasticityTerm[c] = n > 0 ? 1.0 - s / n : 0.0
 *
 * Plus a small baseline neural-firing term (0.05 * tanh(...)) derived solely from
 * real simulated spikes so that an untrained initial circuit (all gains = 1.0)
 * still produces non-degenerate position-dependent move preferences without
 * requiring an external teacher or pretrained checkpoint.
 */
export function computeCircuitActivity(
  circuit: FlyCircuit,
  graph: CsrGraph,
  counts: Uint32Array,
): Float64Array {
  const nNeurons = graph.ids.length;
  const totalChannels = circuit.mbon.length * circuit.timeBins;
  if (counts.length !== nNeurons * circuit.timeBins) {
    throw new Error(`Counts length mismatch: expected ${nNeurons * circuit.timeBins}, got ${counts.length}`);
  }

  const sums = new Float64Array(totalChannels);
  const norms = new Float64Array(totalChannels);

  for (let bin = 0; bin < circuit.timeBins; bin++) {
    const neuronOffset = bin * nNeurons;
    const channelOffset = bin * circuit.mbon.length;
    for (let i = 0; i < circuit.edges.length; i++) {
      const preCount = counts[neuronOffset + circuit.pres[i]];
      if (preCount === 0) continue;
      const w = preCount * graph.weights[circuit.edges[i]];
      const c = channelOffset + circuit.groups[i];
      sums[c] += w * circuit.gains[i];
      norms[c] += w;
    }
  }

  const activity = new Float64Array(totalChannels);
  for (let bin = 0; bin < circuit.timeBins; bin++) {
    const neuronOffset = bin * nNeurons;
    const channelOffset = bin * circuit.mbon.length;
    for (let m = 0; m < circuit.mbon.length; m++) {
      const c = channelOffset + m;
      const n = norms[c];
      const plasticDrive = n > 0 ? 1.0 - sums[c] / n : 0.0;
      const mbonSpikes = counts[neuronOffset + circuit.mbon[m]];
      const baselineDrive =
        n > 0 || mbonSpikes > 0 ? 0.05 * Math.tanh(mbonSpikes * 0.25 + Math.log1p(n) * 0.04) : 0.0;
      activity[c] = plasticDrive + baselineDrive;
    }
  }
  return activity;
}

/**
 * Score all legal UCI moves by projecting the 388-dim MBON activity vector
 * through the fixed structured code.
 */
export function scoreLegalMoves(
  circuit: FlyCircuit,
  activity: Float64Array,
  legalUcis: string[],
  turn: 'w' | 'b',
): Map<string, number> {
  const invSqrt = 1.0 / Math.sqrt(activity.length);
  const scores = new Map<string, number>();
  for (const uci of legalUcis) {
    let dot = 0.0;
    for (let c = 0; c < activity.length; c++) {
      const val = activity[c];
      if (val !== 0.0) {
        dot += chessMoveCode(uci, turn, c, circuit.codeSeed, circuit.structuredCode) * val;
      }
    }
    scores.set(uci, dot * invSqrt);
  }
  return scores;
}

/**
 * Compute Fly Brain's softmax policy (temperature 0.02 + 10% uniform exploration,
 * matching `fly-shogi`'s `train-dopamine.rs` & `fly-shogi-demo.rs`).
 */
export function computeFlyPolicy(
  legalUcis: string[],
  scores: Map<string, number>,
  temperature = 0.02,
  uniformExploration = 0.1,
): Map<string, number> {
  const policy = new Map<string, number>();
  if (legalUcis.length === 0) return policy;

  let maxScore = -Infinity;
  for (const uci of legalUcis) {
    const s = scores.get(uci) ?? 0;
    if (s > maxScore) maxScore = s;
  }

  let expSum = 0;
  const exps = new Float64Array(legalUcis.length);
  for (let i = 0; i < legalUcis.length; i++) {
    const e = Math.exp(((scores.get(legalUcis[i]) ?? 0) - maxScore) / temperature);
    exps[i] = e;
    expSum += e;
  }

  const uni = uniformExploration / legalUcis.length;
  for (let i = 0; i < legalUcis.length; i++) {
    const p = expSum > 0 ? (1 - uniformExploration) * (exps[i] / expSum) + uni : 1 / legalUcis.length;
    policy.set(legalUcis[i], p);
  }
  return policy;
}

/**
 * Validate a candidate move against legal moves; if illegal, safely fall back
 * to the highest-scoring legal move and flag `illegalMoveFallback = true`.
 */
export function guardLegalMove(
  candidateUci: string,
  rankedLegal: Array<{ uci: string; san: string; score: number }>,
): { uci: string; san: string; fallbackUsed: boolean } {
  const exact = rankedLegal.find((r) => r.uci === candidateUci);
  if (exact) {
    return { uci: exact.uci, san: exact.san, fallbackUsed: false };
  }
  if (rankedLegal.length === 0) {
    throw new Error('No legal moves available in position');
  }
  return { uci: rankedLegal[0].uci, san: rankedLegal[0].san, fallbackUsed: true };
}

/**
 * Full Fly Brain standalone decision pipeline:
 * FEN -> LIF simulation -> MBON activity -> structured code logits -> legal move selection.
 * Never calls Stockfish.
 */
export function thinkWithFlyBrain(
  circuit: FlyCircuit,
  graph: CsrGraph,
  atlas: BrainAtlas,
  fen: string,
  seed: bigint,
  options: {
    denseGains?: Float32Array;
    repetitionCount?: number;
    sampleAction?: boolean;
  } = {},
): FlyDecision {
  const started = performance.now();
  const chess = new Chess(fen);
  const turn = chess.turn();
  const legalVerbose = chess.moves({ verbose: true });
  if (legalVerbose.length === 0) {
    throw new Error('Cannot think in a terminal position with no legal moves');
  }

  const uciToSan = new Map<string, string>();
  const legalUcis: string[] = [];
  for (const m of legalVerbose) {
    const uci = moveToUci(m);
    legalUcis.push(uci);
    uciToSan.set(uci, m.san);
  }

  const { result, activeFeatures } = runCircuitForPosition(
    circuit,
    graph,
    fen,
    seed,
    options.denseGains,
    options.repetitionCount ?? 0,
  );

  const policyCounts = getPolicyCounts(result);
  const activity = computeCircuitActivity(circuit, graph, policyCounts);
  const scores = scoreLegalMoves(circuit, activity, legalUcis, turn);
  const flyPolicy = computeFlyPolicy(legalUcis, scores);

  const ranked = legalUcis
    .map((uci) => ({
      uci,
      san: uciToSan.get(uci) ?? uci,
      score: scores.get(uci) ?? 0,
      probability: flyPolicy.get(uci) ?? 0,
    }))
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.uci.localeCompare(b.uci)));

  let rawChosenUci = ranked[0].uci;
  if (options.sampleAction && ranked.length > 1) {
    let draw = Number(mix64(827n ^ BigInt(circuit.samples) ^ seed) >> 11n) * INV_2_53;
    rawChosenUci = ranked[ranked.length - 1].uci;
    for (const item of ranked) {
      draw -= item.probability;
      if (draw <= 0) {
        rawChosenUci = item.uci;
        break;
      }
    }
  }

  const guarded = guardLegalMove(rawChosenUci, ranked);
  const predictedReward = flyPolicy.get(guarded.uci) ?? 1 / legalUcis.length;

  // Build per-bin spike counts aligned with atlas.nodes order (matching fly-shogi-demo.rs)
  const nNeurons = graph.ids.length;
  const brainActivity: number[][] = [];
  const populationActivity: number[] = [];
  for (let bin = 0; bin < circuit.timeBins; bin++) {
    const offset = bin * nNeurons;
    const binNodes = new Array<number>(atlas.nodes.length);
    for (let i = 0; i < atlas.nodes.length; i++) {
      binNodes[i] = policyCounts[offset + atlas.nodes[i].index];
    }
    brainActivity.push(binNodes);

    let popSum = 0;
    for (let i = 0; i < nNeurons; i++) {
      popSum += policyCounts[offset + i];
    }
    populationActivity.push(popSum);
  }

  let spikingNeurons = 0;
  for (let i = 0; i < result.counts.length; i++) {
    if (result.counts[i] > 0) spikingNeurons++;
  }
  let outputSpikes = 0;
  let outputActive = 0;
  for (const idx of circuit.mbon) {
    const c = result.counts[idx];
    outputSpikes += c;
    if (c > 0) outputActive++;
  }
  let changedEdges = 0;
  for (let i = 0; i < circuit.gains.length; i++) {
    if (circuit.gains[i] !== 1.0) changedEdges++;
  }

  const telemetry: FlyTelemetry = {
    elapsedMs: performance.now() - started,
    simulationMs: circuit.steps * 0.1,
    observationStartMs: circuit.observationStart * 0.1,
    neurons: graph.ids.length,
    edges: graph.targets.length,
    plasticEdges: circuit.edges.length,
    changedEdges,
    activeFeatures,
    stimulusEvents: result.stimulusEvents,
    spikingNeurons,
    outputSpikes,
    outputActive,
    brainActivity,
    populationActivity,
    candidates: ranked.slice(0, 5),
    sourceKind: circuit.sourceKind,
    illegalMoveFallback: guarded.fallbackUsed,
  };

  return {
    uci: guarded.uci,
    san: guarded.san,
    predictedReward,
    telemetry,
    result,
    legalUcis,
    scores,
    flyPolicy,
  };
}
