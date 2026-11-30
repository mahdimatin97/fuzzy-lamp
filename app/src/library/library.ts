// Music library: persistent tracks, analysis results, playlists, play history and settings,
// all in IndexedDB. Files imported individually are stored in the browser (so they survive a
// reload); folders added with the File System Access API are referenced, not copied.
// Every track is analysed once in the background (BPM, grid, key, energy, structure) and
// the results are reused by the decks.

import { createStore } from '../state/store.ts';
import { readMetadata } from '../audio/metadata.ts';
import { isSupportedFile } from '../audio/decode.ts';
import { camelotLabel } from '../ai/camelot.ts';
import type { AnalysisStore, CachedAnalysis } from '../engine/EngineClient.ts';
import type { Db } from './db.ts';
import type { SortColumn, TrackRecord } from './query.ts';

export interface Playlist {
  id: string;
  name: string;
  trackIds: string[];
  createdAt: number;
}

export interface HistoryEntry {
  id?: number;
  trackId: string;
  deck: number;
  at: number;
  title: string;
  artist: string;
  bpm?: number;
  key?: string;
}

export type LibraryView =
  | { kind: 'all' }
  | { kind: 'recent' }
  | { kind: 'history' }
  | { kind: 'playlist'; id: string }
  | { kind: 'compatible'; deck: number };

export interface LibraryState {
  ready: boolean;
  tracks: TrackRecord[];
  playlists: Playlist[];
  history: HistoryEntry[];
  view: LibraryView;
  query: string;
  sort: { col: SortColumn; dir: 1 | -1 };
  queue: { pending: number; current: string | null };
  storage: { usage: number; quota: number; persisted: boolean } | null;
  error: string | null;
}

type FileRecord = { id: string; blob?: Blob; name?: string; lastModified?: number; handle?: FileSystemFileHandle };
type Analyzer = (file: File) => Promise<CachedAnalysis>;

export const trackId = (f: { name: string; size: number; lastModified: number }) => `${f.name}|${f.size}|${f.lastModified}`;
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

export class Library {
  readonly store = createStore<LibraryState>({
    ready: false,
    tracks: [],
    playlists: [],
    history: [],
    view: { kind: 'all' },
    query: '',
    sort: { col: 'addedAt', dir: -1 },
    queue: { pending: 0, current: null },
    storage: null,
    error: null,
  });

  private db: Db | null = null;
  private analyzer: Analyzer | null = null;
  private running = false;
  private handles = new Map<string, FileSystemFileHandle>();

  async init(db: Db, analyzer: Analyzer): Promise<void> {
    this.db = db;
    this.analyzer = analyzer;
    const [tracks, playlists, history] = await Promise.all([
      db.getAll<TrackRecord>('tracks'),
      db.getAll<Playlist>('playlists'),
      db.getAll<HistoryEntry>('history'),
    ]);
    // interrupted analyses are retried
    for (const t of tracks) if (t.analysis === 'running') t.analysis = 'pending';
    this.store.set({ ready: true, tracks, playlists, history: history.sort((a, b) => b.at - a.at).slice(0, 1000) });
    void this.updateStorage();
    void this.pump();
  }

  // ---------------------------------------------------------------- import

  /** Imports files into the browser library (copies them into IndexedDB). Returns new records. */
  async importFiles(files: File[]): Promise<TrackRecord[]> {
    const added: TrackRecord[] = [];
    for (const file of files.filter((f) => isSupportedFile(f.name))) {
      const id = trackId(file);
      if (this.find(id)) continue;
      await this.db!.put('files', { id, blob: file, name: file.name, lastModified: file.lastModified } satisfies FileRecord);
      added.push(await this.addRecord(file, id, 'blob'));
    }
    void this.updateStorage();
    void this.pump();
    return added;
  }

  /** Adds a folder by reference (File System Access API, Chromium). Returns new records. */
  async addFolder(dir: FileSystemDirectoryHandle): Promise<TrackRecord[]> {
    const added: TrackRecord[] = [];
    const walk = async (d: FileSystemDirectoryHandle, path: string) => {
      for await (const entry of (d as unknown as { values(): AsyncIterable<FileSystemHandle> }).values()) {
        if (entry.kind === 'directory') await walk(entry as FileSystemDirectoryHandle, `${path}/${entry.name}`);
        else if (isSupportedFile(entry.name)) {
          const h = entry as FileSystemFileHandle;
          const file = await h.getFile();
          const id = trackId(file);
          if (this.find(id)) continue;
          this.handles.set(id, h);
          await this.db!.put('files', { id, handle: h } satisfies FileRecord);
          added.push(await this.addRecord(file, id, 'handle', path));
        }
      }
    };
    await walk(dir, dir.name);
    void this.pump();
    return added;
  }

