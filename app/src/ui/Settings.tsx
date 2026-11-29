// Settings & diagnostics drawer: engine information, live DSP stats, event log, shortcuts.
import { engine } from '../engine/EngineClient.ts';
import { useStore } from '../state/store.ts';
import { ui } from '../state/uiState.ts';
import { SHORTCUTS } from './shortcuts.ts';

export function Settings() {
  const open = useStore(ui, (s) => s.settingsOpen);
  const s = useStore(engine.store, (x) => x);
  if (!open) return null;
  const t = s.telemetry;
  const rows: [string, string][] = [
    ['Engine', 'C++ core (WebAssembly) in AudioWorklet'],
    ['Time-stretch / pitch', 'Signalsmith Stretch 1.3.2 (phase vocoder)'],
    ['Status', s.status],
    ['Sample rate', s.sampleRate ? `${s.sampleRate} Hz` : '—'],
    ['Base / output latency', `${(s.baseLatency * 1000).toFixed(1)} / ${(s.outputLatency * 1000).toFixed(1)} ms`],
    ['DSP load (avg / peak quantum)', `${(t.dsp.load * 100).toFixed(1)}% / ${(t.dsp.peakLoad * 100).toFixed(0)}%`],
    ['Overloaded quanta', String(t.dsp.overloads)],
    ['Limiter gain (window min)', `${(20 * Math.log10(Math.max(1e-6, t.mixer.limiterGain))).toFixed(2)} dB`],
    ['Engine memory', `${(s.memoryBytes / 1048576).toFixed(0)} MB at start`],
    ['Deck voices', t.decks.map((d, i) => `${'AB'[i]}: ${d.voice}`).join('  ·  ')],
  ];
  return (
    <aside className="drawer" aria-label="Settings and diagnostics">
      <div className="drawer-head">
        <h2>Settings & Diagnostics</h2>
        <button type="button" className="btn-icon" onClick={() => ui.set({ settingsOpen: false })} aria-label="Close">
          ✕
        </button>
      </div>
      <h3>Audio engine</h3>
      <dl className="kv">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <h3>Keyboard</h3>
      <dl className="kv">
        {SHORTCUTS.map(([k, v]) => (
          <div key={k}>
            <dt><kbd>{k}</kbd></dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <h3>Event log</h3>
      <ol className="log">
        {s.log.length === 0 && <li className="muted">No events</li>}
        {[...s.log].reverse().map((l, i) => (
          <li key={i} className={`log-${l.level}`}>
            <time>{new Date(l.time).toLocaleTimeString()}</time> {l.message}
          </li>
        ))}
      </ol>
    </aside>
  );
}
