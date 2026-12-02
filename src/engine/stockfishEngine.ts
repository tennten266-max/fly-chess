/**
 * Fly Chess — Stockfish 19 / Stockfish 19 Lite WebAssembly UCI worker controller.
 * Uses unmodified Stockfish 19 WASM builds via standard UCI protocol only.
 *
 * Copyright (C) 2026 tennten266-max
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import type { StockfishFlavor } from '../types/game';
import {
  candidatesToPolicy,
  parseBestMoveLine,
  parseUciInfoLine,
  type TeacherEvaluation,
  type UciCandidate,
} from './uciParser';

export const STOCKFISH_WORKER_SCRIPTS: Record<StockfishFlavor, string> = {
  'stockfish-19-lite': '/stockfish/stockfish-19-lite-single.js',
  'stockfish-19': '/stockfish/stockfish-19-single.js',
};

export interface EngineSearchOptions {
  movetimeMs?: number;
  depth?: number;
}

export class StockfishEngine {
  public readonly flavor: StockfishFlavor;
  public readonly role: 'opponent' | 'teacher';
  private worker: Worker | null = null;
  private initialized = false;
  private engineName = '';
  private lineListeners = new Set<(line: string) => void>();
  private queue: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(flavor: StockfishFlavor, role: 'opponent' | 'teacher') {
    this.flavor = flavor;
    this.role = role;
  }

  public getEngineName(): string {
    return this.engineName || (this.flavor === 'stockfish-19-lite' ? 'Stockfish 19 Lite' : 'Stockfish 19');
  }

  public isReady(): boolean {
    return this.initialized && this.worker !== null && !this.disposed;
  }

  public async init(): Promise<void> {
    if (this.initialized && this.worker) return;
    if (this.disposed) {
      throw new Error(`StockfishEngine (${this.role}/${this.flavor}) has been disposed`);
    }

    const scriptUrl = STOCKFISH_WORKER_SCRIPTS[this.flavor];
    const worker = new Worker(scriptUrl);
    this.worker = worker;

    worker.onmessage = (event: MessageEvent) => {
      const raw = typeof event.data === 'string' ? event.data : String(event.data ?? '');
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (trimmed.startsWith('id name ')) {
          this.engineName = trimmed.slice('id name '.length).trim();
        }
        for (const listener of this.lineListeners) {
          listener(trimmed);
        }
      }
    };

    worker.onerror = (err) => {
      console.error(`[Stockfish:${this.role}:${this.flavor}] Worker error:`, err.message);
    };

    await this.waitForLine('uci', (line) => line === 'uciok', 30000);
    await this.waitForLine('isready', (line) => line === 'readyok', 30000);
    this.initialized = true;
  }

  public async newGame(): Promise<void> {
    if (!this.worker || !this.initialized) await this.init();
    this.post('ucinewgame');
    await this.waitForLine('isready', (line) => line === 'readyok', 15000);
  }

  public stop(): void {
    if (this.worker && this.initialized) {
      this.post('stop');
    }
  }

  public async restart(): Promise<void> {
    this.terminate();
    this.disposed = false;
    await this.init();
  }

  public terminate(): void {
    this.disposed = true;
    this.initialized = false;
    this.lineListeners.clear();
    if (this.worker) {
      try {
        this.worker.postMessage('quit');
      } catch {
        // ignore
      }
      this.worker.terminate();
      this.worker = null;
    }
  }

  /**
   * Compute a move as Opponent (standard UCI search, MultiPV = 1).
   * Internal Stockfish parameters are never modified.
   */
  public async getBestMove(fen: string, opts: EngineSearchOptions = {}): Promise<string> {
    return this.enqueue(async () => {
      if (!this.initialized) await this.init();
      this.post('setoption name MultiPV value 1');
      await this.waitForLine('isready', (l) => l === 'readyok', 15000);
      this.post(`position fen ${fen}`);

      const goCmd = opts.depth
        ? `go depth ${opts.depth}`
        : `go movetime ${opts.movetimeMs ?? (this.flavor === 'stockfish-19-lite' ? 350 : 600)}`;

      let bestMove: string | null = null;
      await this.waitForLine(
        goCmd,
        (line) => {
          const bm = parseBestMoveLine(line);
          if (bm) {
            bestMove = bm;
            return true;
          }
          return false;
        },
        30000,
      );

      if (!bestMove) {
        throw new Error(`Stockfish (${this.flavor}) returned no bestmove`);
      }
      return bestMove;
    });
  }

  /**
   * Evaluate a position as Teacher AI using standard UCI MultiPV.
   * Returns best move, ranked candidates with centipawn/mate scores, and softmax policy probabilities.
   */
  public async evaluateAsTeacher(
    fen: string,
    legalUciMoves: string[],
    options: { multiPv?: number; depth?: number; movetimeMs?: number; temperatureCp?: number } = {},
  ): Promise<TeacherEvaluation> {
    return this.enqueue(async () => {
      if (!this.initialized) await this.init();
      const started = performance.now();
      const multiPv = Math.max(1, Math.min(options.multiPv ?? 8, legalUciMoves.length || 1));
      const depth = options.depth ?? (this.flavor === 'stockfish-19-lite' ? 10 : 12);

      this.post(`setoption name MultiPV value ${multiPv}`);
      await this.waitForLine('isready', (l) => l === 'readyok', 15000);
      this.post(`position fen ${fen}`);

      const byMultiPv = new Map<number, UciCandidate>();
      let maxDepthSeen = 0;
      let bestMove: string | null = null;

      const goCmd = options.movetimeMs ? `go movetime ${options.movetimeMs}` : `go depth ${depth}`;

      await this.waitForLine(
        goCmd,
        (line) => {
          const info = parseUciInfoLine(line);
          if (info) {
            const existing = byMultiPv.get(info.multipv);
            if (!existing || info.depth >= existing.depth) {
              byMultiPv.set(info.multipv, info);
              if (info.depth > maxDepthSeen) maxDepthSeen = info.depth;
            }
            return false;
          }
          const bm = parseBestMoveLine(line);
          if (bm) {
            bestMove = bm;
            return true;
          }
          return false;
        },
        45000,
      );

      const candidates = [...byMultiPv.values()].sort((a, b) => a.multipv - b.multipv);
      const resolvedBest = bestMove ?? candidates[0]?.uciMove ?? legalUciMoves[0] ?? '';
      const policy = candidatesToPolicy(candidates, legalUciMoves, options.temperatureCp ?? 120);

      return {
        engine: this.flavor,
        bestMove: resolvedBest,
        candidates,
        policy,
        depth: maxDepthSeen || depth,
        elapsedMs: performance.now() - started,
      };
    });
  }

  private post(cmd: string): void {
    if (!this.worker) {
      throw new Error(`StockfishEngine (${this.role}/${this.flavor}) worker not active`);
    }
    this.worker.postMessage(cmd);
  }

  private waitForLine(
    command: string,
    predicate: (line: string) => boolean,
    timeoutMs: number,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.lineListeners.delete(handler);
        reject(new Error(`Stockfish (${this.role}/${this.flavor}) timeout waiting for: ${command}`));
      }, timeoutMs);

      const handler = (line: string) => {
        if (predicate(line)) {
          clearTimeout(timer);
          this.lineListeners.delete(handler);
          resolve(line);
        }
      };

      this.lineListeners.add(handler);
      this.post(command);
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task, task);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
