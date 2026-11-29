// Analysis worker: keeps heavy, non-real-time analysis off the UI and audio threads.
// Sends the waveform first (fast), then the beat grid (BPM, phase, downbeat, confidence).
// Phase 6 adds key, energy and phrase analysis here.
import { analyzeWaveform } from './waveform.ts';
import { analyzeBeats } from './beats.ts';

export interface AnalysisRequest {
  id: number;
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
}

self.onmessage = (e: MessageEvent<AnalysisRequest>) => {
  const { id, left, right, sampleRate } = e.data;
  const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);
  const waveform = analyzeWaveform(left, right, sampleRate);
  post({ id, kind: 'waveform', waveform }, [waveform.peak.buffer, waveform.low.buffer, waveform.mid.buffer, waveform.high.buffer]);
  let grid = null;
  try {
    grid = analyzeBeats(left, right, sampleRate);
  } catch (err) {
    post({ id, kind: 'error', message: String(err) });
  }
  post({ id, kind: 'beats', grid });
};
