// ACCEPTANCE TEST 7: Smart transitions executed by the real WASM engine (offline), all 10 styles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TrackUpload, WasmEngine } from '../src/engine/WasmEngine.ts';
import { DeckCommand, MixerCommand } from '../src/engine/protocol.generated.ts';
import { executePlan, plan, recommend, STYLES, type TransitionStyle } from '../src/ai/planner.ts';
import { wasmSnapshot, wasmTarget } from '../src/ai/wasmTarget.ts';
import { keyCompatibility, parseKey, suggestKeyShift } from '../src/ai/camelot.ts';

const SR = 44100;
const bytes = readFileSync(new URL('../public/engine/hdj-engine.wasm', import.meta.url));

function track(bpm: number, seconds: number, bassHz: number, chord: number[]): Float32Array {
  const n = Math.round(seconds * SR);
  const x = new Float32Array(n);
  const beat = 60 / bpm;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const ph = t % beat;
    const kick = Math.exp(-ph * 20) * Math.sin(2 * Math.PI * (50 + 90 * Math.exp(-ph * 40)) * ph);
    const off = (t + beat / 2) % beat;
    const bass = 0.25 * Math.sin(2 * Math.PI * bassHz * t) * Math.exp(-off * 6);
    let c = 0;
    for (const f of chord) c += Math.sin(2 * Math.PI * f * t);
    x[i] = 0.4 * kick + bass + 0.05 * c;
  }
  return x;
}

const A = track(124, 120, 55, [220, 277.2]);
const B = track(128, 120, 82.4, [329.6, 392]);

function setup() {
  const e = WasmEngine.fromBytes(bytes, SR);
  for (const [d, x] of [[0, A], [1, B]] as const) {
    const up = new TrackUpload(e, d, d + 1, x, x, SR);
    while (!up.step(1 << 20));
  }
  e.deckCommand(0, DeckCommand.SetBeatGrid, 124, 0);
  e.deckCommand(1, DeckCommand.SetBeatGrid, 128, 0);
  e.deckCommand(0, DeckCommand.Seek, 10.3);
  e.deckCommand(0, DeckCommand.Play);
  e.mixerCommand(MixerCommand.Crossfader, 0, -1);
  return e;
}

function renderSeconds(e: WasmEngine, seconds: number, onBlock?: (frame: number) => void): Float32Array {
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1024) {
    const k = Math.min(1024, n - i);
    onBlock?.(e.frame);
    e.render(k);
    out.set(e.output(0).subarray(0, k), i);
  }
  return out;
}

function power(x: Float32Array, from: number, to: number, hz: number): number {
  const a = Math.max(0, Math.round(from * SR)), b = Math.min(x.length, Math.round(to * SR));
  const w = (2 * Math.PI * hz) / SR, c = 2 * Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = a; i < b; i++) {
    const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i - a)) / (b - a - 1));
    const s0 = x[i] * win + c * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return (s1 * s1 + s2 * s2 - c * s1 * s2) / ((b - a) * (b - a));
}

