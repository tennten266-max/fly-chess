/**
 * Fly Chess — Player information and chess clock bar.
 * Copyright (C) 2026 tennten266-max
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import React from 'react';
import { Brain, Cpu, User } from 'lucide-react';
import type { PieceColor } from '../types/game';

interface PlayerBarProps {
  name: string;
  subtitle: string;
  role: 'fly' | 'human' | 'stockfish-19';
  color: PieceColor;
  timeSeconds: number;
  isTurn: boolean;
  thinking?: boolean;
}

function formatClock(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const PlayerBar: React.FC<PlayerBarProps> = ({
  name,
  subtitle,
  role,
  color,
  timeSeconds,
  isTurn,
  thinking,
}) => {
  const lowTime = timeSeconds > 0 && timeSeconds <= 30;
  return (
    <div className={`player-bar ${isTurn ? 'player-active' : ''}`}>
      <div className="player-identity">
        <div className={`player-avatar avatar-${role}`}>
          {role === 'fly' ? <Brain size={18} /> : role === 'stockfish-19' ? <Cpu size={18} /> : <User size={18} />}
        </div>
        <div className="player-meta">
          <div className="player-name-row">
            <span className={`color-dot dot-${color}`} />
            <span className="player-name">{name}</span>
            {thinking && <span className="thinking-badge">思考中…</span>}
          </div>
          <span className="player-sub">{subtitle}</span>
        </div>
      </div>
      <div className={`clock ${isTurn ? 'clock-running' : ''} ${lowTime ? 'clock-low' : ''}`}>
        {formatClock(timeSeconds)}
      </div>
    </div>
  );
};