  private async addRecord(file: File, id: string, source: 'blob' | 'handle', folder?: string): Promise<TrackRecord> {
    const head = await file.slice(0, 512 * 1024).arrayBuffer();
    const meta = readMetadata(file.name, head);
    const rec: TrackRecord = {
      id,
      fileName: file.name,
      title: meta.title,
      artist: meta.artist,
      size: file.size,
      lastModified: file.lastModified,
      addedAt: Date.now(),
      source,
      folder,
      tagBpm: meta.tagBpm,
      tagKey: meta.tagKey,
      analysis: 'pending',
      playCount: 0,
    };
    await this.db!.put('tracks', rec);
    this.store.set((s) => ({ tracks: [...s.tracks, rec] }));
    return rec;
  }

  find(id: string): TrackRecord | undefined {
    return this.store.get().tracks.find((t) => t.id === id);
  }

  /** The audio file of a track (asks for folder permission again when needed). */
  async getFile(id: string): Promise<File | null> {
    const rec = await this.db!.get<FileRecord>('files', id);
    if (!rec) return null;
    if (rec.blob) {
      // some IndexedDB implementations return a plain Blob: rebuild the File identity
      if (rec.blob instanceof File && rec.blob.name) return rec.blob;
      return new File([rec.blob], rec.name ?? id.split('|')[0], { lastModified: rec.lastModified ?? 0, type: rec.blob.type });
    }
    const h = this.handles.get(id) ?? rec.handle;
    if (!h) return null;
    const perm = h as unknown as { queryPermission?(o: object): Promise<string>; requestPermission?(o: object): Promise<string> };
    if (perm.queryPermission && (await perm.queryPermission({ mode: 'read' })) !== 'granted') {
      if (!perm.requestPermission || (await perm.requestPermission({ mode: 'read' })) !== 'granted') {
        throw new Error('permission to read the folder was not granted');
      }
    }
    return h.getFile();
  }

  async removeTrack(id: string): Promise<void> {
    await Promise.all([this.db!.delete('tracks', id), this.db!.delete('files', id), this.db!.delete('analysis', id)]);
    const playlists = this.store.get().playlists.map((p) => ({ ...p, trackIds: p.trackIds.filter((t) => t !== id) }));
    await Promise.all(playlists.map((p) => this.db!.put('playlists', p)));
    this.store.set((s) => ({ tracks: s.tracks.filter((t) => t.id !== id), playlists }));
    void this.updateStorage();
  }

  private async patchTrack(id: string, patch: Partial<TrackRecord>): Promise<void> {
    const cur = this.find(id);
    if (!cur) return;
    const next = { ...cur, ...patch };
    await this.db!.put('tracks', next);
    this.store.set((s) => ({ tracks: s.tracks.map((t) => (t.id === id ? next : t)) }));
  }

  // ---------------------------------------------------------------- background analysis

  /** Analyses pending tracks one at a time (decode + worker), storing the results. */
  private async pump(): Promise<void> {
    if (this.running || !this.analyzer) return;
    this.running = true;
    try {
      for (;;) {
        const next = this.store.get().tracks.find((t) => t.analysis === 'pending');
        const pending = this.store.get().tracks.filter((t) => t.analysis === 'pending').length;
        this.store.set({ queue: { pending, current: next?.title ?? null } });
        if (!next) break;
        await this.patchTrack(next.id, { analysis: 'running' });
        try {
          const file = await this.getFile(next.id);
          if (!file) throw new Error('file missing');
          const a = await this.analyzer(file);
          await this.applyAnalysis(next.id, a);
        } catch (err) {
          await this.patchTrack(next.id, { analysis: 'error', error: err instanceof Error ? err.message : String(err) });
        }
      }
    } finally {
      this.running = false;
    }
  }

  /** Copies analysis results into the track record (for the table, search and filters). */
  async applyAnalysis(id: string, a: CachedAnalysis): Promise<void> {
    const key = a.key && a.key.confidence >= 0.2 ? a.key.key : null;
    await this.patchTrack(id, {
      analysis: 'done',
      duration: a.duration ?? this.find(id)?.duration,
      bpm: a.grid?.bpm,
      gridConfidence: a.grid?.confidence,
      key: key?.name,
      camelot: key ? camelotLabel(key) : undefined,
      keyConfidence: a.key?.confidence,
      energy: a.structure?.energyLevel,
      error: undefined,
    });
  }

  reanalyze(id: string): void {
    void this.db!.delete('analysis', id).then(async () => {
      await this.patchTrack(id, { analysis: 'pending' });
      void this.pump();
    });
  }

  /** Persistent analysis store for the engine (keys are track ids). */
  analysisStore(): AnalysisStore {
    return {
      get: async (key) => this.db?.get<CachedAnalysis>('analysis', key),
      put: (key, value) => {
        if (!this.db) return;
        void this.db.put('analysis', value, key);
        // grid edits / tonal results made on a deck update the library record too
        if (this.find(key) && value.key !== undefined) void this.applyAnalysis(key, value);
      },
    };
  }

