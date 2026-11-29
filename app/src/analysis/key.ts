// Musical key detection.
//
//  1. Mono, decimated to ~11 kHz; FFT 8192 (1.35 Hz bins), hop 4096.
//  2. Tuning: magnitude-weighted histogram of spectral-peak deviations from equal temperament.
//  3. Chroma: log-compressed, locally whitened spectrum (removes the broadband part of drums)
//     folded onto 12 pitch classes between 55 Hz and 2 kHz, bass register weighted extra.
//  4. Key: correlation of the track chroma with Krumhansl–Kessler and Temperley major/minor
//     profiles in all 24 rotations; confidence from the margin to the runner-up.

import { makeFft } from './beats.ts';
import { fromPitch, type CamelotKey } from '../ai/camelot.ts';

export interface KeyResult {
  key: CamelotKey;
  pitchClass: number;
  minor: boolean;
  confidence: number; // 0..1
  tuningCents: number; // deviation of the recording from A = 440 Hz
  chroma: number[]; // normalised track chroma (C .. B)
}

const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const TP_MAJOR = [5.0, 2.0, 3.5, 2.0, 4.5, 4.0, 2.0, 4.5, 2.0, 3.5, 1.5, 4.0];
const TP_MINOR = [5.0, 2.0, 3.5, 4.5, 2.0, 4.0, 2.0, 4.5, 3.5, 2.0, 1.5, 4.0];

