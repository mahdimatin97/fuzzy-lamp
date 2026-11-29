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
});

const setAt = <T,>(arr: T[], i: number, v: T) => arr.map((x, j) => (j === i ? v : x));

export const actions = {
  setTempoPct(deck: number, pct: number) {
    const range = ui.get().tempoRange[deck];
    pct = Math.max(-range, Math.min(range, pct));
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
  importFiles(files: File[]) {
    let id = Date.now();
    ui.set((s) => ({ files: [...files.map((file) => ({ id: id++, file, addedAt: Date.now() })), ...s.files] }));
  },
  async load(deck: number, file: File) {
    if (!ui.get().files.some((f) => f.file === file)) actions.importFiles([file]);
    await engine.loadFile(deck, file).catch(() => {});
  },
};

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
