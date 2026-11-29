// Analysis worker: keeps heavy, non-real-time analysis off the UI and audio threads.
// Phase 1: waveform summary. Phases 4/6 add BPM, beat grid, key, energy, phrases here.
import { analyzeWaveform } from './waveform.ts';

export interface AnalysisRequest {
  id: number;
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
}

self.onmessage = (e: MessageEvent<AnalysisRequest>) => {
  const { id, left, right, sampleRate } = e.data;
  const waveform = analyzeWaveform(left, right, sampleRate);
  (self as unknown as Worker).postMessage({ id, waveform }, [
    waveform.peak.buffer,
    waveform.low.buffer,
    waveform.mid.buffer,
    waveform.high.buffer,
  ]);
};
