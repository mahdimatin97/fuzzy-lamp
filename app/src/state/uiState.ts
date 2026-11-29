// Control-surface state. Physical controls (faders, knobs) are the source of truth for
// their own position — they update instantly here and send the value to the engine —
// while displays (positions, meters, loop/cue state) come from engine telemetry.
import { engine } from '../engine/EngineClient.ts';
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
