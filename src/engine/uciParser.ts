/**
 * Fly Chess — Pure UCI protocol parsing and teacher policy probability conversion.
 * Copyright (C) 2026 tennten266-max
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

export interface UciCandidate {
  multipv: number;
  depth: number;
  /** Centipawn score from side-to-move perspective */
  scoreCp: number;
  /** Raw mate-in-N if mate score, otherwise null */
  mate: number | null;
  uciMove: string;
  pv: string[];
}

export interface TeacherEvaluation {
  engine: 'stockfish-19-lite' | 'stockfish-19';
  bestMove: string;
  candidates: UciCandidate[];
  /** Probability distribution over all legal moves (sums to 1.0) */
  policy: Record<string, number>;
  depth: number;
  elapsedMs: number;
}

/**
 * Convert a mate-in-N score to a large bounded centipawn equivalent
 * so softmax remains numerically stable.
 */
export function mateToCp(mate: number): number {
  const sign = mate >= 0 ? 1 : -1;
  const dist = Math.min(Math.abs(mate), 100);
  return sign * (10000 - dist * 50);
}

/**
 * Parse a UCI `info` line containing multipv, score, and pv.
 */
export function parseUciInfoLine(line: string): UciCandidate | null {
  if (!line.startsWith('info ')) return null;
  const tokens = line.trim().split(/\s+/);
  let multipv = 1;
  let depth = 0;
  let scoreCp: number | null = null;
  let mate: number | null = null;
  let pvIndex = -1;

  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === 'depth' && i + 1 < tokens.length) {
      depth = Number.parseInt(tokens[++i], 10) || 0;
    } else if (tok === 'multipv' && i + 1 < tokens.length) {
      multipv = Number.parseInt(tokens[++i], 10) || 1;
    } else if (tok === 'score' && i + 2 < tokens.length) {
      const kind = tokens[++i];
      const val = Number.parseInt(tokens[++i], 10);
      if (Number.isFinite(val)) {
        if (kind === 'cp') {
          scoreCp = val;
        } else if (kind === 'mate') {
          mate = val;
          scoreCp = mateToCp(val);
        }
      }
    } else if (tok === 'pv') {
      pvIndex = i + 1;
      break;
    }
  }

  if (scoreCp === null || pvIndex === -1 || pvIndex >= tokens.length) {
    return null;
  }
  const pv = tokens.slice(pvIndex);
  const uciMove = pv[0];
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uciMove)) {
    return null;
  }
  return { multipv, depth, scoreCp, mate, uciMove, pv };
}

/**
 * Parse a UCI `bestmove <uci> [ponder <uci>]` line.
 */
export function parseBestMoveLine(line: string): string | null {
  if (!line.startsWith('bestmove ')) return null;
  const move = line.trim().split(/\s+/)[1];
  if (!move || move === '(none)') return null;
  return move;
}

/**
 * Convert Stockfish MultiPV centipawn evaluations into a normalized probability
 * distribution over all legal moves via temperature-scaled softmax.
 * Moves outside MultiPV receive a small floor logit below the weakest evaluated candidate.
 */
export function candidatesToPolicy(
  candidates: UciCandidate[],
  legalUciMoves: string[],
  temperatureCp = 120,
): Record<string, number> {
  if (legalUciMoves.length === 0) return {};
  const legalSet = new Set(legalUciMoves);
  const scoreMap = new Map<string, number>();

  for (const c of candidates) {
    if (legalSet.has(c.uciMove) && !scoreMap.has(c.uciMove)) {
      scoreMap.set(c.uciMove, c.scoreCp);
    }
  }

  if (scoreMap.size === 0) {
    const uniform = 1 / legalUciMoves.length;
    const out: Record<string, number> = {};
    for (const m of legalUciMoves) out[m] = uniform;
    return out;
  }

  let minEvaluated = Infinity;
  let maxScore = -Infinity;
  for (const cp of scoreMap.values()) {
    if (cp < minEvaluated) minEvaluated = cp;
    if (cp > maxScore) maxScore = cp;
  }
  // Unlisted legal moves are weaker than the lowest MultiPV candidate
  const unlistedCp = minEvaluated - Math.max(150, temperatureCp * 1.5);

  const weights: number[] = [];
  let sum = 0;
  for (const m of legalUciMoves) {
    const cp = scoreMap.get(m) ?? unlistedCp;
    const w = Math.exp((cp - maxScore) / temperatureCp);
    weights.push(w);
    sum += w;
  }

  const policy: Record<string, number> = {};
  for (let i = 0; i < legalUciMoves.length; i++) {
    policy[legalUciMoves[i]] = sum > 0 ? weights[i] / sum : 1 / legalUciMoves.length;
  }
  return policy;
}
