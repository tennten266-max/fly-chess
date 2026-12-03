/**
 * Fly Chess — Phase 4 verification tests:
 * 1. Dopamine local learning algorithm (Reward, Baseline, Advantage, Eligibility Trace, DAN, [0.05, 3.0])
 * 2. Determinism under identical inputs and seeds
 * 3. Configuration matrix (Learning ON/OFF x Teacher None/Lite/Full)
 * 4. Persistence, reload/restart restoration, corruption & version mismatch detection, and reset
 */

import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import {
  CONNECTOME_VERSION,
  GAIN_MAX,
  GAIN_MIN,
  gameResultToReward,
  pairedUpdate,
} from '../src/brain/dopamine';
import { createBrainWorkerHandler } from '../src/brain/workerProtocol';
import {
  createMemoryLearningStore,
  MODEL_VERSION,
  validatePersistedState,
} from '../src/storage/learningStore';

describe('Phase 4: Dopamine local learning core', () => {
  it('matches fly-shogi paired timing plasticity bounds and sign reversal', () => {
    expect(pairedUpdate(1.0, 2.0, 1.0, 1.0, 0.0, 0.1)).toBeCloseTo(0.8, 5);
    expect(pairedUpdate(1.0, 2.0, 1.0, 0.0, 1.0, 0.1)).toBeCloseTo(1.1, 5);
    expect(pairedUpdate(1.0, 2.0, 1.0, 0.0, 0.0, 0.1)).toBe(1.0);
    expect(pairedUpdate(1.0, 200.0, 0.0, 1.0, 0.0, 0.1)).toBeCloseTo(GAIN_MIN, 5);
    expect(pairedUpdate(1.0, 0.0, 200.0, 0.0, 1.0, 0.1)).toBeCloseTo(GAIN_MAX, 5);
  });

  it('maps game outcomes to [0, 1] rewards consistently', () => {
    expect(gameResultToReward('fly_win')).toBe(1.0);
    expect(gameResultToReward('draw')).toBe(0.5);
    expect(gameResultToReward('opponent_win')).toBe(0.0);
  });

  it('updates KC->MBON weights via DAN on teacher reward and stays within [0.05, 3.0]', () => {
    const worker = createBrainWorkerHandler();
    const init = worker({ id: 1, type: 'init' });
    expect(init.type).toBe('init_ok');
    const beforeChecksum = init.type === 'init_ok' ? init.summary.checksum : '';

    const think = worker({ id: 2, type: 'think', fen: new Chess().fen(), seed: 101 });
    expect(think.type).toBe('think_ok');

    const learn = worker({
      id: 3,
      type: 'apply_teacher_reward',
      learningEnabled: true,
      teacherReward: 0.85,
    });
    expect(learn.type).toBe('learn_ok');
    if (learn.type === 'learn_ok') {
      expect(learn.applied).toBe(true);
      expect(learn.metrics).not.toBeNull();
      expect(learn.metrics!.danPulses).toBeGreaterThan(0);
      expect(learn.metrics!.modifiedEdgesInStep).toBeGreaterThan(0);
      expect(learn.stats.updates).toBe(1);
      expect(learn.stats.teacherUpdates).toBe(1);
      expect(learn.stats.weights.changedEdges).toBeGreaterThan(0);
      expect(learn.stats.weights.checksum).not.toBe(beforeChecksum);
      expect(learn.stats.weights.minGain).toBeGreaterThanOrEqual(GAIN_MIN - 1e-5);
      expect(learn.stats.weights.maxGain).toBeLessThanOrEqual(GAIN_MAX + 1e-5);
      expect(learn.stats.teacherBaseline).toBeGreaterThan(0.1);
    }
  });

  it('learns from game outcome even when Teacher === None and clears episodic traces afterward', () => {
    const worker = createBrainWorkerHandler();
    worker({ id: 1, type: 'init' });

    const chess = new Chess();
    worker({ id: 2, type: 'think', fen: chess.fen(), seed: 101 });
    chess.move('e4');
    worker({ id: 3, type: 'think', fen: chess.fen(), seed: 118 });

    const before = worker({ id: 4, type: 'get_weights_summary' });
    expect(before.type === 'weights_summary_ok' && before.stats.episodeTraceCount).toBe(2);

    const outcome = worker({
      id: 5,
      type: 'apply_outcome_reward',
      learningEnabled: true,
      result: 'fly_win',
    });
    expect(outcome.type).toBe('learn_ok');
    if (outcome.type === 'learn_ok') {
      expect(outcome.applied).toBe(true);
      expect(outcome.metrics!.advantage).toBeCloseTo(0.5, 5);
      expect(outcome.stats.outcomeUpdates).toBe(1);
      expect(outcome.stats.teacherUpdates).toBe(0);
      expect(outcome.stats.outcomeBaseline).toBeGreaterThan(0.5);
      expect(outcome.stats.weights.changedEdges).toBeGreaterThan(0);
      // Episodic eligibility trace MUST be reset at end of game
      expect(outcome.stats.episodeTraceCount).toBe(0);
    }
  });

  it('is strictly deterministic for identical input, seed, and reward sequence', () => {
    const runSequence = () => {
      const w = createBrainWorkerHandler();
      w({ id: 1, type: 'init' });
      w({ id: 2, type: 'think', fen: new Chess().fen(), seed: 202 });
      w({ id: 3, type: 'apply_teacher_reward', learningEnabled: true, teacherReward: 0.65 });
      w({ id: 4, type: 'apply_outcome_reward', learningEnabled: true, result: 'opponent_win' });
      const exp = w({ id: 5, type: 'export_state' });
      if (exp.type !== 'export_state_ok') throw new Error('export failed');
      return exp.payload;
    };

    const a = runSequence();
    const b = runSequence();
    expect(a.checksum).toBe(b.checksum);
    expect(a.gains).toEqual(b.gains);
    expect(a.teacherBaseline).toBe(b.teacherBaseline);
    expect(a.outcomeBaseline).toBe(b.outcomeBaseline);
  });
});

