/**
 * Fly Chess — Game configuration, engine types, and per-game recording schemas.
 * Copyright (C) 2026 tennten266-max
 * Derived from Fly Meijin (fly-shogi), Copyright (C) 2026 nyoki-mtl.
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

export type PieceColor = 'w' | 'b';

/** Independent setting 1: Opponent playing against Fly Brain */
export type OpponentType = 'human' | 'stockfish-19';

/** Independent setting 2: Teacher AI providing evaluation / reward */
export type TeacherType = 'none' | 'stockfish-19-lite' | 'stockfish-19';

/** Engine flavor for Stockfish 19 WASM builds */
export type StockfishFlavor = 'stockfish-19-lite' | 'stockfish-19';

/**
 * Per-game configuration.
 * Opponent, Teacher AI, and Learning ON/OFF are strictly independent.
 */
export interface GameConfig {
  opponent: OpponentType;
  teacher: TeacherType;
  learning: boolean;
  /** Which color Fly Brain plays ('b' by default so Human plays White) */
  flyColor: PieceColor;
  /** Initial clock time in seconds (e.g. 300 = 5 min) */
  timeControlSeconds: number;
  /** Fischer increment in seconds */
  incrementSeconds: number;
}

export const DEFAULT_GAME_CONFIG: GameConfig = {
  opponent: 'human',
  teacher: 'stockfish-19-lite',
  learning: true,
  flyColor: 'b',
  timeControlSeconds: 600,
  incrementSeconds: 0,
};

export type GameResult = 'fly_win' | 'opponent_win' | 'draw';

export type TerminationReason =
  | 'checkmate'
  | 'stalemate'
  | 'resign'
  | 'timeout'
  | 'repetition'
  | 'insufficient'
  | 'fifty_move';

export interface WeightSnapshotSummary {
  snapshotId: string;
  edgeCount: number;
  changedEdges: number;
  meanGain: number;
  minGain: number;
  maxGain: number;
  l2DiffFromInitial: number;
  checksum: string;
}

export interface MoveEntry {
  ply: number;
  san: string;
  uci: string;
  fen: string;
  color: PieceColor;
  actor: 'fly' | 'human' | 'stockfish-19';
  /** Teacher reward assigned to this move (only populated when teacher !== 'none' and actor === 'fly') */
  teacherReward?: number;
  /** Whether Fly Brain's move matched Teacher's top move */
  teacherTopMatch?: boolean;
  /** Whether weights were updated on this move */
  learned?: boolean;
}

export interface GameRecord {
  id: string;
  startedAt: number;
  endedAt: number;
  config: GameConfig;
  result: GameResult;
  termination: TerminationReason;
  moves: string[];
  uciMoves: string[];
  pgn: string;
  weightsBefore: WeightSnapshotSummary;
  weightsAfter: WeightSnapshotSummary;
  totalReward: number;
  meanReward: number;
  rewardCount: number;
  learningUpdates: number;
  totalLearningUpdates: number;
  teacherAgreementCount: number;
  teacherEvaluatedMoves: number;
}
