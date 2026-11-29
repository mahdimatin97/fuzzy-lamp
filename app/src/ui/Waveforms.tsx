// Overview (whole track) and detail (scrolling, centred playhead) waveforms.
// Colour encodes frequency content: red/low, green/mid, blue/high (rekordbox-style RGB).
import { useRef } from 'react';
import { engine } from '../engine/EngineClient.ts';
import type { WaveformData } from '../analysis/waveform.ts';
import { SECTION_COLORS, type Section } from '../analysis/structure.ts';
import { DECK_COLORS, HOT_CUE_COLORS, useAnimationFrame, useHiDpiCanvas, capturePointer } from './hooks.ts';

function bandColor(wf: WaveformData, i0: number, i1: number): { amp: number; color: string } {
  let pk = 0, lo = 0, md = 0, hi = 0, n = 0;
  for (let i = Math.max(0, i0); i < Math.min(wf.length, i1); i++) {
    if (wf.peak[i] > pk) pk = wf.peak[i];
    lo += wf.low[i];
    md += wf.mid[i];
    hi += wf.high[i];
    n++;
  }
  if (!n) return { amp: 0, color: '#000' };
  lo /= n; md /= n; hi /= n;
  const m = Math.max(lo, md * 1.6, hi * 2.6, 1e-6);
  const r = Math.round(60 + 195 * (lo / m));
  const g = Math.round(60 + 195 * ((md * 1.6) / m));
  const b = Math.round(80 + 175 * ((hi * 2.6) / m));
  return { amp: pk, color: `rgb(${r},${g},${b})` };
}

function useWaveformSeek(deck: number, mode: 'overview' | 'detail') {
  const drag = useRef<{ x: number; pos: number } | null>(null);
  const handlers = {
    onPointerDown: (e: React.PointerEvent<HTMLCanvasElement>) => {
      const s = engine.store.get();
      const d = s.telemetry.decks[deck];
      if (!d.loaded) return;
      capturePointer(e.currentTarget, e.pointerId);
      const r = e.currentTarget.getBoundingClientRect();
      if (mode === 'overview') {
        engine.seek(deck, ((e.clientX - r.left) / r.width) * d.duration);
        drag.current = { x: e.clientX, pos: 0 };
      } else {
        drag.current = { x: e.clientX, pos: engine.livePosition(deck) };
      }
    },
    onPointerMove: (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!drag.current) return;
      const d = engine.store.get().telemetry.decks[deck];
      const r = e.currentTarget.getBoundingClientRect();
      if (mode === 'overview') engine.seek(deck, Math.min(d.duration, Math.max(0, ((e.clientX - r.left) / r.width) * d.duration)));
      else {
        const secondsPerPx = DETAIL_SECONDS / r.width;
        engine.seek(deck, Math.max(0, drag.current.pos - (e.clientX - drag.current.x) * secondsPerPx));
      }
    },
    onPointerUp: () => (drag.current = null),
  };
  return handlers;
}

const DETAIL_SECONDS = 8; // visible window of the detail waveform

