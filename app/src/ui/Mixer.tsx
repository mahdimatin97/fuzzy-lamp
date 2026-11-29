// Phase 1 mixer section: per-channel meter, fader and emergency CUT; master meter with
// limiter/clip indicators; constant-power crossfader. Trim, 3-band EQ, filters and the
// headphone cue bus are added to these channel strips in Phase 2.
import { engine } from '../engine/EngineClient.ts';
import { useStore } from '../state/store.ts';
import { actions, ui } from '../state/uiState.ts';
import { Fader, PadButton } from './controls.tsx';
import { Meter } from './Meter.tsx';
import { DECK_COLORS } from './hooks.ts';

function Channel({ deck }: { deck: number }) {
  const fader = useStore(ui, (s) => s.channelFader[deck]);
  const cut = useStore(ui, (s) => s.channelCut[deck]);
  const letter = 'AB'[deck];
  return (
    <div className="channel" style={{ ['--deck' as string]: DECK_COLORS[deck] }}>
      <div className="channel-name">{letter}</div>
      <PadButton className={`btn-cut ${cut ? 'is-active' : ''}`} onPress={() => actions.setCut(deck, !cut)} title="Emergency cut: mutes the channel instantly (3 ms de-click fade)">
        CUT
      </PadButton>
      <div className="channel-fader-row">
        <Meter source={(t) => t.mixer.channelPeak[deck]} className="meter-ch" label={`Channel ${letter} level`} />
        <Fader value={fader} onChange={(v) => actions.setChannelFader(deck, v)} defaultValue={1} label={`Channel ${letter} fader`} className="channel-fader" />
      </div>
      <div className="channel-db">{fader <= 0.001 ? '-∞' : (40 * Math.log10(fader)).toFixed(1)} dB</div>
    </div>
  );
}

export function Mixer() {
  const xf = useStore(ui, (s) => s.crossfader);
  const limiting = useStore(engine.store, (s) => s.telemetry.mixer.limiterGain < 0.989);
  const clipped = useStore(engine.store, (s) => s.telemetry.mixer.clipped);
  const gr = useStore(engine.store, (s) => s.telemetry.mixer.limiterGain);
  return (
    <section className="mixer" aria-label="Mixer">
      <div className="mixer-title">MIXER</div>
      <div className="mixer-channels">
        <Channel deck={0} />
        <div className="master-col">
          <div className="channel-name">MST</div>
          <div className={`lamp ${limiting ? 'is-lim' : ''}`} title="Look-ahead safety limiter (ceiling -0.3 dBFS)">
            LIM {limiting ? `${(20 * Math.log10(gr)).toFixed(1)}` : ''}
          </div>
          <div className={`lamp ${clipped ? 'is-clip' : ''}`} title="Mix bus exceeded 0 dBFS before the limiter — lower faders or master">
            OVER
          </div>
          <Meter source={(t) => t.mixer.masterPeak} className="meter-master" label="Master level" />
        </div>
        <Channel deck={1} />
      </div>
      <div className="xfader">
        <div className="xfader-labels">
          <span style={{ color: DECK_COLORS[0] }}>A</span>
          <span>CROSSFADER</span>
          <span style={{ color: DECK_COLORS[1] }}>B</span>
        </div>
        <Fader orientation="horizontal" min={-1} max={1} value={xf} onChange={actions.setCrossfader} defaultValue={0} centerDetent label="Crossfader" className="xfader-fader" />
      </div>
    </section>
  );
}
