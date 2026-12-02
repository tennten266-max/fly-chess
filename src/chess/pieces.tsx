/**
 * Fly Chess — Original clean vector chess piece components.
 * Copyright (C) 2026 tennten266-max
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import React from 'react';

interface PieceProps {
  type: 'p' | 'n' | 'b' | 'r' | 'q' | 'k';
  color: 'w' | 'b';
  className?: string;
}

export const ChessPieceSvg: React.FC<PieceProps> = ({ type, color, className }) => {
  const isWhite = color === 'w';
  const fill = isWhite ? '#f8f6f0' : '#23272c';
  const stroke = isWhite ? '#1f2328' : '#e6ebf0';
  const accent = isWhite ? '#d9d3c7' : '#3a4149';

  return (
    <svg
      viewBox="0 0 45 45"
      className={className}
      aria-hidden="true"
      style={{ width: '100%', height: '100%', display: 'block', userSelect: 'none', pointerEvents: 'none' }}
    >
      {type === 'p' && (
        <g fill={fill} stroke={stroke} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="22.5" cy="13.5" r="4.8" />
          <path d="M17.5 21.5c1.5-2.2 3.2-3 5-3s3.5.8 5 3c-1.2 2.4-1.4 5.2 2.8 8.8H14.7c4.2-3.6 4-6.4 2.8-8.8z" />
          <rect x="12" y="31" width="21" height="4.5" rx="2" fill={accent} />
          <path d="M10.5 38.5h24v-3h-24z" />
        </g>
      )}
      {type === 'r' && (
        <g fill={fill} stroke={stroke} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M11 10h5v4h4v-4h5v4h4v-4h5v8H11z" />
          <path d="M13 18h19l-2 13H15z" />
          <rect x="11.5" y="31" width="22" height="4" rx="1.5" fill={accent} />
          <path d="M9.5 38.5h26v-3.5h-26z" />
        </g>
      )}
      {type === 'n' && (
        <g fill={fill} stroke={stroke} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M14 35c1-6 4.5-9.5 7.5-12.5-3.2.5-6.2 1.8-8.5 1.2-1.8-.5-2-2.6-.5-4.3 2.4-2.7 5.8-6 8.2-9.4l1.8-3 2.5 3c4.8 1.4 8.5 5.8 8.5 13 0 4.8-1.5 8.5-3 12z" />
          <circle cx="19.5" cy="15.5" r="1.2" fill={stroke} stroke="none" />
          <path d="M11 38.5h23v-3.5H11z" fill={accent} />
        </g>
      )}
      {type === 'b' && (
        <g fill={fill} stroke={stroke} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="22.5" cy="8.5" r="2.4" />
          <path d="M15 29c-2-4.5-1.2-10.5 3.5-14.8 1.5-1.4 2.7-2.2 4-2.2s2.5.8 4 2.2c4.7 4.3 5.5 10.3 3.5 14.8z" />
          <path d="M19.5 18.5h6M22.5 15.5v6" strokeWidth="1.5" />
          <rect x="13" y="29.5" width="19" height="4" rx="1.5" fill={accent} />
          <path d="M10.5 38.5c3-2.5 7.5-3.5 12-3.5s9 1 12 3.5z" />
        </g>
      )}
      {type === 'q' && (
        <g fill={fill} stroke={stroke} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="9" cy="13.5" r="2" />
          <circle cx="15.5" cy="10" r="2" />
          <circle cx="22.5" cy="8.5" r="2.2" />
          <circle cx="29.5" cy="10" r="2" />
          <circle cx="36" cy="13.5" r="2" />
          <path d="M10.5 15.5l4.5 14.5h15l4.5-14.5-6.5 6-5.5-10.5-5.5 10.5z" />
          <rect x="12.5" y="30.5" width="20" height="4" rx="1.5" fill={accent} />
          <path d="M10 38.5h25v-4H10z" />
        </g>
      )}
      {type === 'k' && (
        <g fill={fill} stroke={stroke} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M22.5 6.5v7M19 9.5h7" strokeWidth="2" />
          <path d="M14 30c-3.8-4.5-4.5-11.5-.5-14.5 3-2.2 6.8-.5 9 3 2.2-3.5 6-5.2 9-3 4 3 3.3 10-.5 14.5z" />
          <rect x="12.5" y="30.5" width="20" height="4" rx="1.5" fill={accent} />
          <path d="M10 38.5h25v-4H10z" />
        </g>
      )}
    </svg>
  );
};
