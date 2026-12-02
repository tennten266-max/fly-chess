/**
 * Fly Chess — Phase 2 verification tests:
 * Chess rules (legal moves, castling, en passant, promotion, checkmate, stalemate),
 * UCI MultiPV parsing / policy softmax, and Stockfish 19 / 19 Lite asset verification.
 */

import { describe, expect, it } from 'vitest';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { Chess } from 'chess.js';
import {
  applyUciMove,
  findKingSquare,
  getLegalMovesFrom,
  getTermination,
  isPromotionMove,
  moveToUci,
} from '../src/chess/rules';
import {
  candidatesToPolicy,
  parseBestMoveLine,
  parseUciInfoLine,
} from '../src/engine/uciParser';

describe('Phase 2: Chess rules (chess.js integration)', () => {
  it('generates legal moves for both White and Black from startpos', () => {
    const chess = new Chess();
    expect(chess.moves().length).toBe(20);
    const wMove = applyUciMove(chess, 'e2e4');
    expect(wMove?.san).toBe('e4');
    expect(chess.turn()).toBe('b');
    expect(chess.moves().length).toBe(20);
    const bMove = applyUciMove(chess, 'e7e5');
    expect(bMove?.san).toBe('e5');
    expect(chess.turn()).toBe('w');
  });

  it('supports kingside and queenside castling', () => {
    const chess = new Chess('r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1');
    const wkMoves = getLegalMovesFrom(chess, 'e1').map(moveToUci);
    expect(wkMoves).toContain('e1g1');
    expect(wkMoves).toContain('e1c1');
    const castle = applyUciMove(chess, 'e1g1');
    expect(castle?.san).toBe('O-O');

    const bkMoves = getLegalMovesFrom(chess, 'e8').map(moveToUci);
    expect(bkMoves).toContain('e8c8');
    const bCastle = applyUciMove(chess, 'e8c8');
    expect(bCastle?.san).toBe('O-O-O');
  });

  it('supports en passant capture', () => {
    const chess = new Chess('rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3');
    const ep = applyUciMove(chess, 'e5d6');
    expect(ep?.flags).toContain('e');
    expect(chess.get('d5')).toBeUndefined();
    expect(chess.get('d6')?.type).toBe('p');
  });

  it('detects and executes pawn promotion to Q/R/B/N', () => {
    const fen = 'k7/4P3/8/8/8/8/8/4K3 w - - 0 1';
    for (const promo of ['q', 'r', 'b', 'n'] as const) {
      const chess = new Chess(fen);
      expect(isPromotionMove(chess, 'e7', 'e8')).toBe(true);
      const m = applyUciMove(chess, `e7e8${promo}`);
      expect(m?.promotion).toBe(promo);
      expect(chess.get('e8')?.type).toBe(promo);
    }
  });

  it('detects checkmate and stalemate accurately', () => {
    // Fool's mate
    const mate = new Chess();
    applyUciMove(mate, 'f2f3');
    applyUciMove(mate, 'e7e5');
    applyUciMove(mate, 'g2g4');
    applyUciMove(mate, 'd8h4');
    expect(mate.inCheck()).toBe(true);
    expect(findKingSquare(mate, 'w')).toBe('e1');
    const term = getTermination(mate, 'b');
    expect(term?.reason).toBe('checkmate');
    expect(term?.result).toBe('fly_win');

    // Stalemate
    const stale = new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
    const staleTerm = getTermination(stale, 'b');
    expect(staleTerm?.reason).toBe('stalemate');
    expect(staleTerm?.result).toBe('draw');
  });
});

describe('Phase 2: UCI parser & Teacher policy distribution', () => {
  it('parses Stockfish MultiPV info lines and bestmove', () => {
    const c1 = parseUciInfoLine(
      'info depth 12 seldepth 16 multipv 1 score cp 42 nodes 10000 pv e2e4 e7e5 g1f3',
    );
    const c2 = parseUciInfoLine(
      'info depth 12 seldepth 15 multipv 2 score mate 3 nodes 10000 pv d2d4 d7d5',
    );
    expect(c1).not.toBeNull();
    expect(c1?.multipv).toBe(1);
    expect(c1?.scoreCp).toBe(42);
    expect(c1?.uciMove).toBe('e2e4');
    expect(c2?.mate).toBe(3);
    expect((c2?.scoreCp ?? 0) > 9000).toBe(true);
    expect(parseBestMoveLine('bestmove e2e4 ponder e7e5')).toBe('e2e4');
  });

  it('converts MultiPV candidates into a normalized legal-move policy', () => {
    const candidates = [
      { multipv: 1, depth: 10, scoreCp: 80, mate: null, uciMove: 'e2e4', pv: ['e2e4'] },
      { multipv: 2, depth: 10, scoreCp: 20, mate: null, uciMove: 'd2d4', pv: ['d2d4'] },
    ];
    const legal = ['e2e4', 'd2d4', 'a2a3'];
    const policy = candidatesToPolicy(candidates, legal, 100);
    const sum = Object.values(policy).reduce((a, b) => a + b, 0);
    expect(Math.abs(sum - 1.0)).toBeLessThan(1e-9);
    expect(policy['e2e4']).toBeGreaterThan(policy['d2d4']);
    expect(policy['d2d4']).toBeGreaterThan(policy['a2a3']);
  });
});

describe('Phase 2: Stockfish 19 Lite & Stockfish 19 distinct WASM builds', () => {
  it('bundles distinct Stockfish 19 Lite and Stockfish 19 WASM binaries', () => {
    const root = resolve(import.meta.dirname, '..', 'public', 'stockfish');
    const liteJs = resolve(root, 'stockfish-19-lite-single.js');
    const liteWasm = resolve(root, 'stockfish-19-lite-single.wasm');
    const fullJs = resolve(root, 'stockfish-19-single.js');
    const fullWasm = resolve(root, 'stockfish-19-single.wasm');

    expect(existsSync(liteJs)).toBe(true);
    expect(existsSync(liteWasm)).toBe(true);
    expect(existsSync(fullJs)).toBe(true);
    expect(existsSync(fullWasm)).toBe(true);

    const liteSize = statSync(liteWasm).size;
    const fullSize = statSync(fullWasm).size;
    // Lite NNUE (~1.8 MB) vs Full Stockfish 19 NNUE (~99 MB)
    expect(liteSize).toBeLessThan(5 * 1024 * 1024);
    expect(fullSize).toBeGreaterThan(20 * 1024 * 1024);
    expect(fullSize).toBeGreaterThan(liteSize * 10);
  });
});
