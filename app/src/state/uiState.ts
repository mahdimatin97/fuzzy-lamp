// Control-surface state. Physical controls (faders, knobs) are the source of truth for
// their own position — they update instantly here and send the value to the engine —
// while displays (positions, meters, loop/cue state) come from engine telemetry.
import { engine } from '../engine/EngineClient.ts';
import { MixerCommand } from '../engine/protocol.generated.ts';
import { NUM_DECKS } from '../engine/types.ts';
import { createStore } from './store.ts';

export type TempoRange = 8 | 16 | 50;

export interface ImportedFile {
  id: number;
  file: File;
  addedAt: number;
}

export interface UiState {
  tempoRange: TempoRange[];
  tempoPct: number[];
  keyShift: number[];
  keyLock: boolean[];
  channelFader: number[];
  channelCut: boolean[];
  crossfader: number;
  master: number;
  trim: number[]; // dB
  eq: [number, number, number][]; // knob dB (low, mid, high)
  eqKill: [boolean, boolean, boolean][];
  filter: number[];
  cue: boolean[];
  assign: number[]; // 0 A, 1 THRU, 2 B
  crossfaderCurve: number;
  headphoneLevel: number;
  cueMix: number;
  files: ImportedFile[];
  settingsOpen: boolean;
  bottomExpanded: boolean;
  jogMode: ('vinyl' | 'nudge')[];
  trackBpm: (number | null)[]; // original BPM of the loaded track (mirror of the engine beat grid)
  bpmSource: ('auto' | 'tag' | 'tap' | 'edit' | null)[];
  bpmMin: number;
  bpmMax: number;
  stretchQuality: 0 | 1;
}

export const ui = createStore<UiState>({
  tempoRange: [8, 8],
  tempoPct: [0, 0],
  keyShift: [0, 0],
  keyLock: [true, true],
  channelFader: [1, 1],
  channelCut: [false, false],
  crossfader: 0,
  master: 0.8,
  trim: [0, 0],
  eq: [[0, 0, 0], [0, 0, 0]],
  eqKill: [[false, false, false], [false, false, false]],
  filter: [0, 0],
  cue: [false, false],
  assign: [0, 2],
  crossfaderCurve: 0,
  headphoneLevel: 0.8,
  cueMix: 0,
  files: [],
  settingsOpen: false,
  bottomExpanded: false,
  jogMode: ['vinyl', 'vinyl'],
  trackBpm: [null, null],
  bpmSource: [null, null],
  bpmMin: 60,
  bpmMax: 200,
  stretchQuality: 0,
});

const tapTimes: number[][] = Array.from({ length: 2 }, () => []);

const setAt = <T,>(arr: T[], i: number, v: T) => arr.map((x, j) => (j === i ? v : x));