  // ---------------------------------------------------------------- playlists

  async createPlaylist(name: string, trackIds: string[] = []): Promise<Playlist> {
    const p: Playlist = { id: uid(), name: name.trim() || 'Playlist', trackIds, createdAt: Date.now() };
    await this.db!.put('playlists', p);
    this.store.set((s) => ({ playlists: [...s.playlists, p] }));
    return p;
  }

  private async savePlaylist(p: Playlist): Promise<void> {
    await this.db!.put('playlists', p);
    this.store.set((s) => ({ playlists: s.playlists.map((x) => (x.id === p.id ? p : x)) }));
  }

  async renamePlaylist(id: string, name: string): Promise<void> {
    const p = this.store.get().playlists.find((x) => x.id === id);
    if (p) await this.savePlaylist({ ...p, name: name.trim() || p.name });
  }

  async deletePlaylist(id: string): Promise<void> {
    await this.db!.delete('playlists', id);
    this.store.set((s) => ({ playlists: s.playlists.filter((p) => p.id !== id), view: s.view.kind === 'playlist' && s.view.id === id ? { kind: 'all' } : s.view }));
  }

  async addToPlaylist(id: string, trackIds: string[]): Promise<void> {
    const p = this.store.get().playlists.find((x) => x.id === id);
    if (p) await this.savePlaylist({ ...p, trackIds: [...p.trackIds, ...trackIds.filter((t) => !p.trackIds.includes(t))] });
  }

  async removeFromPlaylist(id: string, trackId: string): Promise<void> {
    const p = this.store.get().playlists.find((x) => x.id === id);
    if (p) await this.savePlaylist({ ...p, trackIds: p.trackIds.filter((t) => t !== trackId) });
  }

  async movePlaylistTrack(id: string, from: number, to: number): Promise<void> {
    const p = this.store.get().playlists.find((x) => x.id === id);
    if (!p) return;
    const ids = [...p.trackIds];
    const [m] = ids.splice(from, 1);
    ids.splice(Math.max(0, Math.min(ids.length, to)), 0, m);
    await this.savePlaylist({ ...p, trackIds: ids });
  }

  // ---------------------------------------------------------------- history

  async recordPlay(id: string, deck: number): Promise<void> {
    const t = this.find(id);
    if (!t) return;
    const entry: HistoryEntry = { trackId: id, deck, at: Date.now(), title: t.title, artist: t.artist, bpm: t.bpm, key: t.camelot };
    entry.id = (await this.db!.put('history', entry)) as number;
    await this.patchTrack(id, { playCount: t.playCount + 1, lastPlayed: entry.at });
    this.store.set((s) => ({ history: [entry, ...s.history].slice(0, 1000) }));
  }

  async clearHistory(): Promise<void> {
    await this.db!.clear('history');
    this.store.set({ history: [] });
  }

  // ---------------------------------------------------------------- export

  exportM3U(playlistId: string): string {
    const p = this.store.get().playlists.find((x) => x.id === playlistId);
    if (!p) return '';
    const lines = ['#EXTM3U', `#PLAYLIST:${p.name}`];
    for (const id of p.trackIds) {
      const t = this.find(id);
      if (!t) continue;
      lines.push(`#EXTINF:${Math.round(t.duration ?? -1)},${t.artist ? t.artist + ' - ' : ''}${t.title}`);
      lines.push(t.folder ? `${t.folder}/${t.fileName}` : t.fileName);
    }
    return lines.join('\n') + '\n';
  }

  exportHistoryCSV(): string {
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [['time', 'deck', 'artist', 'title', 'bpm', 'key'].join(',')];
    for (const h of [...this.store.get().history].reverse())
      rows.push([new Date(h.at).toISOString(), 'AB'[h.deck], h.artist, h.title, h.bpm ?? '', h.key ?? ''].map(esc).join(','));
    return rows.join('\n') + '\n';
  }

  // ---------------------------------------------------------------- settings & storage

  async loadSettings<T>(): Promise<T | undefined> {
    return this.db?.get<T>('settings', 'app');
  }

  async saveSettings(value: unknown): Promise<void> {
    await this.db?.put('settings', value, 'app');
  }

  private async updateStorage(): Promise<void> {
    const nav = typeof navigator !== 'undefined' ? navigator.storage : undefined;
    if (!nav?.estimate) return;
    const [est, persisted] = await Promise.all([nav.estimate(), nav.persisted?.() ?? Promise.resolve(false)]);
    this.store.set({ storage: { usage: est.usage ?? 0, quota: est.quota ?? 0, persisted } });
  }

  async requestPersistence(): Promise<boolean> {
    const ok = (await navigator.storage?.persist?.()) ?? false;
    void this.updateStorage();
    return ok;
  }
}
