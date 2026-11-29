// One DJ deck: track info, overview waveform, jog wheel, transport, tempo/key section,
// hot cues and loops. Every control sends a real engine command.
import { useRef, useState, type DragEvent } from 'react';
import { engine } from '../engine/EngineClient.ts';
import { NUM_HOT_CUES } from '../engine/types.ts';
import { useStore } from '../state/store.ts';
import { actions, modifiers, ui, type TempoRange } from '../state/uiState.ts';
import { isSupportedFile, SUPPORTED_EXTENSIONS } from '../audio/decode.ts';
import { Fader, PadButton } from './controls.tsx';
import { JogWheel } from './JogWheel.tsx';
import { OverviewWaveform } from './Waveforms.tsx';
import { DECK_COLORS, HOT_CUE_COLORS, formatTime } from './hooks.ts';

export function Deck({ deck }: { deck: number }) {
  const t = useStore(engine.store, (s) => s.telemetry.decks[deck]);
  const info = useStore(engine.store, (s) => s.decks[deck]);
  const running = useStore(engine.store, (s) => s.status === 'running');
  const tempoPct = useStore(ui, (s) => s.tempoPct[deck]);
  const range = useStore(ui, (s) => s.tempoRange[deck]);
  const keyShift = useStore(ui, (s) => s.keyShift[deck]);
  const keyLock = useStore(ui, (s) => s.keyLock[deck]);
  const [dragOver, setDragOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const letter = 'AB'[deck];
  const color = DECK_COLORS[deck];

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const trayId = e.dataTransfer.getData('application/x-hdj-file');
    if (trayId) {
      const f = ui.get().files.find((x) => String(x.id) === trayId);
      if (f) void actions.load(deck, f.file);
      return;
    }
    const file = Array.from(e.dataTransfer.files).find((f) => isSupportedFile(f.name));
    if (file) void actions.load(deck, file);
  };

  const tagBpm = info.meta?.tagBpm;
  const bpm = tagBpm ? tagBpm * t.rate : null;
  const remaining = Math.max(0, t.duration - t.position);
  const pitchSemis = keyLock ? keyShift : keyShift + 12 * Math.log2(Math.max(t.rate, 1e-3));

  return (
    <section
      className={`deck ${dragOver ? 'is-dragover' : ''}`}
      style={{ ['--deck' as string]: color }}
      data-deck={letter}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={onDrop}
      aria-label={`Deck ${letter}`}
    >
      <header className="deck-head">
        <div className="deck-badge">{letter}</div>
        <div className="deck-track">
          <div className="deck-title" title={info.meta?.fileName}>
            {info.loading ? `Loading ${info.loading.name}…` : info.meta?.title ?? 'No track loaded'}
          </div>
          <div className="deck-artist">
            {info.error ? <span className="err">{info.error}</span> : info.meta?.artist || (info.meta ? '—' : `Drop or load a ${SUPPORTED_EXTENSIONS.slice(0, 5).join(' / ').toUpperCase()} file`)}
          </div>
        </div>
        <div className="deck-actions">
          <button type="button" className="btn-small" disabled={!running} onClick={() => fileInput.current?.click()}>
            LOAD
          </button>
          <button type="button" className="btn-small" disabled={!t.loaded || t.playing} onClick={() => engine.eject(deck)} title="Eject (stop first)">
            EJECT
          </button>
          <input
            ref={fileInput}
            type="file"
            hidden
            accept={SUPPORTED_EXTENSIONS.map((e) => '.' + e).join(',') + ',audio/*'}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void actions.load(deck, f);
              e.target.value = '';
            }}
          />
        </div>
      </header>

      <div className="deck-readouts">
        <Readout label="BPM" value={bpm ? bpm.toFixed(1) : '—'} hint={tagBpm ? 'from tag' : 'analysis: Phase 4'} />
        <Readout label="KEY" value={(info.meta?.tagKey ?? '—') + (keyShift ? ` ${keyShift > 0 ? '+' : ''}${keyShift}` : '')} />
        <Readout label="TEMPO" value={`${tempoPct >= 0 ? '+' : ''}${tempoPct.toFixed(2)}%`} accent={tempoPct !== 0} />
        <Readout label="PITCH" value={`${pitchSemis >= 0 ? '+' : ''}${pitchSemis.toFixed(2)} st`} accent={Math.abs(pitchSemis) > 0.005} />
        <Readout label="ELAPSED" value={formatTime(t.position)} />
        <Readout label="REMAIN" value={`-${formatTime(remaining)}`} warn={t.loaded && remaining < 30} />
      </div>

      {info.loading && (
        <div className="deck-progress" aria-label="loading progress">
          <div style={{ width: `${Math.round((info.loading.stage === 'uploading' ? 0.5 + info.loading.progress * 0.5 : info.loading.stage === 'decoding' ? 0.25 : 0.05) * 100)}%` }} />
        </div>
      )}
      <OverviewWaveform deck={deck} />

      <div className="deck-body">
        <div className="deck-left">
          <div className="engine-mode" title="Direct = bit-exact / vinyl resampling. Stretch = Signalsmith Stretch time-stretch & pitch-shift.">
            {t.voice === 'stretch' ? 'STRETCH' : 'DIRECT'}
          </div>
          <JogWheel deck={deck} />
          <div className="transport">
            <PadButton className="btn-cue" active={t.cuePreviewing} disabled={!t.loaded} onPress={() => engine.cueDown(deck)} onRelease={() => engine.cueUp(deck)} title="CUE (hold to preview)">
              CUE
            </PadButton>
            <PadButton className={`btn-play ${t.playing ? 'is-playing' : ''}`} disabled={!t.loaded} onPress={() => engine.togglePlay(deck)} title="Play / Pause">
              {t.playing ? '❚❚' : '▶'}
            </PadButton>
          </div>
        </div>

        <div className="deck-tempo">
          <div className="tempo-ranges" role="group" aria-label="tempo range">
            {([8, 16, 50] as TempoRange[]).map((r) => (
              <button key={r} type="button" className={`chip ${range === r ? 'is-on' : ''}`} onClick={() => actions.setTempoRange(deck, r)}>
                ±{r}
              </button>
            ))}
          </div>
          <div className="tempo-fader-wrap">
            <div className="tempo-scale"><span>-</span><span>0</span><span>+</span></div>
            <Fader
              value={tempoPct}
              min={-range}
              max={range}
              invert
              centerDetent
              defaultValue={0}
              step={range / 400}
              onChange={(v) => actions.setTempoPct(deck, v)}
              label={`Deck ${letter} tempo`}
              className="tempo-fader"
            />
          </div>
          <button type="button" className={`chip mt ${keyLock ? 'is-on' : ''}`} onClick={() => actions.setKeyLock(deck, !keyLock)} title="Key lock / Master Tempo: tempo changes keep the original pitch">
            KEY LOCK
          </button>
          <div className="bend">
            <PadButton onPress={() => engine.setBend(deck, -0.04)} onRelease={() => engine.setBend(deck, 0)} title="Pitch bend − (hold)">‹‹</PadButton>
            <PadButton onPress={() => engine.setBend(deck, 0.04)} onRelease={() => engine.setBend(deck, 0)} title="Pitch bend + (hold)">››</PadButton>
          </div>
          <button type="button" className="chip" onClick={() => actions.setTempoPct(deck, 0)} disabled={tempoPct === 0}>
            TEMPO 0
          </button>
          <div className="key-shift" role="group" aria-label="key shift">
            <div className="key-label">KEY SHIFT</div>
            <div className="key-row">
              <button type="button" className="chip" onClick={() => actions.setKeyShift(deck, keyShift - 1)} aria-label="key down">−</button>
              <span className={`key-val ${keyShift ? 'is-on' : ''}`}>{keyShift > 0 ? '+' : ''}{keyShift}</span>
              <button type="button" className="chip" onClick={() => actions.setKeyShift(deck, keyShift + 1)} aria-label="key up">+</button>
            </div>
            <button type="button" className="chip" onClick={() => actions.setKeyShift(deck, 0)} disabled={!keyShift}>RESET</button>
          </div>
        </div>
      </div>

      <div className="hotcues" role="group" aria-label="hot cues">
        {Array.from({ length: NUM_HOT_CUES }, (_, i) => {
          const set = t.hotCues[i] >= 0;
          return (
            <PadButton
              key={i}
              className={`hotcue ${set ? 'is-set' : ''}`}
              style={set ? { ['--hc' as string]: HOT_CUE_COLORS[i] } : undefined}
              disabled={!t.loaded}
              title={set ? `Hot cue ${String.fromCharCode(65 + i)} @ ${formatTime(t.hotCues[i])} — shift+click or right-click to delete` : 'Set hot cue at current position'}
              onPress={() => (modifiers.shift && set ? engine.clearHotCue(deck, i) : engine.hotCue(deck, i))}
              onContextMenu={() => set && engine.clearHotCue(deck, i)}
            >
              <span className="hc-letter">{String.fromCharCode(65 + i)}</span>
              <span className="hc-time">{set ? formatTime(t.hotCues[i], false) : ''}</span>
            </PadButton>
          );
        })}
      </div>

      <div className="loops" role="group" aria-label="loops">
        <PadButton disabled={!t.loaded} active={t.loopStart >= 0 && !t.loopActive && t.loopEnd < 0} onPress={() => engine.loopIn(deck)}>IN</PadButton>
        <PadButton disabled={!t.loaded || t.loopStart < 0} onPress={() => engine.loopOut(deck)}>OUT</PadButton>
        <PadButton
          disabled={!t.loaded || !(t.loopEnd > t.loopStart && t.loopStart >= 0)}
          active={t.loopActive}
          className="loop-toggle"
          onPress={() => (t.loopActive ? engine.loopExit(deck) : engine.reloop(deck))}
        >
          {t.loopActive ? 'EXIT' : 'RELOOP'}
        </PadButton>
        <PadButton disabled={!(t.loopEnd > t.loopStart && t.loopStart >= 0)} onPress={() => engine.scaleLoop(deck, 0.5)}>½</PadButton>
        <PadButton disabled={!(t.loopEnd > t.loopStart && t.loopStart >= 0)} onPress={() => engine.scaleLoop(deck, 2)}>×2</PadButton>
        <div className="loop-len">{t.loopEnd > t.loopStart && t.loopStart >= 0 ? `${(t.loopEnd - t.loopStart).toFixed(3)} s` : 'LOOP'}</div>
      </div>
    </section>
  );
}

function Readout({ label, value, accent, warn, hint }: { label: string; value: string; accent?: boolean; warn?: boolean; hint?: string }) {
  return (
    <div className={`readout ${accent ? 'is-accent' : ''} ${warn ? 'is-warn' : ''}`} title={hint}>
      <div className="readout-label">{label}</div>
      <div className="readout-value">{value}</div>
    </div>
  );
}
