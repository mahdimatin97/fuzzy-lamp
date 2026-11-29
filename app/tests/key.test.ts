// Key detection on synthetic tracks: chord progressions with bass and drums, several keys,
// both modes, and a detuned recording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectKey } from '../src/analysis/key.ts';
import { camelotLabel, parseKey } from '../src/ai/camelot.ts';

const SR = 44100;
const NOTE: Record<string, number> = { C: 0, 'C#': 1, D: 2, Eb: 3, E: 4, F: 5, 'F#': 6, G: 7, Ab: 8, A: 9, Bb: 10, B: 11 };

function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
}

// chords as [root pitch class, minor?] over 2 s each; triads + bass + kick/hat noise
function song(chords: [number, boolean][], seconds: number, tuneCents = 0, drums = true): Float32Array {
  const n = Math.round(seconds * SR);
  const x = new Float32Array(n);
  const rand = rng(11);
  const tune = Math.pow(2, tuneCents / 1200);
  const hz = (midi: number) => 440 * tune * Math.pow(2, (midi - 69) / 12);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const [root, minor] = chords[Math.floor(t / 2) % chords.length];
    const r = 60 + root;
    const notes = [r, r + (minor ? 3 : 4), r + 7, r + 12];
    let v = 0;
    for (const m of notes) v += 0.08 * Math.sin(2 * Math.PI * hz(m) * t) + 0.02 * Math.sin(4 * Math.PI * hz(m) * t);
    v += 0.18 * Math.sin(2 * Math.PI * hz(r - 24) * t); // bass
    if (drums) {
      const ph = t % 0.5;
      v += 0.5 * Math.exp(-ph * 20) * Math.sin(2 * Math.PI * (50 + 80 * Math.exp(-ph * 40)) * ph);
      const hp = (t + 0.25) % 0.5;
      v += 0.08 * Math.exp(-hp * 60) * rand();
    }
    x[i] = v;
  }
  return x;
}

const cases: { name: string; expect: string; chords: [string, boolean][]; tune?: number; drums?: boolean }[] = [
  { name: 'A minor (Am Am F G)', expect: 'Am', chords: [['A', true], ['A', true], ['F', false], ['G', false]] },
  { name: 'A minor harmonic (Am Dm Am E)', expect: 'Am', chords: [['A', true], ['D', true], ['A', true], ['E', false]] },
  { name: 'C major (C G Am F)', expect: 'C', chords: [['C', false], ['G', false], ['A', true], ['F', false]] },
  { name: 'F# minor (F#m F#m D E)', expect: 'F#m', chords: [['F#', true], ['F#', true], ['D', false], ['E', false]] },
  { name: 'Eb major (Eb Bb Cm Ab)', expect: 'Eb', chords: [['Eb', false], ['Bb', false], ['C', true], ['Ab', false]] },
  { name: 'D minor, i-iv-v (Dm Gm Am Dm)', expect: 'Dm', chords: [['D', true], ['G', true], ['A', true], ['D', true]] },
  { name: 'G minor detuned +35 cents', expect: 'Gm', chords: [['G', true], ['G', true], ['Eb', false], ['F', false]], tune: 35 },
  { name: 'E major without drums', expect: 'E', chords: [['E', false], ['B', false], ['C#', true], ['A', false]], drums: false },
];

for (const c of cases) {
  test(`key: ${c.name}`, () => {
    const x = song(c.chords.map(([n, m]) => [NOTE[n], m]), 40, c.tune ?? 0, c.drums ?? true);
    const t0 = performance.now();
    const r = detectKey(x, x, SR)!;
    const ms = performance.now() - t0;
    const want = parseKey(c.expect)!;
    assert.equal(camelotLabel(r.key), camelotLabel(want), `detected ${r.key.name} (${camelotLabel(r.key)}), expected ${c.expect}; chroma ${r.chroma.join(' ')}`);
    assert.ok(r.confidence > 0.25, `confidence ${r.confidence}`);
    if (c.tune) assert.ok(Math.abs(r.tuningCents - c.tune) <= 4, `tuning ${r.tuningCents} cents`);
    console.log(`    ${c.name}: ${r.key.name} ${camelotLabel(r.key)} conf ${r.confidence} tuning ${r.tuningCents}c ${ms.toFixed(0)} ms`);
  });
}

test('key: drums only give low confidence', () => {
  const n = SR * 30;
  const rand = rng(5);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR, ph = t % 0.5;
    x[i] = 0.6 * Math.exp(-ph * 20) * Math.sin(2 * Math.PI * (50 + 80 * Math.exp(-ph * 40)) * ph) + 0.1 * Math.exp(-((t + 0.25) % 0.5) * 60) * rand();
  }
  const r = detectKey(x, x, SR);
  assert.ok(!r || r.confidence < 0.35, `confidence ${r?.confidence}`);
});
