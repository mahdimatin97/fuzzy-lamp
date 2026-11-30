// Settings & diagnostics drawer: engine information, live DSP stats, event log, shortcuts.
import { engine } from '../engine/EngineClient.ts';
import { useStore } from '../state/store.ts';
import { actions, ui } from '../state/uiState.ts';
import { SHORTCUTS } from './shortcuts.ts';

export function Settings() {
  const open = useStore(ui, (s) => s.settingsOpen);
  const s = useStore(engine.store, (x) => x);
  const u = useStore(ui, (x) => x);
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
      <h3>Tempo & key</h3>
      <dl className="kv">
        <div>
          <dt>Key-lock quality</dt>
          <dd>
            <select value={u.stretchQuality} onChange={(e) => actions.setStretchQuality(Number(e.target.value) as 0 | 1)} aria-label="Key-lock quality">
              <option value={0}>High (120 ms blocks)</option>
              <option value={1}>Eco (80 ms, −27 % CPU)</option>
            </select>
          </dd>
        </div>
        <div>
          <dt>Stretch latency (compensated)</dt>
          <dd>{t.decks.map((d, i) => `${'AB'[i]}: ${(d.stretchLatency * 1000).toFixed(0)} ms`).join('  ·  ')}</dd>
        </div>
        <div>
          <dt>BPM limits</dt>
          <dd className="bpm-limits">
            <input type="number" value={u.bpmMin} min={20} max={300} aria-label="Minimum BPM" onChange={(e) => actions.setBpmLimits(Number(e.target.value), u.bpmMax)} />
            –
            <input type="number" value={u.bpmMax} min={21} max={400} aria-label="Maximum BPM" onChange={(e) => actions.setBpmLimits(u.bpmMin, Number(e.target.value))} />
          </dd>
        </div>
      </dl>
      <h3>Recording</h3>
      <dl className="kv">
        <div>
          <dt>Format</dt>
          <dd>
            <select value={s.recording.bits} onChange={(e) => engine.store.set((x) => ({ recording: { ...x.recording, bits: Number(e.target.value) as 16 | 24 } }))} aria-label="Recording bit depth" disabled={s.recording.status !== 'idle'}>
              <option value={24}>WAV 24-bit</option>
              <option value={16}>WAV 16-bit (dithered)</option>
            </select>
          </dd>
        </div>
        <div>
          <dt>Record directly to a file</dt>
          <dd>
            <input type="checkbox" checked={s.recording.toFile} disabled={s.recording.status !== 'idle' || !('showSaveFilePicker' in window)} onChange={(e) => engine.store.set((x) => ({ recording: { ...x.recording, toFile: e.target.checked } }))} aria-label="Record directly to a file" />
            <span className="muted"> {('showSaveFilePicker' in window) ? 'asks where to save when REC starts (no length limit)' : 'not supported by this browser'}</span>
          </dd>
        </div>
      </dl>
      <h3>Stem separation</h3>
      <dl className="kv">
        <div>
          <dt>Service URL</dt>
          <dd>
            <input className="svc-url" defaultValue={s.stemService.url} onBlur={(e) => engine.setStemServiceUrl(e.target.value)} aria-label="Stem service URL" />
          </dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>
            {s.stemService.status}
            {s.stemService.model ? ` · ${s.stemService.model} @ ${s.stemService.sampleRate} Hz` : ''}{' '}
            <button type="button" className="btn-link" onClick={() => void engine.checkStemService()}>check</button>
          </dd>
        </div>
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
