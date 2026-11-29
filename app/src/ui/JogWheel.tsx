// Jog wheel: platter visualisation (rotates at 33⅓ rpm × playback rate, like a turntable)
// and pitch-bend input — dragging the ring nudges the tempo while the deck plays.
import { useRef } from 'react';
import { engine } from '../engine/EngineClient.ts';
import { DECK_COLORS, formatTime, useAnimationFrame, useHiDpiCanvas, capturePointer } from './hooks.ts';

const RPS = 33.333 / 60;

export function JogWheel({ deck }: { deck: number }) {
  const { ref, begin } = useHiDpiCanvas();
  const drag = useRef<{ angle: number; t: number; bend: number } | null>(null);

  const angleOf = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2));
  };

  useAnimationFrame(() => {
    const g = begin();
    if (!g) return;
    const { ctx, w, h } = g;
    const st = engine.store.get();
    const d = st.telemetry.decks[deck];
    const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 2;
    const pos = engine.livePosition(deck);
    const angle = pos * RPS * Math.PI * 2;
    // outer ring
    const grad = ctx.createRadialGradient(cx, cy, R * 0.55, cx, cy, R);
    grad.addColorStop(0, '#1c1f24');
    grad.addColorStop(1, '#0c0d10');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();
    // grip ticks
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 64; i++) {
      const a = angle + (i / 64) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * R * 0.86, cy + Math.sin(a) * R * 0.86);
      ctx.lineTo(cx + Math.cos(a) * R * 0.97, cy + Math.sin(a) * R * 0.97);
      ctx.stroke();
    }
    // progress arc
    if (d.loaded && d.duration > 0) {
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.78, 0, Math.PI * 2);
      ctx.stroke();
      const remaining = d.duration - pos;
      ctx.strokeStyle = remaining < 30 && d.playing && Math.floor(performance.now() / 400) % 2 ? '#ff3b3b' : DECK_COLORS[deck];
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.78, -Math.PI / 2, -Math.PI / 2 + (pos / d.duration) * Math.PI * 2);
      ctx.stroke();
    }
    // rotating position marker
    ctx.strokeStyle = d.playing ? '#ffffff' : 'rgba(255,255,255,0.6)';
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(angle - Math.PI / 2) * R * 0.5, cy + Math.sin(angle - Math.PI / 2) * R * 0.5);
    ctx.lineTo(cx + Math.cos(angle - Math.PI / 2) * R * 0.7, cy + Math.sin(angle - Math.PI / 2) * R * 0.7);
    ctx.stroke();
    // centre display
    ctx.fillStyle = '#0a0b0d';
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.45, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = DECK_COLORS[deck];
    ctx.font = `bold ${Math.round(R * 0.2)}px Inter, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('AB'[deck], cx, cy - R * 0.08);
    ctx.fillStyle = '#c9ccd1';
    ctx.font = `${Math.round(R * 0.12)}px "JetBrains Mono", ui-monospace, monospace`;
    ctx.fillText(d.loaded ? formatTime(pos) : '--:--.-', cx, cy + R * 0.18);
    if (drag.current) {
      ctx.fillStyle = '#ffc23d';
      ctx.font = `${Math.round(R * 0.09)}px Inter, system-ui, sans-serif`;
      ctx.fillText('BEND', cx, cy + R * 0.33);
    }
  });

  return (
    <canvas
      ref={ref}
      className="jog"
      aria-label={`Deck ${'AB'[deck]} jog wheel (drag to bend pitch)`}
      onPointerDown={(e) => {
        capturePointer(e.currentTarget, e.pointerId);
        drag.current = { angle: angleOf(e), t: performance.now(), bend: 0 };
      }}
      onPointerMove={(e) => {
        const g = drag.current;
        if (!g) return;
        const a = angleOf(e);
        let da = a - g.angle;
        if (da > Math.PI) da -= Math.PI * 2;
        if (da < -Math.PI) da += Math.PI * 2;
        const now = performance.now();
        const dt = Math.max(1, now - g.t) / 1000;
        // angular velocity relative to platter speed -> temporary rate offset, smoothed
        const target = Math.max(-0.3, Math.min(0.3, (da / dt / (RPS * Math.PI * 2)) * 0.15));
        g.bend = g.bend * 0.6 + target * 0.4;
        g.angle = a;
        g.t = now;
        engine.setBend(deck, g.bend);
      }}
      onPointerUp={() => {
        drag.current = null;
        engine.setBend(deck, 0);
      }}
      onPointerCancel={() => {
        drag.current = null;
        engine.setBend(deck, 0);
      }}
    />
  );
}
