/**
 * Fly Chess — Chess.com-style two-column move history panel.
 * Copyright (C) 2026 tennten266-max
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import React, { useEffect, useRef } from 'react';
import type { MoveEntry } from '../types/game';

interface MoveHistoryPanelProps {
  moves: MoveEntry[];
}

export const MoveHistoryPanel: React.FC<MoveHistoryPanelProps> = ({ moves }) => {
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [moves.length]);

  const rows: Array<{ moveNumber: number; white?: MoveEntry; black?: MoveEntry }> = [];
  for (let i = 0; i < moves.length; i += 2) {
    rows.push({
      moveNumber: Math.floor(i / 2) + 1,
      white: moves[i],
      black: moves[i + 1],
    });
  }

  return (
    <div className="moves-panel">
      <div className="panel-header">
        <span>棋譜（{moves.length} 半手）</span>
      </div>
      <div className="moves-list" role="log" aria-label="Move history">
        {rows.length === 0 ? (
          <div className="moves-empty">対局を開始すると棋譜が表示されます</div>
        ) : (
          rows.map((row) => (
            <div key={row.moveNumber} className="move-row">
              <span className="move-num">{row.moveNumber}.</span>
              <span className="move-cell">
                {row.white?.san ?? ''}
                {row.white?.teacherReward !== undefined && (
                  <span className="move-reward" title="教師AI評価報酬">
                    {(row.white.teacherReward * 100).toFixed(0)}%
                  </span>
                )}
              </span>
              <span className="move-cell">
                {row.black?.san ?? ''}
                {row.black?.teacherReward !== undefined && (
                  <span className="move-reward" title="教師AI評価報酬">
                    {(row.black.teacherReward * 100).toFixed(0)}%
                  </span>
                )}
              </span>
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
};
