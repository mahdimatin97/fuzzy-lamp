// Library persistence (IndexedDB via fake-indexeddb), queries, playlists, history, exports.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/library/db.ts';
import { Library } from '../src/library/library.ts';
import { compatibilityScore, matches, parseQuery, sortTracks, type TrackRecord } from '../src/library/query.ts';
import type { CachedAnalysis } from '../src/engine/EngineClient.ts';

const wav = (name: string, bytes = 4000) => new File([new Uint8Array(bytes)], name, { lastModified: 1700000000000 });
// fake analyzer: BPM/key derived from the file name, counts calls
let analyses = 0;
const analyzer = async (f: File): Promise<CachedAnalysis> => {
  analyses++;
  const bpm = Number(/(\d{2,3})/.exec(f.name)?.[1] ?? 120);
  const keyName = f.name.includes('Am') ? 'Am' : 'C';
  return {
    waveform: null,
    grid: { bpm, firstBeat: 0.1, beatsPerBar: 4, confidence: 0.9 },
    gridSource: 'auto',
    key: { key: { number: 8, letter: keyName === 'Am' ? 'A' : 'B', name: keyName }, pitchClass: 9, minor: true, confidence: 0.8, tuningCents: 0, chroma: [] },
    structure: { sections: [], energyLevel: bpm > 125 ? 8 : 5, barEnergy: [], confidence: 1 },
    duration: 300,
  };
};
const settle = async (lib: Library) => {
  for (let i = 0; i < 100 && lib.store.get().tracks.some((t) => t.analysis !== 'done' && t.analysis !== 'error'); i++) await new Promise((r) => setTimeout(r, 10));
};

test('import, background analysis, persistence across reloads', async () => {
  const db = await openDb('lib-test-1');
  const lib = new Library();
  await lib.init(db, analyzer);
  const added = await lib.importFiles([wav('Artist One - Deep House 124 Am.wav'), wav('Artist Two - Techno 132.mp3', 5000), wav('notes.txt')]);
  assert.equal(added.length, 2, 'unsupported files are ignored');
  await settle(lib);
  const t = lib.store.get().tracks.find((x) => x.title.startsWith('Deep House'))!;
  assert.equal(t.artist, 'Artist One');
  assert.equal(t.bpm, 124);
  assert.equal(t.camelot, '8A');
  assert.equal(t.energy, 5);
  assert.equal(analyses, 2);
  // duplicate import is skipped
  assert.equal((await lib.importFiles([wav('Artist One - Deep House 124 Am.wav')])).length, 0);
  // the engine-facing analysis store persists results
  lib.analysisStore().put(t.id, await analyzer(wav('x 124 Am.wav')));
  db.close();

  // "reload": a new library instance on the same database sees everything, no re-analysis
  const db2 = await openDb('lib-test-1');
  const lib2 = new Library();
  const before = analyses;
  await lib2.init(db2, analyzer);
  await settle(lib2);
  assert.equal(lib2.store.get().tracks.length, 2);
  assert.equal(analyses, before, 'nothing analysed twice');
  assert.equal((await lib2.analysisStore().get(t.id))?.grid?.bpm, 124, 'analysis results stored');
  const file = await lib2.getFile(t.id);
  assert.ok(file && file.size === 4000 && file.name === t.fileName, 'the audio file itself is stored');
  db2.close();
});

