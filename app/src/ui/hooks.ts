import { useEffect, useRef } from 'react';

/** Calls `draw` every animation frame while mounted (latest closure is always used). */
export function useAnimationFrame(draw: (now: number) => void): void {
  const ref = useRef(draw);
  ref.current = draw;
  useEffect(() => {
    let id = 0;
    const loop = (t: number) => {
      ref.current(t);
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, []);
}

/** Keeps a canvas's backing store matched to its CSS size × devicePixelRatio. */
export function useHiDpiCanvas() {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const size = useRef({ w: 0, h: 0, dpr: 1 });
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const update = () => {
      const r = c.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      size.current = { w: r.width, h: r.height, dpr };
      c.width = Math.max(1, Math.round(r.width * dpr));
      c.height = Math.max(1, Math.round(r.height * dpr));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(c);
    return () => ro.disconnect();
  }, []);
  /** Returns a context already scaled to CSS pixels, plus the CSS size. */
  const begin = () => {
    const c = ref.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return null;
    const { w, h, dpr } = size.current;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  };
  return { ref, begin };
}

export const DECK_COLORS = ['#38b6ff', '#ff7a3d'];
export const HOT_CUE_COLORS = ['#ff3b5c', '#ff9f1c', '#ffe14d', '#3ddc84', '#2ec5ff', '#5c7cff', '#b45cff', '#ff5cc8'];

export function formatTime(seconds: number, tenths = true): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return tenths ? `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}` : `${String(m).padStart(2, '0')}:${String(Math.floor(s)).padStart(2, '0')}`;
}

export function gainToDb(g: number): number {
  return g > 1e-6 ? 20 * Math.log10(g) : -120;
}

/** setPointerCapture that never throws (it does for pointers the browser deems inactive). */
export function capturePointer(el: Element, pointerId: number): void {
  try {
    el.setPointerCapture(pointerId);
  } catch {
    /* capture is an enhancement only */
  }
}
