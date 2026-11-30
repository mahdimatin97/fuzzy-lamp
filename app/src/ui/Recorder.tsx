// REC button (top bar) and the save dialog for a finished mix recording.
import { useState } from 'react';
import { engine } from '../engine/EngineClient.ts';
import { useStore } from '../state/store.ts';
import { library } from '../library/instance.ts';
import { cueSheet, tracklistText, type TracklistEntry } from '../engine/recorder.ts';
import { formatTime } from './hooks.ts';

interface Finished {
  blob: Blob | null;
  seconds: number;
  fileName: string | null;
  name: string;
  tracklist: TracklistEntry[];
}

function save(name: string, data: Blob) {
  const url = URL.createObjectURL(data);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function RecordButton() {
  const rec = useStore(engine.store, (s) => s.recording);
  const running = useStore(engine.store, (s) => s.status === 'running');
  const sr = useStore(engine.store, (s) => s.sampleRate);
  const [done, setDone] = useState<Finished | null>(null);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setError(null);
    try {
      await engine.startRecording({ toFile: rec.toFile });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  const stop = async () => {
    const r = await engine.stopRecording();
    const entries: TracklistEntry[] = [...library.store.get().history]
      .filter((h) => h.at >= r.startedAt - 1000 && h.at <= r.startedAt + r.seconds * 1000)
      .sort((a, b) => a.at - b.at)
      .map((h) => ({ offset: Math.max(0, (h.at - r.startedAt) / 1000), artist: h.artist, title: h.title, bpm: h.bpm, key: h.key }));
    const name = r.fileName ?? `hybrid-dj-mix-${new Date(r.startedAt).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-')}.wav`;
    setDone({ blob: r.blob, seconds: r.seconds, fileName: r.fileName, name, tracklist: entries });
  };

  const elapsed = rec.frames / (sr || 48000);
  return (
    <>
      {rec.status === 'idle' ? (
        <button type="button" className="rec-btn" disabled={!running} onClick={() => void start()} title={`Record the mix (master output, ${rec.bits}-bit WAV)`} aria-label="Record mix">
          <i /> REC
        </button>
      ) : (
        <button type="button" className="rec-btn is-rec" onClick={() => void stop()} disabled={rec.status === 'finishing'} aria-label="Stop recording" title="Stop and save the recording">
          <i /> {formatTime(elapsed, false)} ■
          <span className="rec-level" style={{ width: `${Math.min(100, rec.peak * 100)}%` }} />
        </button>
      )}
      {error && <span className="err rec-err">{error}</span>}
      {done && (
        <div className="power rec-dialog" role="dialog" aria-label="Recording finished">
          <div className="power-card">
            <h2>Mix recorded — {formatTime(done.seconds, false)}</h2>
            <p>
              {done.blob ? `${(done.blob.size / 1048576).toFixed(1)} MB · ${rec.bits}-bit WAV · ${sr} Hz` : `Saved directly to ${done.fileName}`}
              {done.tracklist.length ? ` · ${done.tracklist.length} tracks in the tracklist` : ''}
            </p>
            {done.blob && (
              <input className="rec-name" value={done.name} onChange={(e) => setDone({ ...done, name: e.target.value })} aria-label="File name" />
            )}
            <div className="rec-actions">
              {done.blob && <button type="button" className="sd-btn sd-switch" onClick={() => save(done.name.endsWith('.wav') ? done.name : `${done.name}.wav`, done.blob!)}>SAVE WAV</button>}
              <button type="button" className="sd-btn" disabled={!done.tracklist.length} onClick={() => save(done.name.replace(/\.wav$/i, '') + '-tracklist.txt', new Blob([tracklistText(done.tracklist)], { type: 'text/plain' }))}>TRACKLIST .TXT</button>
              <button type="button" className="sd-btn" disabled={!done.tracklist.length} onClick={() => save(done.name.replace(/\.wav$/i, '') + '.cue', new Blob([cueSheet(done.tracklist, done.name, 'HYBRID DJ PRO mix')], { type: 'text/plain' }))}>CUE SHEET</button>
              <button type="button" className="sd-btn sd-abort" onClick={() => (done.blob && !confirm('Discard this recording?') ? null : setDone(null))}>{done.blob ? 'CLOSE' : 'OK'}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
