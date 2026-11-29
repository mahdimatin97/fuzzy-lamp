// Integration test of the WebAssembly engine binary through the exact TypeScript wrapper
// used by the AudioWorklet (WasmEngine + chunked TrackUpload), rendering in 128-frame
// quanta like the browser does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TrackUpload, WasmEngine } from '../src/engine/WasmEngine.ts';
import { DeckCommand, MixerCommand } from '../src/engine/protocol.generated.ts';
import { analyzeWaveform } from '../src/analysis/waveform.ts';

const SR = 48000;
const bytes = readFileSync(new URL('../public/engine/hdj-engine.wasm', import.meta.url));

function sine(seconds: number, hz: number, amp = 0.5): [Float32Array, Float32Array] {
  const n = Math.round(seconds * SR);
  const l = new Float32Array(n);
  for (let i = 0; i < n; i++) l[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR);
  return [l, l.slice()];
}

function load(engine: WasmEngine, deck: number, [l, r]: [Float32Array, Float32Array]) {
  const up = new TrackUpload(engine, deck, 1, l, r, SR);
  assert.ok(up.ok, 'track allocated');
  let steps = 0;
  while (!up.step(96_000)) steps++;
  return steps;
}

function render(engine: WasmEngine, seconds: number): Float32Array {
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 128) {
    engine.render(128);
    out.set(engine.output(0).subarray(0, Math.min(128, n - i)), i);
  }
  return out;
}

function goertzel(x: Float32Array, from: number, to: number, hz: number): number {
  const w = (2 * Math.PI * hz) / SR, c = 2 * Math.cos(w);
  let s1 = 0, s2 = 0;
  const n = to - from;
  for (let i = 0; i < n; i++) {
    const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    const s0 = x[from + i] * win + c * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return (s1 * s1 + s2 * s2 - c * s1 * s2) / (n * n);
}

function dominant(x: Float32Array, from: number, to: number, lo: number, hi: number): number {
  let best = lo, bp = -1;
  for (let f = lo; f <= hi; f += 0.5) {
    const p = goertzel(x, from, to, f);
    if (p > bp) { bp = p; best = f; }
  }
  return best;
}

test('wasm engine: two decks mix simultaneously (TEST 1/10)', () => {
  const e = WasmEngine.fromBytes(bytes, SR);
  const steps = load(e, 0, sine(30, 440));
  assert.ok(steps > 5, 'long tracks upload over many quanta (non-blocking)');
  load(e, 1, sine(30, 660));
  e.deckCommand(0, DeckCommand.Play);
  e.deckCommand(1, DeckCommand.Play);
  const out = render(e, 2);
  const a = goertzel(out, SR, 2 * SR, 440), b = goertzel(out, SR, 2 * SR, 660);
  assert.ok(a > 1e-3 && b > 1e-3, `both tones present ${a} ${b}`);
  const t = e.deckTelemetry(0);
  assert.equal(t.playing, true);
  assert.ok(Math.abs(t.position - 2) < 0.01, `position ${t.position}`);
});

test('wasm engine: tempo without pitch, key without tempo (TEST 2/3)', () => {
  const e = WasmEngine.fromBytes(bytes, SR);
  load(e, 1, sine(30, 440));
  e.mixerCommand(MixerCommand.Crossfader, 0, 1);
  e.deckCommand(1, DeckCommand.SetTempo, 1.2);
  e.deckCommand(1, DeckCommand.Play);
  let out = render(e, 3);
  assert.ok(Math.abs(dominant(out, SR, 3 * SR, 380, 520) - 440) <= 1, 'pitch unchanged at +20% tempo');
  assert.ok(Math.abs(e.deckTelemetry(1).position - 3.6) < 0.01, 'advanced 1.2x');
  assert.equal(e.deckTelemetry(1).voice, 'stretch');

  e.deckCommand(1, DeckCommand.SetTempo, 1.0);
  e.deckCommand(1, DeckCommand.SetKeyShift, 3);
  render(e, 0.5); // a live rate change is heard after the stretcher latency (~90 ms)
  const p0 = e.deckTelemetry(1).position;
  out = render(e, 3);
  const f = dominant(out, SR, 3 * SR, 480, 570);
  const cents = 1200 * Math.log2(f / (440 * 2 ** (3 / 12)));
  // Signalsmith Stretch is within ~10 cents on pure sines (see docs/LIMITATIONS.md)
  assert.ok(Math.abs(cents) <= 10, `key +3 => ${f} Hz (${cents.toFixed(1)} cents)`);
  assert.ok(Math.abs(e.deckTelemetry(1).position - p0 - 3) < 0.01, 'tempo unchanged by key shift');
});

test('wasm engine: mixer telemetry and limiter', () => {
  const e = WasmEngine.fromBytes(bytes, SR);
  load(e, 0, sine(10, 100, 1));
  load(e, 1, sine(10, 150, 1));
  e.mixerCommand(MixerCommand.MasterLevel, 0, 1);
  e.deckCommand(0, DeckCommand.Play);
  e.deckCommand(1, DeckCommand.Play);
  const out = render(e, 1);
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  assert.ok(peak <= 10 ** (-0.3 / 20) + 1e-6, `peak ${peak}`);
  const m = e.mixerTelemetry();
  assert.equal(m.clipped, true);
  assert.ok(m.limiterGain < 0.6);
  assert.ok(m.channelPeak[0][0] > 0.99);
  const m2 = e.mixerTelemetry();
  assert.equal(m2.masterPeak[0], 0, 'meters reset after read');
});

test('wasm engine: hot cues, cue, loops via protocol', () => {
  const e = WasmEngine.fromBytes(bytes, SR);
  load(e, 0, sine(30, 220));
  e.deckCommand(0, DeckCommand.SetHotCue, 2, 10.5);
  e.deckCommand(0, DeckCommand.HotCue, 2);
  render(e, 0.5);
  let t = e.deckTelemetry(0);
  assert.equal(t.hotCues[2], 10.5);
  assert.ok(t.playing && Math.abs(t.position - 11) < 0.01, `hot cue jump+play ${t.position}`);
  e.deckCommand(0, DeckCommand.SetLoop, 12, 12.5, 1);
  render(e, 2);
  t = e.deckTelemetry(0);
  assert.ok(t.loopActive && t.position >= 12 && t.position < 12.5, `looping ${t.position}`);
  e.deckCommand(0, DeckCommand.Pause);
  render(e, 0.1);
  assert.equal(e.deckTelemetry(0).playing, false);
});

test('waveform analysis summarises bands', () => {
  const [l, r] = sine(2, 100);
  const wf = analyzeWaveform(l, r, SR);
  assert.equal(wf.length, 300);
  assert.ok(wf.low[150] > wf.high[150] * 5, 'low-frequency tone lands in the low band');
});
