// Energy and song-structure analysis on the beat grid.
//
//  1. Per bar: loudness, low (< 150 Hz), mid and high (> 3 kHz) band levels in dB.
//  2. Novelty at every bar line: distance between the 4 bars before and after (weighted
//     features); boundaries are novelty peaks restricted to 4-bar steps (8-bar steps preferred),
//     at least 4 bars apart.
//  3. Labels from relative levels: intro / outro at the edges with lower energy or no bass,
//     breakdown = bass gone or much quieter, build-up = rising section before a peak,
//     drop = peak section after a breakdown/build-up, chorus = other high-energy sections,
//     verse = the rest.
//  4. Energy level 1–10 (loudness + brightness of the louder half of the track) and a
//     normalised per-bar energy curve.

export type SectionLabel = 'intro' | 'verse' | 'chorus' | 'breakdown' | 'buildup' | 'drop' | 'outro';

export interface Section {
  start: number; // seconds
  end: number;
  startBar: number; // 0-based bar index from the first downbeat
  bars: number;
  label: SectionLabel;
  energy: number; // 0..1 relative to the track
}

export interface StructureResult {
  sections: Section[];
  energyLevel: number; // 1..10
  barEnergy: number[]; // 0..1 per bar
  confidence: number;
}

export const SECTION_COLORS: Record<SectionLabel, string> = {
  intro: '#5c7cff',
  verse: '#3ddc84',
  chorus: '#ffc23d',
  breakdown: '#b45cff',
  buildup: '#ff9f1c',
  drop: '#ff3b5c',
  outro: '#2ec5ff',
};

const db = (x: number) => 10 * Math.log10(x + 1e-10);