export const actions = {
  setTempoPct(deck: number, pct: number) {
    const st = ui.get();
    const range = st.tempoRange[deck];
    pct = Math.max(-range, Math.min(range, pct));
    // Keep the playing BPM inside the configured limits when the track BPM is known.
    const bpm = st.trackBpm[deck];
    if (bpm) pct = Math.max((st.bpmMin / bpm - 1) * 100, Math.min((st.bpmMax / bpm - 1) * 100, pct));
    ui.set((s) => ({ tempoPct: setAt(s.tempoPct, deck, pct) }));
    engine.setTempo(deck, 1 + pct / 100);
  },
  setTempoRange(deck: number, range: TempoRange) {
    ui.set((s) => ({ tempoRange: setAt(s.tempoRange, deck, range) }));
    actions.setTempoPct(deck, ui.get().tempoPct[deck]); // clamp into the new range
  },
  setKeyShift(deck: number, semis: number) {
    semis = Math.max(-12, Math.min(12, Math.round(semis)));
    ui.set((s) => ({ keyShift: setAt(s.keyShift, deck, semis) }));
    engine.setKeyShift(deck, semis);
  },
  setKeyLock(deck: number, on: boolean) {
    ui.set((s) => ({ keyLock: setAt(s.keyLock, deck, on) }));
    engine.setKeyLock(deck, on);
  },
  setChannelFader(deck: number, v: number) {
    ui.set((s) => ({ channelFader: setAt(s.channelFader, deck, v) }));
    engine.setChannelFader(deck, v);
  },
  setCut(deck: number, on: boolean) {
    ui.set((s) => ({ channelCut: setAt(s.channelCut, deck, on) }));
    engine.setChannelMute(deck, on);
  },
  setCrossfader(v: number) {
    ui.set({ crossfader: v });
    engine.setCrossfader(v);
  },
  setMaster(v: number) {
    ui.set({ master: v });
    engine.setMasterLevel(v);
  },
  setTrim(deck: number, db: number) {
    ui.set((s) => ({ trim: setAt(s.trim, deck, db) }));
    engine.setTrim(deck, db);
  },
  setEq(deck: number, band: 0 | 1 | 2, db: number) {
    ui.set((s) => ({ eq: setAt(s.eq, deck, setAt(s.eq[deck], band, db) as [number, number, number]) }));
    if (!ui.get().eqKill[deck][band]) engine.setEq(deck, band, db);
  },
  toggleKill(deck: number, band: 0 | 1 | 2) {
    const kill = !ui.get().eqKill[deck][band];
    ui.set((s) => ({ eqKill: setAt(s.eqKill, deck, setAt(s.eqKill[deck], band, kill) as [boolean, boolean, boolean]) }));
    engine.setEq(deck, band, kill ? -60 : ui.get().eq[deck][band]);
  },
  setFilter(deck: number, x: number) {
    ui.set((s) => ({ filter: setAt(s.filter, deck, x) }));
    engine.setFilter(deck, x);
  },
  setCue(deck: number, on: boolean) {
    ui.set((s) => ({ cue: setAt(s.cue, deck, on) }));
    engine.setCue(deck, on);
  },
  setAssign(deck: number, side: number) {
    ui.set((s) => ({ assign: setAt(s.assign, deck, side) }));
    engine.setAssign(deck, side);
  },
  setCrossfaderCurve(curve: number) {
    ui.set({ crossfaderCurve: curve });
    engine.setCrossfaderCurve(curve);
  },
  setHeadphoneLevel(v: number) {
    ui.set({ headphoneLevel: v });
    engine.setHeadphoneLevel(v);
  },
  setCueMix(v: number) {
    ui.set({ cueMix: v });
    engine.setCueMix(v);
  },
  setJogMode(deck: number, mode: 'vinyl' | 'nudge') {
    ui.set((s) => ({ jogMode: setAt(s.jogMode, deck, mode) }));
  },
  /** Sets the track BPM as a beat grid in the engine (keeps the current downbeat if any). */
  setTrackBpm(deck: number, bpm: number | null, source: 'tag' | 'tap' | 'edit' | null) {
    const g = engine.store.get().decks[deck].grid;
    engine.setBeatGrid(deck, bpm ? { bpm, firstBeat: g?.firstBeat ?? 0, beatsPerBar: 4, confidence: g?.confidence ?? 1 } : null, source);
  },
  /** Grid editing: move the grid by `seconds` (positive = later). */
  gridShift(deck: number, seconds: number) {
    const g = engine.store.get().decks[deck].grid;
    if (!g) return;
    const bar = (4 * 60) / g.bpm;
    const first = (((g.firstBeat + seconds) % bar) + bar) % bar;
    engine.setBeatGrid(deck, { ...g, firstBeat: first }, 'edit');
  },
  /** Grid editing: x2 / x0.5 the BPM (fixes half/double-tempo detections). */
  gridScale(deck: number, factor: number) {
    const g = engine.store.get().decks[deck].grid;
    if (!g) return;
    const bpm = Math.round(g.bpm * factor * 1000) / 1000;
    if (bpm < 20 || bpm > 400) return;
    engine.setBeatGrid(deck, { ...g, bpm }, 'edit');
  },
  /** Grid editing: the beat at the current playhead becomes the first beat of a bar. */
  setDownbeatHere(deck: number) {
    const g = engine.store.get().decks[deck].grid;
    if (!g) return;
    const pos = engine.livePosition(deck);
    const beat = 60 / g.bpm, bar = 4 * beat;
    // snap to the nearest beat of the current grid, then make it a bar start
    const nearest = g.firstBeat + Math.round((pos - g.firstBeat) / beat) * beat;
    const first = ((nearest % bar) + bar) % bar;
    engine.setBeatGrid(deck, { ...g, firstBeat: first }, 'edit');
  },
  setQuantize(deck: number, on: boolean) {
    engine.setQuantize(deck, on);
  },
  setSync(deck: number, on: boolean) {
    engine.setSync(deck, on);
  },
  /** Sets the tempo so the deck plays at `bpm` (needs a known track BPM); picks a fader range that fits. */
  setTargetBpm(deck: number, bpm: number): boolean {
    const st = ui.get();
    const original = st.trackBpm[deck];
    if (!original || !Number.isFinite(bpm)) return false;
    bpm = Math.max(st.bpmMin, Math.min(st.bpmMax, bpm));
    const pct = Math.max(-50, Math.min(50, (bpm / original - 1) * 100));
    const range = ([8, 16, 50] as TempoRange[]).find((r) => Math.abs(pct) <= r) ?? 50;
    if (range > st.tempoRange[deck]) ui.set((s) => ({ tempoRange: setAt(s.tempoRange, deck, range) }));
    actions.setTempoPct(deck, pct);
    return true;
  },
  /** Tap tempo: call on every tap; after 4 taps the track BPM is derived (corrected for the current tempo). */
  tap(deck: number): number | null {
    const now = performance.now();
    const taps = tapTimes[deck];
    if (taps.length && now - taps[taps.length - 1] > 2000) taps.length = 0;
    taps.push(now);
    if (taps.length > 9) taps.shift();
    if (taps.length < 4) return null;
    const intervals = taps.slice(1).map((t, i) => t - taps[i]).sort((a, b) => a - b);
    const median = intervals[Math.floor(intervals.length / 2)];
    const heardBpm = 60000 / median;
    const rate = 1 + ui.get().tempoPct[deck] / 100;
    const original = Math.round((heardBpm / rate) * 10) / 10;
    actions.setTrackBpm(deck, original, 'tap');
    return original;
  },
  setBpmLimits(min: number, max: number) {
    min = Math.max(20, Math.min(min, 300));
    max = Math.max(min + 1, Math.min(max, 400));
    ui.set({ bpmMin: min, bpmMax: max });
    for (let d = 0; d < NUM_DECKS; d++) actions.setTempoPct(d, ui.get().tempoPct[d]);
  },
  setStretchQuality(q: 0 | 1) {
    ui.set({ stretchQuality: q });
    for (let d = 0; d < NUM_DECKS; d++) engine.setStretchQuality(d, q);
  },
  importFiles(files: File[]) {
    let id = Date.now();
    ui.set((s) => ({ files: [...files.map((file) => ({ id: id++, file, addedAt: Date.now() })), ...s.files] }));
  },
  async load(deck: number, file: File) {
    hooks.onFileLoaded?.(file);
    await engine.loadFile(deck, file).catch(() => {});
  },
  /** Loads a library track (by id) onto a deck. */
  async loadTrack(deck: number, id: string) {
    const file = await hooks.fileForTrack?.(id);
    if (file) await actions.load(deck, file);
  },
};

