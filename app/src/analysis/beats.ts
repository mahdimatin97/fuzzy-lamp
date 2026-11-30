// Tempo, beat-grid and downbeat analysis (constant-tempo grid, like rekordbox/Serato default).
//
//  1. Mono mix, decimate to ~12 kHz.
//  2. Onset strength: log-magnitude spectral flux (FFT 512, 200 frames/s), plus a low-band
//     (< 150 Hz) flux used for kick/downbeat weighting. Adaptive mean removal.
//  3. Tempo candidates: autocorrelation of the onset envelope over 60–200 BPM with a broad
//     log-normal prior (resolves octave ambiguity towards common dance tempi).
//  4. Comb-filter refinement: for each candidate period, the phase that maximises the onset
//     energy on the beat grid; coarse-to-fine to ~0.002 BPM over the whole track.
//  5. Downbeat: bar offset (0..3) with the strongest low-band + flux accents.
//  6. Confidence: beat-grid onset contrast and consistency across track segments.
// Pure TypeScript, no DOM: runs in the analysis worker and in Node tests.

export interface BeatGrid {
  bpm: number; // constant tempo of the track (original, tempo 0 %)
  firstBeat: number; // seconds of the first downbeat (bar start) at or after 0
  beatsPerBar: number;
  confidence: number; // 0..1
  /** Tempo candidates considered (for diagnostics). */
  candidates?: { bpm: number; score: number }[];
}

export interface BeatAnalysisOptions {
  minBpm?: number;
  maxBpm?: number;
}

const FFT_SIZE = 512;
const FPS = 200; // onset frames per second

// ---------------------------------------------------------------- FFT (radix-2, in place)

export function makeFft(n: number) {
  const levels = Math.log2(n);
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = Math.sin((2 * Math.PI * i) / n);
  }
  return (re: Float64Array, im: Float64Array) => {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let k = 0; k < half; k++) {
          const c = cos[k * step], s = sin[k * step];
          const a = i + k, b = a + half;
          const tr = re[b] * c + im[b] * s;
          const ti = im[b] * c - re[b] * s;
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
  };
}

// ---------------------------------------------------------------- onset envelope

export interface OnsetEnvelope {
  fps: number;
  flux: Float32Array; // full-band onset strength (mean-removed, >= 0)
  low: Float32Array; // low-band onset strength (>= 0)
  lowEnergy: Float32Array; // low-band (< 150 Hz) energy per frame (downbeat accents)
  offset: number; // seconds to add to frame times (analysis window alignment)
}