for (const s of STYLES) {
  test(`smart transition: ${s.name}`, () => {
    const e = setup();
    renderSeconds(e, 1.0);
    const p = plan({
      frame: e.frame,
      sampleRate: SR,
      out: wasmSnapshot(e, 0),
      in: wasmSnapshot(e, 1),
      style: s.id as TransitionStyle,
      bars: s.id === 'long' ? 16 : undefined,
      start: 'nextPhrase',
      crossfader: -1,
    });
    executePlan(wasmTarget(e), p);
    const t0 = e.frame;
    const startSec = (p.startFrame - t0) / SR;
    const total = (p.endFrame - t0) / SR + 2;
    let atStart = null as { a: number; b: number } | null;
    let phaseErr = 0;
    let minLimiter = 1;
    const out = renderSeconds(e, total, (f) => {
      const ta = e.deckTelemetry(0), tb = e.deckTelemetry(1);
      if (!atStart && tb.playing && ta.playing) atStart = { a: ta.beats, b: tb.beats };
      if (tb.synced && ta.playing && tb.playing && f > p.startFrame + 1.5 * SR) phaseErr = Math.max(phaseErr, Math.abs(tb.phaseError));
      minLimiter = Math.min(minLimiter, e.mixerTelemetry().limiterGain);
    });
    const ta = e.deckTelemetry(0), tb = e.deckTelemetry(1), m = e.mixerTelemetry();

    // incoming tempo matched to the outgoing BPM
    assert.ok(Math.abs(p.inTempo - 124 / 128) < 1e-9, `tempo ${p.inTempo}`);
    // the start lands on an 8-bar phrase of the outgoing track
    const outBeatsAtStart = ((10.3 + 1.0 + (p.startFrame - (t0 - SR)) / SR - 1.0) * 124) / 60;
    assert.ok(Math.abs(outBeatsAtStart / 32 - Math.round(outBeatsAtStart / 32)) < 0.01, `phrase start (beat ${outBeatsAtStart.toFixed(2)})`);
    if (s.id === 'manual') {
      assert.equal(ta.playing, true, 'manual: outgoing untouched');
      assert.equal(tb.playing, false, 'manual: incoming only prepared');
      assert.ok(tb.synced && Math.abs(tb.tempo - 124 / 128) < 1e-9 && Math.abs(tb.position) < 0.01, 'manual: incoming synced and cued at bar 1');
      return;
    }
    assert.equal(ta.playing, false, 'outgoing stopped at the end');
    assert.equal(tb.playing, true, 'incoming playing');
    assert.ok(m.crossfader > 0.99, `crossfader on the incoming side (${m.crossfader})`);
    assert.ok(atStart, 'incoming started');
    // bars aligned: outgoing beats − incoming beats ≡ 0 (mod 4)
    const d = (((atStart!.a - atStart!.b) % 4) + 4) % 4;
    assert.ok(Math.min(d, 4 - d) < 0.06, `bars aligned (offset ${Math.min(d, 4 - d).toFixed(3)} beats)`);
    if (p.duration > 4) assert.ok(phaseErr < 0.03, `beats stay phase-locked during the overlap (max ${(phaseErr * 100).toFixed(1)} % of a beat)`);
    // only the new track in the final second
    const end = out.length / SR;
    const newC = power(out, end - 1, end, 329.6), oldC = power(out, end - 1, end, 220);
    assert.ok(newC > 1e-5 && newC > oldC * 100, `only the incoming track remains (new ${newC.toExponential(2)}, old ${oldC.toExponential(2)})`);
    // no heavy limiting: the transition keeps a sane gain structure
    assert.ok(minLimiter > 0.5, `limiter reduction ${(20 * Math.log10(minLimiter)).toFixed(1)} dB`);
    // EQ styles: never both basses at full level at once
    if (['classic', 'bassswap', 'long'].includes(s.id)) {
      const beat = 60 / 124;
      let both = 0;
      for (let t = startSec; t < startSec + p.duration; t += beat) {
        const a = power(out, t, t + beat, 55), b = power(out, t, t + beat, 82.4);
        const ref = Math.max(a, b);
        if (ref > 1e-5 && Math.min(a, b) > ref * 0.25) both++;
      }
      assert.ok(both <= 1, `bass overlap in ${both} beats`);
    }
    console.log(`    ${s.name}: start ${startSec.toFixed(2)} s, ${p.bars} bars, limiter ${(20 * Math.log10(minLimiter)).toFixed(1)} dB`);
  });
}

test('recommendation and Camelot logic', () => {
  const am = parseKey('Am')!, em = parseKey('Em')!, c = parseKey('C')!, fsharp = parseKey('F#')!;
  assert.equal(`${am.number}${am.letter}`, '8A');
  assert.equal(`${c.number}${c.letter}`, '8B');
  assert.equal(`${parseKey('12B')!.name}`, 'E');
  assert.equal(keyCompatibility(am, em)!.relation, 'adjacent (+1)');
  assert.equal(keyCompatibility(am, c)!.relation, 'relative major/minor');
  assert.ok(keyCompatibility(c, fsharp)!.score < 0.5, 'tritone clashes');
  const fix = suggestKeyShift(c, parseKey('C#')!)!;
  assert.equal(fix.semitones, -1, 'C# shifted down one semitone matches C');
  const e = setup();
  const r = recommend(wasmSnapshot(e, 0, { key: 'Am' }), wasmSnapshot(e, 1, { key: 'Em' }));
  assert.ok(['classic', 'long'].includes(r.style) && r.confidence > 0.6, `${r.style} ${r.confidence}`);
  const far = recommend(wasmSnapshot(e, 0), { ...wasmSnapshot(e, 1), gridBpm: 90 });
  assert.equal(far.style, 'echo', 'large tempo gap -> echo out');
});
