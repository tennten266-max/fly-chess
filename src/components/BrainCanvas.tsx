/**
 * Fly Chess — Faithful port of `web/brain.js` & `.brain-panel` from Fly Meijin (fly-shogi).
 *
 * Original work: Fly Meijin (fly-shogi), Copyright (C) 2026 nyoki-mtl (GPL-3.0-only).
 * Modifications (2026-12, tennten266-max): Wrapped `BrainView` in a React component
 * connected to the chess Fly Brain Web Worker, preserving exact DOM structure,
 * rendering formulas, animation timings (2000ms playback, 700/650/1600ms reward phases),
 * and explicit synthetic-coordinate attribution.
 *
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import React, { useEffect, useRef } from 'react';
import type { BrainAtlas } from '../brain/connectome';
import type { FlyTelemetry } from '../brain/plasticity';

export interface RewardPulseEvent {
  seq: number;
  amount: number;
  /** True only when an actual dopamine reward/learning event should animate */
  triggerWave: boolean;
}

interface BrainCanvasProps {
  atlas: BrainAtlas | null;
  telemetry: FlyTelemetry | null;
  telemetrySeq: number;
  clearSeq: number;
  rewardEvent: RewardPulseEvent | null;
  externalReward: number | null;
}

const SPRITE_COLORS: Record<'kc' | 'mbon' | 'other' | 'reward', string> = {
  kc: '153,228,200',
  mbon: '243,153,124',
  other: '103,155,154',
  reward: '239,196,110',
};

function makeSprite(color: string): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 48;
  const g = c.getContext('2d')!;
  const gradient = g.createRadialGradient(24, 24, 0, 24, 24, 24);
  gradient.addColorStop(0, `rgba(${color},1)`);
  gradient.addColorStop(0.16, `rgba(${color},.85)`);
  gradient.addColorStop(0.42, `rgba(${color},.2)`);
  gradient.addColorStop(1, `rgba(${color},0)`);
  g.fillStyle = gradient;
  g.fillRect(0, 0, 48, 48);
  return c;
}