export function onsetEnvelope(left: Float32Array, right: Float32Array, sampleRate: number): OnsetEnvelope {
  const dec = Math.max(1, Math.round(sampleRate / 12000));
  const sr = sampleRate / dec;
  const n = Math.floor(left.length / dec);
  const x = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++) {
    let acc = 0;
    for (let k = 0; k < dec; k++, j++) acc += left[j] + right[j];
    x[i] = acc / (2 * dec);
  }
  const hop = sr / FPS;
  const frames = Math.max(0, Math.floor((n - FFT_SIZE) / hop));
  const fft = makeFft(FFT_SIZE);
  const re = new Float64Array(FFT_SIZE), im = new Float64Array(FFT_SIZE);
  const win = new Float64Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE);
  const bins = FFT_SIZE / 2;
  const lowBins = Math.max(2, Math.round((150 / sr) * FFT_SIZE));
  const prev = new Float64Array(bins);
  const cur = new Float64Array(bins);
  const flux = new Float32Array(frames), low = new Float32Array(frames), lowEnergy = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const start = Math.round(f * hop);
    for (let i = 0; i < FFT_SIZE; i++) {
      re[i] = x[start + i] * win[i];
      im[i] = 0;
    }
    fft(re, im);
    let fl = 0, lo = 0, le = 0;
    for (let b = 1; b < bins; b++) {
      const pw = re[b] * re[b] + im[b] * im[b];
      if (b <= lowBins) le += pw;
      cur[b] = Math.log1p(1000 * Math.sqrt(pw));
    }
    // SuperFlux (Böck & Widmer 2013): difference against the MAXIMUM of the neighbouring
    // bins in the previous frame, so vibrato / pitch glides (a partial moving by a bin or two)
    // do not register as onsets — only genuine attacks do.
    for (let b = 1; b < bins; b++) {
      let ref = prev[b];
      for (let k = Math.max(1, b - 2); k <= Math.min(bins - 1, b + 2); k++) if (prev[k] > ref) ref = prev[k];
      const d = cur[b] - ref;
      if (d > 0) {
        fl += d;
        if (b <= lowBins) lo += d;
      }
    }
    prev.set(cur);
    flux[f] = fl;
    low[f] = lo;
    lowEnergy[f] = le;
  }
  // adaptive mean removal (0.5 s) and half-wave rectification
  const detrend = (e: Float32Array) => {
    const w = Math.round(FPS * 0.25);
    const out = new Float32Array(e.length);
    let acc = 0;
    const pre: number[] = [];
    for (let i = 0; i < e.length; i++) {
      pre.push(e[i]);
      acc += e[i];
      if (pre.length > 2 * w + 1) acc -= pre.shift()!;
      const centre = i - w;
      if (centre >= 0) out[centre] = Math.max(0, e[centre] - acc / pre.length);
    }
    for (let i = Math.max(0, e.length - w); i < e.length; i++) out[i] = Math.max(0, e[i] - acc / Math.max(1, pre.length));
    return out;
  };
  // A frame's flux peaks when the attack is well inside the analysis window (~0.87 N after the
  // frame start, measured on synthetic drums at 44.1/48 kHz in tests/beats.test.ts).
  return { fps: FPS, flux: detrend(flux), low: detrend(low), lowEnergy, offset: (FFT_SIZE * 0.87) / sr - 0.5 / FPS };
}

// ---------------------------------------------------------------- tempo

const interp = (e: Float32Array, t: number) => {
  const i = Math.floor(t);
  if (i < 0 || i + 1 >= e.length) return 0;
  const f = t - i;
  return e[i] * (1 - f) + e[i + 1] * f;
};

/** Mean onset strength on a grid of period `p` frames, best phase searched with `phaseStep`. */
function combScore(e: Float32Array, p: number, phaseFrom: number, phaseTo: number, phaseStep: number) {
  let best = -1, bestPhase = 0;
  for (let ph = phaseFrom; ph < phaseTo; ph += phaseStep) {
    let acc = 0, count = 0;
    for (let t = ph; t < e.length - 1; t += p) {
      // small neighbourhood max tolerates sub-frame jitter of real recordings
      acc += Math.max(interp(e, t), 0.85 * interp(e, t - 1), 0.85 * interp(e, t + 1));
      count++;
    }
    const s = count ? acc / count : 0;
    if (s > best) {
      best = s;
      bestPhase = ph;
    }
  }
  return { score: best, phase: bestPhase };
}

const prior = (bpm: number) => Math.exp(-0.5 * (Math.log2(bpm / 125) / 0.85) ** 2);

