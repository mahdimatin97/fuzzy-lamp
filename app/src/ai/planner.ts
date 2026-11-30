// Smart Transition planner. Pure TypeScript (UI, preview worker and tests use it).
//
// Given a snapshot of the outgoing and incoming decks it decides WHEN the transition starts
// (beat-aligned on a bar or 8-bar phrase of the outgoing track), WHERE the incoming track
// enters (a downbeat: memory cue, hot cue A for drops, or bar 1), at what TEMPO (sync to the
// outgoing BPM, ×2/½ allowed) and HOW (one of 10 styles) — and compiles that into
//   prepare  : commands executed immediately (sync, cue, EQ kills, crossfader assign),
//   events   : deck commands on exact engine frames (play / pause / sync off),
//   lanes    : mixer/tempo automation on the engine clock.
// Everything executes inside the audio engine, so the result is sample-accurate.

import { DeckCommand, MixerCommand } from '../engine/protocol.generated.ts';
import { keyCompatibility, parseKey, shiftKey, suggestKeyShift, type CamelotKey, type KeyCompatibility } from './camelot.ts';
import type { Section } from '../analysis/structure.ts';

export type TransitionStyle = 'smooth' | 'classic' | 'beatsync' | 'bassswap' | 'filter' | 'echo' | 'buildup' | 'cut' | 'long' | 'manual';
export type StartMode = 'nextBar' | 'nextPhrase' | 'outro' | { atSeconds: number };
export type AutomationLevel = 'assisted' | 'semi' | 'full';

export const STYLES: { id: TransitionStyle; name: string; bars: number; description: string }[] = [
  { id: 'smooth', name: 'Smooth Blend', bars: 16, description: 'S-curve crossfade, outgoing bass eases down in the second half' },
  { id: 'classic', name: 'Classic DJ Mix', bars: 16, description: 'Incoming without bass, bass swap on the middle downbeat, then fade out' },
  { id: 'beatsync', name: 'Beat Sync Mix', bars: 8, description: 'Tight beat-locked equal-power blend with mids dipped to keep it clean' },
  { id: 'bassswap', name: 'Bass Swap', bars: 8, description: 'Both tracks up, basses swapped exactly on a downbeat' },
  { id: 'filter', name: 'Filter Sweep', bars: 8, description: 'Outgoing high-pass sweep while the incoming low-pass opens' },
  { id: 'echo', name: 'Echo Out', bars: 2, description: 'Outgoing fed into a 3/4-beat echo, cut on the downbeat, tail rings out' },
  { id: 'buildup', name: 'Build Up & Drop', bars: 8, description: 'Outgoing filter + echo riser, then cut straight into the incoming drop' },
  { id: 'cut', name: 'Quick Cut', bars: 0, description: 'Instant switch on the downbeat' },
  { id: 'long', name: 'Long Blend', bars: 32, description: 'Long layered blend with bass swap, then the new track glides to its own tempo' },
  { id: 'manual', name: 'Custom Manual', bars: 0, description: 'AI prepares (sync, cue, tempo); you perform the transition' },
];

export interface DeckSnapshot {
  deck: number;
  loaded: boolean;
  playing: boolean;
  position: number; // seconds heard at `frame`
  duration: number;
  gridBpm: number; // 0 = none
  firstBeat: number;
  tempo: number;
  cue: number;
  hotCues: number[];
  loopActive: boolean;
  confidence: number; // beat-grid confidence 0..1
  key?: string | null; // detected key (or tag key)
  keySource?: 'detected' | 'tag' | null;
  keyShift: number;
  energy?: number; // 1..10
  sections?: Section[];
  stemsReady?: boolean; // separated stems available (Phase 7): enables vocal swaps
}

export interface PlanRequest {
  frame: number; // engine frame of the snapshot
  sampleRate: number;
  out: DeckSnapshot;
  in: DeckSnapshot;
  style: TransitionStyle;
  bars?: number; // transition length in bars of the outgoing track
  seconds?: number; // custom length (snapped to whole beats)
  start: StartMode;
  crossfader: number; // current crossfader position
  prepSeconds?: number; // minimum time before the transition starts (default 1.5 s)
  applyKeyShift?: boolean; // apply the suggested key shift to the incoming deck
}

export interface PlanEvent {
  frame: number;
  deck: number;
  cmd: number;
  a?: number;
  b?: number;
  c?: number;
  label: string;
}