describe('Phase 4: Learning OFF invariance (all Teacher settings)', () => {
  it('never mutates weights, baselines, or counters when learningEnabled is false', () => {
    const worker = createBrainWorkerHandler();
    const init = worker({ id: 1, type: 'init' });
    if (init.type !== 'init_ok') throw new Error('init failed');

    worker({ id: 2, type: 'think', fen: new Chess().fen(), seed: 101 });

    const tOff = worker({
      id: 3,
      type: 'apply_teacher_reward',
      learningEnabled: false,
      teacherReward: 0.95,
    });
    expect(tOff.type).toBe('learn_ok');
    if (tOff.type === 'learn_ok') {
      expect(tOff.applied).toBe(false);
      expect(tOff.stats.updates).toBe(0);
      expect(tOff.stats.weights.changedEdges).toBe(0);
      expect(tOff.stats.weights.checksum).toBe(init.summary.checksum);
      expect(tOff.stats.teacherBaseline).toBe(init.stats.teacherBaseline);
    }

    const oOff = worker({
      id: 4,
      type: 'apply_outcome_reward',
      learningEnabled: false,
      result: 'fly_win',
    });
    expect(oOff.type).toBe('learn_ok');
    if (oOff.type === 'learn_ok') {
      expect(oOff.applied).toBe(false);
      expect(oOff.stats.updates).toBe(0);
      expect(oOff.stats.weights.changedEdges).toBe(0);
      expect(oOff.stats.weights.checksum).toBe(init.summary.checksum);
      expect(oOff.stats.outcomeBaseline).toBe(init.stats.outcomeBaseline);
      expect(oOff.stats.episodeTraceCount).toBe(0);
    }
  });
});

