/**
 * Fly Chess — Typed Web Worker protocol and testable message handler for Fly Brain.
 * Manages both LIF inference and dopamine-gated local learning state off the UI thread.
 *
 * Copyright (C) 2026 tennten266-max
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import type { GameResult, WeightSnapshotSummary } from '../types/game';
import {
  buildDenseGains,
  createSyntheticConnectome,
  type BrainAtlas,
  type ConnectomeBundle,
} from './connectome';
import {
  applyDopamineUpdate,
  applyOutcomeEpisodeUpdate,
  clampGain,
  CONNECTOME_VERSION,
  DEFAULT_DOPAMINE_SCHEDULE,
  gameResultToReward,
  type DopamineUpdateMetrics,
  type MoveEligibilityTrace,
} from './dopamine';
import { thinkWithFlyBrain, type FlyTelemetry } from './plasticity';

export interface LearningStatsSnapshot {
  modelVersion: string;
  connectomeVersion: string;
  samples: number;
  updates: number;
  teacherUpdates: number;
  outcomeUpdates: number;
  teacherBaseline: number;
  outcomeBaseline: number;
  cumulativeTeacherReward: number;
  cumulativeOutcomeReward: number;
  cumulativeReward: number;
  lastLearnedAt: number | null;
  episodeTraceCount: number;
  weights: WeightSnapshotSummary;
}

export interface ExportedLearningPayload {
  modelVersion: string;
  connectomeVersion: string;
  edgeCount: number;
  initialGains: Float32Array;
  gains: Float32Array;
  samples: number;
  updates: number;
  teacherUpdates: number;
  outcomeUpdates: number;
  teacherBaseline: number;
  outcomeBaseline: number;
  cumulativeTeacherReward: number;
  cumulativeOutcomeReward: number;
  cumulativeReward: number;
  lastLearnedAt: number | null;
  checksum: string;
}

export type BrainWorkerRequest =
  | { id: number; type: 'init' }
  | {
      id: number;
      type: 'load_state';
      payload: Omit<ExportedLearningPayload, 'checksum' | 'modelVersion' | 'connectomeVersion' | 'edgeCount'>;
    }
  | {
      id: number;
      type: 'think';
      fen: string;
      seed: number;
      repetitionCount?: number;
      sampleAction?: boolean;
    }
  | {
      id: number;
      type: 'apply_teacher_reward';
      learningEnabled: boolean;
      teacherReward: number;
    }
  | {
      id: number;
      type: 'apply_outcome_reward';
      learningEnabled: boolean;
      result: GameResult;
    }
  | { id: number; type: 'clear_episode' }
  | { id: number; type: 'get_weights_summary' }
  | { id: number; type: 'export_state' }
  | { id: number; type: 'reset_weights' };

export type BrainWorkerResponse =
  | {
      id: number;
      type: 'init_ok';
      atlas: BrainAtlas;
      summary: WeightSnapshotSummary;
      stats: LearningStatsSnapshot;
    }
  | {
      id: number;
      type: 'load_state_ok';
      stats: LearningStatsSnapshot;
    }
  | {
      id: number;
      type: 'think_ok';
      uci: string;
      san: string;
      predictedReward: number;
      telemetry: FlyTelemetry;
    }
  | {
      id: number;
      type: 'learn_ok';
      applied: boolean;
      metrics: DopamineUpdateMetrics | null;
      stats: LearningStatsSnapshot;
    }
  | {
      id: number;
      type: 'clear_episode_ok';
    }
  | {
      id: number;
      type: 'weights_summary_ok';
      summary: WeightSnapshotSummary;
      stats: LearningStatsSnapshot;
    }
  | {
      id: number;
      type: 'export_state_ok';
      payload: ExportedLearningPayload;
    }
  | {
      id: number;
      type: 'reset_weights_ok';
      stats: LearningStatsSnapshot;
      payload: ExportedLearningPayload;
    }
  | {
      id: number;
      type: 'error';
      message: string;
    };

export function summarizeWeights(gains: Float32Array, snapshotId?: string): WeightSnapshotSummary {
  let changedEdges = 0;
  let sum = 0;
  let minGain = Infinity;
  let maxGain = -Infinity;
  let sqDiff = 0;
  let hash = 2166136261 >>> 0;

  for (let i = 0; i < gains.length; i++) {
    const g = gains[i];
    if (g !== 1.0) changedEdges++;
    sum += g;
    if (g < minGain) minGain = g;
    if (g > maxGain) maxGain = g;
    const d = g - 1.0;
    sqDiff += d * d;
    const q = Math.round(g * 10000);
    hash ^= q & 0xff;
    hash = Math.imul(hash, 16777619) >>> 0;
    hash ^= (q >>> 8) & 0xff;
    hash = Math.imul(hash, 16777619) >>> 0;
  }

  return {
    snapshotId: snapshotId ?? `snap-${Date.now()}-${hash.toString(16)}`,
    edgeCount: gains.length,
    changedEdges,
    meanGain: gains.length > 0 ? sum / gains.length : 1.0,
    minGain: gains.length > 0 ? minGain : 1.0,
    maxGain: gains.length > 0 ? maxGain : 1.0,
    l2DiffFromInitial: Math.sqrt(sqDiff),
    checksum: hash.toString(16).padStart(8, '0'),
  };
}

/**
 * Pure request handler used inside the Web Worker and directly in unit tests.
 */
