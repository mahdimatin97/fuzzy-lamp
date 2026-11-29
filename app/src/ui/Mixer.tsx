// Mixer: per channel TRIM → HI/MID/LOW isolator EQ with kills → FILTER → meter, CUE (headphone
// PFL), channel fader, emergency CUT and crossfader assign; master section with limiter/over
// lamps; headphone level and cue/master blend; crossfader with curve selection.
// Controls driven by engine automation show the engine's value and an AUTO highlight; touching
// them takes over (the engine cancels that parameter's automation).
import { engine } from '../engine/EngineClient.ts';
import { MixerCommand } from '../engine/protocol.generated.ts';
import { useStore } from '../state/store.ts';
import { actions, isAutomated, ui } from '../state/uiState.ts';
import { Fader, Knob, PadButton } from './controls.tsx';
import { Meter } from './Meter.tsx';
import { DECK_COLORS } from './hooks.ts';

const BANDS: { label: string; band: 0 | 1 | 2; id: number }[] = [
  { label: 'HI', band: 2, id: MixerCommand.EqHigh },
  { label: 'MID', band: 1, id: MixerCommand.EqMid },
  { label: 'LOW', band: 0, id: MixerCommand.EqLow },
];

const fmtDb = (db: number) => (db <= -26 ? '-∞' : `${db > 0 ? '+' : ''}${db.toFixed(1)}`);

