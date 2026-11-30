// Music library: sidebar (views + playlists), search, sortable track table with analysis
// columns, harmonic colouring against the track on air, pre-listen, history and exports.
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { engine } from '../engine/EngineClient.ts';
import { useStore } from '../state/store.ts';
import { actions, ui } from '../state/uiState.ts';
import { library } from '../library/instance.ts';
import { compatibilityScore, keyLabel, matches, parseQuery, sortTracks, type SortColumn, type TrackRecord } from '../library/query.ts';
import type { LibraryView } from '../library/library.ts';
import { keyCompatibility, parseKey } from '../ai/camelot.ts';
import { pair } from '../ai/smartDj.ts';
import { isSupportedFile, SUPPORTED_EXTENSIONS } from '../audio/decode.ts';
import { formatTime } from './hooks.ts';

const COLUMNS: { col: SortColumn; label: string; cls: string }[] = [
  { col: 'title', label: 'TITLE', cls: 'c-title' },
  { col: 'artist', label: 'ARTIST', cls: 'c-artist' },
  { col: 'bpm', label: 'BPM', cls: 'c-num' },
  { col: 'key', label: 'KEY', cls: 'c-key' },
  { col: 'energy', label: 'E', cls: 'c-small' },
  { col: 'duration', label: 'TIME', cls: 'c-num' },
  { col: 'playCount', label: 'PLAYS', cls: 'c-small' },
];

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const sameView = (a: LibraryView, b: LibraryView) => JSON.stringify(a) === JSON.stringify(b);

