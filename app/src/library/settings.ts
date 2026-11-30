// Persists user settings (control preferences, Smart DJ choices, audio routing) in the library
// database and restores them on start-up.
import { engine } from '../engine/EngineClient.ts';
import { actions, ui, type UiState } from '../state/uiState.ts';
import { smart, type SmartState } from '../ai/smartDj.ts';
import type { HeadphoneRouting } from '../engine/types.ts';
import type { Library } from './library.ts';

const UI_KEYS = ['tempoRange', 'keyLock', 'jogMode', 'bpmMin', 'bpmMax', 'stretchQuality', 'master', 'crossfaderCurve', 'headphoneLevel', 'cueMix'] as const;
const SMART_KEYS = ['level', 'style', 'bars', 'customSeconds', 'start', 'fixKey'] as const;

export interface AppSettings {
  v: 1;
  ui: Partial<Pick<UiState, (typeof UI_KEYS)[number]>>;
  smart: Partial<Pick<SmartState, (typeof SMART_KEYS)[number]>>;
  audio: { sampleRate?: number; headphones?: HeadphoneRouting; stemUrl?: string; recBits?: 16 | 24; recToFile?: boolean };
}

export function collectSettings(): AppSettings {
  const u = ui.get(), s = smart.get(), e = engine.store.get();
  const pick = <T extends object, K extends keyof T>(o: T, keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, o[k]])) as Pick<T, K>;
  return {
    v: 1,
    ui: pick(u, UI_KEYS),
    smart: pick(s, SMART_KEYS),
    audio: { sampleRate: e.sampleRate || e.requestedSampleRate || undefined, headphones: e.headphones, stemUrl: e.stemService.url, recBits: e.recording.bits, recToFile: e.recording.toFile },
  };
}

/** Restores control state before the engine starts (no audio side effects). */
export function restoreSettings(s: AppSettings | undefined): void {
  if (!s || s.v !== 1) return;
  ui.set(s.ui);
  smart.set(s.smart);
  if (s.audio.stemUrl) engine.store.set((st) => ({ stemService: { ...st.stemService, url: s.audio.stemUrl! } }));
  if (s.audio.recBits) engine.store.set((st) => ({ recording: { ...st.recording, bits: s.audio.recBits!, toFile: !!s.audio.recToFile } }));
}

/** Pushes the restored preferences into the running engine. */
export function applySettingsToEngine(s: AppSettings | undefined): void {
  if (!s || s.v !== 1) return;
  const u = ui.get();
  actions.setMaster(u.master);
  actions.setCrossfaderCurve(u.crossfaderCurve);
  actions.setHeadphoneLevel(u.headphoneLevel);
  actions.setCueMix(u.cueMix);
  actions.setStretchQuality(u.stretchQuality);
  u.keyLock.forEach((on, d) => actions.setKeyLock(d, on));
  if (s.audio.headphones && s.audio.headphones !== 'off') engine.setHeadphoneRouting(s.audio.headphones);
}

/** Saves settings (debounced) whenever they change. */
export function autosaveSettings(library: Library): () => void {
  let timer: number | null = null;
  let last = JSON.stringify(collectSettings());
  const schedule = () => {
    if (timer !== null) return;
    timer = window.setTimeout(() => {
      timer = null;
      const now = JSON.stringify(collectSettings());
      if (now !== last) {
        last = now;
        void library.saveSettings(JSON.parse(now));
      }
    }, 600);
  };
  const subs = [ui.subscribe(schedule), smart.subscribe(schedule), engine.store.subscribe(() => engine.store.get().telemetryAt % 10 < 1 && schedule())];
  return () => subs.forEach((u) => u());
}
