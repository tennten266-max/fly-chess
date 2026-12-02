/**
 * Fly Chess — Turn-relative chess position encoder & UCI structured move code.
 *
 * Adapted from `src/encoding.rs` and `Circuit::code` in Fly Meijin (fly-shogi),
 * Copyright (C) 2026 nyoki-mtl (GPL-3.0-only).
 * Modifications (2026-12, tennten266-max): Replaced shogi 9x9 + hand encoding
 * (2,326 dims) and shogi CompactMoveLabel with chess 8x8 turn-relative encoding
 * (788 dims) and UCI 4-component structured code.
 *
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import { Chess, PieceSymbol } from 'chess.js';
import { mix64 } from './lif';

/**
 * Feature layout (788 binary features, no learned encoder):
 * - [0..767]:   64 squares x 12 piece planes (own P,N,B,R,Q,K + opp P,N,B,R,Q,K)
 *               normalized vertically to side-to-move perspective (rank flipped for Black)
 * - [768..771]: Castling rights (own K, own Q, opp K, opp Q)
 * - [772..779]: En passant target file (a..h)
 * - [780..781]: Side to move one-hot (White, Black)
 * - [782..787]: Position history / halfmove clock & repetition buckets (6 bits)
 */
export const CHESS_FEATURE_DIM = 64 * 12 + 4 + 8 + 2 + 6; // 788

const PIECE_INDEX: Record<PieceSymbol, number> = {
  p: 0,
  n: 1,
  b: 2,
  r: 3,
  q: 4,
  k: 5,
};

const C_CODE_MUL = 0xd1342543de82ef95n;

/**
 * Convert algebraic square (e.g. 'e2') to 0..63 index, flipping rank when Black to move
 * so that rank 0 is always the side-to-move's home rank.
 */
export function normalizeSquare(square: string, flipRank: boolean): number {
  const file = square.charCodeAt(0) - 97; // 0..7 (a..h)
  const rank = square.charCodeAt(1) - 49; // 0..7 (1..8)
  const normRank = flipRank ? 7 - rank : rank;
  return normRank * 8 + file;
}

/**
 * Encode a chess FEN (+ optional repetition count) into 788 fixed binary features.
 */
export function encodeChessPosition(fen: string, repetitionCount = 0): Uint8Array {
  const chess = new Chess(fen);
  const bits = new Uint8Array(CHESS_FEATURE_DIM);
  const turn = chess.turn(); // 'w' or 'b'
  const flip = turn === 'b';

  // 1. 64 squares x 12 piece planes
  const board = chess.board();
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const cell = board[r][f];
      if (!cell) continue;
      const sqIdx = normalizeSquare(cell.square, flip);
      const sideOffset = cell.color === turn ? 0 : 6;
      const pieceOffset = PIECE_INDEX[cell.type];
      bits[sqIdx * 12 + sideOffset + pieceOffset] = 1;
    }
  }

  // Parse FEN fields for castling, en passant, halfmove clock
  const parts = fen.trim().split(/\s+/);
  const castling = parts[2] ?? '-';
  const ep = parts[3] ?? '-';
  const halfmove = Number.parseInt(parts[4] ?? '0', 10) || 0;

  // 2. Castling rights (turn-relative)
  const ownK = flip ? 'k' : 'K';
  const ownQ = flip ? 'q' : 'Q';
  const oppK = flip ? 'K' : 'k';
  const oppQ = flip ? 'Q' : 'q';
  if (castling.includes(ownK)) bits[768] = 1;
  if (castling.includes(ownQ)) bits[769] = 1;
  if (castling.includes(oppK)) bits[770] = 1;
  if (castling.includes(oppQ)) bits[771] = 1;

  // 3. En passant file (a..h)
  if (ep !== '-' && ep.length === 2) {
    const epFile = ep.charCodeAt(0) - 97;
    if (epFile >= 0 && epFile < 8) {
      bits[772 + epFile] = 1;
    }
  }

  // 4. Side to move
  bits[turn === 'w' ? 780 : 781] = 1;

  // 5. History / halfmove clock & repetition buckets
  if (halfmove >= 10) bits[782] = 1;
  if (halfmove >= 25) bits[783] = 1;
  if (halfmove >= 50) bits[784] = 1;
  if (halfmove >= 75) bits[785] = 1;
  if (repetitionCount >= 1) bits[786] = 1;
  if (repetitionCount >= 2) bits[787] = 1;

  return bits;
}

