/**
 * Fly Chess — IndexedDB persistence for Fly Brain synaptic weights,
 * learning history, and per-game records.
 *
 * Schema (`fly-chess-learning-db`, v1):
 * - `learning_state`   (key: 'current') — initialGains, current gains, baselines, counts, rewards, versions, checksum
 * - `learning_history` (autoIncrement)  — per-update diagnostic records
 * - `game_history`     (keyPath: 'id')  — GameRecord per completed game
 *
 * Copyright (C) 2026 tennten266-max
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import { CONNECTOME_VERSION, GAIN_MAX, GAIN_MIN } from '../brain/dopamine';
import { summarizeWeights } from '../brain/workerProtocol';
import type { GameRecord, OpponentType, TeacherType } from '../types/game';

export const MODEL_VERSION = 'kc-mbon-chess-v1';
export const LEARNING_DB_NAME = 'fly-chess-learning-db';
export const LEARNING_DB_VERSION = 1;

export interface PersistedLearningState {
  id: 'current';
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
  lastSavedAt: number;
  checksum: string;
}

export interface LearningHistoryEntry {
  id?: number;
  timestamp: number;
  source: 'teacher' | 'outcome';
  opponent: OpponentType;
  teacher: TeacherType;
  reward: number;
  baseline: number;
  advantage: number;
  changedEdges: number;
  meanGain: number;
  l2Diff: number;
  updates: number;
}

export interface LoadStateResult {
  state: PersistedLearningState | null;
  warning: string | null;
}

/**
 * Validate version compatibility, array lengths, value bounds, and FNV-1a checksum.
 */
