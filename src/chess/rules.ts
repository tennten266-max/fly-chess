/**
 * Fly Chess — Chess rules helper built strictly on chess.js.
 * Copyright (C) 2026 tennten266-max
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import { Chess, Move, Square } from 'chess.js';
import type { GameResult, PieceColor, TerminationReason } from '../types/game';

export type PromotionPiece = 'q' | 'r' | 'b' | 'n';

export function moveToUci(move: Pick<Move, 'from' | 'to' | 'promotion'>): string {
  return `${move.from}${move.to}${move.promotion ?? ''}`;
}

export function parseUci(uci: string): { from: Square; to: Square; promotion?: PromotionPiece } | null {
  const cleaned = uci.trim().toLowerCase();
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(cleaned)) {
    return null;
  }
  return {
    from: cleaned.slice(0, 2) as Square,
    to: cleaned.slice(2, 4) as Square,
    promotion: cleaned.length === 5 ? (cleaned[4] as PromotionPiece) : undefined,
  };
}

export function getLegalMovesFrom(chess: Chess, square: Square): Move[] {
  return chess.moves({ square, verbose: true });
}

export function isPromotionMove(chess: Chess, from: Square, to: Square): boolean {
  const moves = chess.moves({ square: from, verbose: true });
  return moves.some((m) => m.to === to && Boolean(m.promotion));
}

export function findKingSquare(chess: Chess, color: PieceColor): Square | null {
  const board = chess.board();
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const cell = board[r][c];
      if (cell && cell.type === 'k' && cell.color === color) {
        return cell.square;
      }
    }
  }
  return null;
}

export function getTermination(
  chess: Chess,
  flyColor: PieceColor,
): { result: GameResult; reason: TerminationReason; label: string } | null {
  if (!chess.isGameOver()) {
    return null;
  }
  if (chess.isCheckmate()) {
    const winner: PieceColor = chess.turn() === 'w' ? 'b' : 'w';
    const result: GameResult = winner === flyColor ? 'fly_win' : 'opponent_win';
    return {
      result,
      reason: 'checkmate',
      label: winner === 'w' ? 'Checkmate — White wins' : 'Checkmate — Black wins',
    };
  }
  if (chess.isStalemate()) {
    return { result: 'draw', reason: 'stalemate', label: 'Draw by stalemate' };
  }
  if (chess.isThreefoldRepetition()) {
    return { result: 'draw', reason: 'repetition', label: 'Draw by threefold repetition' };
  }
  if (chess.isInsufficientMaterial()) {
    return { result: 'draw', reason: 'insufficient', label: 'Draw by insufficient material' };
  }
  if (chess.isDrawByFiftyMoves()) {
    return { result: 'draw', reason: 'fifty_move', label: 'Draw by 50-move rule' };
  }
  return { result: 'draw', reason: 'stalemate', label: 'Draw' };
}

export function applyUciMove(chess: Chess, uci: string): Move | null {
  const parsed = parseUci(uci);
  if (!parsed) return null;
  try {
    return chess.move({
      from: parsed.from,
      to: parsed.to,
      promotion: parsed.promotion,
    });
  } catch {
    return null;
  }
}
