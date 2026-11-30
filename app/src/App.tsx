import { useEffect, useState } from 'react';
import { engine } from './engine/EngineClient.ts';
import { useStore } from './state/store.ts';
import { TopBar } from './ui/TopBar.tsx';
import { Deck } from './ui/Deck.tsx';
import { Mixer } from './ui/Mixer.tsx';
import { DetailWaveform } from './ui/Waveforms.tsx';
import { LibraryPanel } from './ui/Library.tsx';
import { ui } from './state/uiState.ts';
import { SmartPanel } from './ui/SmartPanel.tsx';
import { FxStemsPanel } from './ui/FxStemsPanel.tsx';
import { smart, smartActions } from './ai/smartDj.ts';
import { Settings } from './ui/Settings.tsx';
import { installShortcuts } from './ui/shortcuts.ts';

function PowerOverlay() {
  const status = useStore(engine.store, (s) => s.status);
  const error = useStore(engine.store, (s) => s.error);
  const preferred = useStore(engine.store, (s) => s.requestedSampleRate);
  const [rate, setRate] = useState<number>(48000);
  useEffect(() => {
    if (preferred === 44100 || preferred === 48000) setRate(preferred);
  }, [preferred]);
  if (status === 'running') return null;
  const busy = status === 'starting';
  return (
    <div className="power" role="dialog" aria-label="Start audio engine">
      <div className="power-card">
        <div className="logo big">
          <span className="logo-mark" aria-hidden>◐</span>
          <span className="logo-text">HYBRID<b>DJ</b>PRO</span>
        </div>
        {status === 'suspended' ? (
          <>
            <p>The browser suspended audio output.</p>
            <button type="button" className="btn-power" onClick={() => void engine.resume()}>RESUME AUDIO</button>
          </>
        ) : (
          <>
            <p>Browsers only allow audio after a click. Choose the engine sample rate and power on.</p>
            <div className="power-rates" role="radiogroup" aria-label="Sample rate">
              {[44100, 48000].map((r) => (
                <button key={r} type="button" role="radio" aria-checked={rate === r} className={`chip ${rate === r ? 'is-on' : ''}`} onClick={() => setRate(r)}>
                  {r / 1000} kHz
                </button>
              ))}
            </div>
            <button type="button" className="btn-power" disabled={busy} onClick={() => void engine.start(rate).catch(() => {})}>
              {busy ? 'STARTING…' : 'POWER ON'}
            </button>
          </>
        )}
        {error && <p className="err">{error}</p>}
      </div>
    </div>
  );
}

function BottomArea() {
  const tab = useStore(smart, (s) => s.bottomTab);
  return (
    <section className="bottom">
      <div className="bottom-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'tracks'} className={tab === 'tracks' ? 'is-on' : ''} onClick={() => smartActions.set({ bottomTab: 'tracks' })}>LIBRARY</button>
        <button type="button" role="tab" aria-selected={tab === 'smart'} className={tab === 'smart' ? 'is-on' : ''} onClick={() => smartActions.set({ bottomTab: 'smart' })}>AI SMART DJ</button>
        <button type="button" role="tab" aria-selected={tab === 'fx'} className={tab === 'fx' ? 'is-on' : ''} onClick={() => smartActions.set({ bottomTab: 'fx' })}>FX & STEMS</button>
      </div>
      <div className="bottom-body">{tab === 'tracks' ? <LibraryPanel /> : tab === 'smart' ? <SmartPanel /> : <FxStemsPanel />}</div>
    </section>
  );
}

export function App() {
  useEffect(() => installShortcuts(), []);
  const expanded = useStore(ui, (s) => s.bottomExpanded);
  return (
    <div className="app" style={expanded ? { gridTemplateRows: '52px auto minmax(0, 1fr) 46vh' } : undefined}>
      <TopBar />
      <div className="detail-strip">
        <DetailWaveform deck={0} />
        <DetailWaveform deck={1} />
      </div>
      <main className="console">
        <Deck deck={0} />
        <Mixer />
        <Deck deck={1} />
      </main>
      <BottomArea />
      <Settings />
      <PowerOverlay />
    </div>
  );
}
