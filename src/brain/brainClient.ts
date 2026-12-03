/**
 * Fly Chess — Async main-thread client for the Fly Brain Web Worker.
 * Supports LIF inference, dopamine local learning updates, state export/restore,
 * and automatic IndexedDB weight restoration on Worker recreation before any inference.
 *
 * Copyright (C) 2026 tennten266-max
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import type { GameResult, WeightSnapshotSummary } from '../types/game';
import type { BrainAtlas } from './connectome';
import type { DopamineUpdateMetrics } from './dopamine';
import type { FlyTelemetry } from './plasticity';
import type {
  BrainWorkerRequest,
  BrainWorkerResponse,
  ExportedLearningPayload,
  LearningStatsSnapshot,
} from './workerProtocol';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type LoadStatePayload = Omit<
  ExportedLearningPayload,
  'checksum' | 'modelVersion' | 'connectomeVersion' | 'edgeCount'
>;

export type StateRestorer = (expectedEdgeCount: number) => Promise<{
  payload: LoadStatePayload | null;
  lastSavedAt: number | null;
  warning: string | null;
}>;

export class BrainClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (res: BrainWorkerResponse) => void; reject: (err: Error) => void }
  >();
  private atlas: BrainAtlas | null = null;
  private stateRestorer: StateRestorer | null = null;
  private readyPromise: Promise<{
    atlas: BrainAtlas;
    summary: WeightSnapshotSummary;
    stats: LearningStatsSnapshot;
    lastSavedAt: number | null;
    warning: string | null;
  }> | null = null;
  private disposed = false;

  /**
   * Register a persistence restorer (e.g. IndexedDB loadState) so that initial startup
   * and any Worker recreation automatically restore learned weights before inference.
   */
  public setStateRestorer(restorer: StateRestorer): void {
    this.stateRestorer = restorer;
  }

  public init(): Promise<{
    atlas: BrainAtlas;
    summary: WeightSnapshotSummary;
    stats: LearningStatsSnapshot;
    lastSavedAt: number | null;
    warning: string | null;
  }> {
    if (this.readyPromise) {
      return this.readyPromise;
    }
    this.disposed = false;
    this.readyPromise = this.bootWorkerAndRestore();
    return this.readyPromise;
  }

  /**
   * Recreate the Worker cleanly (e.g. after crash) and restore persisted weights before resolving.
   */
  public async recreate(): Promise<{
    atlas: BrainAtlas;
    summary: WeightSnapshotSummary;
    stats: LearningStatsSnapshot;
    lastSavedAt: number | null;
    warning: string | null;
  }> {
    this.disposeWorkerOnly();
    this.readyPromise = this.bootWorkerAndRestore();
    return this.readyPromise;
  }

  private async bootWorkerAndRestore(): Promise<{
    atlas: BrainAtlas;
    summary: WeightSnapshotSummary;
    stats: LearningStatsSnapshot;
    lastSavedAt: number | null;
    warning: string | null;
  }> {
    if (this.disposed) {
      throw new Error('BrainClient has been terminated');
    }
    const worker = new Worker(new URL('./brainWorker.ts', import.meta.url), {
      type: 'module',
    });
    this.worker = worker;

    worker.onmessage = (event: MessageEvent<BrainWorkerResponse>) => {
      const res = event.data;
      const entry = this.pending.get(res.id);
      if (!entry) return;
      this.pending.delete(res.id);
      if (res.type === 'error') {
        entry.reject(new Error(res.message));
      } else {
        entry.resolve(res);
      }
    };

    worker.onerror = (err) => {
      const error = new Error(err.message || 'Fly Brain worker crashed');
      for (const entry of this.pending.values()) {
        entry.reject(error);
      }
      this.pending.clear();
      // Force re-init + weight restore on next operation
      this.disposeWorkerOnly();
      this.readyPromise = null;
    };

    const res = await this.sendRaw({ type: 'init' });
    if (res.type !== 'init_ok') {
      throw new Error('Unexpected response to init');
    }
    this.atlas = res.atlas;
    let stats = res.stats;
    let lastSavedAt: number | null = null;
    let warning: string | null = null;

    if (this.stateRestorer) {
      const restoredInfo = await this.stateRestorer(res.summary.edgeCount);
      warning = restoredInfo.warning;
      if (restoredInfo.payload) {
        const loadRes = await this.sendRaw({
          type: 'load_state',
          payload: restoredInfo.payload,
        });
        if (loadRes.type === 'load_state_ok') {
          stats = loadRes.stats;
          lastSavedAt = restoredInfo.lastSavedAt;
        }
      }
    }

    return {
      atlas: res.atlas,
      summary: stats.weights,
      stats,
      lastSavedAt,
      warning,
    };
  }

  private async ensureReady(): Promise<void> {
    if (!this.readyPromise || !this.worker) {
      this.readyPromise = this.bootWorkerAndRestore();
    }
    await this.readyPromise;
  }

  public getAtlas(): BrainAtlas | null {
    return this.atlas;
  }

  public async loadState(payload: LoadStatePayload): Promise<LearningStatsSnapshot> {
    await this.ensureReady();
    const res = await this.sendRaw({ type: 'load_state', payload });
    if (res.type !== 'load_state_ok') {
      throw new Error('Unexpected response to load_state');
    }
    return res.stats;
  }

  public async think(
    fen: string,
    seed = 101,
    options: { repetitionCount?: number; sampleAction?: boolean } = {},
  ): Promise<{
    uci: string;
    san: string;
    predictedReward: number;
    telemetry: FlyTelemetry;
  }> {
    // Strictly block inference until initialization AND IndexedDB weight restoration finish
    await this.ensureReady();
    const res = await this.sendRaw({
      type: 'think',
      fen,
      seed,
      repetitionCount: options.repetitionCount,
      sampleAction: options.sampleAction,
    });
    if (res.type !== 'think_ok') {
      throw new Error('Unexpected response to think');
    }
    return {
      uci: res.uci,
      san: res.san,
      predictedReward: res.predictedReward,
      telemetry: res.telemetry,
    };
  }

  public async applyTeacherReward(
    learningEnabled: boolean,
    teacherReward: number,
  ): Promise<{
    applied: boolean;
    metrics: DopamineUpdateMetrics | null;
    stats: LearningStatsSnapshot;
  }> {
    await this.ensureReady();
    const res = await this.sendRaw({
      type: 'apply_teacher_reward',
      learningEnabled,
      teacherReward,
    });
    if (res.type !== 'learn_ok') {
      throw new Error('Unexpected response to apply_teacher_reward');
    }
    return { applied: res.applied, metrics: res.metrics, stats: res.stats };
  }

  public async applyOutcomeReward(
    learningEnabled: boolean,
    result: GameResult,
  ): Promise<{
    applied: boolean;
    metrics: DopamineUpdateMetrics | null;
    stats: LearningStatsSnapshot;
  }> {
    await this.ensureReady();
    const res = await this.sendRaw({
      type: 'apply_outcome_reward',
      learningEnabled,
      result,
    });
    if (res.type !== 'learn_ok') {
      throw new Error('Unexpected response to apply_outcome_reward');
    }
    return { applied: res.applied, metrics: res.metrics, stats: res.stats };
  }

  public async clearEpisode(): Promise<void> {
    await this.ensureReady();
    const res = await this.sendRaw({ type: 'clear_episode' });
    if (res.type !== 'clear_episode_ok') {
      throw new Error('Unexpected response to clear_episode');
    }
  }

  public async getWeightsSummary(): Promise<{
    summary: WeightSnapshotSummary;
    stats: LearningStatsSnapshot;
  }> {
    await this.ensureReady();
    const res = await this.sendRaw({ type: 'get_weights_summary' });
    if (res.type !== 'weights_summary_ok') {
      throw new Error('Unexpected response to get_weights_summary');
    }
    return { summary: res.summary, stats: res.stats };
  }

  public async exportState(): Promise<ExportedLearningPayload> {
    await this.ensureReady();
    const res = await this.sendRaw({ type: 'export_state' });
    if (res.type !== 'export_state_ok') {
      throw new Error('Unexpected response to export_state');
    }
    return res.payload;
  }

  public async resetWeights(): Promise<{
    stats: LearningStatsSnapshot;
    payload: ExportedLearningPayload;
  }> {
    await this.ensureReady();
    const res = await this.sendRaw({ type: 'reset_weights' });
    if (res.type !== 'reset_weights_ok') {
      throw new Error('Unexpected response to reset_weights');
    }
    return { stats: res.stats, payload: res.payload };
  }

  private disposeWorkerOnly(): void {
    for (const entry of this.pending.values()) {
      entry.reject(new Error('Fly Brain worker restarted'));
    }
    this.pending.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  public terminate(): void {
    this.disposed = true;
    this.readyPromise = null;
    this.disposeWorkerOnly();
  }

  private sendRaw(payload: DistributiveOmit<BrainWorkerRequest, 'id'>): Promise<BrainWorkerResponse> {
    if (!this.worker) {
      return Promise.reject(new Error('Fly Brain worker not initialized'));
    }
    const id = this.nextId++;
    const req = { id, ...payload } as BrainWorkerRequest;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker!.postMessage(req);
    });
  }
}