/** Late-bound hooks provided by the library (avoids an import cycle). */
export const hooks: { onFileLoaded?: (file: File) => void; fileForTrack?: (id: string) => Promise<File | null> } = {};

// Shift state for "shift + pad = delete" gestures
export const modifiers = { shift: false };
if (typeof window !== 'undefined') {
  const upd = (e: KeyboardEvent) => (modifiers.shift = e.shiftKey);
  window.addEventListener('keydown', upd);
  window.addEventListener('keyup', upd);
  window.addEventListener('blur', () => (modifiers.shift = false));
}

/** True when the engine reports `param` (MixerCommand id) under automation on `channel`. */
export function isAutomated(mask: number, param: number): boolean {
  return (mask & (1 << param)) !== 0;
}

// When an automation lane finishes (or is cancelled), adopt the engine's final value into the
// control state so the knob/fader stays where the automation left it.
if (typeof window !== 'undefined') {
  let prev: number[] = new Array(NUM_DECKS).fill(0);
  engine.store.subscribe(() => {
    const m = engine.store.get().telemetry.mixer;
    const masks = m.automated;
    if (masks.every((x, i) => x === prev[i])) return;
    const ended = (ch: number, p: number) => isAutomated(prev[ch], p) && !isAutomated(masks[ch], p);
    const patch: Partial<UiState> = {};
    const s = ui.get();
    for (let ch = 0; ch < NUM_DECKS; ch++) {
      if (ended(ch, MixerCommand.ChannelFader)) patch.channelFader = setAt(patch.channelFader ?? s.channelFader, ch, m.channelFader[ch]);
      if (ended(ch, MixerCommand.Trim)) patch.trim = setAt(patch.trim ?? s.trim, ch, m.trim[ch]);
      if (ended(ch, MixerCommand.Filter)) patch.filter = setAt(patch.filter ?? s.filter, ch, m.filter[ch]);
      ([MixerCommand.EqLow, MixerCommand.EqMid, MixerCommand.EqHigh] as number[]).forEach((p, band) => {
        if (!ended(ch, p)) return;
        const db = m.eq[ch][band];
        const eq = (patch.eq ?? s.eq).map((x) => [...x] as [number, number, number]);
        const kill = (patch.eqKill ?? s.eqKill).map((x) => [...x] as [boolean, boolean, boolean]);
        eq[ch][band] = Math.max(-26, db);
        kill[ch][band] = db <= -26;
        patch.eq = eq;
        patch.eqKill = kill;
      });
      if (ch === 0) {
        if (ended(0, MixerCommand.Crossfader)) patch.crossfader = m.crossfader;
        if (ended(0, MixerCommand.MasterLevel)) patch.master = m.masterLevel;
        if (ended(0, MixerCommand.HeadphoneLevel)) patch.headphoneLevel = m.headphoneLevel;
        if (ended(0, MixerCommand.CueMix)) patch.cueMix = m.cueMix;
      }
    }
    prev = masks.slice();
    if (Object.keys(patch).length) ui.set(patch);
  });
}

