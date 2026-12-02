/**
 * Fly Chess — Main application shell (Phase 2: Chess.com-style UI, separated
 * Opponent / Teacher AI / Learning config, and Stockfish 19 / 19 Lite WASM).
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
import type { FlyTelemetry } from './brain/plasticity';
import { BrainCanvas } from './components/BrainCanvas';
import { ChessBoard } from './components/ChessBoard';
import { GameSetupPanel } from './components/GameSetupPanel';
import { MoveHistoryPanel } from './components/MoveHistoryPanel';
import { PlayerBar } from './components/PlayerBar';
import { applyUciMove, getTermination, moveToUci, PromotionPiece } from './chess/rules';
import { EnginePool } from './engine/enginePool';
import {
  DEFAULT_GAME_CONFIG,
  type GameConfig,
  type MoveEntry,
  type PieceColor,
} from './types/game';

export const App: React.FC = () => {
  const chessRef = useRef<Chess>(new Chess());
  const enginePoolRef = useRef<EnginePool>(new EnginePool());
  const brainClientRef = useRef<BrainClient>(new BrainClient());
  const gameSessionRef = useRef<number>(0);

  const [atlas, setAtlas] = useState<BrainAtlas | null>(null);
  const [telemetry, setTelemetry] = useState<FlyTelemetry | null>(null);
  const [telemetrySeq, setTelemetrySeq] = useState<number>(0);
  const [clearSeq, setClearSeq] = useState<number>(0);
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

  // Initialize Fly Brain Web Worker, load MaleCNS v1.0 measured atlas with Synthetic fallback
  useEffect(() => {
    const pool = enginePoolRef.current;
    const brain = brainClientRef.current;
    let cancelled = false;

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
      .then(([{ atlas: syntheticAtlas }, measuredAtlas]) => {
        if (!cancelled) {
          setAtlas(measuredAtlas ?? syntheticAtlas);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setStatusText(`Fly Brain Worker 初期化エラー: ${err instanceof Error ? err.message : String(err)}`);
        }
      });

    return () => {
      cancelled = true;
      pool.disposeAll();
      brain.terminate();
    };
  }, []);

  // Chess clock ticker
  useEffect(() => {
    if (!gameActive) return;
    const id = window.setInterval(() => {
      const currentTurn = chessRef.current.turn();
      setClocks((prev) => {
        const nextVal = Math.max(0, prev[currentTurn] - 1);
        if (nextVal === 0) {
          setGameActive(false);
          enginePoolRef.current.stopAll();
          setStatusText(currentTurn === 'w' ? '時間切れ — 黒の勝ち' : '時間切れ — 白の勝ち');
        }
        return { ...prev, [currentTurn]: nextVal };
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [gameActive]);

  const finishIfTerminal = useCallback(
    (cfg: GameConfig): boolean => {
      const term = getTermination(chessRef.current, cfg.flyColor);
      if (!term) return false;
      setGameActive(false);
      setThinkingActor(null);
      enginePoolRef.current.stopAll();
      setStatusText(term.label);
      return true;
    },
    [],
  );

  const stepAiTurns = useCallback(
    async (session: number, cfg: GameConfig) => {
      while (session === gameSessionRef.current) {
        if (finishIfTerminal(cfg)) return;

        const currentTurn = chessRef.current.turn();
        const isFlyTurn = currentTurn === cfg.flyColor;

        // Wait for Human input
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
              sampleAction: false,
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
              learned: false, // Phase 4 will enable dopamine weight updates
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
                setLastReward(teacherReward);
                setMoves((prev) =>
                  prev.map((m) =>
                    m.ply === plyIndex ? { ...m, teacherReward, teacherTopMatch } : m,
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
    [finishIfTerminal],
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
    setClearSeq((s) => s + 1);
    setClocks({ w: cfg.timeControlSeconds, b: cfg.timeControlSeconds });
    setGameActive(false);
    setThinkingActor(null);
    setStatusText('エンジンを初期化しています…');

    try {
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
    enginePoolRef.current.stopAll();
    setGameActive(false);
    setThinkingActor(null);
    setStatusText(
      activeConfig.opponent === 'human'
        ? '投了 — Fly Brain の勝ち'
        : '対局を中断（投了）しました',
    );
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
          rewardEvent={null}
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

        {/* Right: Setup + Move History + Chess-side Neural Info */}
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
          <div className="chess-brain-status">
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
            <div>ドーパミン学習: Phase 4 実装予定（現在オフ・重み固定）</div>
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
              <li>MaleCNS connectome reference — CC BY 4.0 (FlyEM &amp; collaborators)</li>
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
