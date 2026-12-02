/**
 * Fly Chess — Phase 3 verification tests:
 * 1. Exact numerical parity with Rust `fly-shogi/src/lif.rs` (`delay_and_cut_control`)
 * 2. Determinism under identical input and seed
 * 3. FEN encoding accuracy (pieces, turn-relative normalization, castling, en passant, history)
 * 4. Standalone Fly Brain move generation & multi-ply play WITHOUT Stockfish
 * 5. Illegal move guard fallback
 * 6. Worker protocol communication & latency
 */

import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import { applyUciMove } from '../src/chess/rules';
import { CHESS_FEATURE_DIM, encodeChessPosition } from '../src/brain/chessEncoding';
import { createSyntheticConnectome } from '../src/brain/connectome';
import {
  simulateGainsWindow,
  type CsrGraph,
  type SimulationConfig,
} from '../src/brain/lif';
import { guardLegalMove, thinkWithFlyBrain } from '../src/brain/plasticity';
import { createBrainWorkerHandler } from '../src/brain/workerProtocol';

describe('Phase 3: LIF numerical parity with Rust fly-shogi/src/lif.rs', () => {
  it('matches Rust delay_and_cut_control test within 1e-12', () => {
    const graph: CsrGraph = {
      ids: new Uint32Array([1, 2]),
      offsets: new Uint32Array([0, 1, 1]),
      targets: new Uint32Array([1]),
      weights: new Int32Array([100]),
    };
    const events: number[][] = Array.from({ length: 60 }, () => []);
    events[0] = [0];

    const cfg: SimulationConfig = {
      steps: 60,
      direct: [0],
      active: [true],
      rateHz: 0.0,
      seed: 1n,
      outputs: [1],
      disconnected: false,
      events,
      trace: true,
    };

    const r = simulateGainsWindow(graph, cfg, null, 1, 0);
    // Exact spike time and delayed conductance jump matching lif.rs lines 487-506
    expect(r.spikes[0]).toEqual([1, 0]);
    expect(r.traceG[18][1]).toBe(0.0);
    expect(Math.abs(r.traceG[19][1] - 27.5)).toBeLessThan(1e-12);
    expect(r.outputZ[0]).toBeGreaterThan(0.0);

    // Exact eligibility & preceding dopamine overlap parity
    for (let neuron = 0; neuron < 2; neuron++) {
      let expectedLate = 0;
      let expectedEarly = 0;
      for (const [t, i] of r.spikes) {
        if (i === neuron) {
          expectedLate += Math.exp(-((cfg.steps - 1 - t) * 0.1) / 40.0);
          expectedEarly += Math.exp(-(20.0 + t * 0.1) / 40.0);
        }
      }
      expect(Math.abs(r.eligibility[neuron] - expectedLate)).toBeLessThan(1e-12);
      expect(Math.abs(r.precedingDopamineOverlap[neuron] - expectedEarly)).toBeLessThan(1e-12);
    }

    // 4-bin temporal counts and temporal eligibility parity
    const binned = simulateGainsWindow(graph, cfg, null, 4, 0);
    expect(Array.from(binned.counts)).toEqual(Array.from(r.counts));
    expect(binned.spikes).toEqual(r.spikes);
    const expectedBins = new Array(8).fill(0);
    for (const [t, i] of r.spikes) {
      expectedBins[Math.floor(t / 15) * 2 + i]++;
    }
    expect(Array.from(binned.temporalCounts)).toEqual(expectedBins);

    // Observation window start = 20 parity
    const shifted = simulateGainsWindow(graph, cfg, null, 4, 20);
    const expectedShifted = new Array(8).fill(0);
    for (const [t, i] of r.spikes) {
      if (t >= 20) {
        expectedShifted[Math.floor((t - 20) / 10) * 2 + i]++;
      }
    }
    expect(Array.from(shifted.temporalCounts)).toEqual(expectedShifted);

    // Disconnected control
    const cut = simulateGainsWindow(graph, { ...cfg, disconnected: true }, null, 1, 0);
    expect(cut.outputZ[0]).toBe(0.0);
  });
});

