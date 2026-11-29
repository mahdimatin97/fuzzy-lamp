// Waveform analysis: multi-band peak/RMS summary used by both the overview and the
// scrolling detail waveform. Pure function so it runs in a Web Worker and in tests.

export const WAVEFORM_BINS_PER_SECOND = 150;

export interface WaveformData {
  binsPerSecond: number;
  length: number;
  peak: Float32Array; // max |x| per bin (mono sum)
  low: Float32Array; // RMS < ~250 Hz
  mid: Float32Array; // RMS 250 Hz – 2.5 kHz
  high: Float32Array; // RMS > ~2.5 kHz
}

export function analyzeWaveform(left: Float32Array, right: Float32Array, sampleRate: number): WaveformData {
  const binSize = sampleRate / WAVEFORM_BINS_PER_SECOND;
  const length = Math.ceil(left.length / binSize);
  const peak = new Float32Array(length);
  const low = new Float32Array(length);
  const mid = new Float32Array(length);
  const high = new Float32Array(length);
  // 2nd-order (cascaded one-pole) band splits: cheap and adequate for colouring.
  const aLow = 1 - Math.exp((-2 * Math.PI * 250) / sampleRate);
  const aHigh = 1 - Math.exp((-2 * Math.PI * 2500) / sampleRate);
  let lp1 = 0, lp2 = 0, hp1 = 0, hp2 = 0;
  let bin = 0, count = 0, pk = 0, sl = 0, sm = 0, sh = 0;
  let nextEdge = binSize;
  for (let i = 0; i < left.length; i++) {
    const x = (left[i] + right[i]) * 0.5;
    lp1 += (x - lp1) * aLow;
    lp2 += (lp1 - lp2) * aLow;
    hp1 += (x - hp1) * aHigh;
    hp2 += (hp1 - hp2) * aHigh;
    const lo = lp2;
    const hi = x - hp2;
    const md = x - lo - hi;
    const ax = x < 0 ? -x : x;
    if (ax > pk) pk = ax;
    sl += lo * lo;
    sm += md * md;
    sh += hi * hi;
    count++;
    if (i + 1 >= nextEdge || i === left.length - 1) {
      peak[bin] = pk;
      low[bin] = Math.sqrt(sl / count);
      mid[bin] = Math.sqrt(sm / count);
      high[bin] = Math.sqrt(sh / count);
      bin++;
      nextEdge += binSize;
      count = 0;
      pk = sl = sm = sh = 0;
    }
  }
  return { binsPerSecond: WAVEFORM_BINS_PER_SECOND, length: bin, peak, low, mid, high };
}