export function LibraryPanel() {
  const st = useStore(library.store, (s) => s);
  const expanded = useStore(ui, (s) => s.bottomExpanded);
  const running = useStore(engine.store, (s) => s.status === 'running');
  const t = useStore(engine.store, (s) => s.telemetry);
  const [over, setOver] = useState(false);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  // reference for harmonic colouring and the "compatible" view: the deck on air (or chosen deck)
  const refDeck = st.view.kind === 'compatible' ? st.view.deck : pair().out;
  const refSnap = t.decks[refDeck].loaded ? engine.snapshot(refDeck) : null;
  const refKey = refSnap?.key ? parseKey(refSnap.key) : null;
  const ref = refSnap && refSnap.gridBpm ? { bpm: refSnap.gridBpm * refSnap.tempo, key: refSnap.key ?? null } : null;

  const rows = useMemo(() => {
    const q = parseQuery(st.query);
    let list: TrackRecord[];
    if (st.view.kind === 'playlist') {
      const p = st.playlists.find((x) => x.id === (st.view as { id: string }).id);
      list = (p?.trackIds ?? []).map((id) => st.tracks.find((x) => x.id === id)).filter(Boolean) as TrackRecord[];
    } else if (st.view.kind === 'recent') {
      list = sortTracks(st.tracks, 'addedAt', -1).slice(0, 100);
    } else list = st.tracks;
    list = list.filter((x) => matches(x, q));
    if (st.view.kind === 'compatible') {
      if (!ref) return [];
      const loadedIds = new Set(engine.store.get().decks.map((d) => (d.file ? `${d.file.name}|${d.file.size}|${d.file.lastModified}` : '')));
      return list
        .filter((x) => !loadedIds.has(x.id))
        .map((x) => ({ x, s: compatibilityScore(x, ref) }))
        .filter((r) => r.s > 0)
        .sort((a, b) => b.s - a.s)
        .map((r) => ({ ...r.x, _score: r.s }));
    }
    if (st.view.kind === 'playlist' && st.sort.col === 'addedAt') return list; // playlist order
    return sortTracks(list, st.sort.col, st.sort.dir);
  }, [st.tracks, st.playlists, st.view, st.query, st.sort, ref?.bpm, ref?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const setView = (view: LibraryView) => library.store.set({ view });
  const sortBy = (col: SortColumn) => library.store.set((s) => ({ sort: { col, dir: s.sort.col === col ? ((-s.sort.dir) as 1 | -1) : col === 'title' || col === 'artist' ? 1 : -1 } }));

  const importFiles = (files: File[]) => void library.importFiles(files.filter((f) => isSupportedFile(f.name)));
  const addFolder = async () => {
    const picker = (window as unknown as { showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
    if (picker) {
      try {
        await library.addFolder(await picker());
      } catch {
        /* cancelled */
      }
    } else folderInput.current?.click();
  };

  const preview = async (x: TrackRecord) => {
    if (previewing === x.id) {
      engine.stopPreview();
      setPreviewing(null);
      return;
    }
    const file = await library.getFile(x.id);
    if (!file) return;
    const s = engine.store.get();
    const anyPlaying = s.telemetry.decks.some((d) => d.playing);
    const toMaster = s.headphones === 'off' && !anyPlaying;
    if (s.headphones === 'off' && anyPlaying) {
      library.store.set({ error: 'Enable the headphone output (PHONES → Out) to pre-listen while a deck is playing.' });
      return;
    }
    // start at the first drop/chorus when the structure is known
    const a = await library.analysisStore().get(x.id);
    const main = a?.structure?.sections.find((sec) => sec.label === 'drop' || sec.label === 'chorus');
    library.store.set({ error: null });
    try {
      await engine.previewFile(file, main ? main.start : null, 30, toMaster);
      setPreviewing(x.id); // resolves once playback has started
    } catch (err) {
      library.store.set({ error: String(err) });
    }
  };
  const previewPlaying = t.mixer.previewPlaying;
  useEffect(() => {
    if (!previewPlaying) setPreviewing(null); // excerpt finished or stopped elsewhere
  }, [previewPlaying]);

  const keyClass = (x: TrackRecord) => {
    if (!refKey) return '';
    const c = keyCompatibility(refKey, parseKey(x.camelot ?? x.key ?? x.tagKey));
    return c ? (c.score >= 0.85 ? 'k-good' : c.score >= 0.5 ? 'k-ok' : 'k-bad') : '';
  };
  const currentPlaylist = st.view.kind === 'playlist' ? st.playlists.find((p) => p.id === (st.view as { id: string }).id) : undefined;

  return (
    <section
      className={`library ${over ? 'is-dragover' : ''}`}
      aria-label="Library"
      onDragOver={(e: DragEvent) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e: DragEvent) => {
        e.preventDefault();
        setOver(false);
        importFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <nav className="lib-side" aria-label="Library views">
        {(
          [
            [{ kind: 'all' }, `All tracks (${st.tracks.length})`],
            [{ kind: 'recent' }, 'Recently added'],
            [{ kind: 'history' }, `History (${st.history.length})`],
            [{ kind: 'compatible', deck: 0 }, 'Compatible with A'],
            [{ kind: 'compatible', deck: 1 }, 'Compatible with B'],
          ] as [LibraryView, string][]
        ).map(([v, label]) => (
          <button key={label} type="button" className={sameView(st.view, v) ? 'is-on' : ''} onClick={() => setView(v)}>
            {label}
          </button>
        ))}
        <div className="lib-side-head">
          PLAYLISTS
          <button type="button" className="btn-link" onClick={() => void library.createPlaylist(`Playlist ${st.playlists.length + 1}`).then((p) => setView({ kind: 'playlist', id: p.id }))}>
            + new
          </button>
        </div>
        {st.playlists.map((p) => (
          <button
            key={p.id}
            type="button"
            className={st.view.kind === 'playlist' && st.view.id === p.id ? 'is-on' : ''}
            onClick={() => setView({ kind: 'playlist', id: p.id })}
            onDoubleClick={() => {
              const name = prompt('Rename playlist', p.name);
              if (name) void library.renamePlaylist(p.id, name);
            }}
            onDragOver={(e) => e.dataTransfer.types.includes('application/x-hdj-track') && e.preventDefault()}
            onDrop={(e) => {
              const id = e.dataTransfer.getData('application/x-hdj-track');
              if (id) void library.addToPlaylist(p.id, [id]);
            }}
            title="Double-click to rename · drop tracks here"
          >
            ♫ {p.name} <span className="muted">{p.trackIds.length}</span>
          </button>
        ))}
      </nav>

      <div className="lib-main">
        <div className="lib-toolbar">
          <input
            className="tray-search"
            placeholder="Search…  bpm:120-128  key:8A  energy:6+"
            value={st.query}
            onChange={(e) => library.store.set({ query: e.target.value })}
            aria-label="Search library"
          />
          <button type="button" className="btn-small" onClick={() => fileInput.current?.click()}>IMPORT FILES</button>
          <button type="button" className="btn-small" onClick={() => void addFolder()} title="Add a whole folder (referenced, not copied, where the browser allows)">ADD FOLDER</button>
          <input ref={fileInput} type="file" multiple hidden accept={SUPPORTED_EXTENSIONS.map((e) => '.' + e).join(',') + ',audio/*'} onChange={(e) => { importFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
          <input ref={folderInput} type="file" hidden multiple {...({ webkitdirectory: '' } as object)} onChange={(e) => { importFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
          {currentPlaylist && (
            <>
              <button type="button" className="btn-small" onClick={() => download(`${currentPlaylist.name}.m3u`, library.exportM3U(currentPlaylist.id), 'audio/x-mpegurl')}>EXPORT M3U</button>
              <button type="button" className="btn-small" onClick={() => confirm(`Delete playlist "${currentPlaylist.name}"?`) && void library.deletePlaylist(currentPlaylist.id)}>DELETE</button>
            </>
          )}
          {st.view.kind === 'history' && (
            <>
              <button type="button" className="btn-small" onClick={() => download('hybrid-dj-history.csv', library.exportHistoryCSV(), 'text/csv')}>EXPORT CSV</button>
              <button type="button" className="btn-small" onClick={() => confirm('Clear the play history?') && void library.clearHistory()}>CLEAR</button>
            </>
          )}
          <span className="lib-status">
            {st.error ? <span className="err">{st.error}</span> : st.queue.pending ? `analysing ${st.queue.pending} · ${st.queue.current ?? ''}` : st.ready ? `${st.tracks.length} tracks` : 'opening library…'}
          </span>
          <button type="button" className="btn-icon" onClick={() => ui.set((s) => ({ bottomExpanded: !s.bottomExpanded }))} aria-label={expanded ? 'Collapse library' : 'Expand library'} title={expanded ? 'Collapse' : 'Expand'}>
            {expanded ? '▾' : '▴'}
          </button>
        </div>

        {st.view.kind === 'history' ? (
          <div className="lib-table" role="table" aria-label="Play history">
            <div className="lib-row lib-head hist" role="row"><span>TIME</span><span>DECK</span><span>ARTIST</span><span>TITLE</span><span>BPM</span><span>KEY</span></div>
            {st.history.length === 0 && <div className="tray-empty">Nothing played yet.</div>}
            {st.history.slice(0, 400).map((h) => (
              <div key={h.id} className="lib-row hist" role="row">
                <span className="mono">{new Date(h.at).toLocaleTimeString()}</span>
                <span>{'AB'[h.deck]}</span>
                <span>{h.artist}</span>
                <span className="c-title">{h.title}</span>
                <span className="mono">{h.bpm?.toFixed(1) ?? '—'}</span>
                <span className="mono">{h.key ?? '—'}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="lib-table" role="table" aria-label="Tracks">
            <div className="lib-row lib-head" role="row">
              <span />
              {COLUMNS.map((c) => (
                <button key={c.col} type="button" className={c.cls} onClick={() => sortBy(c.col)}>
                  {c.label}{st.sort.col === c.col ? (st.sort.dir > 0 ? ' ▲' : ' ▼') : ''}
                </button>
              ))}
              <span>{st.view.kind === 'compatible' ? 'MATCH' : ''}</span>
              <span />
            </div>
            {rows.length === 0 && (
              <div className="tray-empty">
                {st.view.kind === 'compatible'
                  ? ref ? 'No compatible tracks in the library.' : `Load an analysed track on deck ${'AB'[refDeck]}.`
                  : st.tracks.length ? 'No match.' : `Drop audio files here or IMPORT FILES (${SUPPORTED_EXTENSIONS.slice(0, 5).join(', ').toUpperCase()}…). They are analysed once and kept in the library.`}
              </div>
            )}
            {rows.slice(0, 400).map((x) => (
              <div
                key={x.id}
                className="lib-row"
                role="row"
                draggable
                onDragStart={(e) => e.dataTransfer.setData('application/x-hdj-track', x.id)}
                onDoubleClick={() => running && void actions.loadTrack(engine.store.get().telemetry.decks[0].playing ? 1 : 0, x.id)}
              >
                <button type="button" className={`lib-prev ${previewing === x.id ? 'is-on' : ''}`} disabled={!running} onClick={() => void preview(x)} title="Pre-listen 30 s in the headphones" aria-label={`Preview ${x.title}`}>
                  {previewing === x.id ? '■' : '🎧'}
                </button>
                <span className="c-title" title={x.fileName}>{x.title}{x.analysis === 'error' ? <span className="err" title={x.error}> ⚠</span> : null}</span>
                <span className="c-artist">{x.artist}</span>
                <span className="c-num mono">{x.analysis === 'pending' || x.analysis === 'running' ? '…' : (x.bpm ?? x.tagBpm)?.toFixed(1) ?? '—'}</span>
                <span className={`c-key mono ${keyClass(x)}`}>{keyLabel(x)}</span>
                <span className="c-small mono">{x.energy ?? '—'}</span>
                <span className="c-num mono">{x.duration ? formatTime(x.duration, false) : '—'}</span>
                <span className="c-small mono">{x.playCount || ''}</span>
                <span className="mono">{'_score' in x ? `${Math.round((x as { _score: number })._score * 100)}%` : ''}</span>
                <span className="lib-actions">
                  <button type="button" className="btn-small deck-a" disabled={!running} onClick={() => void actions.loadTrack(0, x.id)} aria-label={`Load ${x.title} to A`}>A</button>
                  <button type="button" className="btn-small deck-b" disabled={!running} onClick={() => void actions.loadTrack(1, x.id)} aria-label={`Load ${x.title} to B`}>B</button>
                  {currentPlaylist ? (
                    <button type="button" className="btn-small" onClick={() => void library.removeFromPlaylist(currentPlaylist.id, x.id)} title="Remove from playlist">−</button>
                  ) : (
                    <select
                      className="lib-add"
                      value=""
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v === '__new') void library.createPlaylist(`Playlist ${st.playlists.length + 1}`, [x.id]);
                        else if (v === '__del') confirm(`Remove "${x.title}" from the library?`) && void library.removeTrack(x.id);
                        else if (v === '__re') library.reanalyze(x.id);
                        else if (v) void library.addToPlaylist(v, [x.id]);
                      }}
                      aria-label={`Add ${x.title} to playlist`}
                      title="Add to playlist / more"
                    >
                      <option value="">+</option>
                      {st.playlists.map((p) => (
                        <option key={p.id} value={p.id}>→ {p.name}</option>
                      ))}
                      <option value="__new">→ new playlist</option>
                      <option value="__re">re-analyse</option>
                      <option value="__del">remove from library</option>
                    </select>
                  )}
                </span>
              </div>
            ))}
            {rows.length > 400 && <div className="tray-empty">{rows.length - 400} more — refine the search.</div>}
          </div>
        )}
      </div>
    </section>
  );
}