function correlation(a: number[], b: number[]): number {
  const n = a.length;
  const ma = a.reduce((x, y) => x + y, 0) / n, mb = b.reduce((x, y) => x + y, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return num / Math.sqrt(da * db + 1e-12);
}

const N = 8192;

export function detectKey(left: Float32Array, right: Float32Array, sampleRate: number): KeyResult | null {
  const dec = Math.max(1, Math.round(sampleRate / 11025));
  const sr = sampleRate / dec;
  const n = Math.floor(left.length / dec);
  if (n < N * 4) return null;
  const x = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++) {
    let acc = 0;
    for (let k = 0; k < dec; k++, j++) acc += left[j] + right[j];
    x[i] = acc / (2 * dec);
  }
  const fft = makeFft(N);
  const re = new Float64Array(N), im = new Float64Array(N), win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const binHz = sr / N;
  const kLo = Math.ceil(50 / binHz), kHi = Math.floor(2100 / binHz);
  const hop = N / 2;
  const frames: Float32Array[] = [];
  for (let s = 0; s + N <= n; s += hop) {
    for (let i = 0; i < N; i++) {
      re[i] = x[s + i] * win[i];
      im[i] = 0;
    }
    fft(re, im);
    const mag = new Float32Array(kHi + 16);
    for (let k = 1; k < kHi + 16; k++) mag[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
    frames.push(mag);
  }

  // --- tuning from spectral peaks
  const hist = new Float64Array(50); // 2-cent bins over [-50, 50)
  for (const mag of frames) {
    for (let k = kLo + 1; k < kHi; k++) {
      if (mag[k] > mag[k - 1] && mag[k] >= mag[k + 1] && mag[k] > 1e-4) {
        const d = mag[k - 1] - 2 * mag[k] + mag[k + 1];
        const off = d !== 0 ? (0.5 * (mag[k - 1] - mag[k + 1])) / d : 0;
        const f = (k + off) * binHz;
        const midi = 69 + 12 * Math.log2(f / 440);
        let cents = (midi - Math.round(midi)) * 100;
        if (cents >= 50) cents -= 100;
        hist[Math.min(49, Math.max(0, Math.floor((cents + 50) / 2)))] += mag[k];
      }
    }
  }
  // smooth circularly and take the peak
  let bestBin = 0, bestVal = -1;
  for (let b = 0; b < 50; b++) {
    const v = hist[(b + 49) % 50] * 0.5 + hist[b] + hist[(b + 1) % 50] * 0.5;
    if (v > bestVal) {
      bestVal = v;
      bestBin = b;
    }
  }
  const tuning = bestBin * 2 - 50 + 1;
  const ref = 440 * Math.pow(2, tuning / 1200);

  // --- chroma (bin -> pitch-class weights precomputed)
  const pcOf = new Int8Array(kHi + 1).fill(-1);
  const wOf = new Float32Array(kHi + 1);
  for (let k = kLo; k <= kHi; k++) {
    const f = k * binHz;
    const midi = 69 + 12 * Math.log2(f / ref);
    const dist = Math.abs(midi - Math.round(midi));
    if (dist > 0.4) continue; // between semitones: ambiguous
    pcOf[k] = ((Math.round(midi) % 12) + 12) % 12;
    wOf[k] = (1 - dist / 0.4) * (f < 220 ? 1.6 : 1); // bass register counts more
  }
  const chroma = new Array(12).fill(0);
  const bassChroma = new Array(12).fill(0); // < 220 Hz: tonic evidence for relative major/minor
  const L = kHi + 16;
  const logm = new Float64Array(L);
  const prefix = new Float64Array(L + 1);
  for (const mag of frames) {
    for (let k = 1; k < L; k++) logm[k] = Math.log1p(200 * mag[k]);
    for (let k = 0; k < L; k++) prefix[k + 1] = prefix[k] + logm[k];
    // local whitening: subtract the mean over ±15 bins (~±20 Hz) — drops broadband drum energy
    const frameChroma = new Array(12).fill(0);
    let total = 0;
    for (let k = kLo; k <= kHi; k++) {
      if (pcOf[k] < 0) continue;
      const lo = Math.max(1, k - 15), hi = Math.min(L - 1, k + 15);
      const v = logm[k] - (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1);
      if (v > 0) {
        frameChroma[pcOf[k]] += v * wOf[k];
        total += v;
        if (k * binHz < 220) bassChroma[pcOf[k]] += v;
      }
    }
    if (total <= 0) continue;
    for (let p = 0; p < 12; p++) chroma[p] += frameChroma[p];
  }
  const sum = chroma.reduce((a, b) => a + b, 0);
  if (sum <= 0) return null;
  const norm = chroma.map((v) => v / sum);

  const scores: { pc: number; minor: boolean; score: number }[] = [];
  for (let pc = 0; pc < 12; pc++) {
    for (const minor of [false, true]) {
      const rot = (p: number[]) => p.map((_, i) => p[(i - pc + 12) % 12]);
      const s = correlation(norm, rot(minor ? KK_MINOR : KK_MAJOR)) + correlation(norm, rot(minor ? TP_MINOR : TP_MAJOR));
      scores.push({ pc, minor, score: s / 2 });
    }
  }
  scores.sort((a, b) => b.score - a.score);
  let best = scores[0];
  // Relative major/minor share every note; when their scores are close, the key whose tonic
  // the bass dwells on more wins.
  const relPc = (s: { pc: number; minor: boolean }) => (s.minor ? (s.pc + 3) % 12 : (s.pc + 9) % 12);
  const rel = scores.find((s) => s.minor !== best.minor && s.pc === relPc(best))!;
  if (best.score - rel.score < 0.08 && bassChroma[rel.pc] > bassChroma[best.pc] * 1.15) best = rel;
  // runner-up that is not the relative major/minor (those share all notes)
  const relative = (s: { pc: number; minor: boolean }) =>
    s.minor !== best.minor && s.pc === (best.minor ? (best.pc + 3) % 12 : (best.pc + 9) % 12);
  const rival = scores.find((s, i) => i > 0 && !relative(s))!;
  const confidence = Math.max(0, Math.min(1, (best.score - rival.score) / 0.25)) * Math.max(0, Math.min(1, best.score / 0.6));
  return {
    key: fromPitch(best.pc, best.minor),
    pitchClass: best.pc,
    minor: best.minor,
    confidence: Math.round(confidence * 100) / 100,
    tuningCents: tuning,
    chroma: norm.map((v) => Math.round(v * 1000) / 1000),
  };
}