export interface PlanLane {
  param: number;
  channel: number;
  start: number; // engine frame
  end: number;
  from: number;
  to: number;
  curve: 0 | 1 | 2;
}

export interface PlanCommand {
  kind: 'deck' | 'mixer';
  target: number; // deck or mixer channel
  cmd: number;
  a?: number;
  b?: number;
  c?: number;
  value?: number;
}

export interface TransitionPlan {
  style: TransitionStyle;
  startFrame: number; // transition start (engine frame)
  endFrame: number; // everything finished (engine frame)
  startIn: number; // seconds from the snapshot
  duration: number; // seconds of the audible transition
  bars: number;
  outBpm: number; // effective outgoing BPM
  inTempo: number; // tempo ratio applied to the incoming deck
  inEntry: number; // seconds in the incoming track where it enters
  keyShift: number; // semitones applied to the incoming deck
  prepare: PlanCommand[];
  events: PlanEvent[];
  lanes: PlanLane[];
  summary: string[];
  warnings: string[];
}

export interface Compatibility {
  bpm: { outBpm: number; inBpm: number; tempoChange: number; score: number; multiplier: number } | null;
  key: (KeyCompatibility & { outKey: CamelotKey | null; inKey: CamelotKey | null; suggestShift: number }) | null;
  energy: { out: number; in: number; diff: number; score: number } | null;
  grid: number; // min grid confidence
}

export interface Recommendation {
  style: TransitionStyle;
  bars: number;
  confidence: number; // 0..1
  reasons: string[];
  compatibility: Compatibility;
}

// ---------------------------------------------------------------- analysis of the pair

const firstSection = (d: DeckSnapshot, label: string): Section | null => d.sections?.find((x) => x.label === label) ?? null;
/** First "main" section of a track (after the intro): where the energy arrives. */
const mainSection = (d: DeckSnapshot): Section | null =>
  d.sections?.find((x) => ['drop', 'chorus'].includes(x.label)) ?? d.sections?.find((x) => x.label !== 'intro') ?? null;

export function compatibility(out: DeckSnapshot, inc: DeckSnapshot): Compatibility {
  let bpm: Compatibility['bpm'] = null;
  if (out.gridBpm > 0 && inc.gridBpm > 0) {
    const outBpm = out.gridBpm * out.tempo;
    let m = 1;
    for (const c of [0.5, 2]) if (Math.abs(Math.log2((outBpm * c) / inc.gridBpm)) < Math.abs(Math.log2((outBpm * m) / inc.gridBpm))) m = c;
    const ratio = (outBpm * m) / inc.gridBpm;
    const change = (ratio - 1) * 100;
    const score = Math.max(0, 1 - Math.max(0, Math.abs(change) - 2) / 10); // ≤2 % perfect, ≥12 % poor
    bpm = { outBpm, inBpm: inc.gridBpm, tempoChange: change, score, multiplier: m };
  }
  // keys as they sound now (each deck's key shift applied)
  const outParsed = parseKey(out.key ?? null), inParsed = parseKey(inc.key ?? null);
  const outKey = outParsed && out.keyShift ? shiftKey(outParsed, Math.round(out.keyShift)) : outParsed;
  const inKeyRaw = inParsed && inc.keyShift ? shiftKey(inParsed, Math.round(inc.keyShift)) : inParsed;
  let key: Compatibility['key'] = null;
  if (outKey && inKeyRaw) {
    const base = keyCompatibility(outKey, inKeyRaw)!;
    const sug = suggestKeyShift(outKey, inKeyRaw);
    key = { ...base, outKey, inKey: inKeyRaw, suggestShift: sug && sug.compat.score > base.score + 0.2 ? sug.semitones : 0 };
  }
  let energy: Compatibility['energy'] = null;
  if (out.energy !== undefined && inc.energy !== undefined) {
    const diff = inc.energy - out.energy;
    energy = { out: out.energy, in: inc.energy, diff, score: Math.max(0, 1 - Math.max(0, Math.abs(diff) - 1) / 5) };
  }
  return { bpm, key, energy, grid: Math.min(out.confidence, inc.confidence) };
}

