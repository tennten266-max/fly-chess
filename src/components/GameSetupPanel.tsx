/**
 * Fly Chess — Independent per-game configuration panel.
 * Strictly separates Opponent, Teacher AI, and Learning ON/OFF.
 *
 * Copyright (C) 2026 tennten266-max
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import React from 'react';
import { Brain, Cpu, GraduationCap, Lock, Play, RotateCcw, ShieldCheck, User } from 'lucide-react';
import type { GameConfig, OpponentType, PieceColor, TeacherType } from '../types/game';

interface GameSetupPanelProps {
  draftConfig: GameConfig;
  activeConfig: GameConfig;
  gameActive: boolean;
  onChangeDraft: (next: GameConfig) => void;
  onStartNewGame: () => void;
  onResign: () => void;
}

const TIME_CONTROLS = [
  { label: '3分', seconds: 180, inc: 0 },
  { label: '5分', seconds: 300, inc: 0 },
  { label: '10分', seconds: 600, inc: 0 },
  { label: '10+5', seconds: 600, inc: 5 },
];

export const GameSetupPanel: React.FC<GameSetupPanelProps> = ({
  draftConfig,
  activeConfig,
  gameActive,
  onChangeDraft,
  onStartNewGame,
  onResign,
}) => {
  const isPureBenchmark = draftConfig.teacher === 'none' && !draftConfig.learning;
  const activeIsPure = activeConfig.teacher === 'none' && !activeConfig.learning;

  const setOpponent = (opponent: OpponentType) => onChangeDraft({ ...draftConfig, opponent });
  const setTeacher = (teacher: TeacherType) => onChangeDraft({ ...draftConfig, teacher });
  const setLearning = (learning: boolean) => onChangeDraft({ ...draftConfig, learning });
  const setFlyColor = (flyColor: PieceColor) => onChangeDraft({ ...draftConfig, flyColor });

  return (
    <div className="setup-panel">
      <div className="panel-header">
        <span>対局設定（次の対局から適用）</span>
        {gameActive && (
          <span className="lock-badge" title="対局中の設定は固定されています">
            <Lock size={12} /> 対局中ロック
          </span>
        )}
      </div>

      {/* 1. 対戦相手 (Opponent) */}
      <div className="config-group">
        <label className="config-label">
          <User size={13} /> 1. 対戦相手（Opponent）
        </label>
        <div className="segmented">
          <button
            type="button"
            className={draftConfig.opponent === 'human' ? 'active' : ''}
            onClick={() => setOpponent('human')}
          >
            Human
          </button>
          <button
            type="button"
            className={draftConfig.opponent === 'stockfish-19' ? 'active' : ''}
            onClick={() => setOpponent('stockfish-19')}
          >
            <Cpu size={13} /> Stockfish 19
          </button>
        </div>
      </div>

      {/* 2. 教師AI (Teacher AI) */}
      <div className="config-group">
        <label className="config-label">
          <GraduationCap size={13} /> 2. 教師AI（Teacher AI）
        </label>
        <div className="segmented segmented-3">
          <button
            type="button"
            className={draftConfig.teacher === 'none' ? 'active' : ''}
            onClick={() => setTeacher('none')}
          >
            None
          </button>
          <button
            type="button"
            className={draftConfig.teacher === 'stockfish-19-lite' ? 'active' : ''}
            onClick={() => setTeacher('stockfish-19-lite')}
          >
            SF 19 Lite
          </button>
          <button
            type="button"
            className={draftConfig.teacher === 'stockfish-19' ? 'active' : ''}
            onClick={() => setTeacher('stockfish-19')}
          >
            SF 19
          </button>
        </div>
      </div>

      {/* 3. 学習 (Learning ON/OFF) */}
      <div className="config-group">
        <label className="config-label">
          <Brain size={13} /> 3. ドーパミン学習（Learning）
        </label>
        <div className="segmented">
          <button
            type="button"
            className={draftConfig.learning ? 'active active-learn' : ''}
            onClick={() => setLearning(true)}
          >
            ON（重み更新）
          </button>
          <button
            type="button"
            className={!draftConfig.learning ? 'active' : ''}
            onClick={() => setLearning(false)}
          >
            OFF（重み固定）
          </button>
        </div>
      </div>

      {/* Fly Brain の手番 & 持ち時間 */}
      <div className="config-row-2">
        <div className="config-group">
          <label className="config-label">Fly Brain の手番</label>
          <div className="segmented">
            <button
              type="button"
              className={draftConfig.flyColor === 'b' ? 'active' : ''}
              onClick={() => setFlyColor('b')}
            >
              黒（後手）
            </button>
            <button
              type="button"
              className={draftConfig.flyColor === 'w' ? 'active' : ''}
              onClick={() => setFlyColor('w')}
            >
              白（先手）
            </button>
          </div>
        </div>
        <div className="config-group">
          <label className="config-label">持ち時間</label>
          <div className="time-chips">
            {TIME_CONTROLS.map((tc) => {
              const selected =
                draftConfig.timeControlSeconds === tc.seconds &&
                draftConfig.incrementSeconds === tc.inc;
              return (
                <button
                  key={tc.label}
                  type="button"
                  className={selected ? 'active' : ''}
                  onClick={() =>
                    onChangeDraft({
                      ...draftConfig,
                      timeControlSeconds: tc.seconds,
                      incrementSeconds: tc.inc,
                    })
                  }
                >
                  {tc.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 分離モードの説明バナー */}
      <div className={`mode-hint ${isPureBenchmark ? 'pure' : ''}`}>
        {isPureBenchmark ? (
          <>
            <ShieldCheck size={14} />
            <span>純粋実力測定モード（教師なし・重み固定）：Fly Brain単体の実力を検証します</span>
          </>
        ) : draftConfig.teacher === 'none' && draftConfig.learning ? (
          <span>教師AIは None（教師報酬なし）。対局終了時の勝敗結果のみでドーパミン学習を行います</span>
        ) : !draftConfig.learning ? (
          <span>教師AIによる評価・蜜の可視化のみ実施し、神経結合の重みは変更しません</span>
        ) : (
          <span>
            {draftConfig.teacher === 'stockfish-19' ? 'Stockfish 19' : 'Stockfish 19 Lite'}
            の評価からドーパミン報酬を生成し、KC→MBON重みを局所更新します
          </span>
        )}
      </div>

      {/* 現在の対局設定サマリ */}
      <div className="active-config-bar">
        <span className="pill">
          対戦: {activeConfig.opponent === 'human' ? 'Human' : 'Stockfish 19'}
        </span>
        <span className="pill">
          教師:{' '}
          {activeConfig.teacher === 'none'
            ? 'None'
            : activeConfig.teacher === 'stockfish-19-lite'
              ? 'SF 19 Lite'
              : 'SF 19'}
        </span>
        <span className={`pill ${activeConfig.learning && activeConfig.teacher !== 'none' ? 'pill-learn' : ''}`}>
          学習: {activeConfig.learning ? 'ON' : 'OFF'}
        </span>
        {activeIsPure && <span className="pill pill-pure">単体評価</span>}
      </div>

      {/* アクションボタン */}
      <div className="setup-actions">
        <button type="button" className="btn-primary" onClick={onStartNewGame}>
          {gameActive ? <RotateCcw size={15} /> : <Play size={15} />}
          {gameActive ? '新設定で対局リセット' : '対局開始'}
        </button>
        <button
          type="button"
          className="btn-danger"
          disabled={!gameActive}
          onClick={onResign}
        >
          {activeConfig.opponent === 'human' ? '投了' : '対局中断'}
        </button>
      </div>
    </div>
  );
};
