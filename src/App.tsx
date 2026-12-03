/**
 * Fly Chess — Main application shell (Phase 4: Dopamine local learning,
 * IndexedDB weight persistence, per-game recording, and MaleCNS v1.0 3D atlas).
 *
 * Copyright (C) 2026 tennten266-max
 * Derived from Fly Meijin (fly-shogi), Copyright (C) 2026 nyoki-mtl.
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Chess, Square } from 'chess.js';
import { Brain, Info } from 'lucide-react';
import { BrainClient } from './brain/brainClient';
import type { BrainAtlas } from './brain/connectome';
import { CONNECTOME_VERSION } from './brain/dopamine';
import type { FlyTelemetry } from './brain/plasticity';
import type { ExportedLearningPayload, LearningStatsSnapshot } from './brain/workerProtocol';
import { BrainCanvas, type RewardPulseEvent } from './components/BrainCanvas';
import { ChessBoard } from './components/ChessBoard';
import { GameSetupPanel } from './components/GameSetupPanel';
import { MoveHistoryPanel } from './components/MoveHistoryPanel';
import { PlayerBar } from './components/PlayerBar';
import { applyUciMove, getTermination, moveToUci, PromotionPiece } from './chess/rules';
import { EnginePool } from './engine/enginePool';
import {
  IndexedDbLearningStore,
  MODEL_VERSION,
  type LearningHistoryEntry,
  type PersistedLearningState,
} from './storage/learningStore';
import {
  DEFAULT_GAME_CONFIG,
  type GameConfig,
  type GameRecord,
  type GameResult,
  type MoveEntry,
  type PieceColor,
  type TerminationReason,
  type WeightSnapshotSummary,
} from './types/game';

function toPersistedState(payload: ExportedLearningPayload, savedAt: number): PersistedLearningState {
  return {
    id: 'current',
    modelVersion: MODEL_VERSION,
    connectomeVersion: CONNECTOME_VERSION,
    edgeCount: payload.edgeCount,
    initialGains: payload.initialGains,
    gains: payload.gains,
    samples: payload.samples,
    updates: payload.updates,
    teacherUpdates: payload.teacherUpdates,
    outcomeUpdates: payload.outcomeUpdates,
    teacherBaseline: payload.teacherBaseline,
    outcomeBaseline: payload.outcomeBaseline,
    cumulativeTeacherReward: payload.cumulativeTeacherReward,
    cumulativeOutcomeReward: payload.cumulativeOutcomeReward,
    cumulativeReward: payload.cumulativeReward,
    lastLearnedAt: payload.lastLearnedAt,
    lastSavedAt: savedAt,
    checksum: payload.checksum,
  };
}

function formatTime(ts: number | null): string {
  if (!ts) return '未保存';
  const d = new Date(ts);
  return d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export const App: React.FC = () => {
  const chessRef = useRef<Chess>(new Chess());
  const enginePoolRef = useRef<EnginePool>(new EnginePool());
  const brainClientRef = useRef<BrainClient>(new BrainClient());
  const storeRef = useRef<IndexedDbLearningStore>(new IndexedDbLearningStore());
  const persistQueueRef = useRef<Promise<void>>(Promise.resolve());
  const gameSessionRef = useRef<number>(0);

  // Per-game tracking refs for GameRecord
  const gameMetaRef = useRef<{
    id: string;
    startedAt: number;
    weightsBefore: WeightSnapshotSummary | null;
    totalReward: number;
    rewardCount: number;
    learningUpdates: number;
    teacherAgreementCount: number;
    teacherEvaluatedMoves: number;
    uciMoves: string[];
    finalized: boolean;
  }>({
    id: '',
    startedAt: 0,
    weightsBefore: null,
    totalReward: 0,
    rewardCount: 0,
    learningUpdates: 0,
    teacherAgreementCount: 0,
    teacherEvaluatedMoves: 0,
    uciMoves: [],
    finalized: true,
  });

  const [atlas, setAtlas] = useState<BrainAtlas | null>(null);
  const [telemetry, setTelemetry] = useState<FlyTelemetry | null>(null);
  const [telemetrySeq, setTelemetrySeq] = useState<number>(0);
  const [clearSeq, setClearSeq] = useState<number>(0);
  const [rewardEvent, setRewardEvent] = useState<RewardPulseEvent | null>(null);
  const [learningStats, setLearningStats] = useState<LearningStatsSnapshot | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [draftConfig, setDraftConfig] = useState<GameConfig>(DEFAULT_GAME_CONFIG);
  const [activeConfig, setActiveConfig] = useState<GameConfig>(DEFAULT_GAME_CONFIG);
  const [fen, setFen] = useState<string>(() => chessRef.current.fen());
  const [moves, setMoves] = useState<MoveEntry[]>([]);
  const [lastMove, setLastMove] = useState<{ from: Square; to: Square } | null>(null);
  const [gameActive, setGameActive] = useState<boolean>(false);
  const [statusText, setStatusText] = useState<string>('右側のパネルで対局設定を選び、「対局開始」を押してください');
  const [thinkingActor, setThinkingActor] = useState<'fly' | 'stockfish-19' | 'teacher' | null>(null);
  const [engineLabels, setEngineLabels] = useState<{ opponent: string | null; teacher: string | null }>({
    opponent: null,
    teacher: null,
  });
  const [clocks, setClocks] = useState<{ w: number; b: number }>({
    w: DEFAULT_GAME_CONFIG.timeControlSeconds,
    b: DEFAULT_GAME_CONFIG.timeControlSeconds,
  });
  const [lastReward, setLastReward] = useState<number | null>(null);
  const [showLegal, setShowLegal] = useState<boolean>(false);

  const turn: PieceColor = chessRef.current.turn();
  const opponentColor: PieceColor = activeConfig.flyColor === 'b' ? 'w' : 'b';
  const boardOrientation: PieceColor = activeConfig.opponent === 'human' ? opponentColor : 'w';

  const persistCurrentLearningState = useCallback(
    (historyEntry?: LearningHistoryEntry): Promise<void> => {
      // Strictly serialize exportState -> saveState so stale snapshots can never overwrite newer weights
      const run = async () => {
        try {
          const exported = await brainClientRef.current.exportState();
          const savedAt = Date.now();
          await storeRef.current.saveState(toPersistedState(exported, savedAt), historyEntry);
          setLastSavedAt(savedAt);
          setStorageError(null);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setStorageError(`IndexedDB 保存エラー: ${msg}`);
        }
      };
      const next = persistQueueRef.current.then(run, run);
      persistQueueRef.current = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    [],
  );

  // Register IndexedDB restorer (used both on initial boot AND on Worker recreation),
  // then initialize Fly Brain Worker and load MaleCNS v1.0 measured atlas.
  useEffect(() => {
    const pool = enginePoolRef.current;
    const brain = brainClientRef.current;
    const store = storeRef.current;
    let cancelled = false;

    brain.setStateRestorer(async (expectedEdgeCount) => {
      try {
        const loaded = await store.loadState(expectedEdgeCount);
        if (!loaded.state) {
          return { payload: null, lastSavedAt: null, warning: loaded.warning };
        }
        return {
          payload: {
            initialGains: loaded.state.initialGains,
            gains: loaded.state.gains,
            samples: loaded.state.samples,
            updates: loaded.state.updates,
            teacherUpdates: loaded.state.teacherUpdates,
            outcomeUpdates: loaded.state.outcomeUpdates,
            teacherBaseline: loaded.state.teacherBaseline,
            outcomeBaseline: loaded.state.outcomeBaseline,
            cumulativeTeacherReward: loaded.state.cumulativeTeacherReward,
            cumulativeOutcomeReward: loaded.state.cumulativeOutcomeReward,
            cumulativeReward: loaded.state.cumulativeReward,
            lastLearnedAt: loaded.state.lastLearnedAt,
          },
          lastSavedAt: loaded.state.lastSavedAt,
          warning: loaded.warning,
        };
      } catch (err) {
        return {
          payload: null,
          lastSavedAt: null,
          warning: `IndexedDB 復元エラー: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    });

    const loadMeasuredAtlas = async (): Promise<BrainAtlas | null> => {
      try {
        const res = await fetch('/malecns-atlas-4500.json');
        if (!res.ok) return null;
        const data = (await res.json()) as BrainAtlas;
        if (
          data &&
          data.sourceKind === 'malecns-v1.0-measured-coordinates' &&
          Array.isArray(data.nodes) &&
          data.nodes.length > 0
        ) {
          return data;
        }
        return null;
      } catch {
        return null;
      }
    };

    Promise.all([brain.init(), loadMeasuredAtlas()])
      .then(([initRes, measuredAtlas]) => {
        if (cancelled) return;
        setAtlas(measuredAtlas ?? initRes.atlas);
        setLearningStats(initRes.stats);
        if (initRes.lastSavedAt) setLastSavedAt(initRes.lastSavedAt);
        if (initRes.warning) setStorageError(initRes.warning);
      })
      .catch((err) => {
        if (!cancelled) {
          setStatusText(
            `Fly Brain Worker 初期化エラー: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      });

    return () => {
      cancelled = true;
      pool.disposeAll();
      brain.terminate();
    };
  }, []);

  const finalizeGame = useCallback(
    async (
      cfg: GameConfig,
      result: GameResult,
      termination: TerminationReason,
      label: string,
    ) => {
      const meta = gameMetaRef.current;
      if (meta.finalized) return;
      meta.finalized = true;

      setGameActive(false);
      setThinkingActor(null);
      enginePoolRef.current.stopAll();
      setStatusText(label);

      try {
        // Outcome reward learning (works even when Teacher === 'none'; strict no-op when Learning OFF)
        const outcomeRes = await brainClientRef.current.applyOutcomeReward(cfg.learning, result);
        setLearningStats(outcomeRes.stats);

        if (outcomeRes.applied && outcomeRes.metrics) {
          meta.learningUpdates += 1;
          meta.totalReward += outcomeRes.metrics.reward;
          meta.rewardCount += 1;
          setLastReward(outcomeRes.metrics.reward);
          setRewardEvent((prev) => ({
            seq: (prev?.seq ?? 0) + 1,
            amount: outcomeRes.metrics!.reward,
            triggerWave: true,
          }));
          await persistCurrentLearningState({
            timestamp: Date.now(),
            source: 'outcome',
            opponent: cfg.opponent,
            teacher: cfg.teacher,
            reward: outcomeRes.metrics.reward,
            baseline: outcomeRes.metrics.baseline,
            advantage: outcomeRes.metrics.advantage,
            changedEdges: outcomeRes.stats.weights.changedEdges,
            meanGain: outcomeRes.stats.weights.meanGain,
            l2Diff: outcomeRes.stats.weights.l2DiffFromInitial,
            updates: outcomeRes.stats.updates,
          });
        }

        const weightsAfter = outcomeRes.stats.weights;
        const record: GameRecord = {
          id: meta.id || `game-${Date.now()}`,
          startedAt: meta.startedAt || Date.now(),
          endedAt: Date.now(),
          config: { ...cfg },
          result,
          termination,
          moves: chessRef.current.history(),
          uciMoves: [...meta.uciMoves],
          pgn: chessRef.current.pgn(),
          weightsBefore: meta.weightsBefore ?? weightsAfter,
          weightsAfter,
          totalReward: meta.totalReward,
          meanReward: meta.rewardCount > 0 ? meta.totalReward / meta.rewardCount : 0,
          rewardCount: meta.rewardCount,
          learningUpdates: meta.learningUpdates,
          totalLearningUpdates: outcomeRes.stats.updates,
          teacherAgreementCount: meta.teacherAgreementCount,
          teacherEvaluatedMoves: meta.teacherEvaluatedMoves,
        };
        await storeRef.current.saveGameRecord(record);
      } catch (err) {
        setStorageError(
          `対局記録の保存エラー: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
    [persistCurrentLearningState],
  );

  // Chess clock ticker
  useEffect(() => {
    if (!gameActive) return;
    const id = window.setInterval(() => {
      const currentTurn = chessRef.current.turn();
      setClocks((prev) => {
        const nextVal = Math.max(0, prev[currentTurn] - 1);
        if (nextVal === 0) {
          const winner: PieceColor = currentTurn === 'w' ? 'b' : 'w';
          const result: GameResult = winner === activeConfig.flyColor ? 'fly_win' : 'opponent_win';
          void finalizeGame(
            activeConfig,
            result,
            'timeout',
            currentTurn === 'w' ? '時間切れ — 黒の勝ち' : '時間切れ — 白の勝ち',
          );
        }
        return { ...prev, [currentTurn]: nextVal };
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [gameActive, activeConfig, finalizeGame]);

  const finishIfTerminal = useCallback(
    (cfg: GameConfig): boolean => {
      const term = getTermination(chessRef.current, cfg.flyColor);
      if (!term) return false;
      void finalizeGame(cfg, term.result, term.reason, term.label);
      return true;
    },
    [finalizeGame],
  );

  const stepAiTurns = useCallback(
    async (session: number, cfg: GameConfig) => {
      while (session === gameSessionRef.current) {
        if (finishIfTerminal(cfg)) return;

        const currentTurn = chessRef.current.turn();
        const isFlyTurn = currentTurn === cfg.flyColor;

        if (!isFlyTurn && cfg.opponent === 'human') {
          setThinkingActor(null);
          return;
        }

        const fenBefore = chessRef.current.fen();
        const legalVerbose = chessRef.current.moves({ verbose: true });
        if (legalVerbose.length === 0) {
          finishIfTerminal(cfg);
          return;
        }

        if (isFlyTurn) {
          setThinkingActor('fly');
          let flyResult;
          try {
            const plySeed = 101 + chessRef.current.history().length * 17;
            flyResult = await brainClientRef.current.think(fenBefore, plySeed, {
              sampleAction: cfg.learning,
            });
          } catch (err) {
            if (session !== gameSessionRef.current) return;
            setStatusText(`Fly Brain エラー: ${err instanceof Error ? err.message : String(err)}`);
            setGameActive(false);
            setThinkingActor(null);
            return;
          }
          if (session !== gameSessionRef.current) return;

          // Match fly-shogi/web/app.js: play 2000ms neural activity before committing move to board
          setTelemetry(flyResult.telemetry);
          setTelemetrySeq((s) => s + 1);
          await new Promise<void>((resolve) => window.setTimeout(resolve, 2000));
          if (session !== gameSessionRef.current) return;

          const uci = flyResult.uci;
          let applied = applyUciMove(chessRef.current, uci);
          if (!applied) {
            const fallback = legalVerbose[0];
            applied = applyUciMove(chessRef.current, moveToUci(fallback));
          }
          if (!applied) return;
          const appliedUci = moveToUci(applied);
          const plyIndex = chessRef.current.history().length;
          gameMetaRef.current.uciMoves.push(appliedUci);

          setFen(chessRef.current.fen());
          setLastMove({ from: applied.from, to: applied.to });
          setClocks((prev) => ({
            ...prev,
            [currentTurn]: prev[currentTurn] + cfg.incrementSeconds,
          }));
          setMoves((prev) => [
            ...prev,
            {
              ply: plyIndex,
              san: applied.san,
              uci: appliedUci,
              fen: chessRef.current.fen(),
              color: currentTurn,
              actor: 'fly',
              learned: false,
            },
          ]);

          // Strictly separated Teacher AI: ONLY invoked when cfg.teacher !== 'none'
          if (cfg.teacher !== 'none') {
            const teacherEngine = enginePoolRef.current.getTeacherEngine();
            if (teacherEngine) {
              setThinkingActor('teacher');
              try {
                const legalUcis = legalVerbose.map(moveToUci);
                const evalResult = await teacherEngine.evaluateAsTeacher(fenBefore, legalUcis, {
                  multiPv: 6,
                  depth: cfg.teacher === 'stockfish-19-lite' ? 8 : 10,
                });
                if (session !== gameSessionRef.current) return;
                const teacherReward = evalResult.policy[appliedUci] ?? 0;
                const teacherTopMatch = evalResult.bestMove === appliedUci;
                gameMetaRef.current.teacherEvaluatedMoves += 1;
                if (teacherTopMatch) gameMetaRef.current.teacherAgreementCount += 1;
                gameMetaRef.current.totalReward += teacherReward;
                gameMetaRef.current.rewardCount += 1;
                setLastReward(teacherReward);

                let learned = false;
                if (cfg.learning) {
                  const learnRes = await brainClientRef.current.applyTeacherReward(
                    true,
                    teacherReward,
                  );
                  if (session !== gameSessionRef.current) return;
                  setLearningStats(learnRes.stats);
                  if (learnRes.applied && learnRes.metrics) {
                    learned = true;
                    gameMetaRef.current.learningUpdates += 1;
                    setRewardEvent((prev) => ({
                      seq: (prev?.seq ?? 0) + 1,
                      amount: teacherReward,
                      triggerWave: true,
                    }));
                    await persistCurrentLearningState({
                      timestamp: Date.now(),
                      source: 'teacher',
                      opponent: cfg.opponent,
                      teacher: cfg.teacher,
                      reward: learnRes.metrics.reward,
                      baseline: learnRes.metrics.baseline,
                      advantage: learnRes.metrics.advantage,
                      changedEdges: learnRes.stats.weights.changedEdges,
                      meanGain: learnRes.stats.weights.meanGain,
                      l2Diff: learnRes.stats.weights.l2DiffFromInitial,
                      updates: learnRes.stats.updates,
                    });
                  }
                }

                setMoves((prev) =>
                  prev.map((m) =>
                    m.ply === plyIndex
                      ? { ...m, teacherReward, teacherTopMatch, learned }
                      : m,
                  ),
                );
              } catch (err) {
                console.error('[Teacher] evaluation error:', err);
              }
            }
          } else {
            setLastReward(null);
          }

          if (session !== gameSessionRef.current) return;
          if (finishIfTerminal(cfg)) return;
        } else if (cfg.opponent === 'stockfish-19') {
          setThinkingActor('stockfish-19');
          const oppEngine = enginePoolRef.current.getOpponentEngine();
          if (!oppEngine) {
            setStatusText('エラー: Stockfish 19 対戦エンジンが初期化されていません');
            setGameActive(false);
            return;
          }
          try {
            const bestUci = await oppEngine.getBestMove(fenBefore, { movetimeMs: 450 });
            if (session !== gameSessionRef.current) return;
            const applied = applyUciMove(chessRef.current, bestUci);
            if (!applied) {
              setStatusText(`エラー: Stockfish 19 が不正な手を返しました (${bestUci})`);
              setGameActive(false);
              return;
            }
            gameMetaRef.current.uciMoves.push(bestUci);
            setFen(chessRef.current.fen());
            setLastMove({ from: applied.from, to: applied.to });
            setClocks((prev) => ({
              ...prev,
              [currentTurn]: prev[currentTurn] + cfg.incrementSeconds,
            }));
            setMoves((prev) => [
              ...prev,
              {
                ply: prev.length + 1,
                san: applied.san,
                uci: bestUci,
                fen: chessRef.current.fen(),
                color: currentTurn,
                actor: 'stockfish-19',
              },
            ]);
          } catch (err) {
            if (session !== gameSessionRef.current) return;
            setStatusText(`Stockfish 19 エラー: ${err instanceof Error ? err.message : String(err)}`);
            setGameActive(false);
            setThinkingActor(null);
            return;
          }
        }
      }
    },
    [finishIfTerminal, persistCurrentLearningState],
  );

  const handleStartNewGame = async () => {
    const session = ++gameSessionRef.current;
    enginePoolRef.current.stopAll();
    const cfg: GameConfig = { ...draftConfig };

    chessRef.current = new Chess();
    setActiveConfig(cfg);
    setFen(chessRef.current.fen());
    setMoves([]);
    setLastMove(null);
    setLastReward(null);
    setTelemetry(null);
    setRewardEvent(null);
    setClearSeq((s) => s + 1);
    setClocks({ w: cfg.timeControlSeconds, b: cfg.timeControlSeconds });
    setGameActive(false);
    setThinkingActor(null);
    setStatusText('エンジンを初期化しています…');

    try {
      await brainClientRef.current.clearEpisode();
      const { summary: weightsBefore, stats } = await brainClientRef.current.getWeightsSummary();
      if (session !== gameSessionRef.current) return;
      setLearningStats(stats);

      gameMetaRef.current = {
        id: `game-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        startedAt: Date.now(),
        weightsBefore,
        totalReward: 0,
        rewardCount: 0,
        learningUpdates: 0,
        teacherAgreementCount: 0,
        teacherEvaluatedMoves: 0,
        uciMoves: [],
        finalized: false,
      };

      const labels = await enginePoolRef.current.configureForGame(cfg);
      if (session !== gameSessionRef.current) return;
      setEngineLabels({ opponent: labels.opponentName, teacher: labels.teacherName });
      setGameActive(true);
      setStatusText('対局中');
      void stepAiTurns(session, cfg);
    } catch (err) {
      if (session !== gameSessionRef.current) return;
      setStatusText(`エンジン初期化エラー: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleResign = () => {
    if (!gameActive) return;
    gameSessionRef.current++;

    // Explicit human resignation decides the game (fly_win -> eligible for outcome learning).
    // Aborting an AI-vs-AI match does NOT decide a winner: discard traces and do NOT apply outcome reward.
    if (activeConfig.opponent === 'human') {
      void finalizeGame(activeConfig, 'fly_win', 'resign', '投了 — Fly Brain の勝ち');
      return;
    }

    gameMetaRef.current.finalized = true;
    enginePoolRef.current.stopAll();
    setGameActive(false);
    setThinkingActor(null);
    setStatusText('対局を中断しました（勝敗未確定のため対局結果学習は行いません）');
    void brainClientRef.current.clearEpisode().catch(() => {
      // ignore trace clear error on abort
    });
  };

  const handleResetWeights = async () => {
    if (gameActive) return;
    try {
      const { stats, payload } = await brainClientRef.current.resetWeights();
      const savedAt = Date.now();
      await storeRef.current.resetAll(toPersistedState(payload, savedAt));
      setLearningStats(stats);
      setLastSavedAt(savedAt);
      setLastReward(null);
      setRewardEvent(null);
      setStorageError(null);
      setStatusText('神経結合の重みを初期状態（1.0）へリセットしました');
    } catch (err) {
      setStorageError(
        `リセット保存エラー: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const handleHumanMove = (from: Square, to: Square, promotion?: PromotionPiece) => {
    if (!gameActive || thinkingActor !== null) return;
    if (activeConfig.opponent !== 'human') return;
    if (chessRef.current.turn() === activeConfig.flyColor) return;

    const currentTurn = chessRef.current.turn();
    let applied;
    try {
      applied = chessRef.current.move({ from, to, promotion });
    } catch {
      return;
    }
    if (!applied) return;

    const uci = moveToUci(applied);
    gameMetaRef.current.uciMoves.push(uci);
    setFen(chessRef.current.fen());
    setLastMove({ from: applied.from, to: applied.to });
    setClocks((prev) => ({
      ...prev,
      [currentTurn]: prev[currentTurn] + activeConfig.incrementSeconds,
    }));
    setMoves((prev) => [
      ...prev,
      {
        ply: prev.length + 1,
        san: applied.san,
        uci,
        fen: chessRef.current.fen(),
        color: currentTurn,
        actor: 'human',
      },
    ]);

    if (!finishIfTerminal(activeConfig)) {
      void stepAiTurns(gameSessionRef.current, activeConfig);
    }
  };

  const humanCanMove =
    gameActive &&
    thinkingActor === null &&
    activeConfig.opponent === 'human' &&
    turn !== activeConfig.flyColor;

  const topColor: PieceColor = boardOrientation === 'w' ? 'b' : 'w';
  const bottomColor: PieceColor = boardOrientation;

  const renderPlayer = (color: PieceColor) => {
    const isFly = color === activeConfig.flyColor;
    if (isFly) {
      return (
        <PlayerBar
          name="Fly Brain"
          subtitle="LIF Spiking Model (Synthetic 4,500 neurons)"
          role="fly"
          color={color}
          timeSeconds={clocks[color]}
          isTurn={gameActive && turn === color}
          thinking={thinkingActor === 'fly' || thinkingActor === 'teacher'}
        />
      );
    }
    if (activeConfig.opponent === 'stockfish-19') {
      return (
        <PlayerBar
          name={engineLabels.opponent || 'Stockfish 19'}
          subtitle="通常版 Stockfish 19 WASM（対戦相手）"
          role="stockfish-19"
          color={color}
          timeSeconds={clocks[color]}
          isTurn={gameActive && turn === color}
          thinking={thinkingActor === 'stockfish-19'}
        />
      );
    }
    return (
      <PlayerBar
        name="You (Human)"
        subtitle="プレイヤー"
        role="human"
        color={color}
        timeSeconds={clocks[color]}
        isTurn={gameActive && turn === color}
      />
    );
  };

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="brand">
          <Brain size={20} className="brand-icon" />
          <span className="brand-title">Fly Chess</span>
          <span className="brand-sub">Drosophila Connectome × Chess</span>
        </div>
        <div className="top-bar-right">
          <span className="status-chip">{statusText}</span>
          <button type="button" className="legal-btn" onClick={() => setShowLegal((v) => !v)}>
            <Info size={14} /> License (GPL-3.0)
          </button>
        </div>
      </header>

      <main className="main-grid">
        {/* Left: Fly Brain Visualization (exact fly-shogi DOM structure) */}
        <BrainCanvas
          atlas={atlas}
          telemetry={telemetry}
          telemetrySeq={telemetrySeq}
          clearSeq={clearSeq}
          rewardEvent={rewardEvent}
          externalReward={lastReward}
        />

        {/* Center: Chess.com-style Board Column */}
        <section className="board-column" aria-label="Chess game">
          {renderPlayer(topColor)}
          <ChessBoard
            fen={fen}
            orientation={boardOrientation}
            interactive={humanCanMove}
            lastMove={lastMove}
            onMove={handleHumanMove}
          />
          {renderPlayer(bottomColor)}
        </section>

        {/* Right: Setup + Move History + Chess-side Neural & Learning Status */}
        <aside className="side-column" aria-label="Game controls and notation">
          <GameSetupPanel
            draftConfig={draftConfig}
            activeConfig={activeConfig}
            gameActive={gameActive}
            onChangeDraft={setDraftConfig}
            onStartNewGame={handleStartNewGame}
            onResign={handleResign}
          />
          <MoveHistoryPanel moves={moves} />
          <div className="chess-brain-status" data-testid="learning-status">
            <div>
              モデル構成:{' '}
              <strong>
                {atlas?.sourceKind === 'malecns-v1.0-measured-coordinates'
                  ? 'MaleCNS v1.0 measured coordinates / Synthetic connectome'
                  : 'Synthetic coordinates (fallback) / Synthetic connectome'}
              </strong>
            </div>
            <div>
              表示ノード:{' '}
              <strong>
                {atlas ? `${atlas.nodes.length.toLocaleString()} / ${atlas.totalNeurons.toLocaleString()}` : '—'}
              </strong>
              {' · '}
              直近発火: <strong>{telemetry ? telemetry.spikingNeurons.toLocaleString() : '—'}</strong> /
              MBON: <strong>{telemetry ? telemetry.outputSpikes.toLocaleString() : '—'}</strong> /
              計算: <strong>{telemetry ? `${telemetry.elapsedMs.toFixed(0)} ms` : '—'}</strong>
            </div>
            <div>
              学習設定: <strong>{activeConfig.learning ? 'ON' : 'OFF'}</strong>
              {' · '}
              更新回数: <strong>{learningStats ? learningStats.updates.toLocaleString() : '0'}</strong>
              {' '}
              (教師 {learningStats?.teacherUpdates ?? 0} / 結果 {learningStats?.outcomeUpdates ?? 0})
            </div>
            <div>
              重み状態:{' '}
              <strong>
                {learningStats
                  ? `${learningStats.weights.changedEdges.toLocaleString()} / ${learningStats.weights.edgeCount.toLocaleString()}`
                  : '0 / 24,576'}
              </strong>
              {' · '}
              L2差分: <strong>{learningStats ? learningStats.weights.l2DiffFromInitial.toFixed(4) : '0.0000'}</strong>
              {' · '}
              ID: <code>{learningStats?.weights.checksum ?? '—'}</code>
            </div>
            <div>
              累積報酬: <strong>{learningStats ? learningStats.cumulativeReward.toFixed(3) : '0.000'}</strong>
              {' · '}
              最終保存: <strong>{formatTime(lastSavedAt)}</strong>
            </div>
            {storageError && <div className="storage-warning">{storageError}</div>}
            <div className="learning-status-row">
              <span>IndexedDB 永続化</span>
              <button
                type="button"
                className="btn-reset-weights"
                disabled={gameActive}
                onClick={handleResetWeights}
              >
                初期重みにリセット
              </button>
            </div>
          </div>
        </aside>
      </main>

      {showLegal && (
        <div className="promo-backdrop" role="dialog" aria-modal="true" aria-label="License and attribution">
          <div className="legal-dialog">
            <h3>Fly Chess — Appropriate Legal Notices (GPL-3.0-only)</h3>
            <p>
              Copyright (C) 2026 tennten266-max. Derived from{' '}
              <strong>Fly Meijin (fly-shogi)</strong>, Copyright (C) 2026 nyoki-mtl.
            </p>
            <p>
              This program comes with ABSOLUTELY NO WARRANTY. This is free software, and you are
              welcome to redistribute it under the terms of the GNU General Public License version 3
              only (GPL-3.0-only).
            </p>
            <ul>
              <li>Stockfish 19 / Stockfish 19 Lite WASM (nmrugg/stockfish.js) — GPL-3.0</li>
              <li>chess.js — BSD-2-Clause</li>
              <li>React / React DOM — MIT</li>
              <li>MaleCNS v1.0 measured soma coordinates — CC BY 4.0 (FlyEM &amp; collaborators)</li>
            </ul>
            <button type="button" className="btn-primary" onClick={() => setShowLegal(false)}>
              閉じる
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