export function validatePersistedState(
  raw: unknown,
  expectedEdgeCount: number,
): { valid: true; state: PersistedLearningState } | { valid: false; reason: string } {
  if (!raw || typeof raw !== 'object') {
    return { valid: false, reason: 'Saved learning state is empty or not an object' };
  }
  const s = raw as Partial<PersistedLearningState>;
  if (s.modelVersion !== MODEL_VERSION) {
    return {
      valid: false,
      reason: `Model version mismatch (saved: ${String(s.modelVersion)}, expected: ${MODEL_VERSION})`,
    };
  }
  if (s.connectomeVersion !== CONNECTOME_VERSION) {
    return {
      valid: false,
      reason: `Connectome version mismatch (saved: ${String(s.connectomeVersion)}, expected: ${CONNECTOME_VERSION})`,
    };
  }
  if (s.edgeCount !== expectedEdgeCount) {
    return {
      valid: false,
      reason: `Edge count mismatch (saved: ${String(s.edgeCount)}, expected: ${expectedEdgeCount})`,
    };
  }

  const gains =
    s.gains instanceof Float32Array
      ? s.gains
      : ArrayBuffer.isView(s.gains)
        ? new Float32Array((s.gains as ArrayBufferView).buffer)
        : Array.isArray(s.gains)
          ? new Float32Array(s.gains)
          : null;
  const initialGains =
    s.initialGains instanceof Float32Array
      ? s.initialGains
      : ArrayBuffer.isView(s.initialGains)
        ? new Float32Array((s.initialGains as ArrayBufferView).buffer)
        : Array.isArray(s.initialGains)
          ? new Float32Array(s.initialGains)
          : null;

  if (!gains || gains.length !== expectedEdgeCount) {
    return { valid: false, reason: 'Corrupted gains array length' };
  }
  if (!initialGains || initialGains.length !== expectedEdgeCount) {
    return { valid: false, reason: 'Corrupted initialGains array length' };
  }

  for (let i = 0; i < gains.length; i++) {
    const g = gains[i];
    if (!Number.isFinite(g) || g < GAIN_MIN - 1e-4 || g > GAIN_MAX + 1e-4) {
      return { valid: false, reason: `Out-of-bounds or non-finite gain at index ${i}` };
    }
  }

  const summary = summarizeWeights(gains);
  if (typeof s.checksum !== 'string' || s.checksum !== summary.checksum) {
    return {
      valid: false,
      reason: `Checksum mismatch (saved: ${String(s.checksum)}, computed: ${summary.checksum})`,
    };
  }

  const num = (v: unknown, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;

  return {
    valid: true,
    state: {
      id: 'current',
      modelVersion: MODEL_VERSION,
      connectomeVersion: CONNECTOME_VERSION,
      edgeCount: expectedEdgeCount,
      initialGains,
      gains,
      samples: Math.max(0, Math.floor(num(s.samples, 0))),
      updates: Math.max(0, Math.floor(num(s.updates, 0))),
      teacherUpdates: Math.max(0, Math.floor(num(s.teacherUpdates, 0))),
      outcomeUpdates: Math.max(0, Math.floor(num(s.outcomeUpdates, 0))),
      teacherBaseline: num(s.teacherBaseline, 0.1),
      outcomeBaseline: num(s.outcomeBaseline, 0.5),
      cumulativeTeacherReward: num(s.cumulativeTeacherReward, 0),
      cumulativeOutcomeReward: num(s.cumulativeOutcomeReward, 0),
      cumulativeReward: num(s.cumulativeReward, 0),
      lastLearnedAt: typeof s.lastLearnedAt === 'number' ? s.lastLearnedAt : null,
      lastSavedAt: num(s.lastSavedAt, Date.now()),
      checksum: summary.checksum,
    },
  };
}

export interface LearningStore {
  loadState(expectedEdgeCount: number): Promise<LoadStateResult>;
  saveState(state: PersistedLearningState, historyEntry?: LearningHistoryEntry): Promise<void>;
  saveGameRecord(record: GameRecord): Promise<void>;
  listGameRecords(limit?: number): Promise<GameRecord[]>;
  listLearningHistory(limit?: number): Promise<LearningHistoryEntry[]>;
  resetAll(initialState: PersistedLearningState): Promise<void>;
}

function openLearningDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available in this environment'));
      return;
    }
    const req = indexedDB.open(LEARNING_DB_NAME, LEARNING_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('learning_state')) {
        db.createObjectStore('learning_state', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('learning_history')) {
        db.createObjectStore('learning_history', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('game_history')) {
        db.createObjectStore('game_history', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function reqResult<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

/**
 * Browser IndexedDB implementation with serialized write queue to prevent races.
 */
export class IndexedDbLearningStore implements LearningStore {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  private getDb(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = openLearningDb();
    }
    return this.dbPromise;
  }

  private enqueueWrite(fn: () => Promise<void>): Promise<void> {
    const next = this.writeQueue.then(fn, fn);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  public async loadState(expectedEdgeCount: number): Promise<LoadStateResult> {
    const db = await this.getDb();
    const tx = db.transaction('learning_state', 'readonly');
    const raw = await reqResult(tx.objectStore('learning_state').get('current'));
    if (!raw) {
      return { state: null, warning: null };
    }
    const checked = validatePersistedState(raw, expectedEdgeCount);
    if (!checked.valid) {
      return { state: null, warning: `保存済み学習データの整合性エラー: ${checked.reason}` };
    }
    return { state: checked.state, warning: null };
  }

  public saveState(state: PersistedLearningState, historyEntry?: LearningHistoryEntry): Promise<void> {
    return this.enqueueWrite(async () => {
      const db = await this.getDb();
      const stores = historyEntry ? ['learning_state', 'learning_history'] : ['learning_state'];
      const tx = db.transaction(stores, 'readwrite');
      tx.objectStore('learning_state').put(state);
      if (historyEntry) {
        tx.objectStore('learning_history').add(historyEntry);
      }
      await txDone(tx);
    });
  }

  public saveGameRecord(record: GameRecord): Promise<void> {
    return this.enqueueWrite(async () => {
      const db = await this.getDb();
      const tx = db.transaction('game_history', 'readwrite');
      tx.objectStore('game_history').put(record);
      await txDone(tx);
    });
  }

  public async listGameRecords(limit = 50): Promise<GameRecord[]> {
    const db = await this.getDb();
    const tx = db.transaction('game_history', 'readonly');
    const all = (await reqResult(tx.objectStore('game_history').getAll())) as GameRecord[];
    return all.sort((a, b) => b.endedAt - a.endedAt).slice(0, limit);
  }

  public async listLearningHistory(limit = 100): Promise<LearningHistoryEntry[]> {
    const db = await this.getDb();
    const tx = db.transaction('learning_history', 'readonly');
    const all = (await reqResult(tx.objectStore('learning_history').getAll())) as LearningHistoryEntry[];
    return all.sort((a, b) => b.timestamp - a.timestamp).slice(0, limit);
  }

  public resetAll(initialState: PersistedLearningState): Promise<void> {
    return this.enqueueWrite(async () => {
      const db = await this.getDb();
      const tx = db.transaction(['learning_state', 'learning_history'], 'readwrite');
      tx.objectStore('learning_state').put(initialState);
      tx.objectStore('learning_history').clear();
      await txDone(tx);
    });
  }
}

/**
 * In-memory store with identical validation semantics for Vitest unit tests.
 */
export function createMemoryLearningStore(): LearningStore & { _corruptState(raw: unknown): void } {
  let storedState: unknown = null;
  let history: LearningHistoryEntry[] = [];
  const games = new Map<string, GameRecord>();

  return {
    _corruptState(raw: unknown) {
      storedState = raw;
    },
    async loadState(expectedEdgeCount: number): Promise<LoadStateResult> {
      if (!storedState) return { state: null, warning: null };
      const checked = validatePersistedState(storedState, expectedEdgeCount);
      if (!checked.valid) {
        return { state: null, warning: checked.reason };
      }
      return {
        state: {
          ...checked.state,
          initialGains: new Float32Array(checked.state.initialGains),
          gains: new Float32Array(checked.state.gains),
        },
        warning: null,
      };
    },
    async saveState(state: PersistedLearningState, historyEntry?: LearningHistoryEntry): Promise<void> {
      storedState = {
        ...state,
        initialGains: new Float32Array(state.initialGains),
        gains: new Float32Array(state.gains),
      };
      if (historyEntry) {
        history.push({ ...historyEntry, id: history.length + 1 });
      }
    },
    async saveGameRecord(record: GameRecord): Promise<void> {
      games.set(record.id, structuredClone(record));
    },
    async listGameRecords(limit = 50): Promise<GameRecord[]> {
      return [...games.values()].sort((a, b) => b.endedAt - a.endedAt).slice(0, limit);
    },
    async listLearningHistory(limit = 100): Promise<LearningHistoryEntry[]> {
      return [...history].sort((a, b) => b.timestamp - a.timestamp).slice(0, limit);
    },
    async resetAll(initialState: PersistedLearningState): Promise<void> {
      storedState = {
        ...initialState,
        initialGains: new Float32Array(initialState.initialGains),
        gains: new Float32Array(initialState.gains),
      };
      history = [];
    },
  };
}
