/**
 * Fly Chess — Typed Web Worker protocol and testable message handler for Fly Brain.
 * Keeps all LIF neural simulation off the UI thread.
 *
 * Copyright (C) 2026 tennten266-max
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import type { WeightSnapshotSummary } from '../types/game';
import {
  buildDenseGains,
  createSyntheticConnectome,
  type BrainAtlas,
  type ConnectomeBundle,
} from './connectome';
import { thinkWithFlyBrain, type FlyTelemetry } from './plasticity';

export type BrainWorkerRequest =
  | { id: number; type: 'init' }
  | {
      id: number;
      type: 'think';
      fen: string;
      seed: number;
      repetitionCount?: number;
      sampleAction?: boolean;
    }
  | { id: number; type: 'get_weights_summary' };

export type BrainWorkerResponse =
  | {
      id: number;
      type: 'init_ok';
      atlas: BrainAtlas;
      summary: WeightSnapshotSummary;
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
      type: 'weights_summary_ok';
      summary: WeightSnapshotSummary;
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
    // FNV-1a over quantized float32 gain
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

  const ensureLoaded = (): ConnectomeBundle => {
    if (!bundle) {
      bundle = createSyntheticConnectome();
      denseGains = buildDenseGains(bundle.graph, bundle.circuit);
    }
    return bundle;
  };

  return function handleMessage(req: BrainWorkerRequest): BrainWorkerResponse {
    try {
      if (req.type === 'init') {
        const b = ensureLoaded();
        return {
          id: req.id,
          type: 'init_ok',
          atlas: b.atlas,
          summary: summarizeWeights(b.circuit.gains, 'initial'),
        };
      }

      if (req.type === 'get_weights_summary') {
        const b = ensureLoaded();
        return {
          id: req.id,
          type: 'weights_summary_ok',
          summary: summarizeWeights(b.circuit.gains),
        };
      }

      if (req.type === 'think') {
        const b = ensureLoaded();
        const decision = thinkWithFlyBrain(
          b.circuit,
          b.graph,
          b.atlas,
          req.fen,
          BigInt(req.seed),
          {
            denseGains: denseGains ?? undefined,
            repetitionCount: req.repetitionCount ?? 0,
            sampleAction: req.sampleAction ?? false,
          },
        );
        return {
          id: req.id,
          type: 'think_ok',
          uci: decision.uci,
          san: decision.san,
          predictedReward: decision.predictedReward,
          telemetry: decision.telemetry,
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
