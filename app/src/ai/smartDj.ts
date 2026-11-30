// Smart DJ controller: mode (Manual / AI), automation level, chosen style/length/start, and the
// lifecycle of a running transition. Switching modes only changes who issues commands — the
// audio engine and the mix are untouched (acceptance test 8).
import { engine } from '../engine/EngineClient.ts';
import { createStore } from '../state/store.ts';
import { plan, recommend, type AutomationLevel, type Recommendation, type TransitionPlan, type TransitionStyle } from './planner.ts';

export type StartChoice = 'nextBar' | 'nextPhrase' | 'outro';
export type SmartStatus = 'idle' | 'prepared' | 'armed' | 'scheduled' | 'running' | 'done' | 'aborted' | 'manual' | 'error';

export interface SmartState {
  mode: 'manual' | 'ai';
  level: AutomationLevel;
  style: TransitionStyle | 'auto';
  bars: 'auto' | number | 'custom';
  customSeconds: number;
  start: StartChoice;
  fixKey: boolean;
  status: SmartStatus;
  message: string | null;
  plan: TransitionPlan | null;
  preview: 'idle' | 'rendering' | 'playing' | 'error';
  bottomTab: 'tracks' | 'smart' | 'fx';
}

export const smart = createStore<SmartState>({
  mode: 'manual',
  level: 'full',
  style: 'auto',
  bars: 'auto', // resolved from the style / recommendation
  customSeconds: 20,
  start: 'nextPhrase',
  fixKey: false,
  status: 'idle',
  message: null,
  plan: null,
  preview: 'idle',
  bottomTab: 'tracks',
});

/** Outgoing = the playing deck the crossfader favours (on air); incoming = the other deck. */
export function pair(): { out: number; in: number } {
  const t = engine.store.get().telemetry;
  const playing = t.decks.map((d, i) => (d.playing ? i : -1)).filter((i) => i >= 0);
  let out = 0;
  if (playing.length === 1) out = playing[0];
  else if (playing.length === 2) out = t.mixer.crossfader > 0 ? 1 : 0;
  return { out, in: 1 - out };
}

export function currentRecommendation(): Recommendation | null {
  const { out, in: inc } = pair();
  const a = engine.snapshot(out), b = engine.snapshot(inc);
  if (!a.loaded || !b.loaded) return null;
  return recommend(a, b);
}

function resolved(): { style: TransitionStyle; bars?: number; seconds?: number } {
  const s = smart.get();
  const rec = currentRecommendation();
  const style = s.style === 'auto' ? rec?.style ?? 'classic' : s.style;
  if (s.bars === 'custom') return { style, seconds: s.customSeconds };
  if (typeof s.bars === 'number') return { style, bars: s.bars };
  return { style, bars: s.style === 'auto' ? rec?.bars : undefined }; // 'auto': style default
}

/** The plan the AI would run now (for display); throws with a readable reason when impossible. */
export function draftPlan(overrides: Partial<{ style: TransitionStyle; start: StartChoice }> = {}): TransitionPlan {
  const { out, in: inc } = pair();
  const { frame, sampleRate } = engine.clock();
  const r = resolved();
  return plan({
    frame,
    sampleRate,
    out: engine.snapshot(out),
    in: engine.snapshot(inc),
    style: overrides.style ?? r.style,
    bars: r.bars,
    seconds: r.seconds,
    start: overrides.start ?? smart.get().start,
    crossfader: engine.store.get().telemetry.mixer.crossfader,
    applyKeyShift: smart.get().fixKey,
  });
}

function run(p: TransitionPlan, status: SmartStatus) {
  engine.executeTransition(p);
  smart.set({ plan: p, status, message: p.warnings.join(' · ') || null });
}

export const smartActions = {
  setMode(mode: 'manual' | 'ai') {
    smart.set({ mode, bottomTab: mode === 'ai' ? 'smart' : smart.get().bottomTab });
  },
  set(patch: Partial<SmartState>) {
    smart.set(patch);
  },
  /** SMART SWITCH — behaviour depends on the automation level. */
  smartSwitch() {
    const level = smart.get().level;
    try {
      if (level === 'assisted') {
        // AI prepares tempo/phase/cue; the DJ performs the recommended transition by hand.
        const rec = currentRecommendation();
        run(draftPlan({ style: 'manual' }), 'prepared');
        smart.set({ message: `Prepared. Recommended: ${rec?.style ?? 'classic'} over ${rec?.bars ?? 16} bars — ${rec?.reasons[0] ?? ''}` });
      } else if (level === 'semi') {
        run(draftPlan({ style: 'manual' }), 'armed');
        smart.set({ message: 'Armed: decks prepared. Press GO — the transition starts on the next bar.' });
      } else {
        run(draftPlan(), 'scheduled');
      }
    } catch (err) {
      smart.set({ status: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  },
  /** Semi-automatic trigger: run the prepared transition from the next bar. */
  go() {
    try {
      run(draftPlan({ start: 'nextBar' }), 'scheduled');
    } catch (err) {
      smart.set({ status: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  },
  /** MANUAL SWITCH — stop any automation, prepare the incoming deck, hand the mixer to the DJ. */
  manualSwitch() {
    engine.abortTransition();
    try {
      run(draftPlan({ style: 'manual' }), 'manual');
      smart.set({ message: 'Your turn: incoming deck synced and cued — use the crossfader, EQ and effects.' });
    } catch (err) {
      smart.set({ status: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  },
  abort() {
    engine.abortTransition();
    smart.set({ status: 'aborted', message: 'Transition aborted — the mix stays where it is.' });
  },
  async preview() {
    const st = engine.store.get();
    const anyPlaying = st.telemetry.decks.some((d) => d.playing);
    const toMaster = st.headphones === 'off';
    if (toMaster && anyPlaying) {
      smart.set({ preview: 'error', message: 'Enable the headphone output (PHONES → Out: split or 3-4) to preview while a track is playing.' });
      return;
    }
    const { out, in: inc } = pair();
    const r = resolved();
    smart.set({ preview: 'rendering', message: 'Rendering preview with the audio engine…' });
    try {
      const res = await engine.previewTransition(
        { style: r.style, bars: r.bars, seconds: r.seconds, start: smart.get().start, crossfader: 0, applyKeyShift: smart.get().fixKey },
        out,
        inc,
        toMaster,
      );
      smart.set({ preview: 'playing', message: `Preview (${res.seconds.toFixed(0)} s) playing in ${toMaster ? 'the master' : 'the headphones'}: ${res.summary[0]}` });
    } catch (err) {
      smart.set({ preview: 'error', message: `Preview failed: ${err instanceof Error ? err.message : String(err)}` });
    }
  },
  stopPreview() {
    engine.stopPreview();
    smart.set({ preview: 'idle' });
  },
};

// Track the running transition on the engine clock.
if (typeof window !== 'undefined') {
  engine.store.subscribe(() => {
    const s = smart.get();
    const t = engine.store.get().telemetry;
    if (s.preview === 'playing' && !t.mixer.previewPlaying) smart.set({ preview: 'idle' });
    if (!s.plan || !['scheduled', 'running'].includes(s.status)) return;
    const f = t.frame;
    if (f >= s.plan.endFrame) smart.set({ status: 'done', message: 'Transition complete.' });
    else if (f >= s.plan.startFrame && s.status !== 'running') smart.set({ status: 'running' });
  });
}