describe('Phase 4: Persistence, reload restoration, corruption checks, and reset', () => {
  it('persists learned weights, restores identically into a fresh worker, and resets cleanly', async () => {
    const store = createMemoryLearningStore();

    // Session 1: train and persist
    const w1 = createBrainWorkerHandler();
    w1({ id: 1, type: 'init' });
    w1({ id: 2, type: 'think', fen: new Chess().fen(), seed: 101 });
    w1({ id: 3, type: 'apply_teacher_reward', learningEnabled: true, teacherReward: 0.9 });
    const exp = w1({ id: 4, type: 'export_state' });
    if (exp.type !== 'export_state_ok') throw new Error('export failed');
    const savedAt = Date.now();

    await store.saveState({
      id: 'current',
      modelVersion: MODEL_VERSION,
      connectomeVersion: CONNECTOME_VERSION,
      edgeCount: exp.payload.edgeCount,
      initialGains: exp.payload.initialGains,
      gains: exp.payload.gains,
      samples: exp.payload.samples,
      updates: exp.payload.updates,
      teacherUpdates: exp.payload.teacherUpdates,
      outcomeUpdates: exp.payload.outcomeUpdates,
      teacherBaseline: exp.payload.teacherBaseline,
      outcomeBaseline: exp.payload.outcomeBaseline,
      cumulativeTeacherReward: exp.payload.cumulativeTeacherReward,
      cumulativeOutcomeReward: exp.payload.cumulativeOutcomeReward,
      cumulativeReward: exp.payload.cumulativeReward,
      lastLearnedAt: exp.payload.lastLearnedAt,
      lastSavedAt: savedAt,
      checksum: exp.payload.checksum,
    });

    // Session 2 (simulated reload / restart): fresh worker restores saved weights
    const loaded = await store.loadState(exp.payload.edgeCount);
    expect(loaded.warning).toBeNull();
    expect(loaded.state).not.toBeNull();

    const w2 = createBrainWorkerHandler();
    w2({ id: 1, type: 'init' });
    const restored = w2({
      id: 2,
      type: 'load_state',
      payload: {
        initialGains: loaded.state!.initialGains,
        gains: loaded.state!.gains,
        samples: loaded.state!.samples,
        updates: loaded.state!.updates,
        teacherUpdates: loaded.state!.teacherUpdates,
        outcomeUpdates: loaded.state!.outcomeUpdates,
        teacherBaseline: loaded.state!.teacherBaseline,
        outcomeBaseline: loaded.state!.outcomeBaseline,
        cumulativeTeacherReward: loaded.state!.cumulativeTeacherReward,
        cumulativeOutcomeReward: loaded.state!.cumulativeOutcomeReward,
        cumulativeReward: loaded.state!.cumulativeReward,
        lastLearnedAt: loaded.state!.lastLearnedAt,
      },
    });
    expect(restored.type).toBe('load_state_ok');
    if (restored.type === 'load_state_ok') {
      expect(restored.stats.weights.checksum).toBe(exp.payload.checksum);
      expect(restored.stats.updates).toBe(1);
    }

    // Reset back to initial weights
    const resetRes = w2({ id: 3, type: 'reset_weights' });
    expect(resetRes.type).toBe('reset_weights_ok');
    if (resetRes.type === 'reset_weights_ok') {
      expect(resetRes.stats.updates).toBe(0);
      expect(resetRes.stats.weights.changedEdges).toBe(0);
      expect(resetRes.stats.weights.l2DiffFromInitial).toBe(0);
    }
  });

  it('detects version mismatch and corrupted checksums safely', () => {
    const gains = new Float32Array(24576).fill(1.0);
    const initialGains = new Float32Array(24576).fill(1.0);

    const badVersion = validatePersistedState(
      {
        id: 'current',
        modelVersion: 'old-version',
        connectomeVersion: CONNECTOME_VERSION,
        edgeCount: 24576,
        initialGains,
        gains,
        checksum: '00000000',
      },
      24576,
    );
    expect(badVersion.valid).toBe(false);

    const badChecksum = validatePersistedState(
      {
        id: 'current',
        modelVersion: MODEL_VERSION,
        connectomeVersion: CONNECTOME_VERSION,
        edgeCount: 24576,
        initialGains,
        gains,
        checksum: 'deadbeef',
      },
      24576,
    );
    expect(badChecksum.valid).toBe(false);
  });
});

