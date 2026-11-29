// AI SMART DJ panel: analysis of the outgoing/incoming pair, compatibility, the recommended
// transition, settings, confidence, and the PREVIEW / SMART SWITCH / MANUAL SWITCH / ABORT controls.
import { useEffect, useState } from 'react';
import { engine } from '../engine/EngineClient.ts';
import { useStore } from '../state/store.ts';
import { STYLES, compatibility, type TransitionPlan } from '../ai/planner.ts';
import { camelotLabel, parseKey } from '../ai/camelot.ts';
import { sectionAt } from '../analysis/structure.ts';
import { currentRecommendation, draftPlan, pair, smart, smartActions } from '../ai/smartDj.ts';
import { DECK_COLORS } from './hooks.ts';

function Bar({ label, value, text, title }: { label: string; value: number | null; text: string; title?: string }) {
  const v = value === null ? 0 : Math.max(0, Math.min(1, value));
  const color = value === null ? 'var(--text-faint)' : v > 0.75 ? 'var(--ok)' : v > 0.45 ? 'var(--warn)' : 'var(--bad)';
  return (
    <div className="sd-bar" title={title}>
      <span className="sd-bar-label">{label}</span>
      <span className="sd-bar-track"><i style={{ width: `${v * 100}%`, background: color }} /></span>
      <span className="sd-bar-text">{text}</span>
    </div>
  );
}

