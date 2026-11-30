// Generates arranged test songs (drums, bass, chords, lead; intro / main / breakdown /
// build-up / drop / outro) with known BPM, key and sections, encoded with ffmpeg into the
// formats the brief requires: MP3, FLAC, AAC (M4A), AIFF, WAV.
//   node tests/acceptance/make-songs.mjs <outDir>
import { execFileSync } from 'node:child_process';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SR = 44100;
const out = process.argv[2] ?? 'tests/acceptance/songs';
mkdirSync(out, { recursive: true });

const NOTE = { C: 0, 'C#': 1, D: 2, Eb: 3, E: 4, F: 5, 'F#': 6, G: 7, Ab: 8, A: 9, Bb: 10, B: 11 };
const SONGS = [
  { file: 'Hybrid Test - Night Drive.mp3', bpm: 124, key: 'Am', tonic: 'A', minor: true, fmt: ['-c:a', 'libmp3lame', '-b:a', '256k'] },
  { file: 'Hybrid Test - Warehouse.flac', bpm: 128, key: 'Em', tonic: 'E', minor: true, fmt: ['-c:a', 'flac'] },
  { file: 'Hybrid Test - Sunset.m4a', bpm: 122, key: 'C', tonic: 'C', minor: false, fmt: ['-c:a', 'aac', '-b:a', '256k'] },
  { file: 'Hybrid Test - Deep Current.aiff', bpm: 126, key: 'Dm', tonic: 'D', minor: true, fmt: ['-c:a', 'pcm_s16be'] },
  { file: 'Hybrid Test - Peak Hour.wav', bpm: 130, key: 'F#m', tonic: 'F#', minor: true, fmt: ['-c:a', 'pcm_s16le'] },
];
// arrangement in bars
const PARTS = [
  { name: 'intro', bars: 16, kick: 0.7, hats: 0.12 },
  { name: 'main', bars: 16, kick: 0.7, hats: 0.12, bass: 0.3, chords: 0.1, lead: 0.07 },
  { name: 'breakdown', bars: 8, chords: 0.16, lead: 0.09 },
  { name: 'buildup', bars: 8, chords: 0.14, riser: true },
  { name: 'drop', bars: 16, kick: 0.8, hats: 0.15, bass: 0.4, chords: 0.12, lead: 0.08 },
  { name: 'outro', bars: 16, kick: 0.7, hats: 0.12 },
];

let seed = 7;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
const truth = [];

for (const song of SONGS) {
  const beat = 60 / song.bpm, bar = 4 * beat, first = 0.25;
  const bars = PARTS.reduce((a, p) => a + p.bars, 0);
  const n = Math.round((first + bars * bar + 1) * SR);
  const L = new Float32Array(n), R = new Float32Array(n);
  const root = 57 + ((NOTE[song.tonic] - 9 + 12) % 12) - (NOTE[song.tonic] > 9 ? 12 : 0); // around A3
  const third = song.minor ? 3 : 4;
  // progression i  i  VI VII  (minor)  /  I I IV V (major) — tonic emphasised
  const prog = song.minor ? [[0, third], [0, third], [8, 4], [10, 4]] : [[0, 4], [0, 4], [5, 4], [7, 4]];
  const hz = (m) => 440 * 2 ** ((m - 69) / 12);
  const scale = song.minor ? [0, 2, 3, 5, 7, 8, 10, 12] : [0, 2, 4, 5, 7, 9, 11, 12];
  const melody = [4, 3, 2, 0, 2, 3, 4, 7];
  let b0 = 0;
  const sections = [];
  for (const p of PARTS) {
    sections.push({ label: p.name, startBar: b0, bars: p.bars, start: first + b0 * bar });
    for (let bb = 0; bb < p.bars; bb++) {
      const barIndex = b0 + bb, tBar = first + barIndex * bar;
      const [deg, th] = prog[barIndex % 4];
      const chordRoot = root + deg;
      const s0 = Math.round(tBar * SR), s1 = Math.min(n, Math.round((tBar + bar) * SR));
      const progress = (bb + 1) / p.bars;
      for (let i = s0; i < s1; i++) {
        const t = i / SR, tb = (t - first) % beat, tib = Math.max(0, t - tBar);
        let mono = 0, side = 0;
        // kick: pitched body plus a short broadband click, like a produced kick drum
        if (p.kick) mono += p.kick * (Math.exp(-tb * 20) * Math.sin(2 * Math.PI * (48 + 100 * Math.exp(-tb * 35)) * tb) + 0.25 * Math.exp(-tb * 400) * rand());
        if (p.hats) side += p.hats * Math.exp(-((tb + beat / 2) % beat) * 70) * rand();
        // bass one octave above the kick body, side-chain ducked by the kick (standard production)
        if (p.bass) mono += p.bass * Math.sin(2 * Math.PI * hz(chordRoot - 12) * t) * (0.55 + 0.45 * Math.exp(-((tb + beat / 2) % beat) * 5)) * (1 - 0.85 * Math.exp(-tb * 10));
        if (p.chords) for (const iv of [0, th, 7]) side += p.chords * (Math.sin(2 * Math.PI * hz(chordRoot + iv) * t) + 0.3 * Math.sin(4 * Math.PI * hz(chordRoot + iv) * t)) / 3;
        if (p.lead) {
          const step = Math.floor(tib / (beat / 2)) % 8;
          const f = hz(root + 12 + scale[melody[step]]) * (1 + 0.01 * Math.sin(2 * Math.PI * 5 * t));
          const env = Math.exp(-((tib % (beat / 2)) * 5));
          mono += p.lead * env * (Math.sin(2 * Math.PI * f * t) + 0.5 * Math.sin(4 * Math.PI * f * t) + 0.25 * Math.sin(6 * Math.PI * f * t));
        }
        if (p.riser) {
          mono += 0.25 * progress * progress * rand();
          const div = progress > 0.5 ? beat / 4 : beat / 2;
          mono += 0.3 * progress * Math.exp(-((t - first) % div) * 40) * rand();
        }
        L[i] += mono + side * 0.9;
        R[i] += mono + side * 1.1;
      }
    }
    b0 += p.bars;
  }
  // master: normalise to -1 dBFS peak (no clipping), then 16-bit WAV and ffmpeg
  let peak = 1e-9;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  const gain = 0.89 / peak;
  if (!Number.isFinite(gain)) throw new Error(`bad mix peak ${peak}`);
  const tmp = join(out, `_tmp_${song.bpm}.wav`);
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i] * gain)) * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i] * gain)) * 32767), 46 + i * 4);
  }
  writeFileSync(tmp, buf);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', tmp, ...song.fmt, join(out, song.file)]);
  unlinkSync(tmp);
  truth.push({ file: song.file, bpm: song.bpm, key: song.key, firstDownbeat: first, sections });
  console.log(`  ${song.file}`);
}
writeFileSync(join(out, 'truth.json'), JSON.stringify(truth, null, 2));
