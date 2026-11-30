import { engine } from '../engine/EngineClient.ts';
import { useStore } from '../state/store.ts';
import { actions, ui } from '../state/uiState.ts';
import { Knob } from './controls.tsx';
import { Meter } from './Meter.tsx';
import { smart, smartActions } from '../ai/smartDj.ts';
import { RecordButton } from './Recorder.tsx';
import { installApp, pwa } from '../pwa.ts';

export function TopBar() {
  const status = useStore(engine.store, (s) => s.status);
  const sampleRate = useStore(engine.store, (s) => s.sampleRate);
  const baseLatency = useStore(engine.store, (s) => s.baseLatency);
  const outputLatency = useStore(engine.store, (s) => s.outputLatency);
  const load = useStore(engine.store, (s) => s.telemetry.dsp.load);
  const overloads = useStore(engine.store, (s) => s.telemetry.dsp.overloads);
  const devices = useStore(engine.store, (s) => s.devices);
  const sinkId = useStore(engine.store, (s) => s.sinkId);
  const sinkSupported = useStore(engine.store, (s) => s.sinkSupported);
  const master = useStore(ui, (s) => s.master);
  const masterDb = master <= 0.001 ? '-∞' : (40 * Math.log10(master / 0.8)).toFixed(1);
  const latencyMs = (baseLatency + outputLatency) * 1000;
  const canInstall = useStore(pwa, (s) => s.canInstall);

  return (
    <header className="topbar">
      <div className="logo" aria-label="HYBRID DJ PRO">
        <span className="logo-mark" aria-hidden>◐</span>
        <span className="logo-text">HYBRID<b>DJ</b>PRO</span>
      </div>

      <div className="topbar-group">
        <Knob label="MASTER" value={master} defaultValue={0.8} onChange={actions.setMaster} display={`${masterDb} dB`} size={34} />
        <Meter source={(t) => t.mixer.masterPeak} className="meter-top" label="Master output level" />
      </div>

      <RecordButton />
      <MasterBpm />
      <ModeSwitch />
      <div className="topbar-group grow" />

      <label className="topbar-field">
        <span>OUTPUT</span>
        <select
          value={sinkId || 'default'}
          disabled={!sinkSupported || status !== 'running'}
          onChange={(e) => void engine.setOutputDevice(e.target.value)}
          title={sinkSupported ? 'Audio output device' : 'This browser cannot select output devices (system default is used)'}
        >
          {devices.length === 0 && <option value="default">System default</option>}
          {devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </select>
        {devices.length > 0 && devices.every((d) => !/\w{3,}/.test(d.label.replace(/^Output \d+$/, ''))) && (
          <button type="button" className="btn-link" onClick={() => void engine.refreshDevices(true)} title="Browsers hide device names until audio permission is granted">
            names
          </button>
        )}
      </label>

      <label className="topbar-field">
        <span>RATE</span>
        <select value={sampleRate || 48000} disabled={status !== 'running'} onChange={(e) => void engine.setSampleRate(Number(e.target.value))}>
          <option value={44100}>44.1 kHz</option>
          <option value={48000}>48 kHz</option>
        </select>
      </label>

      <div className="stat" title="Output latency reported by the browser (base + output)">
        <span>LATENCY</span>
        <b>{status === 'running' ? `${latencyMs.toFixed(1)} ms` : '—'}</b>
      </div>
      <div className="stat" title={`Audio-thread DSP load. Overloaded render quanta: ${overloads}`}>
        <span>DSP</span>
        <div className="cpu-bar">
          <div style={{ width: `${Math.min(100, load * 100)}%`, background: load > 0.7 ? '#ff3b3b' : load > 0.45 ? '#ffc23d' : '#3ddc84' }} />
        </div>
        <b>{status === 'running' ? `${(load * 100).toFixed(0)}%` : '—'}</b>
      </div>
      <div className={`status status-${status}`} title={`Audio engine: ${status}`}>
        <i />
        {status === 'running' ? 'AUDIO OK' : status.toUpperCase()}
      </div>
      {canInstall && (
        <button type="button" className="btn-install" onClick={() => void installApp()} title="Install HYBRID DJ PRO as a desktop app (works offline)">
          INSTALL APP
        </button>
      )}
      <button type="button" className="btn-icon" onClick={() => ui.set((s) => ({ settingsOpen: !s.settingsOpen }))} aria-label="Settings and diagnostics" title="Settings & diagnostics">
        ⚙
      </button>
    </header>
  );
}

/** Master BPM: the sync leader, otherwise the playing deck the crossfader favours. */
function MasterBpm() {
  const t = useStore(engine.store, (s) => s.telemetry);
  const decks = t.decks.map((d, i) => ({ d, i })).filter(({ d }) => d.loaded && d.gridBpm > 0);
  const leader = decks.find(({ d }) => d.syncLeader);
  const playing = decks.filter(({ d }) => d.playing);
  const onAir = playing.sort((a, b) => (t.mixer.crossfader <= 0 ? a.i - b.i : b.i - a.i))[0];
  const m = leader ?? onAir ?? decks[0];
  return (
    <div className="master-bpm" title="Master tempo: the sync leader, or the playing deck the crossfader favours">
      <span>MASTER</span>
      <b>{m ? (m.d.gridBpm * m.d.rate).toFixed(1) : '—'}</b>
      <span>BPM{m ? ` · ${'AB'[m.i]}` : ''}</span>
    </div>
  );
}

/** MANUAL / AI SMART DJ: only changes who drives the mixer — playback is never interrupted. */
function ModeSwitch() {
  const mode = useStore(smart, (s) => s.mode);
  return (
    <div className="mode-switch" role="radiogroup" aria-label="Operating mode">
      <button type="button" role="radio" aria-checked={mode === 'manual'} className={mode === 'manual' ? 'is-on' : ''} onClick={() => smartActions.setMode('manual')}>MANUAL</button>
      <button type="button" role="radio" aria-checked={mode === 'ai'} className={`ai ${mode === 'ai' ? 'is-on' : ''}`} onClick={() => smartActions.setMode('ai')}>AI SMART DJ</button>
    </div>
  );
}