/** Rule-based recommendation (Phase 6 adds energy and phrase structure). */
export function recommend(out: DeckSnapshot, inc: DeckSnapshot): Recommendation {
  const c = compatibility(out, inc);
  const reasons: string[] = [];
  const remaining = out.duration - out.position;
  const outBpm = c.bpm?.outBpm ?? 120;
  const barSec = (4 * 60) / outBpm;
  let style: TransitionStyle = 'classic';
  let bars = 16;
  if (!c.bpm) {
    style = 'echo';
    bars = 2;
    reasons.push('no beat grid on one deck: avoid beat-matched overlap');
  } else if (Math.abs(c.bpm.tempoChange) > 8) {
    style = 'echo';
    bars = 2;
    reasons.push(`tempo gap ${c.bpm.tempoChange.toFixed(1)} %: short echo-out instead of a long stretched blend`);
  } else if (c.grid < 0.5) {
    style = 'filter';
    bars = 8;
    reasons.push('low beat-grid confidence: short filtered blend hides small drifts');
  } else if (c.key && c.key.score < 0.5) {
    style = 'bassswap';
    bars = 8;
    reasons.push(`keys clash (${c.key.relation}): keep the overlap short and swap on a downbeat`);
  } else if ((inc.hotCues[0] >= 0 || firstSection(inc, 'drop')) && Math.abs(c.bpm.tempoChange) < 4 && (c.energy ? c.energy.diff >= 2 : inc.hotCues[0] >= 0)) {
    style = 'buildup';
    bars = 8;
    reasons.push(
      inc.hotCues[0] >= 0 ? 'incoming has hot cue A: build up and drop into it' : `energy rises (${c.energy!.out}→${c.energy!.in}): build up and drop into the incoming drop`,
    );
  } else if (c.energy && c.energy.diff <= -3) {
    style = 'smooth';
    bars = 32;
    reasons.push(`energy drops (${c.energy.out}→${c.energy.in}): long smooth blend to bring the floor down gently`);
  } else {
    style = 'classic';
    bars = 16;
    reasons.push('compatible tempo and grid: classic EQ blend with bass swap');
    if (c.key && c.key.score >= 0.85) {
      style = 'long';
      bars = 32;
      reasons.push(`harmonic match (${c.key.relation}): long layered blend`);
    }
  }
  if (bars * barSec > remaining - barSec * 2) {
    const fit = Math.max(0, Math.floor((remaining - barSec * 2) / barSec));
    const allowed = [32, 16, 8, 4, 2].find((b) => b <= fit) ?? 0;
    if (allowed === 0) {
      style = 'cut';
      bars = 0;
      reasons.push('outgoing track nearly over: quick cut');
    } else if (allowed < bars) {
      bars = allowed;
      reasons.push(`shortened to ${allowed} bars to finish before the track ends`);
    }
  }
  const factors = [c.bpm?.score ?? 0.3, Math.max(0.2, c.grid), c.key ? 0.5 + 0.5 * c.key.score : 0.8, c.energy ? 0.6 + 0.4 * c.energy.score : 0.85];
  const confidence = factors.reduce((a, b) => a * b, 1) ** (1 / factors.length);
  return { style, bars, confidence, reasons, compatibility: c };
}

// ---------------------------------------------------------------- plan