/**
 * Compute a direction/distance movement class (0..72) for a turn-normalized UCI move.
 * Analogous to shogi's directional move class in `Circuit::code`.
 */
function moveDirectionClass(fromSq: number, toSq: number): number {
  const fromF = fromSq & 7;
  const fromR = fromSq >> 3;
  const toF = toSq & 7;
  const toR = toSq >> 3;
  const df = toF - fromF;
  const dr = toR - fromR;

  // Knight jumps (8 classes: 56..63)
  if ((Math.abs(df) === 1 && Math.abs(dr) === 2) || (Math.abs(df) === 2 && Math.abs(dr) === 1)) {
    const knightDirs: Array<[number, number]> = [
      [1, 2],
      [2, 1],
      [2, -1],
      [1, -2],
      [-1, -2],
      [-2, -1],
      [-2, 1],
      [-1, 2],
    ];
    const idx = knightDirs.findIndex(([x, y]) => x === df && y === dr);
    return 56 + Math.max(0, idx);
  }

  // Queen-like rays: 8 directions x 7 distances (0..55)
  const sf = Math.sign(df);
  const sr = Math.sign(dr);
  const dist = Math.max(Math.abs(df), Math.abs(dr)) - 1; // 0..6
  const rayDirs: Array<[number, number]> = [
    [0, 1],
    [1, 1],
    [1, 0],
    [1, -1],
    [0, -1],
    [-1, -1],
    [-1, 0],
    [-1, 1],
  ];
  const dirIdx = rayDirs.findIndex(([x, y]) => x === sf && y === sr);
  if (dirIdx >= 0 && dist >= 0 && dist < 7) {
    return dirIdx * 7 + dist;
  }
  return 64;
}

function promoCode(uci: string): number {
  if (uci.length < 5) return 0;
  switch (uci[4]) {
    case 'q':
      return 1;
    case 'r':
      return 2;
    case 'b':
      return 3;
    case 'n':
      return 4;
    default:
      return 0;
  }
}

/**
 * Fixed 4-component structured code for chess UCI moves matching `Circuit::code` in fly-shogi:
 * - group % 4 == 0: destination square (0..63)
 * - group % 4 == 1: movement direction & distance class (64..128)
 * - group % 4 == 2: source square + promotion kind (130..450)
 * - group % 4 == 3: exact move identity (500 + from*64 + to + promo*4096)
 */
export function chessMoveCode(
  uci: string,
  turn: 'w' | 'b',
  group: number,
  codeSeed: bigint,
  structured = true,
): number {
  const flip = turn === 'b';
  const fromSq = normalizeSquare(uci.slice(0, 2), flip);
  const toSq = normalizeSquare(uci.slice(2, 4), flip);
  const promo = promoCode(uci);
  const moveId = promo * 4096 + fromSq * 64 + toSq;

  let key: number;
  if (structured) {
    switch (group % 4) {
      case 0:
        key = toSq;
        break;
      case 1:
        key = 64 + moveDirectionClass(fromSq, toSq);
        break;
      case 2:
        key = 130 + promo * 64 + fromSq;
        break;
      default:
        key = 500 + moveId;
        break;
    }
  } else {
    key = moveId;
  }

  const h = mix64(codeSeed ^ ((BigInt(key) * C_CODE_MUL) & 0xffffffffffffffffn) ^ BigInt(group));
  return (h & 1n) === 0n ? 1.0 : -1.0;
}
