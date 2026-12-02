/**
 * Fly Chess — Async main-thread client for the Fly Brain Web Worker.
 * Copyright (C) 2026 tennten266-max
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import type { WeightSnapshotSummary } from '../types/game';
import type { BrainAtlas } from './connectome';
import type { FlyTelemetry } from './plasticity';
import type { BrainWorkerRequest, BrainWorkerResponse } from './workerProtocol';

export class BrainClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (res: BrainWorkerResponse) => void; reject: (err: Error) => void }
  >();
  private atlas: BrainAtlas | null = null;

  public async init(): Promise<{ atlas: BrainAtlas; summary: WeightSnapshotSummary }> {
    if (!this.worker) {
      this.worker = new Worker(new URL('./brainWorker.ts', import.meta.url), {
        type: 'module',
      });
      this.worker.onmessage = (event: MessageEvent<BrainWorkerResponse>) => {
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
      this.worker.onerror = (err) => {
        const error = new Error(err.message || 'Fly Brain worker crashed');
        for (const entry of this.pending.values()) {
          entry.reject(error);
        }
        this.pending.clear();
      };
    }

    const res = await this.send({ type: 'init' });
    if (res.type !== 'init_ok') {
      throw new Error('Unexpected response to init');
    }
    this.atlas = res.atlas;
    return { atlas: res.atlas, summary: res.summary };
  }

  public getAtlas(): BrainAtlas | null {
    return this.atlas;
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
    const res = await this.send({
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

  public async getWeightsSummary(): Promise<WeightSnapshotSummary> {
    const res = await this.send({ type: 'get_weights_summary' });
    if (res.type !== 'weights_summary_ok') {
      throw new Error('Unexpected response to get_weights_summary');
    }
    return res.summary;
  }

  public terminate(): void {
    for (const entry of this.pending.values()) {
      entry.reject(new Error('Fly Brain worker terminated'));
    }
    this.pending.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  private send(
    payload:
      | { type: 'init' }
      | { type: 'get_weights_summary' }
      | {
          type: 'think';
          fen: string;
          seed: number;
          repetitionCount?: number;
          sampleAction?: boolean;
        },
  ): Promise<BrainWorkerResponse> {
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
