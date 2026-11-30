// Library search, filtering, sorting and the "compatible with the playing track" filter.
// Pure functions (tested in Node).
//
// Search syntax (combine freely; plain words match title / artist / file name):
//   bpm:124        within ±1 BPM            bpm:120-128     range        bpm:>125   bpm:<100
//   key:8A         Camelot or name (Am)     key:8           any 8A/8B
//   energy:7       energy:6+  energy:3-5
import { camelotLabel, keyCompatibility, parseKey } from '../ai/camelot.ts';

export interface TrackRecord {
  id: string; // name|size|lastModified
  fileName: string;
  title: string;
  artist: string;
  size: number;
  lastModified: number;
  addedAt: number;
  source: 'blob' | 'handle';
  folder?: string;
  duration?: number;
  bpm?: number;
  gridConfidence?: number;
  key?: string; // e.g. "Am"
  camelot?: string; // e.g. "8A"
  keyConfidence?: number;
  energy?: number;
  tagBpm?: number;
  tagKey?: string;
  analysis: 'pending' | 'running' | 'done' | 'error';
  error?: string;
  playCount: number;
  lastPlayed?: number;
}

type Range = { min: number; max: number };
export interface Query {
  words: string[];
  bpm?: Range;
  energy?: Range;
  key?: { number: number; letter?: 'A' | 'B' };
}

function range(spec: string, tolerance = 0): Range | null {
  let m: RegExpExecArray | null;
  if ((m = /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(spec))) return { min: +m[1], max: +m[2] };
  if ((m = /^>=?(\d+(?:\.\d+)?)$/.exec(spec))) return { min: +m[1], max: Infinity };
  if ((m = /^<=?(\d+(?:\.\d+)?)$/.exec(spec))) return { min: -Infinity, max: +m[1] };
  if ((m = /^(\d+(?:\.\d+)?)\+$/.exec(spec))) return { min: +m[1], max: Infinity };
  if ((m = /^(\d+(?:\.\d+)?)$/.exec(spec))) return { min: +m[1] - tolerance, max: +m[1] + tolerance };
  return null;
}

export function parseQuery(text: string): Query {
  const q: Query = { words: [] };
  for (const raw of text.trim().split(/\s+/).filter(Boolean)) {
    const tok = raw.toLowerCase();
    const [field, value] = tok.includes(':') ? [tok.slice(0, tok.indexOf(':')), raw.slice(tok.indexOf(':') + 1)] : ['', ''];
    if (field === 'bpm') {
      const r = range(value, 1);
      if (r) q.bpm = r;
    } else if (field === 'energy') {
      const r = range(value, 0);
      if (r) q.energy = r;
    } else if (field === 'key') {
      const num = /^(\d{1,2})([ab])?$/i.exec(value);
      if (num) q.key = { number: +num[1], letter: num[2] ? (num[2].toUpperCase() as 'A' | 'B') : undefined };
      else {
        const k = parseKey(value);
        if (k) q.key = { number: k.number, letter: k.letter };
      }
    } else q.words.push(tok);
  }
  return q;
}

const inRange = (v: number | undefined, r?: Range) => !r || (v !== undefined && v >= r.min && v <= r.max);

export function matches(t: TrackRecord, q: Query): boolean {
  if (!inRange(t.bpm ?? t.tagBpm, q.bpm)) return false;
  if (!inRange(t.energy, q.energy)) return false;
  if (q.key) {
    const k = parseKey(t.camelot ?? t.key ?? t.tagKey);
    if (!k || k.number !== q.key.number || (q.key.letter && k.letter !== q.key.letter)) return false;
  }
  const hay = `${t.title} ${t.artist} ${t.fileName}`.toLowerCase();
  return q.words.every((w) => hay.includes(w));
}

export type SortColumn = 'title' | 'artist' | 'bpm' | 'key' | 'energy' | 'duration' | 'addedAt' | 'playCount' | 'lastPlayed';

export function sortTracks(tracks: TrackRecord[], col: SortColumn, dir: 1 | -1): TrackRecord[] {
  const val = (t: TrackRecord): number | string => {
    switch (col) {
      case 'title': return t.title.toLowerCase();
      case 'artist': return t.artist.toLowerCase();
      case 'bpm': return t.bpm ?? t.tagBpm ?? -1;
      case 'key': {
        const k = parseKey(t.camelot ?? t.key ?? t.tagKey);
        return k ? k.number * 2 + (k.letter === 'B' ? 1 : 0) : -1;
      }
      case 'energy': return t.energy ?? -1;
      case 'duration': return t.duration ?? -1;
      case 'addedAt': return t.addedAt;
      case 'playCount': return t.playCount;
      case 'lastPlayed': return t.lastPlayed ?? 0;
    }
  };
  return [...tracks].sort((a, b) => {
    const x = val(a), y = val(b);
    return (x < y ? -1 : x > y ? 1 : a.title.localeCompare(b.title)) * dir;
  });
}

export interface Reference {
  bpm: number; // effective BPM now playing
  key: string | null; // as heard (key shift applied)
}

/** 0..1: how well a library track mixes into the reference (tempo within reach + harmonic key). */
export function compatibilityScore(t: TrackRecord, ref: Reference, bpmTolerancePct = 6): number {
  const bpm = t.bpm ?? t.tagBpm;
  if (!bpm) return 0;
  // half/double time counts
  const ratio = Math.min(...[0.5, 1, 2].map((m) => Math.abs((ref.bpm * m) / bpm - 1)));
  if (ratio * 100 > bpmTolerancePct) return 0;
  const tempoScore = 1 - (ratio * 100) / (bpmTolerancePct * 2);
  const kc = keyCompatibility(parseKey(ref.key), parseKey(t.camelot ?? t.key ?? t.tagKey));
  const keyScore = kc ? kc.score : 0.6;
  return Math.round(tempoScore * keyScore * 100) / 100;
}

export const keyLabel = (t: TrackRecord) => {
  const k = parseKey(t.camelot ?? t.key ?? t.tagKey);
  return k ? `${camelotLabel(k)} ${k.name}` : '—';
};
