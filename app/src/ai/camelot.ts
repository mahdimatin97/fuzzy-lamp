// Musical keys on the Camelot wheel and harmonic-mixing compatibility.
// Phase 5 uses keys from file tags; Phase 6 adds key detection from the audio.

export interface CamelotKey {
  number: number; // 1..12
  letter: 'A' | 'B'; // A = minor, B = major
  name: string; // e.g. "Am"
}

const PITCH: Record<string, number> = { C: 0, 'C#': 1, DB: 1, D: 2, 'D#': 3, EB: 3, E: 4, F: 5, 'F#': 6, GB: 6, G: 7, 'G#': 8, AB: 8, A: 9, 'A#': 10, BB: 10, B: 11 };
const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
// Camelot number for major keys indexed by pitch class (C major = 8B), minor = relative (A minor = 8A)
const MAJOR_NUM = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];

export function fromPitch(pitchClass: number, minor: boolean): CamelotKey {
  const pc = ((pitchClass % 12) + 12) % 12;
  const number = minor ? MAJOR_NUM[(pc + 3) % 12] : MAJOR_NUM[pc];
  return { number, letter: minor ? 'A' : 'B', name: NAMES[pc] + (minor ? 'm' : '') };
}

/** Parses "Am", "A minor", "F#m", "Gbmaj", "8A", "12B", "Ebm" … Returns null if unknown. */
export function parseKey(text: string | undefined | null): CamelotKey | null {
  if (!text) return null;
  const t = text.trim().replace(/\s+/g, ' ');
  const cam = /^(\d{1,2})\s*([AB])$/i.exec(t);
  if (cam) {
    const n = Number(cam[1]);
    if (n < 1 || n > 12) return null;
    const letter = cam[2].toUpperCase() as 'A' | 'B';
    const majorPc = MAJOR_NUM.indexOf(n);
    const pc = letter === 'B' ? majorPc : (majorPc + 9) % 12;
    return { number: n, letter, name: NAMES[pc] + (letter === 'A' ? 'm' : '') };
  }
  const m = /^([A-Ga-g])\s*([#b♯♭]?)\s*(m|min|minor|maj|major|M)?$/.exec(t);
  if (!m) return null;
  const acc = m[2] === '♯' ? '#' : m[2] === '♭' ? 'b' : m[2];
  const key = (m[1].toUpperCase() + acc).replace(/b$/, 'B').toUpperCase();
  const pc = PITCH[key];
  if (pc === undefined) return null;
  const minor = m[3] !== undefined && /^m(in(or)?)?$/.test(m[3]);
  return fromPitch(pc, minor);
}

export function shiftKey(k: CamelotKey, semitones: number): CamelotKey {
  // each semitone up moves the Camelot number by +7 (mod 12)
  const n = ((((k.number - 1 + 7 * semitones) % 12) + 12) % 12) + 1;
  const majorPc = MAJOR_NUM.indexOf(n);
  const pc = k.letter === 'B' ? majorPc : (majorPc + 9) % 12;
  return { number: n, letter: k.letter, name: NAMES[pc] + (k.letter === 'A' ? 'm' : '') };
}

export const camelotLabel = (k: CamelotKey | null) => (k ? `${k.number}${k.letter}` : '—');

export interface KeyCompatibility {
  score: number; // 0..1
  relation: string;
}

/** Harmonic compatibility of mixing `b` after/over `a` (Camelot rules). */
export function keyCompatibility(a: CamelotKey | null, b: CamelotKey | null): KeyCompatibility | null {
  if (!a || !b) return null;
  const d = (((b.number - a.number) % 12) + 12) % 12; // steps clockwise
  if (a.letter === b.letter) {
    if (d === 0) return { score: 1, relation: 'same key' };
    if (d === 1 || d === 11) return { score: 0.9, relation: d === 1 ? 'adjacent (+1)' : 'adjacent (−1)' };
    if (d === 2) return { score: 0.6, relation: 'energy boost (+2)' };
    if (d === 7) return { score: 0.55, relation: '+1 semitone lift' };
  } else {
    if (d === 0) return { score: 0.85, relation: 'relative major/minor' };
    if ((a.letter === 'A' && d === 1) || (a.letter === 'B' && d === 11)) return { score: 0.6, relation: 'diagonal' };
  }
  return { score: 0.15, relation: 'clash' };
}

/** Best key shift (semitones, −2..+2) for `b` so it becomes compatible with `a`. */
export function suggestKeyShift(a: CamelotKey | null, b: CamelotKey | null): { semitones: number; compat: KeyCompatibility } | null {
  if (!a || !b) return null;
  let best: { semitones: number; compat: KeyCompatibility } | null = null;
  for (const s of [0, -1, 1, -2, 2]) {
    const c = keyCompatibility(a, shiftKey(b, s))!;
    const score = c.score - Math.abs(s) * 0.05; // prefer no/small shifts
    if (!best || score > best.compat.score - Math.abs(best.semitones) * 0.05) best = { semitones: s, compat: c };
  }
  return best;
}