export function OverviewWaveform({ deck }: { deck: number }) {
  const { ref, begin } = useHiDpiCanvas();
  const cache = useRef<{ wf: WaveformData | null; w: number; img: { amp: number; color: string }[] }>({ wf: null, w: 0, img: [] });
  const handlers = useWaveformSeek(deck, 'overview');
  useAnimationFrame(() => {
    const g = begin();
    if (!g) return;
    const { ctx, w, h } = g;
    const st = engine.store.get();
    const info = st.decks[deck];
    const d = st.telemetry.decks[deck];
    ctx.fillStyle = '#0b0c0e';
    ctx.fillRect(0, 0, w, h);
    const wf = info.waveform;
    if (!d.loaded || !wf) {
      ctx.fillStyle = 'rgba(255,255,255,0.25)';
      ctx.font = '11px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(info.loading ? `${info.loading.stage}…` : d.loaded ? 'analysing…' : 'drop a track here', w / 2, h / 2 + 4);
      return;
    }
    const cols = Math.floor(w);
    const c = cache.current;
    if (c.wf !== wf || c.w !== cols) {
      c.wf = wf;
      c.w = cols;
      c.img = [];
      for (let x = 0; x < cols; x++) c.img.push(bandColor(wf, Math.floor((x / cols) * wf.length), Math.floor(((x + 1) / cols) * wf.length)));
    }
    const pos = engine.livePosition(deck);
    const playX = (pos / d.duration) * w;
    const mid = h / 2;
    for (let x = 0; x < cols; x++) {
      const { amp, color } = c.img[x];
      const a = Math.min(1, amp) * (h / 2 - 1);
      ctx.fillStyle = color;
      ctx.globalAlpha = x < playX ? 0.45 : 1;
      ctx.fillRect(x, mid - a, 1, a * 2);
    }
    ctx.globalAlpha = 1;
    if (info.grid) {
      const phrase = (16 * 4 * 60) / info.grid.bpm;
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      for (let t = info.grid.firstBeat; t < d.duration; t += phrase) ctx.fillRect(Math.round((t / d.duration) * w), 0, 1, 4);
    }
    drawSections(ctx, info.structure?.sections, (t) => (t / d.duration) * w, w, 5, true);
    drawMarkers(ctx, deck, d.duration, (t) => (t / d.duration) * w, h, true);
    ctx.fillStyle = '#fff';
    ctx.fillRect(Math.round(playX) - 1, 0, 2, h);
  });
  return <canvas ref={ref} className="wave-overview" {...handlers} aria-label={`Deck ${'AB'[deck]} overview waveform`} />;
}

/** Coloured song-structure strip along the top edge (with labels in the detail view). */
function drawSections(ctx: CanvasRenderingContext2D, sections: Section[] | undefined, toX: (t: number) => number, w: number, height: number, compact: boolean) {
  if (!sections) return;
  for (const s of sections) {
    const x0 = Math.max(0, toX(s.start)), x1 = Math.min(w, toX(s.end));
    if (x1 <= 0 || x0 >= w) continue;
    ctx.fillStyle = SECTION_COLORS[s.label];
    ctx.globalAlpha = 0.85;
    ctx.fillRect(x0, 0, Math.max(1, x1 - x0 - 1), height);
    ctx.globalAlpha = 1;
    if (!compact && x1 - x0 > 50) {
      ctx.font = 'bold 9px Inter, system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillStyle = SECTION_COLORS[s.label];
      ctx.fillText(s.label.toUpperCase(), Math.max(x0, 0) + 4, height + 10);
    }
  }
}