export function analyzeStructure(left: Float32Array, right: Float32Array, sampleRate: number, grid: { bpm: number; firstBeat: number }): StructureResult | null {
  const barSec = (4 * 60) / grid.bpm;
  const barLen = barSec * sampleRate;
  const nBars = Math.floor((left.length - grid.firstBeat * sampleRate) / barLen);
  if (nBars < 8) return null;
  const aLow = 1 - Math.exp((-2 * Math.PI * 150) / sampleRate);
  const aHigh = 1 - Math.exp((-2 * Math.PI * 3000) / sampleRate);
  let lp1 = 0, lp2 = 0, hp1 = 0, hp2 = 0;
  const feats: { loud: number; low: number; mid: number; high: number; raw: number; hiRaw: number }[] = [];
  const startSample = Math.round(grid.firstBeat * sampleRate);
  // warm the filters on the audio before the first downbeat
  for (let i = 0; i < startSample; i++) {
    const x = (left[i] + right[i]) * 0.5;
    lp1 += (x - lp1) * aLow; lp2 += (lp1 - lp2) * aLow; hp1 += (x - hp1) * aHigh; hp2 += (hp1 - hp2) * aHigh;
  }
  for (let b = 0; b < nBars; b++) {
    const s0 = startSample + Math.round(b * barLen), s1 = startSample + Math.round((b + 1) * barLen);
    let sa = 0, sl = 0, sm = 0, sh = 0;
    for (let i = s0; i < s1; i++) {
      const x = (left[i] + right[i]) * 0.5;
      lp1 += (x - lp1) * aLow; lp2 += (lp1 - lp2) * aLow;
      hp1 += (x - hp1) * aHigh; hp2 += (hp1 - hp2) * aHigh;
      const lo = lp2, hi = x - hp2, md = x - lo - hi;
      sa += x * x; sl += lo * lo; sm += md * md; sh += hi * hi;
    }
    const n = s1 - s0;
    feats.push({ loud: db(sa / n), low: db(sl / n), mid: db(sm / n), high: db(sh / n), raw: sa / n, hiRaw: sh / n });
  }

  // --- novelty at bar lines (4-bar windows)
  const w = { loud: 1.0, low: 1.3, mid: 0.8, high: 0.9 };
  const mean = (a: number, b: number) => {
    const m = { loud: 0, low: 0, mid: 0, high: 0 };
    const k = Math.max(1, b - a);
    for (let i = a; i < b; i++) for (const f of ['loud', 'low', 'mid', 'high'] as const) m[f] += feats[i][f] / k;
    return m;
  };
  const novelty = new Array(nBars + 1).fill(0);
  for (let b = 2; b <= nBars - 2; b++) {
    const win = Math.min(4, b, nBars - b);
    const p = mean(b - win, b), q = mean(b, b + win);
    let d = 0;
    for (const f of ['loud', 'low', 'mid', 'high'] as const) d += w[f] * (p[f] - q[f]) ** 2;
    novelty[b] = Math.sqrt(d);
  }
  const candidates: { bar: number; score: number }[] = [];
  for (let b = 4; b <= nBars - 4; b += 4) {
    if (novelty[b] < 3) continue; // dB-scale distance: below this nothing really changes
    candidates.push({ bar: b, score: novelty[b] * (b % 8 === 0 ? 1.15 : 1) });
  }
  candidates.sort((a, b) => b.score - a.score);
  const bounds: number[] = [];
  for (const c of candidates) if (bounds.every((x) => Math.abs(x - c.bar) >= 4)) bounds.push(c.bar);
  bounds.sort((a, b) => a - b);
  const edges = [0, ...bounds, nBars];

  // --- per-section levels
  type Raw = { a: number; b: number; loud: number; low: number; high: number; slope: number };
  const raws: Raw[] = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const a = edges[i], b = edges[i + 1];
    const m = mean(a, b);
    // loudness trend inside the section (dB per bar), for build-ups
    let sx = 0, sy = 0, sxy = 0, sxx = 0;
    for (let k = a; k < b; k++) {
      const x = k - a, y = feats[k].loud + feats[k].high;
      sx += x; sy += y; sxy += x * y; sxx += x * x;
    }
    const n = b - a;
    const slope = n > 1 ? (n * sxy - sx * sy) / (n * sxx - sx * sx) : 0;
    raws.push({ a, b, loud: m.loud, low: m.low, high: m.high, slope });
  }
  const sortedLoud = raws.map((r) => r.loud).sort((x, y) => x - y);
  const sortedLow = raws.map((r) => r.low).sort((x, y) => x - y);
  const medLoud = sortedLoud[Math.floor(sortedLoud.length / 2)];
  const maxLoud = sortedLoud[sortedLoud.length - 1], minLoud = sortedLoud[0];
  const medLow = sortedLow[Math.floor(sortedLow.length / 2)];
  const maxLow = sortedLow[sortedLow.length - 1];
  const rel = (r: Raw) => (maxLoud - minLoud < 0.5 ? 1 : (r.loud - minLoud) / (maxLoud - minLoud));
  const labels: SectionLabel[] = raws.map(() => 'verse');
  const noBass = (r: Raw) => r.low < maxLow - 10;
  raws.forEach((r, i) => {
    const e = rel(r);
    if (noBass(r) || r.loud < medLoud - 5) labels[i] = 'breakdown';
    else if (e >= 0.72) labels[i] = 'chorus';
  });
  // build-ups: rising sections right before a peak section
  raws.forEach((r, i) => {
    if (i + 1 < raws.length && r.slope > 0.35 && rel(raws[i + 1]) >= 0.72 && rel(r) < rel(raws[i + 1])) labels[i] = 'buildup';
  });
  // drops: peak sections that follow a breakdown or build-up
  raws.forEach((r, i) => {
    if (i > 0 && (labels[i - 1] === 'breakdown' || labels[i - 1] === 'buildup') && rel(r) >= 0.72 && !noBass(r)) labels[i] = 'drop';
  });
  // Phrase rule: build-ups run 8/16 bars; a quieter 4-bar segment on an 8-bar line right before
  // a build-up that starts mid-phrase is the (subtle) beginning of that build-up.
  for (let i = raws.length - 2; i >= 1; i--) {
    const r = raws[i], nx = raws[i + 1];
    if (labels[i + 1] === 'buildup' && r.b - r.a === 4 && r.a % 8 === 0 && nx.a % 8 === 4 && noBass(r) === noBass(nx)) {
      raws.splice(i, 2, { ...nx, a: r.a, slope: nx.slope });
      labels.splice(i, 2, 'buildup');
    }
  }
  // edges
  const first = raws[0], last = raws[raws.length - 1];
  if (raws.length > 1 && (rel(first) < 0.6 || first.low < medLow - 6 || labels[0] === 'breakdown')) labels[0] = 'intro';
  if (raws.length > 2 && (rel(last) < 0.6 || last.low < medLow - 6 || labels[raws.length - 1] === 'breakdown')) labels[raws.length - 1] = 'outro';

  const sections: Section[] = raws.map((r, i) => ({
    start: grid.firstBeat + r.a * barSec,
    end: grid.firstBeat + r.b * barSec,
    startBar: r.a,
    bars: r.b - r.a,
    label: labels[i],
    energy: Math.round(rel(r) * 100) / 100,
  }));
  // audio before the first downbeat belongs to the first section
  sections[0].start = 0;

  // --- energy level 1..10 from the louder half of the track
  const loudBars = feats.map((f) => f.raw).sort((a, b) => b - a).slice(0, Math.max(1, Math.floor(feats.length / 2)));
  const loudDb = db(loudBars.reduce((a, b) => a + b, 0) / loudBars.length);
  const hiBars = feats.map((f) => f.hiRaw).sort((a, b) => b - a).slice(0, loudBars.length);
  const brightDb = db(hiBars.reduce((a, b) => a + b, 0) / hiBars.length) - loudDb;
  const loudN = Math.max(0, Math.min(1, (loudDb + 30) / 24)); // -30 .. -6 dBFS
  const brightN = Math.max(0, Math.min(1, (brightDb + 30) / 22)); // -30 .. -8 dB relative
  const energyLevel = Math.max(1, Math.min(10, Math.round(1 + 9 * (0.65 * loudN + 0.35 * brightN))));
  const barMin = Math.min(...feats.map((f) => f.loud)), barMax = Math.max(...feats.map((f) => f.loud));
  const barEnergy = feats.map((f) => (barMax - barMin < 0.5 ? 1 : Math.round(((f.loud - barMin) / (barMax - barMin)) * 100) / 100));
  const strength = bounds.length ? Math.min(1, bounds.map((b) => novelty[b]).reduce((a, b) => a + b, 0) / bounds.length / 10) : 0.3;
  return { sections, energyLevel, barEnergy, confidence: Math.round(strength * 100) / 100 };
}

/** Section at a time (seconds), or null. */
export function sectionAt(sections: Section[] | undefined | null, t: number): Section | null {
  if (!sections) return null;
  return sections.find((s) => t >= s.start && t < s.end) ?? null;
}