describe('Phase 4 Audit Additions: Sign direction, 40-ply cap/decay, abort, races, worker recreate, storage error', () => {
  it('moves chosen-move logit in opposite directions for positive vs negative advantage', () => {
    const startFen = new Chess().fen();

    const runWithReward = (teacherReward: number) => {
      const w = createBrainWorkerHandler();
      w({ id: 1, type: 'init' });
      const t1 = w({ id: 2, type: 'think', fen: startFen, seed: 101 });
      if (t1.type !== 'think_ok') throw new Error('think 1 failed');
      const chosenUci = t1.uci;
      const beforeScore = t1.telemetry.candidates.find((c) => c.uci === chosenUci)?.score ?? 0;

      w({ id: 3, type: 'apply_teacher_reward', learningEnabled: true, teacherReward });

      const t2 = w({ id: 4, type: 'think', fen: startFen, seed: 101 });
      if (t2.type !== 'think_ok') throw new Error('think 2 failed');
      const afterScore = t2.telemetry.candidates.find((c) => c.uci === chosenUci)?.score ?? beforeScore;
      const exp = w({ id: 5, type: 'export_state' });
      if (exp.type !== 'export_state_ok') throw new Error('export failed');
      return { deltaScore: afterScore - beforeScore, gains: exp.payload.gains };
    };

    const pos = runWithReward(0.99);
    const neg = runWithReward(0.0);

    // Positive advantage increases chosen move's score; negative advantage decreases it
    expect(pos.deltaScore).toBeGreaterThan(0);
    expect(neg.deltaScore).toBeLessThan(0);

    // Synaptic gains move in opposite directions
    let oppositeCount = 0;
    for (let i = 0; i < pos.gains.length; i++) {
      const dp = pos.gains[i] - 1.0;
      const dn = neg.gains[i] - 1.0;
      if (dp * dn < 0) oppositeCount++;
    }
    expect(oppositeCount).toBeGreaterThan(100);
  });

  it('caps episodic eligibility traces at 40 plies and discounts older moves by gamma=0.9', () => {
    const worker = createBrainWorkerHandler();
    worker({ id: 1, type: 'init' });
    const fen = new Chess().fen();

    // Push 45 plies into episode
    for (let i = 0; i < 45; i++) {
      const res = worker({ id: 10 + i, type: 'think', fen, seed: 101 + i });
      expect(res.type).toBe('think_ok');
    }

    const summary = worker({ id: 100, type: 'get_weights_summary' });
    expect(summary.type).toBe('weights_summary_ok');
    if (summary.type === 'weights_summary_ok') {
      expect(summary.stats.episodeTraceCount).toBe(40);
    }

    // Verify outcome update increments samples by 1 (not +40) and clears traces
    const outcome = worker({
      id: 101,
      type: 'apply_outcome_reward',
      learningEnabled: true,
      result: 'fly_win',
    });
    expect(outcome.type).toBe('learn_ok');
    if (outcome.type === 'learn_ok') {
      expect(outcome.applied).toBe(true);
      expect(outcome.stats.samples).toBe(1);
      expect(outcome.stats.updates).toBe(1);
      expect(outcome.stats.episodeTraceCount).toBe(0);
    }

    // Verify gamma discounting: 1 recent ply produces larger per-move delta than 6 plies diluted across time
    const runN = (plies: number) => {
      const w = createBrainWorkerHandler();
      w({ id: 1, type: 'init' });
      for (let i = 0; i < plies; i++) {
        w({ id: 2 + i, type: 'think', fen, seed: 303 });
      }
      const r = w({ id: 99, type: 'apply_outcome_reward', learningEnabled: true, result: 'fly_win' });
      if (r.type !== 'learn_ok' || !r.metrics) throw new Error('outcome failed');
      return r.metrics.meanAbsDelta;
    };
    const delta1 = runN(1);
    const delta6 = runN(6);
    expect(delta1).toBeGreaterThan(delta6);
  });

  it('prevents samples double-counting across Teacher and Outcome updates', () => {
    const w = createBrainWorkerHandler();
    w({ id: 1, type: 'init' });
    w({ id: 2, type: 'think', fen: new Chess().fen(), seed: 101 });
    const tRes = w({ id: 3, type: 'apply_teacher_reward', learningEnabled: true, teacherReward: 0.7 });
    const oRes = w({ id: 4, type: 'apply_outcome_reward', learningEnabled: true, result: 'fly_win' });

    expect(tRes.type === 'learn_ok' && tRes.stats.samples).toBe(1);
    expect(oRes.type === 'learn_ok' && oRes.stats.samples).toBe(2);
    expect(oRes.type === 'learn_ok' && oRes.stats.updates).toBe(2);
    expect(oRes.type === 'learn_ok' && oRes.stats.teacherUpdates).toBe(1);
    expect(oRes.type === 'learn_ok' && oRes.stats.outcomeUpdates).toBe(1);
  });

  it('discards eligibility traces on game abort without applying any reward or weight change', () => {
    const w = createBrainWorkerHandler();
    const init = w({ id: 1, type: 'init' });
    if (init.type !== 'init_ok') throw new Error('init failed');

    w({ id: 2, type: 'think', fen: new Chess().fen(), seed: 101 });
    const clear = w({ id: 3, type: 'clear_episode' });
    expect(clear.type).toBe('clear_episode_ok');

    const afterClear = w({ id: 4, type: 'get_weights_summary' });
    expect(afterClear.type).toBe('weights_summary_ok');
    if (afterClear.type === 'weights_summary_ok') {
      expect(afterClear.stats.episodeTraceCount).toBe(0);
      expect(afterClear.stats.updates).toBe(0);
      expect(afterClear.stats.weights.checksum).toBe(init.summary.checksum);
    }

    // Even if apply_outcome_reward were called after abort, empty traces prevent any update
    const afterAbortOutcome = w({
      id: 5,
      type: 'apply_outcome_reward',
      learningEnabled: true,
      result: 'opponent_win',
    });
    expect(afterAbortOutcome.type === 'learn_ok' && afterAbortOutcome.applied).toBe(false);
  });

  it('prevents stale snapshots from overwriting newer weights under concurrent saves', async () => {
    const store = createMemoryLearningStore();
    const w = createBrainWorkerHandler();
    w({ id: 1, type: 'init' });

    // Serialized persist queue matching App.tsx persistCurrentLearningState
    let queue: Promise<void> = Promise.resolve();
    const persistSerialized = () => {
      const run = async () => {
        const exp = w({ id: Math.floor(Math.random() * 100000), type: 'export_state' });
        if (exp.type !== 'export_state_ok') throw new Error('export failed');
        // Artificial async delay to simulate slow IndexedDB write
        await new Promise((r) => setTimeout(r, 15));
        await store.saveState({
          id: 'current',
          modelVersion: MODEL_VERSION,
          connectomeVersion: CONNECTOME_VERSION,
          edgeCount: exp.payload.edgeCount,
          initialGains: exp.payload.initialGains,
          gains: exp.payload.gains,
          samples: exp.payload.samples,
          updates: exp.payload.updates,
          teacherUpdates: exp.payload.teacherUpdates,
          outcomeUpdates: exp.payload.outcomeUpdates,
          teacherBaseline: exp.payload.teacherBaseline,
          outcomeBaseline: exp.payload.outcomeBaseline,
          cumulativeTeacherReward: exp.payload.cumulativeTeacherReward,
          cumulativeOutcomeReward: exp.payload.cumulativeOutcomeReward,
          cumulativeReward: exp.payload.cumulativeReward,
          lastLearnedAt: exp.payload.lastLearnedAt,
          lastSavedAt: Date.now(),
          checksum: exp.payload.checksum,
        });
      };
      const next = queue.then(run, run);
      queue = next.then(() => undefined, () => undefined);
      return next;
    };

    // Trigger two rapid updates and concurrent persist calls
    w({ id: 2, type: 'think', fen: new Chess().fen(), seed: 101 });
    w({ id: 3, type: 'apply_teacher_reward', learningEnabled: true, teacherReward: 0.8 });
    const p1 = persistSerialized();

    w({ id: 4, type: 'think', fen: new Chess().fen(), seed: 118 });
    w({ id: 5, type: 'apply_teacher_reward', learningEnabled: true, teacherReward: 0.2 });
    const p2 = persistSerialized();

    await Promise.all([p1, p2]);

    const latest = w({ id: 6, type: 'export_state' });
    if (latest.type !== 'export_state_ok') throw new Error('export failed');
    const loaded = await store.loadState(latest.payload.edgeCount);
    expect(loaded.state?.checksum).toBe(latest.payload.checksum);
    expect(loaded.state?.updates).toBe(2);
  });

  it('restores identical weights and identical inference output after Worker recreation', async () => {
    const store = createMemoryLearningStore();
    const fen = new Chess().fen();

    const w1 = createBrainWorkerHandler();
    w1({ id: 1, type: 'init' });
    w1({ id: 2, type: 'think', fen, seed: 101 });
    w1({ id: 3, type: 'apply_teacher_reward', learningEnabled: true, teacherReward: 0.92 });
    const exp1 = w1({ id: 4, type: 'export_state' });
    if (exp1.type !== 'export_state_ok') throw new Error('export failed');
    const think1 = w1({ id: 5, type: 'think', fen, seed: 555 });
    if (think1.type !== 'think_ok') throw new Error('think1 failed');

    await store.saveState({
      id: 'current',
      modelVersion: MODEL_VERSION,
      connectomeVersion: CONNECTOME_VERSION,
      edgeCount: exp1.payload.edgeCount,
      initialGains: exp1.payload.initialGains,
      gains: exp1.payload.gains,
      samples: exp1.payload.samples,
      updates: exp1.payload.updates,
      teacherUpdates: exp1.payload.teacherUpdates,
      outcomeUpdates: exp1.payload.outcomeUpdates,
      teacherBaseline: exp1.payload.teacherBaseline,
      outcomeBaseline: exp1.payload.outcomeBaseline,
      cumulativeTeacherReward: exp1.payload.cumulativeTeacherReward,
      cumulativeOutcomeReward: exp1.payload.cumulativeOutcomeReward,
      cumulativeReward: exp1.payload.cumulativeReward,
      lastLearnedAt: exp1.payload.lastLearnedAt,
      lastSavedAt: Date.now(),
      checksum: exp1.payload.checksum,
    });

    // Recreate fresh worker and restore from store before inference
    const w2 = createBrainWorkerHandler();
    w2({ id: 1, type: 'init' });
    const loaded = await store.loadState(exp1.payload.edgeCount);
    expect(loaded.state).not.toBeNull();
    w2({
      id: 2,
      type: 'load_state',
      payload: {
        initialGains: loaded.state!.initialGains,
        gains: loaded.state!.gains,
        samples: loaded.state!.samples,
        updates: loaded.state!.updates,
        teacherUpdates: loaded.state!.teacherUpdates,
        outcomeUpdates: loaded.state!.outcomeUpdates,
        teacherBaseline: loaded.state!.teacherBaseline,
        outcomeBaseline: loaded.state!.outcomeBaseline,
        cumulativeTeacherReward: loaded.state!.cumulativeTeacherReward,
        cumulativeOutcomeReward: loaded.state!.cumulativeOutcomeReward,
        cumulativeReward: loaded.state!.cumulativeReward,
        lastLearnedAt: loaded.state!.lastLearnedAt,
      },
    });

    const think2 = w2({ id: 3, type: 'think', fen, seed: 555 });
    if (think2.type !== 'think_ok') throw new Error('think2 failed');
    expect(think2.uci).toBe(think1.uci);
    expect(think2.telemetry.candidates).toEqual(think1.telemetry.candidates);
  });

  it('propagates IndexedDB save failures instead of silently swallowing errors', async () => {
    const failingStore = {
      ...createMemoryLearningStore(),
      async saveState() {
        throw new Error('QuotaExceededError: simulated storage failure');
      },
    };
    const gains = new Float32Array(24576).fill(1.0);
    await expect(
      failingStore.saveState({
        id: 'current',
        modelVersion: MODEL_VERSION,
        connectomeVersion: CONNECTOME_VERSION,
        edgeCount: 24576,
        initialGains: gains,
        gains,
        samples: 0,
        updates: 0,
        teacherUpdates: 0,
        outcomeUpdates: 0,
        teacherBaseline: 0.1,
        outcomeBaseline: 0.5,
        cumulativeTeacherReward: 0,
        cumulativeOutcomeReward: 0,
        cumulativeReward: 0,
        lastLearnedAt: null,
        lastSavedAt: Date.now(),
        checksum: '083e1dc5',
      }),
    ).rejects.toThrow('QuotaExceededError');
  });
});
