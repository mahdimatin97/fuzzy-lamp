// Session track tray: import (button / drag-drop), then load to a deck or drag onto it.
// The persistent library (analysis cache, playlists, history) is Phase 8.
import { useRef, useState } from 'react';
import { engine } from '../engine/EngineClient.ts';
import { useStore } from '../state/store.ts';
import { actions, ui } from '../state/uiState.ts';
import { isSupportedFile, SUPPORTED_EXTENSIONS } from '../audio/decode.ts';

export function TrackTray() {
  const files = useStore(ui, (s) => s.files);
  const decks = useStore(engine.store, (s) => s.decks);
  const running = useStore(engine.store, (s) => s.status === 'running');
  const [query, setQuery] = useState('');
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const shown = files.filter((f) => f.file.name.toLowerCase().includes(query.toLowerCase()));

  return (
    <section
      className={`tray ${over ? 'is-dragover' : ''}`}
      aria-label="Tracks"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        actions.importFiles(Array.from(e.dataTransfer.files).filter((f) => isSupportedFile(f.name)));
      }}
    >
      <div className="tray-head">
        <div className="tray-title">TRACKS</div>
        <input className="tray-search" placeholder="Search…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search tracks" />
        <button type="button" className="btn-small" onClick={() => input.current?.click()}>
          IMPORT FILES
        </button>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          accept={SUPPORTED_EXTENSIONS.map((e) => '.' + e).join(',') + ',audio/*'}
          onChange={(e) => {
            actions.importFiles(Array.from(e.target.files ?? []).filter((f) => isSupportedFile(f.name)));
            e.target.value = '';
          }}
        />
        <div className="tray-hint">Drop audio files here · drag a row onto a deck</div>
      </div>
      <div className="tray-list" role="table">
        {shown.length === 0 && <div className="tray-empty">{files.length ? 'No match' : `No tracks yet — import ${SUPPORTED_EXTENSIONS.slice(0, 5).join(', ').toUpperCase()}…`}</div>}
        {shown.map((f) => {
          const onDeck = decks.findIndex((d) => d.file === f.file);
          return (
            <div
              key={f.id}
              className="tray-row"
              role="row"
              draggable
              onDragStart={(e) => e.dataTransfer.setData('application/x-hdj-file', String(f.id))}
              onDoubleClick={() => running && void actions.load(decks[0].file ? 1 : 0, f.file)}
            >
              <span className="tray-name" role="cell">{f.file.name}</span>
              <span className="tray-size" role="cell">{(f.file.size / 1048576).toFixed(1)} MB</span>
              <span className="tray-on" role="cell">{onDeck >= 0 ? `ON ${'AB'[onDeck]}` : ''}</span>
              <button type="button" className="btn-small deck-a" disabled={!running} onClick={() => void actions.load(0, f.file)}>
                → A
              </button>
              <button type="button" className="btn-small deck-b" disabled={!running} onClick={() => void actions.load(1, f.file)}>
                → B
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
