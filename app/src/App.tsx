import { useEffect, useState } from 'react';
import { engine } from './engine/EngineClient.ts';
import { useStore } from './state/store.ts';
import { TopBar } from './ui/TopBar.tsx';
import { Deck } from './ui/Deck.tsx';
import { Mixer } from './ui/Mixer.tsx';
import { DetailWaveform } from './ui/Waveforms.tsx';
import { TrackTray } from './ui/TrackTray.tsx';
import { Settings } from './ui/Settings.tsx';
import { installShortcuts } from './ui/shortcuts.ts';

function PowerOverlay() {
  const status = useStore(engine.store, (s) => s.status);
  const error = useStore(engine.store, (s) => s.error);
  const [rate, setRate] = useState<number>(48000);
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

export function App() {
  useEffect(() => installShortcuts(), []);
  return (
    <div className="app">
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
      <TrackTray />
      <Settings />
      <PowerOverlay />
    </div>
  );
}
