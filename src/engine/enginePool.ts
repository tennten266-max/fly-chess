/**
 * Fly Chess — Strictly separated Opponent & Teacher Stockfish engine manager.
 * Guarantees:
 * - Opponent engine and Teacher engine are independent instances.
 * - Teacher === 'none' never allocates or invokes any teacher Stockfish instance.
 * - Opponent === 'human' never allocates or invokes any opponent Stockfish instance.
 * - Clean resource disposal when switching engines or ending a game.
 *
 * Copyright (C) 2026 tennten266-max
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import type { GameConfig, StockfishFlavor } from '../types/game';
import { StockfishEngine } from './stockfishEngine';

export class EnginePool {
  private opponentEngine: StockfishEngine | null = null;
  private teacherEngine: StockfishEngine | null = null;

  public async configureForGame(config: GameConfig): Promise<{
    opponentName: string | null;
    teacherName: string | null;
  }> {
    // 1. Configure Opponent Engine independently
    if (config.opponent === 'stockfish-19') {
      if (!this.opponentEngine || this.opponentEngine.flavor !== 'stockfish-19') {
        this.opponentEngine?.terminate();
        this.opponentEngine = new StockfishEngine('stockfish-19', 'opponent');
      }
      await this.opponentEngine.init();
      await this.opponentEngine.newGame();
    } else {
      this.opponentEngine?.terminate();
      this.opponentEngine = null;
    }

    // 2. Configure Teacher Engine independently
    if (config.teacher !== 'none') {
      const flavor: StockfishFlavor = config.teacher;
      if (!this.teacherEngine || this.teacherEngine.flavor !== flavor) {
        this.teacherEngine?.terminate();
        this.teacherEngine = new StockfishEngine(flavor, 'teacher');
      }
      await this.teacherEngine.init();
      await this.teacherEngine.newGame();
    } else {
      this.teacherEngine?.terminate();
      this.teacherEngine = null;
    }

    return {
      opponentName: this.opponentEngine ? this.opponentEngine.getEngineName() : null,
      teacherName: this.teacherEngine ? this.teacherEngine.getEngineName() : null,
    };
  }

  public getOpponentEngine(): StockfishEngine | null {
    return this.opponentEngine;
  }

  public getTeacherEngine(): StockfishEngine | null {
    return this.teacherEngine;
  }

  public stopAll(): void {
    this.opponentEngine?.stop();
    this.teacherEngine?.stop();
  }

  public disposeAll(): void {
    this.opponentEngine?.terminate();
    this.opponentEngine = null;
    this.teacherEngine?.terminate();
    this.teacherEngine = null;
  }
}