function drawMarkers(
  ctx: CanvasRenderingContext2D,
  deck: number,
  duration: number,
  toX: (t: number) => number,
  h: number,
  compact: boolean,
) {
  const d = engine.store.get().telemetry.decks[deck];
  if (d.loopStart >= 0 && d.loopEnd > d.loopStart) {
    ctx.fillStyle = d.loopActive ? 'rgba(61,220,132,0.22)' : 'rgba(255,255,255,0.08)';
    ctx.fillRect(toX(d.loopStart), 0, Math.max(1, toX(d.loopEnd) - toX(d.loopStart)), h);
    ctx.fillStyle = d.loopActive ? '#3ddc84' : 'rgba(255,255,255,0.4)';
    ctx.fillRect(toX(d.loopStart), 0, 1, h);
    ctx.fillRect(toX(d.loopEnd), 0, 1, h);
  } else if (d.loopStart >= 0) {
    ctx.fillStyle = 'rgba(61,220,132,0.8)';
    ctx.fillRect(toX(d.loopStart), 0, 1, h);
  }
  // memory cue
  if (d.cue >= 0 && d.cue <= duration) {
    const x = toX(d.cue);
    ctx.fillStyle = '#ffb02e';
    ctx.beginPath();
    ctx.moveTo(x - 4, 0);
    ctx.lineTo(x + 4, 0);
    ctx.lineTo(x, 6);
    ctx.fill();
    if (!compact) ctx.fillRect(x, 0, 1, h);
  }
  d.hotCues.forEach((t, i) => {
    if (t < 0) return;
    const x = toX(t);
    ctx.fillStyle = HOT_CUE_COLORS[i];
    ctx.fillRect(x, 0, compact ? 1 : 2, h);
    ctx.fillRect(x, h - (compact ? 8 : 14), compact ? 8 : 14, compact ? 8 : 14);
    ctx.fillStyle = '#000';
    ctx.font = `bold ${compact ? 7 : 10}px Inter, system-ui, sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillText(String.fromCharCode(65 + i), x + (compact ? 1.5 : 3.5), h - (compact ? 1.5 : 3));
  });
}

export function DetailWaveform({ deck }: { deck: number }) {
  const { ref, begin } = useHiDpiCanvas();
  const handlers = useWaveformSeek(deck, 'detail');
  useAnimationFrame(() => {
    const g = begin();
    if (!g) return;
    const { ctx, w, h } = g;
    const st = engine.store.get();
    const info = st.decks[deck];
    const d = st.telemetry.decks[deck];
    ctx.fillStyle = '#08090b';
    ctx.fillRect(0, 0, w, h);
    const pos = engine.livePosition(deck);
    const pxPerSec = w / DETAIL_SECONDS;
    const t0 = pos - DETAIL_SECONDS / 2;
    const toX = (t: number) => (t - t0) * pxPerSec;
    const wf = info.waveform;
    const mid = h / 2;
    const grid = info.grid;
    if (d.loaded && grid) {
      // beat grid: thin beat lines, bright bar lines with bar numbers
      const beat = 60 / grid.bpm;
      const k0 = Math.ceil((Math.max(0, t0) - grid.firstBeat) / beat);
      ctx.font = 'bold 9px Inter, system-ui, sans-serif';
      ctx.textAlign = 'left';
      for (let k = k0; ; k++) {
        const t = grid.firstBeat + k * beat;
        if (t > t0 + DETAIL_SECONDS || t > d.duration) break;
        if (t < 0) continue;
        const x = Math.round(toX(t));
        const isBar = ((k % 4) + 4) % 4 === 0;
        ctx.fillStyle = isBar ? 'rgba(255,80,80,0.55)' : 'rgba(255,255,255,0.13)';
        ctx.fillRect(x, 0, 1, h);
        if (isBar) {
          ctx.fillStyle = 'rgba(255,120,120,0.8)';
          ctx.fillText(String(Math.floor(k / 4) + 1), x + 3, h - 4);
        }
      }
    } else {
      // no grid yet: 1 s time ruler
      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      for (let s = Math.ceil(t0); s < t0 + DETAIL_SECONDS; s++) ctx.fillRect(Math.round(toX(s)), 0, 1, h);
    }
    if (d.loaded && wf) {
      const binsPerPx = wf.binsPerSecond / pxPerSec;
      for (let x = 0; x < w; x++) {
        const t = t0 + x / pxPerSec;
        if (t < 0 || t > d.duration) continue;
        const i0 = Math.floor(t * wf.binsPerSecond);
        const { amp, color } = bandColor(wf, i0, i0 + Math.max(1, Math.ceil(binsPerPx)));
        const a = Math.min(1, amp) * (h / 2 - 2);
        ctx.fillStyle = color;
        ctx.fillRect(x, mid - a, 1, a * 2);
      }
      drawSections(ctx, info.structure?.sections, toX, w, 4, false);
      drawMarkers(ctx, deck, d.duration, toX, h, false);
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.2)';
      ctx.font = '12px Inter, system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(`DECK ${'AB'[deck]} — ${info.loading ? info.loading.stage + '…' : d.loaded ? 'analysing waveform…' : 'no track loaded'}`, 12, mid + 4);
    }
    // playhead
    ctx.fillStyle = DECK_COLORS[deck];
    ctx.fillRect(Math.round(w / 2) - 1, 0, 2, h);
    ctx.fillStyle = DECK_COLORS[deck];
    ctx.font = 'bold 11px Inter, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('AB'[deck], 8, 15);
  });
  return <canvas ref={ref} className="wave-detail" {...handlers} aria-label={`Deck ${'AB'[deck]} detail waveform`} />;
}
