// Analysis worker: keeps heavy, non-real-time analysis off the UI and audio threads.
// Sends the waveform first (fast), then the beat grid (BPM, phase, downbeat, confidence),
// then key, energy level and song structure (sections).
import { analyzeWaveform } from './waveform.ts';
import { analyzeBeats } from './beats.ts';
import { detectKey } from './key.ts';
import { analyzeStructure } from './structure.ts';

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
  // key, energy and song structure (structure needs the beat grid)
  let key = null, structure = null;
  try {
    key = detectKey(left, right, sampleRate);
    if (grid && grid.confidence >= 0.2) structure = analyzeStructure(left, right, sampleRate, grid);
  } catch (err) {
    post({ id, kind: 'error', message: String(err) });
  }
  post({ id, kind: 'tonal', key, structure });
};