export function plan(req: PlanRequest): TransitionPlan {
  const { out, sampleRate: sr } = req;
  const inc = req.in;
  const warnings: string[] = [];
  const summary: string[] = [];
  if (!out.loaded || !inc.loaded) throw new Error('both decks need a track');
  if (out.gridBpm <= 0 || inc.gridBpm <= 0) throw new Error('both decks need a beat grid (analyse or tap the tempo)');
  if (!out.playing) warnings.push('outgoing deck is not playing: timing assumes it starts now');
  if (out.loopActive) warnings.push('outgoing deck is looping: exit the loop for phrase-accurate timing');

  const comp = compatibility(out, inc);
  const outBpm = comp.bpm!.outBpm;
  const m = comp.bpm!.multiplier;
  const inTempo = (outBpm * m) / inc.gridBpm;
  if (inTempo < 0.5 || inTempo > 2) throw new Error('tempo difference too large to sync');
  if (Math.abs(inTempo - 1) > 0.08) warnings.push(`incoming tempo changes by ${((inTempo - 1) * 100).toFixed(1)} % (key lock keeps its pitch)`);

  const rate = Math.max(out.tempo, 1e-3);
  const beatSec = 60 / outBpm; // seconds of output time per outgoing beat
  const barSec = 4 * beatSec;
  const styleInfo = STYLES.find((s) => s.id === req.style)!;
  let bars = req.bars ?? styleInfo.bars;
  let duration = bars * barSec;
  if (req.seconds !== undefined && req.style !== 'cut' && req.style !== 'manual') {
    const beats = Math.max(1, Math.round(req.seconds / beatSec));
    duration = beats * beatSec;
    bars = beats / 4;
  }
  if (req.style === 'cut' || req.style === 'manual') {
    duration = 0;
    bars = 0;
  }

  // --- when: outgoing beat position -> next bar / phrase boundary at least `prep` ahead
  const prep = req.prepSeconds ?? 1.5;
  const outBeatsNow = (out.position - out.firstBeat) / (60 / out.gridBpm);
  const timeToBeat = (beat: number) => ((beat - outBeatsNow) * (60 / out.gridBpm)) / rate; // output seconds
  const remaining = (out.duration - out.position) / rate;
  const leadIn = req.style === 'echo' || req.style === 'buildup' ? duration : 0; // cut happens at the end
  let startIn: number;
  if (typeof req.start === 'object') {
    startIn = req.start.atSeconds;
  } else {
    const unit = req.start === 'nextBar' ? 4 : 32; // beats
    let k = Math.ceil((outBeatsNow + (prep * rate) / (60 / out.gridBpm)) / unit) * unit;
    startIn = timeToBeat(k);
    const outro = out.sections?.find((x) => x.label === 'outro');
    if (req.start === 'outro' && outro) {
      // Phrase matching: start where the outgoing track's outro begins (for echo / build-up the
      // cut lands on the outro, so the lead-in starts `duration` earlier).
      const tOutro = (outro.start - out.position) / rate;
      const t = tOutro - leadIn;
      if (t >= prep && t + duration <= remaining) {
        startIn = t;
        summary.push(`starts on the outgoing outro (bar ${outro.startBar + 1})`);
      } else warnings.push('the outgoing outro is too close or too short: using the latest phrase that fits');
    }
    if (req.start === 'outro' && !summary.some((l) => l.includes('outro'))) {
      // latest phrase boundary that still finishes 2 bars before the outgoing track ends
      const latest = remaining - (duration - 0) - 2 * barSec;
      let kk = k;
      while (timeToBeat(kk + unit) <= latest) kk += unit;
      if (timeToBeat(kk) <= latest) {
        k = kk;
        startIn = timeToBeat(k);
      } else warnings.push('not enough track left for an outro start: starting at the next phrase');
    }
  }
  if (startIn + duration > remaining + 0.01 && req.style !== 'manual') {
    warnings.push('transition would run past the end of the outgoing track');
  }
  const F = (seconds: number) => Math.round(req.frame + seconds * sr);
  const T = startIn; // transition start (seconds from snapshot)
  const cutAt = T + leadIn; // for echo/buildup the incoming enters at the end of the lead-in
  const D = duration;

  // --- where: incoming entry on a downbeat
  const inBeat = 60 / inc.gridBpm;
  const inBar = 4 * inBeat;
  const snapDown = (t: number) => inc.firstBeat + Math.max(0, Math.round((t - inc.firstBeat) / inBar)) * inBar;
  let entry: number;
  const blendStyles: TransitionStyle[] = ['smooth', 'classic', 'beatsync', 'bassswap', 'filter', 'long'];
  const main = mainSection(inc);
  const drop = firstSection(inc, 'drop');
  if (req.style === 'buildup' && inc.hotCues[0] >= 0) {
    entry = snapDown(inc.hotCues[0]);
    summary.push(`incoming enters at hot cue A (drop) ${entry.toFixed(2)} s`);
  } else if (req.style === 'buildup' && drop) {
    entry = snapDown(drop.start);
    summary.push(`incoming enters straight on its drop (bar ${drop.startBar + 1})`);
  } else if (inc.cue > 0.05) {
    entry = snapDown(inc.cue);
    summary.push(`incoming enters at its cue point, bar-aligned ${entry.toFixed(2)} s`);
  } else if (blendStyles.includes(req.style) && main && main.start > inc.firstBeat) {
    // Phrase matching: start the incoming so its main section (drop/chorus) arrives exactly when
    // the transition ends — its intro is what gets mixed in.
    const lead = bars * inBar; // incoming track seconds covered by the transition
    entry = Math.max(inc.firstBeat, inc.firstBeat + Math.round((main.start - lead - inc.firstBeat) / inBar) * inBar);
    summary.push(
      entry > inc.firstBeat + 0.01
        ? `incoming ${main.label} lands as the transition ends (enters at bar ${Math.round((entry - inc.firstBeat) / inBar) + 1})`
        : `incoming intro mixed in from bar 1; its ${main.label} follows at bar ${main.startBar + 1}`,
    );
  } else {
    entry = inc.firstBeat;
    summary.push(`incoming enters at bar 1 (${entry.toFixed(2)} s)`);
  }
  if (inc.playing) {
    warnings.push('incoming deck is already playing: it is mixed from where it is (no cue jump)');
  }

  // --- key
  let keyShift = inc.keyShift;
  if (req.applyKeyShift && comp.key && comp.key.suggestShift !== 0) {
    keyShift = inc.keyShift + comp.key.suggestShift;
    summary.push(`key shift ${comp.key.suggestShift > 0 ? '+' : ''}${comp.key.suggestShift} st on the incoming deck for a harmonic match`);
  }

  // --- how
  const o = out.deck, n = inc.deck;
  const xOut = o === 0 ? -1 : 1;
  const xIn = n === 0 ? -1 : 1;
  const prepare: PlanCommand[] = [];
  const events: PlanEvent[] = [];
  const lanes: PlanLane[] = [];
  const deckCmd = (target: number, cmd: number, a = 0, b = 0, c = 0) => prepare.push({ kind: 'deck', target, cmd, a, b, c });
  const mix = (target: number, cmd: number, value: number) => prepare.push({ kind: 'mixer', target, cmd, value });
  const ev = (t: number, deck: number, cmd: number, label: string, a = 0, b = 0) => events.push({ frame: F(t), deck, cmd, a, b, label });
  const lane = (param: number, channel: number, t0: number, t1: number, from: number, to: number, curve: 0 | 1 | 2 = 1) =>
    lanes.push({ param, channel, start: F(t0), end: F(Math.max(t0, t1)), from, to, curve });

  // prepare: the outgoing deck leads, the incoming follows its tempo and beat phase
  deckCmd(o, DeckCommand.SetSync, 0);
  deckCmd(n, DeckCommand.SetSync, 1);
  if (keyShift !== inc.keyShift) deckCmd(n, DeckCommand.SetKeyShift, keyShift);
  if (!inc.playing) deckCmd(n, DeckCommand.Seek, entry);
  mix(o, MixerCommand.Assign, o === 0 ? 0 : 2);
  mix(n, MixerCommand.Assign, n === 0 ? 0 : 2);
  mix(0, MixerCommand.CrossfaderCurve, req.style === 'cut' ? 2 : 0);
  mix(n, MixerCommand.ChannelFader, 1);
  mix(n, MixerCommand.Trim, 0);
  mix(n, MixerCommand.EqLow, 0);
  mix(n, MixerCommand.EqMid, 0);
  mix(n, MixerCommand.EqHigh, 0);
  mix(n, MixerCommand.Filter, 0);
  mix(n, MixerCommand.EchoSend, 0);
  // bring the crossfader to the outgoing side before the start (the incoming is still silent)
  const xfPrepEnd = Math.max(0.05, Math.min(1, T - 0.05));
  if (Math.abs(req.crossfader - xOut) > 0.001 && req.style !== 'manual') lane(MixerCommand.Crossfader, 0, 0, xfPrepEnd, req.crossfader, xOut, 1);

  const playIn = (t: number) => {
    if (!inc.playing) ev(t, n, DeckCommand.Play, 'incoming plays');
  };
  const stopOut = (t: number) => ev(t, o, DeckCommand.Pause, 'outgoing stops');
  const resetOut = (t: number) => {
    for (const p of [MixerCommand.EqLow, MixerCommand.EqMid, MixerCommand.EqHigh, MixerCommand.Filter, MixerCommand.EchoSend])
      lane(p, o, t, t, 0, 0, 2);
  };
  let endT = T + D;

  switch (req.style) {
    case 'smooth':
      playIn(T);
      lane(MixerCommand.Crossfader, 0, T, T + D, xOut, xIn, 1);
      lane(MixerCommand.EqLow, o, T + D / 2, T + D, 0, -12, 0);
      stopOut(T + D + 0.05);
      resetOut(T + D + 0.1);
      break;
    case 'classic': {
      mix(n, MixerCommand.EqLow, -60);
      playIn(T);
      const swap = T + Math.round(bars / 2) * barSec;
      lane(MixerCommand.Crossfader, 0, T, T + D / 4, xOut, 0, 1);
      lane(MixerCommand.EqLow, o, swap, swap, 0, -60, 2);
      lane(MixerCommand.EqLow, n, swap, swap, -60, 0, 2);
      lane(MixerCommand.Crossfader, 0, T + (3 * D) / 4, T + D, 0, xIn, 1);
      stopOut(T + D + 0.05);
      resetOut(T + D + 0.1);
      summary.push(`bass swap on the downbeat at bar ${Math.round(bars / 2) + 1} of the transition`);
      break;
    }
    case 'beatsync':
      playIn(T);
      lane(MixerCommand.Crossfader, 0, T, T + D, xOut, xIn, 0);
      lane(MixerCommand.EqMid, o, T, T + D / 2, 0, -4, 1);
      lane(MixerCommand.EqMid, n, T, T + 0.01, -4, -4, 2);
      lane(MixerCommand.EqMid, n, T + D / 2, T + D, -4, 0, 1);
      stopOut(T + D + 0.05);
      resetOut(T + D + 0.1);
      break;
    case 'bassswap': {
      mix(n, MixerCommand.EqLow, -60);
      playIn(T);
      const swap = T + Math.round(bars / 2) * barSec;
      lane(MixerCommand.Crossfader, 0, T, T + barSec, xOut, 0, 1);
      lane(MixerCommand.EqLow, o, swap, swap, 0, -60, 2);
      lane(MixerCommand.EqLow, n, swap, swap, -60, 0, 2);
      lane(MixerCommand.Crossfader, 0, T + D - barSec, T + D, 0, xIn, 1);
      stopOut(T + D + 0.05);
      resetOut(T + D + 0.1);
      summary.push(`basses swapped exactly at bar ${Math.round(bars / 2) + 1}`);
      break;
    }
    case 'filter':
      mix(n, MixerCommand.Filter, -0.75);
      playIn(T);
      lane(MixerCommand.Filter, o, T, T + D, 0, 0.75, 1);
      lane(MixerCommand.Filter, n, T, T + D, -0.75, 0, 1);
      lane(MixerCommand.Crossfader, 0, T + 0.4 * D, T + 0.6 * D, xOut, xIn, 1);
      stopOut(T + D + 0.05);
      resetOut(T + D + 0.1);
      break;
    case 'echo': {
      mix(o, MixerCommand.EchoBeats, 0.75);
      mix(o, MixerCommand.EchoFeedback, 0.55);
      lane(MixerCommand.EchoSend, o, Math.max(T, cutAt - barSec), cutAt, 0, 0.9, 0);
      lane(MixerCommand.EchoSend, o, cutAt, cutAt, 0, 0, 2);
      lane(MixerCommand.Crossfader, 0, cutAt, cutAt, xOut, xIn, 2);
      playIn(cutAt);
      stopOut(cutAt + 0.05);
      endT = cutAt + 4 * barSec; // the tail rings for a few bars
      resetOut(endT);
      summary.push('echo tail (3/4 beat, ping-pong) rings out after the cut');
      break;
    }
    case 'buildup': {
      mix(o, MixerCommand.EchoBeats, 0.25);
      mix(o, MixerCommand.EchoFeedback, 0.6);
      lane(MixerCommand.Filter, o, T, cutAt, 0, 0.65, 1);
      lane(MixerCommand.EchoSend, o, Math.max(T, cutAt - barSec), cutAt, 0, 0.7, 0);
      lane(MixerCommand.EchoSend, o, cutAt, cutAt, 0, 0, 2);
      lane(MixerCommand.Crossfader, 0, cutAt, cutAt, xOut, xIn, 2);
      playIn(cutAt);
      stopOut(cutAt + 0.05);
      endT = cutAt + 2 * barSec;
      resetOut(endT);
      summary.push('filter + 1/4-beat echo riser, then drop on the downbeat');
      break;
    }
    case 'cut':
      lane(MixerCommand.Crossfader, 0, T, T, xOut, xIn, 2);
      playIn(T);
      stopOut(T + 0.05);
      endT = T + 0.1;
      resetOut(endT);
      break;
    case 'long': {
      mix(n, MixerCommand.EqLow, -60);
      playIn(T);
      const swap = T + Math.round(bars / 2) * barSec;
      lane(MixerCommand.Crossfader, 0, T, T + 0.4 * D, xOut, 0, 1);
      lane(MixerCommand.EqLow, o, swap, swap, 0, -60, 2);
      lane(MixerCommand.EqLow, n, swap, swap, -60, 0, 2);
      lane(MixerCommand.Crossfader, 0, T + 0.55 * D, T + 0.7 * D, 0, xIn, 1);
      stopOut(T + 0.7 * D + 0.05);
      resetOut(T + 0.7 * D + 0.1);
      if (Math.abs(inTempo - 1) > 0.002) {
        // the new track glides back to its own tempo once it plays alone
        ev(T + 0.72 * D, n, DeckCommand.SetSync, 'incoming leaves sync', 0);
        lane(MixerCommand.DeckTempo, n, T + 0.75 * D, T + D, inTempo, 1, 1);
        summary.push(`incoming glides from ${((inTempo - 1) * 100).toFixed(1)} % back to its own tempo`);
      }
      break;
    }
    case 'manual':
      summary.push('prepared: incoming synced and cued — perform the transition with the mixer');
      break;
  }
  // Stems (Phase 7): when both decks are separated, vocals never overlap — the incoming vocal
  // stem stays muted until the swap point, where the outgoing vocal drops out.
  const vocalStyles: TransitionStyle[] = ['smooth', 'classic', 'beatsync', 'bassswap', 'filter', 'long'];
  if (out.stemsReady && inc.stemsReady && vocalStyles.includes(req.style)) {
    const swapAt = T + Math.max(1, Math.round(bars / 2)) * barSec;
    deckCmd(o, DeckCommand.SetStemsEnabled, 1);
    deckCmd(n, DeckCommand.SetStemsEnabled, 1);
    deckCmd(n, DeckCommand.SetStemGain, 0, 0);
    ev(swapAt, o, DeckCommand.SetStemGain, 'outgoing vocals out', 0, 0);
    ev(swapAt, n, DeckCommand.SetStemGain, 'incoming vocals in', 0, 1);
    ev(endT + 0.15, o, DeckCommand.SetStemGain, 'reset outgoing vocals', 0, 1);
    summary.push(`vocal swap on the downbeat at bar ${Math.max(1, Math.round(bars / 2)) + 1} (stems): never two vocals at once`);
  }
  if (req.style !== 'manual' && !(req.style === 'long' && Math.abs(inTempo - 1) > 0.002)) {
    ev(endT + 0.02, n, DeckCommand.SetSync, 'incoming becomes the master', 0);
  }

  summary.unshift(
    `${styleInfo.name}${bars ? `, ${bars} bars (${D.toFixed(1)} s)` : ''} starting in ${T.toFixed(1)} s` +
      `${typeof req.start === 'string' ? ` (${req.start === 'nextBar' ? 'next bar' : req.start === 'nextPhrase' ? 'next 8-bar phrase' : 'outro'})` : ''}`,
    `incoming tempo ${((inTempo - 1) * 100).toFixed(2)} % → ${(inc.gridBpm * inTempo).toFixed(1)} BPM${m !== 1 ? ` (${m === 2 ? 'double' : 'half'}-time match)` : ''}`,
  );
  return {
    style: req.style,
    startFrame: F(T),
    endFrame: F(endT + 0.3), // after the last reset lane / sync-off event
    startIn: T,
    duration: D + leadIn * 0,
    bars,
    outBpm,
    inTempo,
    inEntry: entry,
    keyShift,
    prepare,
    events: events.sort((a, b) => a.frame - b.frame),
    lanes,
    summary,
    warnings,
  };
}

// ---------------------------------------------------------------- execution

/** Anything that can execute a plan: the live engine client, the offline preview engine, tests. */
export interface PlanTarget {
  deckCommand(deck: number, cmd: number, a: number, b: number, c: number): void;
  mixerCommand(cmd: number, channel: number, value: number): void;
  /** Absolute engine frames. */
  automate(lanes: PlanLane[]): void;
  schedule(events: PlanEvent[]): void;
}

export function executePlan(target: PlanTarget, p: TransitionPlan): void {
  for (const c of p.prepare) {
    if (c.kind === 'deck') target.deckCommand(c.target, c.cmd, c.a ?? 0, c.b ?? 0, c.c ?? 0);
    else target.mixerCommand(c.cmd, c.target, c.value ?? 0);
  }
  target.automate(p.lanes);
  target.schedule(p.events);
}