describe('Phase 3: Chess FEN encoding accuracy', () => {
  it('encodes initial position pieces, castling, en passant, and history accurately', () => {
    const startFen = new Chess().fen();
    const bits = encodeChessPosition(startFen, 0);
    expect(bits.length).toBe(CHESS_FEATURE_DIM);

    // 32 pieces + 4 castling rights + 1 side-to-move = 37 active bits
    let active = 0;
    for (let i = 0; i < bits.length; i++) active += bits[i];
    expect(active).toBe(37);
    expect(bits[768]).toBe(1); // own K
    expect(bits[769]).toBe(1); // own Q
    expect(bits[770]).toBe(1); // opp K
    expect(bits[771]).toBe(1); // opp Q
    expect(bits[780]).toBe(1); // White to move
    expect(bits[781]).toBe(0);

    // En passant file d (index 3 -> 772 + 3 = 775) + repetition >= 1
    const epFen = 'rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 12 3';
    const epBits = encodeChessPosition(epFen, 1);
    expect(epBits[775]).toBe(1);
    expect(epBits[782]).toBe(1); // halfmove >= 10
    expect(epBits[786]).toBe(1); // repetition >= 1
  });

  it('normalizes mirrored white/black positions consistently on piece planes', () => {
    const wFen = '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1';
    const bFen = '4k3/4p3/8/8/8/8/8/4K3 b - - 0 1';
    const wBits = encodeChessPosition(wFen);
    const bBits = encodeChessPosition(bFen);
    // Piece planes [0..767] must match identically under turn-relative flip
    expect(Array.from(wBits.slice(0, 768))).toEqual(Array.from(bBits.slice(0, 768)));
    // Side-to-move bits differ
    expect(wBits[780]).toBe(1);
    expect(bBits[781]).toBe(1);
  });
});

describe('Phase 3: Standalone Fly Brain play (NO Stockfish), determinism & illegal-move guard', () => {
  const bundle = createSyntheticConnectome();

  it('is strictly deterministic for identical FEN and seed', () => {
    const fen = new Chess().fen();
    const d1 = thinkWithFlyBrain(bundle.circuit, bundle.graph, bundle.atlas, fen, 101n);
    const d2 = thinkWithFlyBrain(bundle.circuit, bundle.graph, bundle.atlas, fen, 101n);

    expect(d1.uci).toBe(d2.uci);
    expect(d1.san).toBe(d2.san);
    expect(d1.telemetry.spikingNeurons).toBe(d2.telemetry.spikingNeurons);
    expect(d1.telemetry.outputSpikes).toBe(d2.telemetry.outputSpikes);
    expect(d1.telemetry.populationActivity).toEqual(d2.telemetry.populationActivity);
  });

  it('plays 10 consecutive legal plies purely from Fly Brain neural activity without Stockfish', () => {
    const chess = new Chess();
    for (let ply = 0; ply < 10; ply++) {
      if (chess.isGameOver()) break;
      const decision = thinkWithFlyBrain(
        bundle.circuit,
        bundle.graph,
        bundle.atlas,
        chess.fen(),
        BigInt(101 + ply * 17),
      );
      expect(decision.telemetry.spikingNeurons).toBeGreaterThan(0);
      expect(decision.telemetry.outputSpikes).toBeGreaterThan(0);
      expect(decision.telemetry.brainActivity.length).toBe(4);
      expect(decision.telemetry.brainActivity[0].length).toBe(bundle.atlas.nodes.length);
      expect(decision.telemetry.illegalMoveFallback).toBe(false);

      const applied = applyUciMove(chess, decision.uci);
      expect(applied).not.toBeNull();
    }
    expect(chess.history().length).toBe(10);
  });

  it('guards against illegal moves by falling back safely to the top legal move', () => {
    const ranked = [
      { uci: 'e2e4', san: 'e4', score: 0.42 },
      { uci: 'd2d4', san: 'd4', score: 0.31 },
    ];
    const ok = guardLegalMove('d2d4', ranked);
    expect(ok).toEqual({ uci: 'd2d4', san: 'd4', fallbackUsed: false });

    const illegal = guardLegalMove('e1e8', ranked);
    expect(illegal).toEqual({ uci: 'e2e4', san: 'e4', fallbackUsed: true });
  });
});

describe('Phase 3: Web Worker protocol communication & responsiveness', () => {
  it('handles init, think, and weights summary requests cleanly and quickly', () => {
    const handler = createBrainWorkerHandler();

    const initRes = handler({ id: 1, type: 'init' });
    expect(initRes.type).toBe('init_ok');
    if (initRes.type === 'init_ok') {
      expect(initRes.atlas.totalNeurons).toBe(4500);
      expect(initRes.atlas.sourceKind).toBe('synthetic-browser-connectome');
      expect(initRes.summary.changedEdges).toBe(0);
    }

    const t0 = performance.now();
    const thinkRes = handler({ id: 2, type: 'think', fen: new Chess().fen(), seed: 101 });
    const elapsed = performance.now() - t0;
    expect(thinkRes.type).toBe('think_ok');
    if (thinkRes.type === 'think_ok') {
      expect(thinkRes.uci).toMatch(/^[a-h][1-8][a-h][1-8][qrbn]?$/);
      expect(thinkRes.telemetry.spikingNeurons).toBeGreaterThan(0);
      expect(thinkRes.telemetry.brainActivity.length).toBe(4);
      expect(elapsed).toBeLessThan(2000);
    }

    const wRes = handler({ id: 3, type: 'get_weights_summary' });
    expect(wRes.type).toBe('weights_summary_ok');
  });
});
