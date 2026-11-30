// Structure-, energy- and key-aware planning (pure planner, no audio).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compatibility, plan, recommend, type DeckSnapshot } from '../src/ai/planner.ts';
import type { Section } from '../src/analysis/structure.ts';

const SR = 48000;
const sec = (bpm: number, first: number, spec: [number, number, Section['label']][]): Section[] =>
  spec.map(([a, b, label]) => ({ start: first + (a * 240) / bpm, end: first + (b * 240) / bpm, startBar: a, bars: b - a, label, energy: label === 'drop' ? 1 : 0.5 }));

const outDeck = (extra: Partial<DeckSnapshot> = {}): DeckSnapshot => ({
  deck: 0, loaded: true, playing: true, position: 100, duration: 240, gridBpm: 124, firstBeat: 0.1, tempo: 1, cue: 0,
  hotCues: new Array(8).fill(-1), loopActive: false, confidence: 1, keyShift: 0, energy: 6, key: 'Am',
  sections: sec(124, 0.1, [[0, 16, 'intro'], [16, 48, 'chorus'], [48, 56, 'breakdown'], [56, 96, 'drop'], [96, 120, 'outro']]),
  ...extra,
});
const inDeck = (extra: Partial<DeckSnapshot> = {}): DeckSnapshot => ({
  deck: 1, loaded: true, playing: false, position: 0, duration: 260, gridBpm: 128, firstBeat: 0.3, tempo: 1, cue: 0,
  hotCues: new Array(8).fill(-1), loopActive: false, confidence: 1, keyShift: 0, energy: 7, key: 'Em',
  sections: sec(128, 0.3, [[0, 16, 'intro'], [16, 32, 'drop'], [32, 40, 'breakdown'], [40, 64, 'drop'], [64, 80, 'outro']]),
  ...extra,
});

test('phrase matching: the incoming drop lands exactly as the transition ends', () => {
  const p = plan({ frame: 0, sampleRate: SR, out: outDeck(), in: inDeck(), style: 'classic', bars: 8, start: 'nextPhrase', crossfader: -1 });
  const inBar = 240 / 128;
  assert.ok(Math.abs(p.inEntry - (0.3 + 8 * inBar)) < 1e-6, `entry ${p.inEntry} (bar 9)`);
  // the drop (bar 16) is reached after 8 bars of the incoming at matched tempo = 8 outgoing bars
  const dropReachedIn = ((16 * inBar + 0.3 - p.inEntry) / p.inTempo);
  assert.ok(Math.abs(dropReachedIn - p.duration) < 1e-6, `drop arrives ${dropReachedIn.toFixed(3)} s after start, transition ${p.duration.toFixed(3)} s`);
  assert.ok(p.summary.some((l) => l.includes('drop lands')), p.summary.join(' | '));
});

test('long intro: 16-bar blend over a 16-bar intro starts at bar 1', () => {
  const p = plan({ frame: 0, sampleRate: SR, out: outDeck(), in: inDeck(), style: 'classic', bars: 16, start: 'nextPhrase', crossfader: -1 });
  assert.ok(Math.abs(p.inEntry - 0.3) < 1e-6);
});

test('build up & drop enters on the detected drop', () => {
  const p = plan({ frame: 0, sampleRate: SR, out: outDeck(), in: inDeck(), style: 'buildup', start: 'nextPhrase', crossfader: -1 });
  assert.ok(Math.abs(p.inEntry - (0.3 + 16 * (240 / 128))) < 1e-6, `entry ${p.inEntry}`);
});

test('outro start mode starts on the detected outro (cut lands on it for echo)', () => {
  const o = outDeck();
  const outroStart = 0.1 + 96 * (240 / 124);
  const p = plan({ frame: 0, sampleRate: SR, out: o, in: inDeck(), style: 'classic', bars: 16, start: 'outro', crossfader: -1 });
  assert.ok(Math.abs(p.startIn - (outroStart - o.position)) < 1e-6, `start ${p.startIn}`);
  const e = plan({ frame: 0, sampleRate: SR, out: o, in: inDeck(), style: 'echo', bars: 2, start: 'outro', crossfader: -1 });
  assert.ok(Math.abs(e.startIn + e.duration - (outroStart - o.position)) < 1e-6, 'echo cut on the outro downbeat');
});

test('energy-aware recommendations', () => {
  const up = recommend(outDeck({ energy: 5 }), inDeck({ energy: 8 }));
  assert.equal(up.style, 'buildup', up.reasons.join(' | '));
  const down = recommend(outDeck({ energy: 8 }), inDeck({ energy: 4, sections: undefined }));
  assert.equal(down.style, 'smooth', down.reasons.join(' | '));
  assert.equal(down.bars, 32);
});

test('keys are compared as they sound (key shift applied)', () => {
  const c = compatibility(outDeck({ key: 'Am' }), inDeck({ key: 'Bbm', keyShift: -1 }));
  assert.equal(c.key!.relation, 'same key');
  const raw = compatibility(outDeck({ key: 'Am' }), inDeck({ key: 'Bbm' }));
  assert.ok(raw.key!.score < 0.6 && raw.key!.relation.includes('semitone') && raw.key!.suggestShift === -1, `${raw.key!.relation}, fix ${raw.key!.suggestShift}`);
});

test('stems: blends swap vocals on the middle downbeat', async () => {
  const { DeckCommand } = await import('../src/engine/protocol.generated.ts');
  const p = plan({ frame: 0, sampleRate: SR, out: outDeck({ stemsReady: true }), in: inDeck({ stemsReady: true }), style: 'classic', bars: 8, start: 'nextPhrase', crossfader: -1 });
  const mute = p.prepare.find((c) => c.kind === 'deck' && c.target === 1 && c.cmd === DeckCommand.SetStemGain);
  assert.ok(mute && mute.a === 0 && mute.b === 0, 'incoming vocals muted at the start');
  const swaps = p.events.filter((e) => e.cmd === DeckCommand.SetStemGain && e.label.includes('vocals') && !e.label.includes('reset'));
  assert.equal(swaps.length, 2);
  assert.equal(swaps[0].frame, swaps[1].frame, 'both vocal changes on the same frame');
  const barFrames = (240 / 124) * SR;
  assert.ok(Math.abs(swaps[0].frame - (p.startFrame + 4 * barFrames)) <= 1, 'swap at bar 5 of an 8-bar transition');
  const none = plan({ frame: 0, sampleRate: SR, out: outDeck(), in: inDeck(), style: 'classic', bars: 8, start: 'nextPhrase', crossfader: -1 });
  assert.ok(!none.events.some((e) => e.cmd === DeckCommand.SetStemGain), 'no stem automation without stems');
});