export const BrainCanvas: React.FC<BrainCanvasProps> = ({
  atlas,
  telemetry,
  telemetrySeq,
  clearSeq,
  rewardEvent,
  externalReward,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewRef = useRef({
    nodes: [] as BrainAtlas['nodes'],
    data: null as FlyTelemetry | null,
    started: 0,
    duration: 2000,
    max: 1,
    rewardAt: -Infinity,
    rewardAmount: 0,
    angle: 0,
    dragging: false,
    lastX: 0,
    width: 0,
    height: 0,
    reduced: false,
    currentMs: 0,
  });

  useEffect(() => {
    viewRef.current.nodes = atlas ? atlas.nodes : [];
  }, [atlas]);

  // brain.clear()
  useEffect(() => {
    viewRef.current.data = null;
    viewRef.current.rewardAt = -Infinity;
    viewRef.current.rewardAmount = 0;
  }, [clearSeq]);

  // brain.play(data, 2000)
  useEffect(() => {
    if (!telemetry) {
      viewRef.current.data = null;
      return;
    }
    viewRef.current.data = telemetry;
    viewRef.current.duration = 2000;
    viewRef.current.started = performance.now();
    let maxVal = 1;
    for (const bin of telemetry.brainActivity) {
      for (let i = 0; i < bin.length; i++) {
        if (bin[i] > maxVal) maxVal = bin[i];
      }
    }
    viewRef.current.max = maxVal;
  }, [telemetry, telemetrySeq]);

  // brain.reward(amount) — only triggered when rewardEvent.triggerWave is true
  useEffect(() => {
    if (!rewardEvent || !rewardEvent.triggerWave) return;
    viewRef.current.rewardAmount = rewardEvent.amount;
    viewRef.current.rewardAt = performance.now();
  }, [rewardEvent]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    viewRef.current.reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const sprite = {
      kc: makeSprite(SPRITE_COLORS.kc),
      mbon: makeSprite(SPRITE_COLORS.mbon),
      other: makeSprite(SPRITE_COLORS.other),
      reward: makeSprite(SPRITE_COLORS.reward),
    };

    const resize = () => {
      const box = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(box.width * dpr);
      canvas.height = Math.round(box.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      viewRef.current.width = box.width;
      viewRef.current.height = box.height;
    };

    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();

    const onPointerDown = (e: PointerEvent) => {
      viewRef.current.dragging = true;
      viewRef.current.lastX = e.clientX;
      canvas.setPointerCapture(e.pointerId);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (viewRef.current.dragging) {
        viewRef.current.angle += (e.clientX - viewRef.current.lastX) * 0.006;
        viewRef.current.lastX = e.clientX;
      }
    };
    const onPointerUp = () => {
      viewRef.current.dragging = false;
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);

    const feedbackPhase = (now: number) => {
      const elapsed = now - viewRef.current.rewardAt;
      const amount = viewRef.current.rewardAmount || 0;
      const fill = Math.max(0, Math.min(1, elapsed / 700));
      return {
        elapsed,
        amount,
        fill: amount * fill,
        travel: Math.max(0, Math.min(1, (elapsed - 700) / 650)),
        wave: (elapsed - 1350) / 1600,
      };
    };

    const drawNectar = (
      g: CanvasRenderingContext2D,
      w: number,
      h: number,
      now: number,
      cx: number,
      cy: number,
    ) => {
      const f = feedbackPhase(now);
      const unit = Math.min(w / 640, h / 520);
      const cw = 82 * unit;
      const ch = 40 * unit;
      const ny = h * 0.91;

      g.save();
      g.translate(cx, ny);
      // A fixed-width reservoir makes nectar level proportional to external reward.
      g.fillStyle = '#efc46e08';
      g.fillRect(-cw / 2, -ch, cw, ch);
      const nectar = g.createLinearGradient(0, -ch, 0, 0);
      nectar.addColorStop(0, '#ffd784');
      nectar.addColorStop(1, '#c68324');
      g.fillStyle = nectar;
      g.fillRect(-cw / 2, -ch * f.fill, cw, ch * f.fill);
      if (f.fill > 0) {
        g.strokeStyle = '#ffe6a3';
        g.lineWidth = unit;
        g.beginPath();
        g.moveTo(-cw / 2, -ch * f.fill);
        g.lineTo(cw / 2, -ch * f.fill);
        g.stroke();
      }
      g.strokeStyle = '#bca26c80';
      g.lineWidth = 1.5 * unit;
      g.beginPath();
      g.moveTo(-cw / 2, -ch - 5 * unit);
      g.lineTo(-cw / 2, 0);
      g.lineTo(cw / 2, 0);
      g.lineTo(cw / 2, -ch - 5 * unit);
      g.stroke();

      if (f.amount > 0 && f.elapsed >= 0 && f.elapsed < 700) {
        const t = f.elapsed / 700;
        const r = 22 * unit * Math.sqrt(f.amount);
        g.translate(0, -ch - 54 * unit * (1 - t));
        g.scale(r, r);
        g.beginPath();
        g.moveTo(0, -1.4);
        g.bezierCurveTo(0.3, -0.7, 1, 0.05, 1, 0.5);
        g.bezierCurveTo(1, 1.65, -1, 1.65, -1, 0.5);
        g.bezierCurveTo(-1, 0.05, -0.3, -0.7, 0, -1.4);
        g.fillStyle = '#f6c866';
        g.fill();
        g.restore();
        g.save();
      } else {
        g.restore();
        g.save();
      }

      if (f.amount > 0 && f.elapsed >= 700 && f.elapsed < 1350) {
        const t = f.travel;
        const fromY = ny - ch;
        const toY = cy;
        g.globalCompositeOperation = 'lighter';
        g.strokeStyle = `rgba(239,196,110,${f.amount * 0.5})`;
        g.lineWidth = 2 * unit;
        g.beginPath();
        g.moveTo(cx, fromY);
        g.lineTo(cx, fromY + (toY - fromY) * t);
        g.stroke();
        for (let i = 0; i < 5; i++) {
          const at = Math.max(0, t - i * 0.035);
          const y = fromY + (toY - fromY) * at;
          const size = (15 - i * 2) * unit;
          g.globalAlpha = f.amount * (1 - i * 0.15);
          g.drawImage(sprite.reward, cx - size / 2, y - size / 2, size, size);
        }
      }
      g.restore();
    };

    let rafId = 0;
    const draw = (now: number) => {
      const s = viewRef.current;
      const g = ctx;
      const w = s.width;
      const h = s.height;
      g.clearRect(0, 0, w, h);

      if (s.nodes.length) {
        // A callback's frame timestamp can precede play() in the same animation frame.
        const t = s.data ? Math.max(0, Math.min(1, (now - s.started) / s.duration)) : 0;
        const bins = s.data?.brainActivity;
        const at = t * Math.max(0, (bins?.length || 1) - 1);
        const lo = Math.floor(at);
        const hi = Math.min(lo + 1, (bins?.length || 1) - 1);
        const blend = at - lo;
        const decay = s.data
          ? Math.max(0.28, 1 - Math.max(0, now - s.started - s.duration) / 1400)
          : 0;
        const turn = s.angle + (s.reduced ? 0 : Math.sin(now / 10000) * 0.13);
        const ca = Math.cos(turn);
        const sa = Math.sin(turn);
        const scale = Math.min(w * 0.44, h * 0.61);
        const cx = w * 0.5;
        const cy = h * 0.42;
        const rewardAge = feedbackPhase(now).wave;
        const reward =
          rewardAge >= 0 && rewardAge < 1
            ? Math.sin(rewardAge * Math.PI) * (s.rewardAmount || 0)
            : 0;

        g.save();
        g.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.nodes.length; i++) {
          const node = s.nodes[i];
          const [x, y, z] = node.p;
          const depth = z * ca - x * sa;
          const px = cx + (x * ca + z * sa) * scale;
          const py = cy + y * scale * 0.98;
          const idx = node.index;
          const value = bins ? (bins[lo][idx] ?? 0) * (1 - blend) + (bins[hi][idx] ?? 0) * blend : 0;
          const level = Math.sqrt(value / (s.max || 1)) * decay;
          const bright = node.group === 'kc' || node.group === 'mbon';
          const r = (bright ? 1.3 : 1.0) + level * 2.8;
          g.globalAlpha = (bright ? 0.2 : 0.12) + (depth + 1) * 0.04;
          g.fillStyle = bright ? '#96cbbb' : '#638787';
          g.beginPath();
          g.arc(px, py, r * 0.65, 0, Math.PI * 2);
          g.fill();
          if (level > 0.01) {
            g.globalAlpha = Math.min(1, level * 0.9 + 0.05);
            const size = 5 + level * 17;
            g.drawImage(sprite[node.group], px - size / 2, py - size / 2, size, size);
          }
          if (reward && bright) {
            const distance = Math.hypot(x, y);
            const band = Math.exp(-Math.pow((distance - rewardAge * 0.95) * 8, 2)) * reward;
            g.globalAlpha = band * 0.8;
            if (band > 0.02) g.drawImage(sprite.reward, px - 10, py - 10, 20, 20);
          }
        }
        if (reward) {
          g.globalAlpha = reward * 0.65;
          g.strokeStyle = '#efc46e';
          g.lineWidth = 1;
          g.beginPath();
          g.ellipse(cx, cy, scale * rewardAge, scale * rewardAge * 0.65, 0, 0, Math.PI * 2);
          g.stroke();
        }
        g.restore();
        drawNectar(g, w, h, now, cx, cy);
        s.currentMs = s.data
          ? s.data.observationStartMs + t * (s.data.simulationMs - s.data.observationStartMs)
          : 0;
      }

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
    };
  }, []);

  const hasReward = externalReward !== null;
  const isMeasured = atlas?.sourceKind === 'malecns-v1.0-measured-coordinates';
  const ariaLabel = atlas
    ? isMeasured
      ? `${atlas.nodes.length.toLocaleString()} MaleCNS v1.0 measured soma positions (Synthetic connectome). Drag to rotate. Neural glow shows model spike counts; gold shows external reward feedback.`
      : `${atlas.nodes.length.toLocaleString()} synthetic soma positions (fallback; not raw MaleCNS coordinates). Drag to rotate. Neural glow shows model spike counts; gold shows external reward feedback.`
    : 'Fly brain activity';

  return (
    <section className="brain-panel" aria-label="Fly brain activity">
      <canvas ref={canvasRef} id="brain" aria-label={ariaLabel} />
      <div className="brain-empty" id="brain-empty" hidden={Boolean(atlas)}>
        Loading brain coordinates...
      </div>
      <div
        className={`reward${hasReward ? ' received' : ''}`}
        id="reward"
        role="meter"
        aria-label="External reward"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={hasReward ? externalReward * 100 : 0}
        data-amount={hasReward ? String(externalReward) : ''}
      >
        <div className="reward-label">
          <span>External reward</span>
          <output id="reward-value">
            {hasReward ? `${(externalReward * 100).toFixed(2)}%` : '—'}
          </output>
        </div>
      </div>
    </section>
  );
};
