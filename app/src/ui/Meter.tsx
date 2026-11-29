// Segmented LED level meter fed by engine peak telemetry, with peak hold and
// standard ballistics (instant attack, ~20 dB/s fall).
import { useRef } from 'react';
import { engine } from '../engine/EngineClient.ts';
import type { EngineTelemetry } from '../engine/types.ts';
import { gainToDb, useAnimationFrame, useHiDpiCanvas } from './hooks.ts';

const MIN_DB = -48, MAX_DB = 3;

interface Props {
  source: (t: EngineTelemetry) => [number, number];
  className?: string;
  label?: string;
}

export function Meter({ source, className = '', label }: Props) {
  const { ref, begin } = useHiDpiCanvas();
  const state = useRef({ level: [MIN_DB, MIN_DB], hold: [MIN_DB, MIN_DB], holdAt: [0, 0], last: 0, lastTelemetry: 0 });
  useAnimationFrame((now) => {
    const g = begin();
    if (!g) return;
    const { ctx, w, h } = g;
    const s = state.current;
    const st = engine.store.get();
    const dt = s.last ? (now - s.last) / 1000 : 0;
    s.last = now;
    const fresh = st.telemetryAt !== s.lastTelemetry;
    s.lastTelemetry = st.telemetryAt;
    const peaks = source(st.telemetry);
    const gap = 2;
    const barW = (w - gap) / 2;
    const segH = 3, segGap = 1;
    const segs = Math.floor(h / (segH + segGap));
    for (let c = 0; c < 2; c++) {
      const db = fresh ? gainToDb(peaks[c]) : MIN_DB - 10;
      s.level[c] = Math.max(db, s.level[c] - 20 * dt);
      if (s.level[c] >= s.hold[c] || now - s.holdAt[c] > 1500) {
        s.hold[c] = s.level[c];
        s.holdAt[c] = now;
      }
      const x = c * (barW + gap);
      for (let i = 0; i < segs; i++) {
        const segDb = MIN_DB + ((i + 0.5) / segs) * (MAX_DB - MIN_DB);
        const lit = segDb <= s.level[c];
        const color = segDb > -0.5 ? '#ff3b3b' : segDb > -6 ? '#ffc23d' : '#3ddc84';
        ctx.fillStyle = lit ? color : 'rgba(255,255,255,0.06)';
        const y = h - (i + 1) * (segH + segGap);
        ctx.fillRect(x, y, barW, segH);
      }
      if (s.hold[c] > MIN_DB) {
        const hi = Math.floor(((s.hold[c] - MIN_DB) / (MAX_DB - MIN_DB)) * segs);
        const y = h - Math.min(segs, hi + 1) * (segH + segGap);
        ctx.fillStyle = s.hold[c] > -0.5 ? '#ff3b3b' : '#e8eaed';
        ctx.fillRect(x, y, barW, segH);
      }
    }
  });
  return <canvas ref={ref} className={`meter ${className}`} aria-label={label} role="img" />;
}