function Channel({ deck }: { deck: number }) {
  const s = useStore(ui, (x) => x);
  const m = useStore(engine.store, (x) => x.telemetry.mixer);
  const mask = m.automated[deck];
  const auto = (id: number) => isAutomated(mask, id);
  const letter = 'AB'[deck];
  const fader = auto(MixerCommand.ChannelFader) ? m.channelFader[deck] : s.channelFader[deck];
  const trim = auto(MixerCommand.Trim) ? m.trim[deck] : s.trim[deck];
  const filter = auto(MixerCommand.Filter) ? m.filter[deck] : s.filter[deck];
  return (
    <div className="channel" style={{ ['--deck' as string]: DECK_COLORS[deck] }} data-channel={letter}>
      <div className="channel-name">{letter}</div>
      <Knob label="TRIM" value={trim} min={-24} max={12} defaultValue={0} onChange={(v) => actions.setTrim(deck, v)} display={`${fmtDb(trim)} dB`} size={30} bipolar automated={auto(MixerCommand.Trim)} />
      <div className="eq">
        {BANDS.map(({ label, band, id }) => {
          const killed = s.eqKill[deck][band];
          const value = auto(id) ? Math.max(-26, m.eq[deck][band]) : s.eq[deck][band];
          const engineKilled = auto(id) ? m.eq[deck][band] <= -26 : killed;
          return (
            <div className="eq-band" key={band}>
              <Knob label={label} value={value} min={-26} max={6} defaultValue={0} onChange={(v) => actions.setEq(deck, band, v)} display={engineKilled ? 'KILL' : fmtDb(value)} size={32} bipolar automated={auto(id)} dim={engineKilled} />
              <button type="button" className={`kill ${engineKilled ? 'is-on' : ''}`} onClick={() => actions.toggleKill(deck, band)} aria-pressed={killed} aria-label={`Kill ${label} ${letter}`}>
                KILL
              </button>
            </div>
          );
        })}
      </div>
      <Knob label="FILTER" value={filter} min={-1} max={1} defaultValue={0} onChange={(v) => actions.setFilter(deck, Math.abs(v) < 0.02 ? 0 : v)} display={Math.abs(filter) < 0.02 ? 'OFF' : filter < 0 ? 'LPF' : 'HPF'} size={34} bipolar automated={auto(MixerCommand.Filter)} className="filter-knob" />
      <div className="strip-buttons">
      <button type="button" className={`btn-pfl ${s.cue[deck] ? 'is-on' : ''}`} onClick={() => actions.setCue(deck, !s.cue[deck])} aria-pressed={s.cue[deck]} title="Headphone cue (pre-fader listen)">
        CUE
      </button>
      <PadButton className={`btn-cut ${s.channelCut[deck] ? 'is-active' : ''}`} onPress={() => actions.setCut(deck, !s.channelCut[deck])} title="Emergency cut: mutes the channel instantly (3 ms de-click fade)">
        CUT
      </PadButton>
      </div>
      <div className="channel-fader-row">
        <Meter source={(t) => t.mixer.channelPeak[deck]} className="meter-ch" label={`Channel ${letter} level`} />
        <Fader value={fader} onChange={(v) => actions.setChannelFader(deck, v)} defaultValue={1} label={`Channel ${letter} fader`} className={`channel-fader ${auto(MixerCommand.ChannelFader) ? 'is-auto' : ''}`} />
      </div>
      <div className="channel-db">{fader <= 0.001 ? '-∞' : (40 * Math.log10(fader)).toFixed(1)} dB</div>
      <div className="assign" role="radiogroup" aria-label={`Crossfader assign ${letter}`}>
        {['A', 'THRU', 'B'].map((label, i) => (
          <button key={label} type="button" role="radio" aria-checked={s.assign[deck] === i} className={`chip ${s.assign[deck] === i ? 'is-on' : ''}`} onClick={() => actions.setAssign(deck, i)}>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function Mixer() {
  const s = useStore(ui, (x) => x);
  const m = useStore(engine.store, (x) => x.telemetry.mixer);
  const headphones = useStore(engine.store, (x) => x.headphones);
  const limiting = m.limiterGain < 0.989;
  const autoXf = isAutomated(m.automated[0], MixerCommand.Crossfader);
  const xf = autoXf ? m.crossfader : s.crossfader;
  const phones = isAutomated(m.automated[0], MixerCommand.HeadphoneLevel) ? m.headphoneLevel : s.headphoneLevel;
  const cueMix = isAutomated(m.automated[0], MixerCommand.CueMix) ? m.cueMix : s.cueMix;
  return (
    <section className="mixer" aria-label="Mixer">
      <div className="mixer-title">MIXER</div>
      <div className="mixer-channels">
        <Channel deck={0} />
        <div className="master-col">
          <div className="channel-name">MASTER</div>
          <div className={`lamp ${limiting ? 'is-lim' : ''}`} title="Look-ahead safety limiter (ceiling -0.3 dBFS)">
            LIM {limiting ? `${(20 * Math.log10(m.limiterGain)).toFixed(1)}` : ''}
          </div>
          <div className={`lamp ${m.clipped ? 'is-clip' : ''}`} title="Mix bus exceeded 0 dBFS before the limiter — lower trims, faders or master">
            OVER
          </div>
          <Meter source={(t) => t.mixer.masterPeak} className="meter-master" label="Master level" />
          <div className="phones" aria-label="Headphones">
            <div className="phones-title">🎧 PHONES</div>
            <Knob label="LEVEL" value={phones} defaultValue={0.8} onChange={actions.setHeadphoneLevel} size={32} display={phones <= 0.001 ? '-∞' : `${(40 * Math.log10(phones / 0.8)).toFixed(0)} dB`} />
            <Knob label="CUE/MST" value={cueMix} defaultValue={0.5} onChange={actions.setCueMix} size={32} display={cueMix < 0.02 ? 'CUE' : cueMix > 0.98 ? 'MST' : `${Math.round(cueMix * 100)}%`} />
            <select
              className="phones-route"
              value={headphones}
              onChange={(e) => engine.setHeadphoneRouting(e.target.value as typeof headphones)}
              aria-label="Headphone output routing"
              title="Where the headphone bus goes: off, split (master L / cue R on one stereo output), or outputs 3-4 of a multichannel interface"
            >
              <option value="off">Out: off</option>
              <option value="split">Out: split</option>
              <option value="multichannel">Out: 3-4</option>
            </select>
          </div>
        </div>
        <Channel deck={1} />
      </div>
      <div className="xfader">
        <div className="xfader-labels">
          <span style={{ color: DECK_COLORS[0] }}>A</span>
          <div className="curve" role="radiogroup" aria-label="Crossfader curve">
            {['SMOOTH', 'LINEAR', 'SHARP'].map((label, i) => (
              <button key={label} type="button" role="radio" aria-checked={s.crossfaderCurve === i} className={`chip ${s.crossfaderCurve === i ? 'is-on' : ''}`} onClick={() => actions.setCrossfaderCurve(i)}>
                {label}
              </button>
            ))}
          </div>
          <span style={{ color: DECK_COLORS[1] }}>B</span>
        </div>
        <Fader orientation="horizontal" min={-1} max={1} value={xf} onChange={actions.setCrossfader} defaultValue={0} centerDetent label="Crossfader" className={`xfader-fader ${autoXf ? 'is-auto' : ''}`} />
      </div>
    </section>
  );
}