export function SmartPanel() {
  const s = useStore(smart, (x) => x);
  const t = useStore(engine.store, (x) => x.telemetry);
  const decks = useStore(engine.store, (x) => x.decks);
  // recompute recommendation and draft plan a few times per second (cheap)
  const [, tick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 400);
    return () => window.clearInterval(id);
  }, []);
  const { out, in: inc } = pair();
  const rec = currentRecommendation();
  const comp = t.decks[out].loaded && t.decks[inc].loaded ? compatibility(engine.snapshot(out), engine.snapshot(inc)) : null;
  let draft: TransitionPlan | null = null;
  let draftError: string | null = null;
  try {
    draft = draftPlan();
  } catch (err) {
    draftError = err instanceof Error ? err.message : String(err);
  }
  const busy = s.status === 'scheduled' || s.status === 'running';
  const active = busy ? s.plan : draft;
  const f = t.frame, sr = t.sampleRate || 48000;
  const progress = s.plan && busy ? Math.max(0, Math.min(1, (f - s.plan.startFrame) / Math.max(1, s.plan.endFrame - s.plan.startFrame))) : 0;
  const countdown = s.plan && s.status === 'scheduled' ? (s.plan.startFrame - f) / sr : 0;
  const deckLine = (d: number, role: string) => {
    const dt = t.decks[d], info = decks[d];
    const key = parseKey(engine.snapshot(d).key);
    const sec = sectionAt(info.structure?.sections, dt.position);
    return (
      <div className="sd-deck" style={{ ['--deck' as string]: DECK_COLORS[d] }}>
        <b>{'AB'[d]}</b>
        <span className="sd-role">{role}</span>
        <span className="sd-title">{info.meta?.title ?? '—'}</span>
        <span className="sd-meta">
          {dt.gridBpm ? `${dt.gridBpm.toFixed(1)} BPM` : 'no grid'} · {key ? `${camelotLabel(key)} ${key.name}` : 'key —'} · E{info.structure?.energyLevel ?? '—'}
          {sec ? ` · ${sec.label}` : ''}{dt.playing ? ` · ${Math.max(0, dt.duration - dt.position).toFixed(0)} s left` : ''}
        </span>
      </div>
    );
  };
  const styleName = (id: string) => STYLES.find((x) => x.id === id)?.name ?? id;
  return (
    <div className="smart" aria-label="AI Smart DJ">
      <div className="sd-col sd-analysis">
        <div className="sd-head">TRACK ANALYSIS</div>
        {deckLine(out, 'NOW')}
        {deckLine(inc, 'NEXT')}
      </div>
      <div className="sd-col sd-compat">
        <div className="sd-head">COMPATIBILITY</div>
        <Bar label="BPM" value={comp?.bpm ? comp.bpm.score : null} text={comp?.bpm ? `${comp.bpm.tempoChange >= 0 ? '+' : ''}${comp.bpm.tempoChange.toFixed(1)} %` : 'needs grids'} title="Tempo change the incoming deck needs" />
        <Bar label="KEY" value={comp?.key ? comp.key.score : null} text={comp?.key ? `${camelotLabel(comp.key.outKey)}→${camelotLabel(comp.key.inKey)} ${comp.key.relation}${comp.key.suggestShift ? ` (fix ${comp.key.suggestShift > 0 ? '+' : ''}${comp.key.suggestShift})` : ''}` : decks[out].key && decks[inc].key ? 'keys uncertain (low confidence)' : 'analysing keys…'} />
        <Bar label="ENERGY" value={comp?.energy ? comp.energy.score : null} text={comp?.energy ? `${comp.energy.out} → ${comp.energy.in} (${comp.energy.diff >= 0 ? '+' : ''}${comp.energy.diff})` : 'analysing…'} title="Energy level 1–10 of the current and next track" />
        <Bar label="AI" value={rec ? rec.confidence : null} text={rec ? `${Math.round(rec.confidence * 100)} % confidence` : '—'} />
      </div>
      <div className="sd-col sd-settings">
        <div className="sd-head">TRANSITION</div>
        <div className="sd-row">
          <select value={s.style} onChange={(e) => smartActions.set({ style: e.target.value as typeof s.style })} aria-label="Transition style" disabled={busy}>
            <option value="auto">Auto: {rec ? styleName(rec.style) : '—'}</option>
            {STYLES.map((st) => (
              <option key={st.id} value={st.id}>{st.name}</option>
            ))}
          </select>
          <select value={String(s.bars)} onChange={(e) => smartActions.set({ bars: e.target.value === 'auto' || e.target.value === 'custom' ? e.target.value : Number(e.target.value) })} aria-label="Transition length" disabled={busy}>
            <option value="auto">Length: auto</option>
            {[4, 8, 16, 32].map((b) => (
              <option key={b} value={b}>{b} bars</option>
            ))}
            <option value="custom">Custom (s)</option>
          </select>
          {s.bars === 'custom' && (
            <input type="number" min={1} max={120} value={s.customSeconds} onChange={(e) => smartActions.set({ customSeconds: Number(e.target.value) })} aria-label="Custom seconds" className="sd-sec" />
          )}
        </div>
        <div className="sd-row">
          <select value={s.start} onChange={(e) => smartActions.set({ start: e.target.value as typeof s.start })} aria-label="Start point" disabled={busy}>
            <option value="nextBar">Start: next bar</option>
            <option value="nextPhrase">Start: next phrase (8 bars)</option>
            <option value="outro">Start: outro (auto)</option>
          </select>
          <label className="sd-check" title="Shift the incoming key for a Camelot match (needs keys)">
            <input type="checkbox" checked={s.fixKey} onChange={(e) => smartActions.set({ fixKey: e.target.checked })} /> key fix
          </label>
        </div>
        <div className="sd-levels" role="radiogroup" aria-label="Automation level">
          {(['assisted', 'semi', 'full'] as const).map((l) => (
            <button key={l} type="button" role="radio" aria-checked={s.level === l} className={`chip ${s.level === l ? 'is-on' : ''}`} onClick={() => smartActions.set({ level: l })} disabled={busy}>
              {l === 'assisted' ? 'ASSISTED' : l === 'semi' ? 'SEMI-AUTO' : 'FULL AUTO'}
            </button>
          ))}
        </div>
      </div>
      <div className="sd-col sd-plan">
        <div className="sd-head">
          {busy ? (s.status === 'scheduled' ? `STARTS IN ${countdown.toFixed(1)} s` : `RUNNING ${Math.round(progress * 100)} %`) : 'SUGGESTED'}
        </div>
        {active ? (
          <ul className="sd-summary">
            {active.summary.slice(0, 3).map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        ) : (
          <div className="sd-msg warn">{draftError ?? 'Load two tracks to get a suggestion.'}</div>
        )}
        {busy && <div className="sd-progress"><i style={{ width: `${progress * 100}%` }} /></div>}
        {s.message && <div className={`sd-msg ${s.status === 'error' || s.preview === 'error' ? 'err' : ''}`}>{s.message}</div>}
        {!s.message && rec && !busy && <div className="sd-msg">{rec.reasons[0]}</div>}
      </div>
      <div className="sd-col sd-actions">
        {s.preview === 'playing' ? (
          <button type="button" className="sd-btn" onClick={smartActions.stopPreview}>■ STOP PREVIEW</button>
        ) : (
          <button type="button" className="sd-btn" disabled={!draft || s.preview === 'rendering' || busy} onClick={() => void smartActions.preview()} title="Render the transition with the audio engine and listen in the headphones">
            {s.preview === 'rendering' ? 'RENDERING…' : '🎧 PREVIEW'}
          </button>
        )}
        {s.status === 'armed' ? (
          <button type="button" className="sd-btn sd-go" onClick={smartActions.go}>GO ▶</button>
        ) : (
          <button type="button" className="sd-btn sd-switch" disabled={!draft || busy} onClick={smartActions.smartSwitch} title="Analyse, prepare and (depending on the level) execute the transition">
            SMART SWITCH
          </button>
        )}
        <div className="sd-row">
          <button type="button" className="sd-btn small" disabled={!t.decks[inc].loaded} onClick={smartActions.manualSwitch} title="Prepare the incoming deck and take over manually">MANUAL SWITCH</button>
          <button type="button" className="sd-btn small sd-abort" disabled={!busy && s.status !== 'armed'} onClick={smartActions.abort}>ABORT</button>
        </div>
      </div>
    </div>
  );
}