export function createBrainWorkerHandler() {
  let bundle: ConnectomeBundle | null = null;
  let denseGains: Float32Array | null = null;
  let initialGains: Float32Array | null = null;

  // Persistent learning metadata (maintained across games)
  let teacherUpdates = 0;
  let outcomeUpdates = 0;
  let teacherBaseline = 0.1;
  let outcomeBaseline = 0.5;
  let cumulativeTeacherReward = 0;
  let cumulativeOutcomeReward = 0;
  let cumulativeReward = 0;
  let lastLearnedAt: number | null = null;

  // Episodic eligibility trace state (strictly reset per game)
  let lastMoveTrace: MoveEligibilityTrace | null = null;
  let episodeTraces: MoveEligibilityTrace[] = [];

  const ensureLoaded = (): { bundle: ConnectomeBundle; dense: Float32Array; initial: Float32Array } => {
    if (!bundle) {
      bundle = createSyntheticConnectome();
      initialGains = new Float32Array(bundle.circuit.gains);
      denseGains = buildDenseGains(bundle.graph, bundle.circuit);
    }
    return { bundle, dense: denseGains!, initial: initialGains! };
  };

  const buildStats = (): LearningStatsSnapshot => {
    const { bundle: b } = ensureLoaded();
    return {
      modelVersion: b.circuit.version,
      connectomeVersion: CONNECTOME_VERSION,
      samples: b.circuit.samples,
      updates: b.circuit.updates,
      teacherUpdates,
      outcomeUpdates,
      teacherBaseline,
      outcomeBaseline,
      cumulativeTeacherReward,
      cumulativeOutcomeReward,
      cumulativeReward,
      lastLearnedAt,
      episodeTraceCount: episodeTraces.length,
      weights: summarizeWeights(b.circuit.gains),
    };
  };

  const buildExport = (): ExportedLearningPayload => {
    const { bundle: b, initial } = ensureLoaded();
    const summary = summarizeWeights(b.circuit.gains);
    return {
      modelVersion: b.circuit.version,
      connectomeVersion: CONNECTOME_VERSION,
      edgeCount: b.circuit.gains.length,
      initialGains: new Float32Array(initial),
      gains: new Float32Array(b.circuit.gains),
      samples: b.circuit.samples,
      updates: b.circuit.updates,
      teacherUpdates,
      outcomeUpdates,
      teacherBaseline,
      outcomeBaseline,
      cumulativeTeacherReward,
      cumulativeOutcomeReward,
      cumulativeReward,
      lastLearnedAt,
      checksum: summary.checksum,
    };
  };

  const clearEpisode = () => {
    lastMoveTrace = null;
    episodeTraces = [];
  };

  return function handleMessage(req: BrainWorkerRequest): BrainWorkerResponse {
    try {
      if (req.type === 'init') {
        const { bundle: b } = ensureLoaded();
        const stats = buildStats();
        return {
          id: req.id,
          type: 'init_ok',
          atlas: b.atlas,
          summary: stats.weights,
          stats,
        };
      }

      if (req.type === 'load_state') {
        const { bundle: b, dense, initial } = ensureLoaded();
        const p = req.payload;
        if (p.gains.length !== b.circuit.gains.length) {
          throw new Error(`Loaded gains length mismatch (${p.gains.length} !== ${b.circuit.gains.length})`);
        }
        for (let i = 0; i < b.circuit.gains.length; i++) {
          const g = clampGain(p.gains[i]);
          b.circuit.gains[i] = g;
          dense[b.circuit.edges[i]] = g;
          if (p.initialGains && p.initialGains.length === initial.length) {
            initial[i] = clampGain(p.initialGains[i]);
          }
        }
        b.circuit.samples = p.samples;
        b.circuit.updates = p.updates;
        teacherUpdates = p.teacherUpdates;
        outcomeUpdates = p.outcomeUpdates;
        teacherBaseline = p.teacherBaseline;
        outcomeBaseline = p.outcomeBaseline;
        cumulativeTeacherReward = p.cumulativeTeacherReward;
        cumulativeOutcomeReward = p.cumulativeOutcomeReward;
        cumulativeReward = p.cumulativeReward;
        lastLearnedAt = p.lastLearnedAt;
        clearEpisode();
        return { id: req.id, type: 'load_state_ok', stats: buildStats() };
      }

      if (req.type === 'clear_episode') {
        clearEpisode();
        return { id: req.id, type: 'clear_episode_ok' };
      }

      if (req.type === 'get_weights_summary') {
        const stats = buildStats();
        return {
          id: req.id,
          type: 'weights_summary_ok',
          summary: stats.weights,
          stats,
        };
      }

      if (req.type === 'export_state') {
        return { id: req.id, type: 'export_state_ok', payload: buildExport() };
      }

      if (req.type === 'reset_weights') {
        const { bundle: b, dense, initial } = ensureLoaded();
        for (let i = 0; i < b.circuit.gains.length; i++) {
          const g = initial[i];
          b.circuit.gains[i] = g;
          dense[b.circuit.edges[i]] = g;
        }
        b.circuit.samples = 0;
        b.circuit.updates = 0;
        teacherUpdates = 0;
        outcomeUpdates = 0;
        teacherBaseline = 0.1;
        outcomeBaseline = 0.5;
        cumulativeTeacherReward = 0;
        cumulativeOutcomeReward = 0;
        cumulativeReward = 0;
        lastLearnedAt = null;
        clearEpisode();
        return {
          id: req.id,
          type: 'reset_weights_ok',
          stats: buildStats(),
          payload: buildExport(),
        };
      }

      if (req.type === 'think') {
        const { bundle: b, dense } = ensureLoaded();
        const decision = thinkWithFlyBrain(
          b.circuit,
          b.graph,
          b.atlas,
          req.fen,
          BigInt(req.seed),
          {
            denseGains: dense,
            repetitionCount: req.repetitionCount ?? 0,
            sampleAction: req.sampleAction ?? false,
          },
        );

        const turn = req.fen.trim().split(/\s+/)[1] === 'b' ? 'b' : 'w';
        const moveTrace: MoveEligibilityTrace = {
          chosenUci: decision.uci,
          turn,
          legalUcis: decision.legalUcis,
          flyPolicy: Array.from(decision.flyPolicy.entries()),
          temporalEligibility: decision.result.temporalEligibility,
          temporalPrecedingOverlap: decision.result.temporalPrecedingOverlap,
        };
        lastMoveTrace = moveTrace;
        episodeTraces.push(moveTrace);
        if (episodeTraces.length > DEFAULT_DOPAMINE_SCHEDULE.maxEpisodePlies) {
          episodeTraces.shift();
        }

        return {
          id: req.id,
          type: 'think_ok',
          uci: decision.uci,
          san: decision.san,
          predictedReward: decision.predictedReward,
          telemetry: decision.telemetry,
        };
      }

      if (req.type === 'apply_teacher_reward') {
        const { bundle: b, dense } = ensureLoaded();
        // Strict Learning OFF guard: never touch weights, baselines, or counters
        if (!req.learningEnabled || !lastMoveTrace) {
          return {
            id: req.id,
            type: 'learn_ok',
            applied: false,
            metrics: null,
            stats: buildStats(),
          };
        }
        const reward = Math.max(0, Math.min(1, req.teacherReward));
        // Predicted-reward baseline from flyPolicy (exact fly-shogi `predict_reward`).
        // `teacherBaseline` is kept strictly as a diagnostic EMA for UI/persistence compatibility.
        const predictedProb =
          lastMoveTrace.flyPolicy.find(([u]) => u === lastMoveTrace!.chosenUci)?.[1] ??
          1 / Math.max(1, lastMoveTrace.legalUcis.length);

        const metrics = applyDopamineUpdate(
          b.circuit,
          b.graph,
          dense,
          lastMoveTrace,
          reward,
          predictedProb,
          DEFAULT_DOPAMINE_SCHEDULE,
        );
        // `samples` counts learning update events (1 per dopamine update) for consistent annealing
        b.circuit.samples += 1;
        b.circuit.updates += 1;
        teacherUpdates += 1;
        teacherBaseline += 0.1 * (reward - teacherBaseline);
        cumulativeTeacherReward += reward;
        cumulativeReward += reward;
        lastLearnedAt = Date.now();
        // Consume lastMoveTrace so the same move cannot be double-updated
        lastMoveTrace = null;

        return {
          id: req.id,
          type: 'learn_ok',
          applied: true,
          metrics,
          stats: buildStats(),
        };
      }

      if (req.type === 'apply_outcome_reward') {
        const { bundle: b, dense } = ensureLoaded();
        // Strict Learning OFF guard: clear episode traces, but NEVER mutate weights/counters/baselines
        if (!req.learningEnabled || episodeTraces.length === 0) {
          clearEpisode();
          return {
            id: req.id,
            type: 'learn_ok',
            applied: false,
            metrics: null,
            stats: buildStats(),
          };
        }
        const reward = gameResultToReward(req.result);
        const baselineUsed = outcomeBaseline;
        const metrics = applyOutcomeEpisodeUpdate(
          b.circuit,
          b.graph,
          dense,
          episodeTraces,
          reward,
          baselineUsed,
          DEFAULT_DOPAMINE_SCHEDULE,
        );
        // Increment `samples` by 1 learning event (never double-count teacher-updated plies)
        b.circuit.samples += 1;
        b.circuit.updates += 1;
        outcomeUpdates += 1;
        outcomeBaseline += 0.1 * (reward - outcomeBaseline);
        cumulativeOutcomeReward += reward;
        cumulativeReward += reward;
        lastLearnedAt = Date.now();
        // Strictly reset episodic traces at end of game
        clearEpisode();

        return {
          id: req.id,
          type: 'learn_ok',
          applied: true,
          metrics,
          stats: buildStats(),
        };
      }

      return { id: (req as { id: number }).id, type: 'error', message: 'Unknown worker request' };
    } catch (err) {
      return {
        id: req.id,
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      };
    }
  };
}
