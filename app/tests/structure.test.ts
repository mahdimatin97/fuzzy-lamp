// Song-structure and energy analysis on synthetic arrangements with known sections.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeStructure, type SectionLabel } from '../src/analysis/structure.ts';

const SR = 44100;
function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
}
type Part = { bars: number; kick?: number; hats?: number; bass?: number; pad?: number; riser?: boolean; snareRoll?: boolean };

function arrange(bpm: number, parts: Part[], first = 0.2): { x: Float32Array; bounds: number[] } {
  const beat = 60 / bpm, bar = 4 * beat;
  const total = parts.reduce((a, p) => a + p.bars, 0);
  const n = Math.round((first + total * bar + 0.5) * SR);
  const x = new Float32Array(n);
  const rand = rng(3);
  const bounds: number[] = [];
  let b0 = 0;
  for (const p of parts) {
    bounds.push(b0);
    for (let bb = 0; bb < p.bars; bb++) {
      const tBar = first + (b0 + bb) * bar;
      const progress = (bb + 1) / p.bars;
      const s0 = Math.round(tBar * SR), s1 = Math.round((tBar + bar) * SR);
      for (let i = s0; i < s1 && i < n; i++) {
        const t = i / SR, tb = (t - first) % beat;
        let v = 0;
        if (p.kick) v += p.kick * Math.exp(-tb * 20) * Math.sin(2 * Math.PI * (50 + 80 * Math.exp(-tb * 40)) * tb);
        if (p.hats) v += p.hats * Math.exp(-((tb + beat / 2) % beat) * 60) * rand();
        if (p.bass) v += p.bass * Math.sin(2 * Math.PI * 55 * t) * (0.6 + 0.4 * Math.exp(-((tb + beat / 2) % beat) * 5));
        if (p.pad) v += p.pad * (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * 277.2 * t) + Math.sin(2 * Math.PI * 329.6 * t)) / 3;
        if (p.riser) v += 0.25 * progress * progress * rand();
        if (p.snareRoll) {
          const div = progress > 0.5 ? beat / 4 : beat / 2;
          v += 0.3 * progress * Math.exp(-((t - first) % div) * 40) * rand();
        }
        x[i] = v;
      }
    }
    b0 += p.bars;
  }
  bounds.push(b0);
  return { x, bounds };
}

test('structure: EDM arrangement (intro, main, breakdown, build-up, drop, outro)', () => {
  const { x, bounds } = arrange(124, [
    { bars: 16, kick: 0.6, hats: 0.1 },
    { bars: 16, kick: 0.6, hats: 0.1, bass: 0.3, pad: 0.12 },
    { bars: 8, pad: 0.2 },
    { bars: 8, pad: 0.2, riser: true, snareRoll: true },
    { bars: 16, kick: 0.7, hats: 0.12, bass: 0.4, pad: 0.15 },
    { bars: 16, kick: 0.6, hats: 0.1 },
  ]);
  const r = analyzeStructure(x, x, SR, { bpm: 124, firstBeat: 0.2 })!;
  const got = r.sections.map((s) => `${s.startBar}:${s.label}`).join(' ');
  console.log(`    ${got} · energy ${r.energyLevel}/10`);
  assert.deepEqual(r.sections.map((s) => s.startBar), bounds.slice(0, -1), `boundaries ${got}`);
  const labels = r.sections.map((s) => s.label);
  assert.equal(labels[0], 'intro');
  assert.ok(['chorus', 'verse'].includes(labels[1]), `main section: ${labels[1]}`);
  assert.equal(labels[2], 'breakdown');
  assert.equal(labels[3], 'buildup');
  assert.equal(labels[4], 'drop');
  assert.equal(labels[5], 'outro');
  assert.ok(r.sections[4].energy >= r.sections[1].energy, 'drop is the energy peak');
});

test('structure: verse/chorus song without breakdown', () => {
  const { x, bounds } = arrange(100, [
    { bars: 8, kick: 0.4, pad: 0.08 },
    { bars: 8, kick: 0.5, hats: 0.06, bass: 0.15, pad: 0.08 },
    { bars: 8, kick: 0.7, hats: 0.14, bass: 0.35, pad: 0.2 },
    { bars: 8, kick: 0.5, hats: 0.06, bass: 0.15, pad: 0.08 },
    { bars: 8, kick: 0.7, hats: 0.14, bass: 0.35, pad: 0.2 },
    { bars: 8, kick: 0.4, pad: 0.08 },
  ], 0.5);
  const r = analyzeStructure(x, x, SR, { bpm: 100, firstBeat: 0.5 })!;
  const got = r.sections.map((s) => `${s.startBar}:${s.label}`).join(' ');
  console.log(`    ${got} · energy ${r.energyLevel}/10`);
  assert.deepEqual(r.sections.map((s) => s.startBar), bounds.slice(0, -1), `boundaries ${got}`);
  const L = r.sections.map((s) => s.label) as SectionLabel[];
  assert.equal(L[0], 'intro');
  assert.equal(L[2], 'chorus');
  assert.equal(L[4], 'chorus');
  assert.equal(L[1], 'verse');
  assert.equal(L[3], 'verse');
  assert.equal(L[5], 'outro');
});

test('energy level: quiet ambient vs loud bright track', () => {
  const quiet = arrange(90, [{ bars: 32, pad: 0.03 }]).x;
  const loud = arrange(128, [{ bars: 32, kick: 0.9, hats: 0.4, bass: 0.5, pad: 0.2 }]).x;
  const q = analyzeStructure(quiet, quiet, SR, { bpm: 90, firstBeat: 0.2 })!;
  const l = analyzeStructure(loud, loud, SR, { bpm: 128, firstBeat: 0.2 })!;
  assert.ok(q.energyLevel <= 3 && l.energyLevel >= 7, `quiet ${q.energyLevel}, loud ${l.energyLevel}`);
});
