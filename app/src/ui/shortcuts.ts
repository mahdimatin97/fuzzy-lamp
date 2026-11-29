// Keyboard control. Keys act on key-down (and CUE on key-up) like hardware buttons.
import { engine } from '../engine/EngineClient.ts';
import { actions, ui } from '../state/uiState.ts';

export const SHORTCUTS: [string, string][] = [
  ['Q / P', 'CUE deck A / B (hold to preview)'],
  ['W / O', 'Play / pause deck A / B'],
  ['1–4 / 7–0', 'Hot cues A–D on deck A / B'],
  ['A / L', 'Loop in deck A / B'],
  ['S / ;', 'Loop out deck A / B'],
  ['D / \'', 'Reloop / exit deck A / B'],
  ['Z / X', 'Crossfader full A / full B'],
  ['C', 'Crossfader centre'],
  ['Shift+click pad', 'Delete hot cue'],
];

const held = new Set<string>();

function isTyping(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
}

export function installShortcuts(): () => void {
  const down = (e: KeyboardEvent) => {
    if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (held.has(k)) return;
    held.add(k);
    const hot: Record<string, [number, number]> = { '1': [0, 0], '2': [0, 1], '3': [0, 2], '4': [0, 3], '7': [1, 0], '8': [1, 1], '9': [1, 2], '0': [1, 3] };
    const reloop = (d: number) => (engine.store.get().telemetry.decks[d].loopActive ? engine.loopExit(d) : engine.reloop(d));
    const map: Record<string, () => void> = {
      q: () => engine.cueDown(0),
      p: () => engine.cueDown(1),
      w: () => engine.togglePlay(0),
      o: () => engine.togglePlay(1),
      a: () => engine.loopIn(0),
      l: () => engine.loopIn(1),
      s: () => engine.loopOut(0),
      ';': () => engine.loopOut(1),
      d: () => reloop(0),
      "'": () => reloop(1),
      z: () => actions.setCrossfader(-1),
      x: () => actions.setCrossfader(1),
      c: () => actions.setCrossfader(0),
      escape: () => ui.set({ settingsOpen: false }),
    };
    if (hot[k]) {
      e.preventDefault();
      engine.hotCue(hot[k][0], hot[k][1]);
    } else if (map[k]) {
      e.preventDefault();
      map[k]();
    }
  };
  const up = (e: KeyboardEvent) => {
    const k = e.key.toLowerCase();
    held.delete(k);
    if (k === 'q') engine.cueUp(0);
    if (k === 'p') engine.cueUp(1);
  };
  const blur = () => held.clear();
  window.addEventListener('keydown', down);
  window.addEventListener('keyup', up);
  window.addEventListener('blur', blur);
  return () => {
    window.removeEventListener('keydown', down);
    window.removeEventListener('keyup', up);
    window.removeEventListener('blur', blur);
  };
}