test('playlists, history, exports', async () => {
  const db = await openDb('lib-test-2');
  const lib = new Library();
  await lib.init(db, analyzer);
  const [a, b, c] = await lib.importFiles([wav('A - One 120.wav'), wav('B - Two 126.wav', 4100), wav('C - Three 128.wav', 4200)]);
  await settle(lib);
  const p = await lib.createPlaylist('Warm-up', [a.id]);
  await lib.addToPlaylist(p.id, [b.id, c.id, a.id]);
  await lib.movePlaylistTrack(p.id, 2, 0);
  assert.deepEqual(lib.store.get().playlists[0].trackIds, [c.id, a.id, b.id]);
  await lib.renamePlaylist(p.id, 'Peak time');
  await lib.recordPlay(a.id, 0);
  await lib.recordPlay(b.id, 1);
  assert.equal(lib.find(a.id)!.playCount, 1);
  assert.equal(lib.store.get().history[0].trackId, b.id, 'newest first');
  const m3u = lib.exportM3U(p.id);
  assert.ok(m3u.startsWith('#EXTM3U') && m3u.includes('#PLAYLIST:Peak time') && m3u.includes('#EXTINF:300,C - Three'), m3u);
  const csv = lib.exportHistoryCSV();
  assert.equal(csv.trim().split('\n').length, 3);
  await lib.removeTrack(c.id);
  assert.deepEqual(lib.store.get().playlists[0].trackIds, [a.id, b.id], 'removed tracks leave playlists');
  db.close();
  const lib2 = new Library();
  await lib2.init(await openDb('lib-test-2'), analyzer);
  assert.equal(lib2.store.get().playlists[0].name, 'Peak time');
  assert.equal(lib2.store.get().history.length, 2);
});

const rec = (p: Partial<TrackRecord>): TrackRecord => ({
  id: p.title ?? 'x', fileName: 'f.mp3', title: 'Untitled', artist: 'Someone', size: 1, lastModified: 0, addedAt: 0, source: 'blob', analysis: 'done', playCount: 0, ...p,
});

test('search syntax, sorting and compatibility', () => {
  const tracks = [
    rec({ title: 'Sunrise', artist: 'Kai', bpm: 122, camelot: '8A', key: 'Am', energy: 5 }),
    rec({ title: 'Warehouse', artist: 'Nova', bpm: 128, camelot: '9A', key: 'Em', energy: 8 }),
    rec({ title: 'Lazy Sunday', artist: 'Kai', bpm: 90, camelot: '3B', key: 'Db', energy: 3 }),
    rec({ title: 'Peak', artist: 'Nova', bpm: 174, camelot: '8B', key: 'C', energy: 9 }),
  ];
  const q = (s: string) => tracks.filter((t) => matches(t, parseQuery(s))).map((t) => t.title);
  assert.deepEqual(q('kai'), ['Sunrise', 'Lazy Sunday']);
  assert.deepEqual(q('bpm:120-130'), ['Sunrise', 'Warehouse']);
  assert.deepEqual(q('bpm:128'), ['Warehouse']);
  assert.deepEqual(q('bpm:>150'), ['Peak']);
  assert.deepEqual(q('key:8A'), ['Sunrise']);
  assert.deepEqual(q('key:8'), ['Sunrise', 'Peak']);
  assert.deepEqual(q('key:Em'), ['Warehouse']);
  assert.deepEqual(q('energy:8+'), ['Warehouse', 'Peak']);
  assert.deepEqual(q('nova energy:3-8'), ['Warehouse']);
  assert.deepEqual(sortTracks(tracks, 'bpm', 1).map((t) => t.bpm), [90, 122, 128, 174]);
  assert.deepEqual(sortTracks(tracks, 'key', 1).map((t) => t.camelot), ['3B', '8A', '8B', '9A']);
  // compatible with 124 BPM in 8A: Sunrise (8A, 122) and Warehouse (9A, 128) yes; Peak 174 no (3x); Lazy no
  const ref = { bpm: 124, key: 'Am' };
  const scores = Object.fromEntries(tracks.map((t) => [t.title, compatibilityScore(t, ref)]));
  assert.ok(scores.Sunrise > 0.7 && scores.Warehouse > 0.5, JSON.stringify(scores));
  assert.equal(scores['Lazy Sunday'], 0);
  assert.equal(scores.Peak, 0, '174 is not within ±6 % of 124, 248 or 62');
});