// Mirror the engine beat grid into the control state (BPM limits use it), and let a synced
// deck's tempo fader follow the tempo the engine sets.
if (typeof window !== 'undefined') {
  let grids = engine.store.get().decks.map((d) => d.grid);
  let lastTempo = [1, 1];
  engine.store.subscribe(() => {
    const st = engine.store.get();
    st.decks.forEach((d, i) => {
      if (d.grid !== grids[i]) {
        ui.set((s) => ({ trackBpm: setAt(s.trackBpm, i, d.grid?.bpm ?? null), bpmSource: setAt(s.bpmSource, i, d.gridSource) }));
        tapTimes[i].length = 0;
      }
      const t = st.telemetry.decks[i];
      if (t.synced && Math.abs(t.tempo - lastTempo[i]) > 1e-6) {
        const pct = (t.tempo - 1) * 100;
        ui.set((s) => {
          const range = ([8, 16, 50] as TempoRange[]).find((r) => Math.abs(pct) <= r) ?? 50;
          return { tempoPct: setAt(s.tempoPct, i, pct), tempoRange: setAt(s.tempoRange, i, Math.max(s.tempoRange[i], range) as TempoRange) };
        });
      }
      lastTempo[i] = t.tempo;
    });
    grids = st.decks.map((d) => d.grid);
  });
}
