/**
 * Fly Chess — Chess.com-inspired interactive chess board.
 * Supports drag-and-drop, click-to-move, legal move highlights,
 * last move highlight, check indicator, and promotion modal.
 *
 * Copyright (C) 2026 tennten266-max
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import React, { useMemo, useState } from 'react';
import { Chess, Square } from 'chess.js';
import { ChessPieceSvg } from '../chess/pieces';
import { findKingSquare, getLegalMovesFrom, isPromotionMove, PromotionPiece } from '../chess/rules';
import type { PieceColor } from '../types/game';

interface ChessBoardProps {
  fen: string;
  orientation: PieceColor;
  interactive: boolean;
  lastMove: { from: Square; to: Square } | null;
  onMove: (from: Square, to: Square, promotion?: PromotionPiece) => void;
}

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'] as const;

export const ChessBoard: React.FC<ChessBoardProps> = ({
  fen,
  orientation,
  interactive,
  lastMove,
  onMove,
}) => {
  const [selected, setSelected] = useState<Square | null>(null);
  const [dragFrom, setDragFrom] = useState<Square | null>(null);
  const [dragOver, setDragOver] = useState<Square | null>(null);
  const [pendingPromo, setPendingPromo] = useState<{ from: Square; to: Square; color: PieceColor } | null>(null);

  const chess = useMemo(() => new Chess(fen), [fen]);
  const turn = chess.turn();
  const inCheck = chess.inCheck();
  const checkKingSquare = inCheck ? findKingSquare(chess, turn) : null;

  const activeSource = dragFrom ?? selected;
  const legalTargets = useMemo(() => {
    if (!interactive || !activeSource) return new Map<Square, boolean>();
    const moves = getLegalMovesFrom(chess, activeSource);
    const map = new Map<Square, boolean>();
    for (const m of moves) {
      map.set(m.to, Boolean(m.captured));
    }
    return map;
  }, [chess, interactive, activeSource]);

  const ranks = orientation === 'w' ? RANKS : [...RANKS].reverse();
  const files = orientation === 'w' ? FILES : [...FILES].reverse();

  const attemptMove = (from: Square, to: Square) => {
    if (!interactive) return;
    const moves = getLegalMovesFrom(chess, from);
    if (!moves.some((m) => m.to === to)) {
      return;
    }
    if (isPromotionMove(chess, from, to)) {
      setPendingPromo({ from, to, color: turn });
      setSelected(null);
      return;
    }
    setSelected(null);
    onMove(from, to);
  };

  const handleSquareClick = (sq: Square) => {
    if (!interactive) return;
    if (selected && legalTargets.has(sq)) {
      attemptMove(selected, sq);
      return;
    }
    const piece = chess.get(sq);
    if (piece && piece.color === turn) {
      setSelected(selected === sq ? null : sq);
    } else {
      setSelected(null);
    }
  };

  const handleDragStart = (e: React.DragEvent, sq: Square) => {
    if (!interactive) {
      e.preventDefault();
      return;
    }
    const piece = chess.get(sq);
    if (!piece || piece.color !== turn) {
      e.preventDefault();
      return;
    }
    setDragFrom(sq);
    setSelected(sq);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', sq);
  };

  const handleDragOver = (e: React.DragEvent, sq: Square) => {
    if (!interactive || !dragFrom) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dragOver !== sq) setDragOver(sq);
  };

  const handleDrop = (e: React.DragEvent, sq: Square) => {
    e.preventDefault();
    const from = (e.dataTransfer.getData('text/plain') as Square) || dragFrom;
    setDragFrom(null);
    setDragOver(null);
    if (from && from !== sq) {
      attemptMove(from, sq);
    }
  };

  const handleDragEnd = () => {
    setDragFrom(null);
    setDragOver(null);
  };

  const handlePromotionPick = (promo: PromotionPiece) => {
    if (!pendingPromo) return;
    const { from, to } = pendingPromo;
    setPendingPromo(null);
    onMove(from, to, promo);
  };

  return (
    <div className="chess-board-shell">
      <div className="chess-board" role="grid" aria-label="Chess board">
        {ranks.map((rank, rIdx) =>
          files.map((file, fIdx) => {
            const sq = `${file}${rank}` as Square;
            const piece = chess.get(sq);
            const isLight = (FILES.indexOf(file) + RANKS.indexOf(rank)) % 2 === 0;
            const isSelected = selected === sq;
            const isLast = lastMove?.from === sq || lastMove?.to === sq;
            const isCheckSq = checkKingSquare === sq;
            const isLegal = legalTargets.has(sq);
            const isCapture = legalTargets.get(sq) === true;
            const isDragTarget = dragOver === sq && isLegal;

            const classes = [
              'sq',
              isLight ? 'sq-light' : 'sq-dark',
              isLast ? 'sq-last' : '',
              isSelected ? 'sq-selected' : '',
              isCheckSq ? 'sq-check' : '',
              isDragTarget ? 'sq-drag-over' : '',
            ]
              .filter(Boolean)
              .join(' ');

            return (
              <div
                key={sq}
                role="gridcell"
                data-square={sq}
                className={classes}
                onClick={() => handleSquareClick(sq)}
                onDragOver={(e) => handleDragOver(e, sq)}
                onDrop={(e) => handleDrop(e, sq)}
              >
                {fIdx === 0 && <span className="coord coord-rank">{rank}</span>}
                {rIdx === 7 && <span className="coord coord-file">{file}</span>}

                {piece && (
                  <div
                    className={`piece-wrap ${interactive && piece.color === turn ? 'draggable' : ''}`}
                    draggable={interactive && piece.color === turn}
                    onDragStart={(e) => handleDragStart(e, sq)}
                    onDragEnd={handleDragEnd}
                  >
                    <ChessPieceSvg type={piece.type} color={piece.color} />
                  </div>
                )}

                {isLegal && !isCapture && <span className="legal-dot" />}
                {isLegal && isCapture && <span className="legal-ring" />}
              </div>
            );
          }),
        )}
      </div>

      {pendingPromo && (
        <div className="promo-backdrop" role="dialog" aria-modal="true" aria-label="Choose promotion piece">
          <div className="promo-dialog">
            <div className="promo-title">プロモーションを選択</div>
            <div className="promo-choices">
              {(['q', 'r', 'b', 'n'] as PromotionPiece[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  className="promo-btn"
                  onClick={() => handlePromotionPick(p)}
                  aria-label={`Promote to ${p}`}
                >
                  <ChessPieceSvg type={p} color={pendingPromo.color} />
                </button>
              ))}
            </div>
            <button type="button" className="promo-cancel" onClick={() => setPendingPromo(null)}>
              キャンセル
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