export function analyzeBeats(left: Float32Array, right: Float32Array, sampleRate: number, opts: BeatAnalysisOptions = {}): BeatGrid | null {
  const minBpm = opts.minBpm ?? 60, maxBpm = opts.maxBpm ?? 200;
  const env = onsetEnvelope(left, right, sampleRate);
  const { flux, low, fps } = env;
  if (flux.length < fps * 4) return null; // < ~4 s of audio
  // combined envelope: full-band flux plus kick emphasis
  let maxF = 1e-9, maxL = 1e-9;
  for (let i = 0; i < flux.length; i++) {
    maxF = Math.max(maxF, flux[i]);
    maxL = Math.max(maxL, low[i]);
  }
  const e = new Float32Array(flux.length);
  for (let i = 0; i < e.length; i++) e[i] = flux[i] / maxF + 0.5 * (low[i] / maxL);
  let mean = 0;
  for (const v of e) mean += v;
  mean /= e.length;
  if (mean < 1e-6) return null; // silence

  // --- autocorrelation over the tempo range (central 120 s for speed)
  const span = Math.min(e.length, fps * 120);
  const s0 = Math.max(0, Math.floor((e.length - span) / 2));
  const minLag = Math.floor((60 / maxBpm) * fps), maxLag = Math.ceil((60 / minBpm) * fps);
  const ac = new Float64Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag + 1; lag++) {
    let acc = 0;
    for (let i = s0; i + lag < s0 + span; i++) acc += e[i] * e[i + lag];
    ac[lag] = acc / (span - lag);
  }
  const peaks: { bpm: number; score: number }[] = [];
  for (let lag = minLag + 1; lag <= maxLag; lag++) {
    if (ac[lag] > ac[lag - 1] && ac[lag] >= ac[lag + 1]) {
      // parabolic interpolation of the lag
      const d = ac[lag - 1] - 2 * ac[lag] + ac[lag + 1];
      const frac = d !== 0 ? (0.5 * (ac[lag - 1] - ac[lag + 1])) / d : 0;
      const bpm = (60 * fps) / (lag + frac);
      if (bpm >= minBpm && bpm <= maxBpm) peaks.push({ bpm, score: ac[lag] * prior(bpm) });
    }
  }
  peaks.sort((a, b) => b.score - a.score);
  const seeds = new Set<number>();
  for (const p of peaks.slice(0, 4)) {
    for (const m of [1, 2, 0.5, 1.5, 2 / 3]) {
      const b = p.bpm * m;
      if (b >= minBpm && b <= maxBpm) seeds.add(Math.round(b * 4) / 4);
    }
  }

  // --- comb refinement (coarse) on the central region
  const region = e.subarray(s0, s0 + span);
  let mR = 0;
  for (const v of region) mR += v;
  mR /= region.length;
  const scored: { bpm: number; score: number; contrast: number; support: number }[] = [];
  for (const seed of seeds) {
    let best = { bpm: seed, contrast: -1 };
    for (let b = seed * 0.985; b <= seed * 1.015; b += 0.05) {
      const p = (60 * fps) / b;
      const c = combScore(region, p, 0, p, 1).score - mR;
      if (c > best.contrast) best = { bpm: b, contrast: c };
    }
    // Metrical support: the true beat's half period (8th notes) also lands on onsets, while a
    // 3/2 or 2/3 relative's half period falls between them. Breaks the dotted-quarter ambiguity
    // of tracks with strong off-beat onsets (bass / hats), especially after time-stretching.
    const ph = (60 * fps) / best.bpm / 2;
    const half = Math.max(0, combScore(region, ph, 0, ph, 1).score - mR);
    scored.push({ bpm: best.bpm, contrast: best.contrast, score: best.contrast * prior(best.bpm), support: (best.contrast + 0.5 * half) * prior(best.bpm) });
  }
  scored.sort((a, b) => b.score - a.score);
  // only a 3/2 or 2/3 relative may overturn the winner on metrical support (octaves are left
  // to the prior: half time also has supporting 8ths)
  const dotted = (a: number, b: number) => [1.5, 2 / 3].some((m) => Math.abs(a / b - m) < 0.02 * m);
  const rivalDotted = scored.find((c) => dotted(c.bpm, scored[0].bpm) && c.score > 0.7 * scored[0].score);
  if (rivalDotted && rivalDotted.support > scored[0].support * 1.05) {
    scored.splice(scored.indexOf(rivalDotted), 1);
    scored.unshift(rivalDotted);
  }
  let bpm = scored[0].bpm;

  // --- fine refinement on the whole track: BPM to ~0.002, phase to 0.1 frame
  let p = (60 * fps) / bpm;
  let coarse = combScore(e, p, 0, p, 0.5);
  for (const [range, step] of [[0.004, 0.0004], [0.0006, 0.00005]] as const) {
    let bestBpm = bpm, bestS = coarse.score, bestPh = coarse.phase;
    for (let b = bpm * (1 - range); b <= bpm * (1 + range); b += bpm * step) {
      const pp = (60 * fps) / b;
      const r = combScore(e, pp, Math.max(0, coarse.phase - 3), coarse.phase + 3, 0.25);
      if (r.score > bestS) {
        bestS = r.score;
        bestBpm = b;
        bestPh = r.phase;
      }
    }
    bpm = bestBpm;
    p = (60 * fps) / bpm;
    coarse = { score: bestS, phase: bestPh };
  }
  const fine = combScore(e, p, Math.max(0, coarse.phase - 1), coarse.phase + 1, 0.05);
  // Snap to a whole BPM when the integer grid fits just as well (most produced music).
  const rounded = Math.round(bpm);
  if (Math.abs(rounded - bpm) < 0.06) {
    const pr = (60 * fps) / rounded;
    const r = combScore(e, pr, Math.max(0, fine.phase - 2), fine.phase + 2, 0.05);
    if (r.score >= fine.score * 0.995) {
      bpm = rounded;
      p = pr;
      fine.phase = r.phase;
      fine.score = r.score;
    }
  }

  // --- downbeat: which of 4 beat offsets carries the most low-frequency energy in the first
  // ~150 ms of the beat (bass notes and accents land on the bar start; snares on 2/4 are
  // excluded because they live above the low band).
  const lowE = env.lowEnergy;
  const win = Math.round(0.15 * fps);
  const barScores = [0, 0, 0, 0];
  for (let k = 0, t = fine.phase; t < e.length - 1; k++, t += p) {
    let acc = 0;
    for (let j = 0; j < win; j++) acc += interp(lowE, t + j);
    barScores[k % 4] += Math.sqrt(acc);
  }
  let down = 0;
  for (let o = 1; o < 4; o++) if (barScores[o] > barScores[down] * 1.02) down = o;

  const beatSec = 60 / bpm;
  let firstBeat = fine.phase / fps + env.offset + down * beatSec;
  const barSec = 4 * beatSec;
  while (firstBeat - barSec >= -0.001) firstBeat -= barSec;
  while (firstBeat < -0.001) firstBeat += barSec;

  // --- confidence: how much the best phase stands out from other phases of the same period
  // (noise and beatless audio score similarly at every phase), times segment consistency.
  const phaseScores: number[] = [];
  for (let ph = 0; ph < p; ph += 0.5) phaseScores.push(combScore(e, p, ph, ph + 0.01, 1).score);
  phaseScores.sort((a, b) => a - b);
  const median = phaseScores[Math.floor(phaseScores.length / 2)];
  const contrast = (fine.score - median) / (fine.score + 1e-9);
  let consistent = 0, segs = 0;
  const segLen = Math.floor(e.length / 4);
  if (segLen > p * 8) {
    for (let sgi = 0; sgi < 4; sgi++) {
      const seg = e.subarray(sgi * segLen, (sgi + 1) * segLen);
      const r = combScore(seg, p, 0, p, 0.5);
      const expected = (((fine.phase - sgi * segLen) % p) + p) % p;
      let d = Math.abs(r.phase - expected);
      d = Math.min(d, p - d);
      if (d < 0.04 * p) consistent++;
      segs++;
    }
  }
  const consistency = segs ? consistent / segs : 1;
  // Separation: real music has one winning tempo family (bpm and its 1/2, 2/3, 3/2, 2x
  // relatives); noise produces many unrelated, equally weak candidates.
  const related = (a: number, b: number) => [0.5, 2 / 3, 0.75, 1, 4 / 3, 1.5, 2].some((m) => Math.abs(a / b - m) < 0.02 * m);
  const top = scored[0];
  const rival = scored.find((c) => !related(c.bpm, top.bpm));
  const separation = rival ? Math.max(0, Math.min(1, (top.score / Math.max(rival.score, 1e-12) - 1) / 0.25)) : 1;
  const confidence =
    Math.max(0, Math.min(1, (contrast - 0.15) / 0.55)) * (0.25 + 0.75 * consistency) * (0.3 + 0.7 * separation);

  return {
    bpm: Math.round(bpm * 1000) / 1000,
    firstBeat,
    beatsPerBar: 4,
    confidence: Math.round(confidence * 100) / 100,
    candidates: scored.slice(0, 5).map((s) => ({ bpm: Math.round(s.bpm * 100) / 100, score: s.score })),
  };
}
