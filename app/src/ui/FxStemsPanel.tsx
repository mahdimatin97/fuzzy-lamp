// FX & STEMS: one beat-synced effects unit per deck and the stem controls (separation via the
// local Demucs service, then per-stem mute/solo pads that act on the live audio).
import { engine } from '../engine/EngineClient.ts';
import { useStore } from '../state/store.ts';
import { modifiers } from '../state/uiState.ts';
import { Knob } from './controls.tsx';
import { DECK_COLORS } from './hooks.ts';

export const FX_TYPES = ['ECHO', 'REVERB', 'DELAY', 'FLANGER', 'PHASER', 'BEAT REPEAT', 'ROLL', 'NOISE', 'FILTER', 'DISTORTION', 'TRANSIENT'];
const PARAM_LABEL = ['FEEDBACK', 'DECAY', 'FEEDBACK', 'FEEDBACK', 'FEEDBACK', 'DECAY', '—', 'COLOR', 'CUTOFF', 'DRIVE', 'ATTACK'];
const BEATS = [1 / 16, 1 / 8, 1 / 4, 1 / 2, 3 / 4, 1, 2, 4, 8, 16];
const beatLabel = (b: number) => (b >= 1 ? String(b) : b === 0.75 ? '3/4' : `1/${Math.round(1 / b)}`);
const STEMS = ['VOCALS', 'DRUMS', 'BASS', 'OTHER'];

function FxUnitView({ deck }: { deck: number }) {
  const fx = useStore(engine.store, (s) => s.telemetry.mixer.fx[deck]);
  const loaded = useStore(engine.store, (s) => s.telemetry.decks[deck].loaded);
  const automated = useStore(engine.store, (s) => s.telemetry.mixer.automated[deck]);
  return (
    <div className="fx-unit" aria-label={`FX unit ${'AB'[deck]}`}>
      <div className="fx-title">FX</div>
      <select value={fx.type} onChange={(e) => engine.setFx(deck, { type: Number(e.target.value) })} aria-label={`FX type ${'AB'[deck]}`}>
        {FX_TYPES.map((n, i) => (
          <option key={n} value={i}>{n}</option>
        ))}
      </select>
      <select value={String(fx.beats)} onChange={(e) => engine.setFx(deck, { beats: Number(e.target.value) })} aria-label={`FX beats ${'AB'[deck]}`} title="Time division in beats (follows the deck tempo)">
        {BEATS.map((b) => (
          <option key={b} value={String(b)}>{beatLabel(b)} beat</option>
        ))}
      </select>
      <Knob label="WET" value={fx.wet} onChange={(v) => engine.setFx(deck, { wet: v })} size={30} display={`${Math.round(fx.wet * 100)}%`} automated={(automated & (1 << 24)) !== 0} />
      <Knob label={PARAM_LABEL[fx.type]} value={fx.param} onChange={(v) => engine.setFx(deck, { param: v })} size={30} display={`${Math.round(fx.param * 100)}`} automated={(automated & (1 << 25)) !== 0} />
      <button type="button" className={`fx-on ${fx.on ? 'is-on' : ''}`} disabled={!loaded && fx.type !== 7} onClick={() => engine.setFx(deck, { on: !fx.on })} aria-pressed={fx.on} aria-label={`FX on ${'AB'[deck]}`}>
        {fx.on ? 'ON' : 'OFF'}
      </button>
    </div>
  );
}

function StemsView({ deck }: { deck: number }) {
  const info = useStore(engine.store, (s) => s.decks[deck]);
  const t = useStore(engine.store, (s) => s.telemetry.decks[deck]);
  const service = useStore(engine.store, (s) => s.stemService);
  const st = info.stems;
  if (!t.stemsReady) {
    return (
      <div className="stems" aria-label={`Stems ${'AB'[deck]}`}>
        <div className="fx-title">STEMS</div>
        <button
          type="button"
          className="btn-small"
          disabled={!info.file || st.status === 'separating' || st.status === 'uploading'}
          onClick={() => void engine.separateStems(deck).catch(() => {})}
          title={`Separate vocals / drums / bass / other with the local stem service (${service.url})`}
        >
          {st.status === 'separating' ? `SEPARATING ${Math.round(st.progress * 100)}%` : st.status === 'uploading' ? 'LOADING STEMS…' : 'SEPARATE STEMS'}
        </button>
        {st.status === 'separating' && <div className="stem-progress"><i style={{ width: `${st.progress * 100}%` }} /></div>}
        <span className={`stem-msg ${st.status === 'error' ? 'err' : ''}`}>
          {st.status === 'error' ? st.error : service.status === 'offline' ? 'service offline — run: python stems/server.py' : 'offline AI separation (Demucs)'}
        </span>
      </div>
    );
  }
  const toggle = (i: number) => {
    if (!t.stemsEnabled) engine.setStemsEnabled(deck, true);
    if (modifiers.shift) {
      // solo
      for (let k = 0; k < 4; k++) engine.setStemGain(deck, k, k === i ? 1 : 0);
    } else engine.setStemGain(deck, i, t.stemGains[i] > 0.5 ? 0 : 1);
  };
  return (
    <div className="stems" aria-label={`Stems ${'AB'[deck]}`}>
      <div className="fx-title">STEMS</div>
      <button type="button" className={`fx-on ${t.stemsEnabled ? 'is-on' : ''}`} onClick={() => engine.setStemsEnabled(deck, !t.stemsEnabled)} aria-pressed={t.stemsEnabled} title="Play from the separated stems (off = original mix)">
        {t.stemsEnabled ? 'STEMS ON' : 'MIX'}
      </button>
      {STEMS.map((n, i) => (
        <button
          key={n}
          type="button"
          className={`stem-pad ${t.stemsEnabled && t.stemGains[i] > 0.5 ? 'is-on' : ''}`}
          onClick={() => toggle(i)}
          aria-pressed={t.stemGains[i] > 0.5}
          aria-label={`${n} ${'AB'[deck]}`}
          title="Click: mute / unmute · Shift-click: solo"
        >
          {n}
        </button>
      ))}
    </div>
  );
}

export function FxStemsPanel() {
  return (
    <div className="fxstems">
      {[0, 1].map((d) => (
        <div key={d} className="fxstems-deck" style={{ ['--deck' as string]: DECK_COLORS[d] }}>
          <div className="fxstems-badge">{'AB'[d]}</div>
          <div className="fxstems-rows">
            <FxUnitView deck={d} />
            <StemsView deck={d} />
          </div>
        </div>
      ))}
    </div>
  );
}
