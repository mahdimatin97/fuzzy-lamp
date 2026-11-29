// Jog wheel: platter visualisation (rotates at 33⅓ rpm × playback rate, like a turntable).
// VINYL mode: touching the platter scratches — the audio follows the hand forwards and
// backwards (signed rate in the engine's direct voice). NUDGE mode: dragging bends the tempo.
import { useEffect, useRef } from 'react';
import { engine } from '../engine/EngineClient.ts';
import { useStore } from '../state/store.ts';
import { ui } from '../state/uiState.ts';
import { DECK_COLORS, formatTime, useAnimationFrame, useHiDpiCanvas, capturePointer } from './hooks.ts';

const RPS = 33.333 / 60;

export function JogWheel({ deck }: { deck: number }) {
  const { ref, begin } = useHiDpiCanvas();
  const drag = useRef<{ angle: number; t: number; bend: number; mode: 'vinyl' | 'nudge'; lastMove: number; rate: number } | null>(null);
  const mode = useStore(ui, (s) => s.jogMode[deck]);
  // A still hand on the platter means rate 0: if no movement arrives for 40 ms, stop.
  useEffect(() => {
    const id = window.setInterval(() => {
      const g = drag.current;
      if (g?.mode === 'vinyl' && performance.now() - g.lastMove > 40 && g.rate !== 0) {
        g.rate = 0;
        engine.scratchRate(deck, 0);
      }
    }, 20);
    return () => window.clearInterval(id);
  }, [deck]);
  const release = () => {
    const g = drag.current;
    drag.current = null;
    if (!g) return;
    if (g.mode === 'vinyl') engine.scratchEnd(deck);
    else engine.setBend(deck, 0);
  };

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
    if (drag.current || d.scratching) {
      ctx.fillStyle = drag.current?.mode === 'nudge' ? '#ffc23d' : '#ff5c8a';
      ctx.font = `${Math.round(R * 0.09)}px Inter, system-ui, sans-serif`;
      ctx.fillText(drag.current?.mode === 'nudge' ? 'BEND' : 'SCRATCH', cx, cy + R * 0.33);
    }
    // touch ring in vinyl mode
    if (mode === 'vinyl') {
      ctx.strokeStyle = drag.current ? '#ff5c8a' : 'rgba(255,92,138,0.25)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, R - 1, 0, Math.PI * 2);
      ctx.stroke();
    }
  });

  return (
    <canvas
      ref={ref}
      className="jog"
      aria-label={`Deck ${'AB'[deck]} jog wheel (${mode === 'vinyl' ? 'touch to scratch' : 'drag to bend pitch'})`}
      onPointerDown={(e) => {
        if (!engine.store.get().telemetry.decks[deck].loaded) return;
        capturePointer(e.currentTarget, e.pointerId);
        const now = performance.now();
        drag.current = { angle: angleOf(e), t: now, bend: 0, mode, lastMove: now, rate: 0 };
        if (mode === 'vinyl') engine.scratchBegin(deck);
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
        const platter = da / dt / (RPS * Math.PI * 2); // 1 = normal record speed
        g.angle = a;
        g.t = now;
        g.lastMove = now;
        if (g.mode === 'vinyl') {
          // light smoothing of the hand speed; the engine adds ~6 ms more
          g.rate = Math.max(-4, Math.min(4, g.rate * 0.5 + platter * 0.5));
          engine.scratchRate(deck, g.rate);
        } else {
          const target = Math.max(-0.3, Math.min(0.3, platter * 0.15));
          g.bend = g.bend * 0.6 + target * 0.4;
          engine.setBend(deck, g.bend);
        }
      }}
      onPointerUp={release}
      onPointerCancel={release}
    />
  );
}
