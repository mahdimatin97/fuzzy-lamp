// Beat-grid analysis on synthetic tracks with known tempo, phase and downbeat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeBeats } from '../src/analysis/beats.ts';

let SR = 44100;

function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
}

interface Pattern {
  bpm: number;
  firstDownbeat: number; // seconds
  seconds: number;
  // per 16th-step (0..15 in a bar) events
  kick: number[];
  snare?: number[];
  hat?: number[];
  barAccent?: boolean; // extra sub-bass hit on beat 1 of each bar
  noise?: number;
}

function render(p: Pattern): [Float32Array, Float32Array] {
  const n = Math.round(p.seconds * SR);
  const l = new Float32Array(n);
  const rand = rng(7);
  const step = 60 / p.bpm / 4;
  const add = (t0: number, dur: number, fn: (t: number) => number) => {
    const a = Math.round(t0 * SR), b = Math.min(n, a + Math.round(dur * SR));
    for (let i = Math.max(0, a); i < b; i++) l[i] += fn((i - a) / SR);
  };
  for (let s = -64; ; s++) {
    const t = p.firstDownbeat + s * step;
    if (t >= p.seconds) break;
    if (t < 0) continue;
    const pos = ((s % 16) + 16) % 16;
    if (p.kick.includes(pos)) add(t, 0.25, (x) => 0.8 * Math.exp(-x * 18) * Math.sin(2 * Math.PI * (45 + 100 * Math.exp(-x * 35)) * x));
    if (p.barAccent && pos === 0) add(t, 0.4, (x) => 0.5 * Math.exp(-x * 6) * Math.sin(2 * Math.PI * 41 * x));
    if (p.snare?.includes(pos)) add(t, 0.15, (x) => 0.35 * Math.exp(-x * 25) * (rand() + 0.5 * Math.sin(2 * Math.PI * 190 * x)));
    if (p.hat?.includes(pos)) add(t, 0.05, (x) => 0.12 * Math.exp(-x * 80) * rand());
  }
  // sustained pad so the signal is never just percussion
  for (let i = 0; i < n; i++) l[i] += 0.05 * Math.sin((2 * Math.PI * 220 * i) / SR) + (p.noise ?? 0) * rand();
  return [l, l];
}

const cases: { name: string; p: Pattern; downbeat: boolean }[] = [
  { name: 'house 124', downbeat: true, p: { bpm: 124, firstDownbeat: 0.337, seconds: 60, kick: [0, 4, 8, 12], snare: [4, 12], hat: [2, 6, 10, 14], barAccent: true } },
  { name: 'techno 132 + noise', downbeat: true, p: { bpm: 132, firstDownbeat: 1.01, seconds: 60, kick: [0, 4, 8, 12], hat: [2, 6, 10, 14], barAccent: true, noise: 0.03 } },
  { name: 'hip-hop 90', downbeat: false, p: { bpm: 90, firstDownbeat: 0.5, seconds: 60, kick: [0, 7, 10], snare: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14] } },
  { name: 'drum & bass 174', downbeat: false, p: { bpm: 174, firstDownbeat: 0.2, seconds: 60, kick: [0, 10], snare: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14] } },
  { name: 'intro offset 100', downbeat: true, p: { bpm: 100, firstDownbeat: 4.444, seconds: 60, kick: [0, 4, 8, 12], hat: [2, 6, 10, 14], barAccent: true } },
  { name: 'fractional 122.5', downbeat: true, p: { bpm: 122.5, firstDownbeat: 0.11, seconds: 90, kick: [0, 4, 8, 12], snare: [4, 12], hat: [2, 6, 10, 14], barAccent: true } },
];

for (const c of cases) {
  test(`beat grid: ${c.name}`, () => {
    const [l, r] = render(c.p);
    const t0 = performance.now();
    const g = analyzeBeats(l, r, SR);
    const ms = performance.now() - t0;
    assert.ok(g, 'grid found');
    assert.ok(Math.abs(g.bpm - c.p.bpm) < 0.05, `bpm ${g.bpm} (expected ${c.p.bpm}; candidates ${JSON.stringify(g.candidates)})`);
    const beat = 60 / c.p.bpm;
    // phase error against the true beat grid
    let d = (((g.firstBeat - c.p.firstDownbeat) % beat) + beat) % beat;
    d = Math.min(d, beat - d);
    assert.ok(d < 0.01, `grid offset error ${(d * 1000).toFixed(1)} ms (first beat ${g.firstBeat.toFixed(4)})`);
    if (c.downbeat) {
      const bar = 4 * beat;
      let db = (((g.firstBeat - c.p.firstDownbeat) % bar) + bar) % bar;
      db = Math.min(db, bar - db);
      assert.ok(db < 0.01, `downbeat on bar start (off by ${(db / beat).toFixed(2)} beats)`);
    }
    assert.ok(g.firstBeat >= 0 && g.firstBeat < 4 * beat + 0.01, 'first beat within the first bar');
    assert.ok(g.confidence > 0.4, `confidence ${g.confidence}`);
    assert.ok(ms < 4000, `analysis took ${ms.toFixed(0)} ms`);
    console.log(`    ${c.name}: ${g.bpm} BPM, first ${g.firstBeat.toFixed(3)} s, conf ${g.confidence}, ${ms.toFixed(0)} ms`);
  });
}

test('beat grid: 48 kHz source', () => {
  SR = 48000;
  try {
    const p: Pattern = { bpm: 126, firstDownbeat: 0.73, seconds: 45, kick: [0, 4, 8, 12], snare: [4, 12], hat: [2, 6, 10, 14], barAccent: true };
    const [l, r] = render(p);
    const g = analyzeBeats(l, r, SR)!;
    const beat = 60 / 126;
    let d = (((g.firstBeat - p.firstDownbeat) % (4 * beat)) + 4 * beat) % (4 * beat);
    d = Math.min(d, 4 * beat - d);
    assert.equal(g.bpm, 126);
    assert.ok(d < 0.01, `downbeat/grid error ${(d * 1000).toFixed(1)} ms at 48 kHz`);
  } finally {
    SR = 44100;
  }
});

test('beat grid: silence and noise give no confident grid', () => {
  const n = SR * 20;
  assert.equal(analyzeBeats(new Float32Array(n), new Float32Array(n), SR), null);
  const rand = rng(3);
  const noise = new Float32Array(n).map(() => 0.2 * rand());
  const g = analyzeBeats(noise, noise, SR);
  assert.ok(!g || g.confidence < 0.4, `noise confidence ${g?.confidence}`);
});
