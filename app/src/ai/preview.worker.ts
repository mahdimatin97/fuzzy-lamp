// Transition preview: renders the planned transition OFFLINE with a second instance of the
// exact same WebAssembly engine, so what you hear in the headphones is what the live engine
// will do. Input: the relevant slices of both tracks, deck/mixer state and a plan request.
import { TrackUpload, WasmEngine } from '../engine/WasmEngine.ts';
import { DeckCommand, MixerCommand } from '../engine/protocol.generated.ts';
import { executePlan, plan, type DeckSnapshot, type PlanRequest } from './planner.ts';
import { wasmTarget } from './wasmTarget.ts';

export interface PreviewDeck {
  deck: number;
  left: Float32Array;
  right: Float32Array;
  offset: number; // seconds of the original track where the slice starts
  snapshot: DeckSnapshot; // positions relative to the ORIGINAL track
  stretchQuality: 0 | 1;
  keyLock: boolean;
}

export interface PreviewRequest {
  id: number;
  wasmBytes: ArrayBuffer;
  sampleRate: number;
  out: PreviewDeck;
  in: PreviewDeck;
  mixer: { trim: number[]; masterLevel: number };
  request: Omit<PlanRequest, 'frame' | 'sampleRate' | 'out' | 'in'>;
  preRoll: number; // seconds of outgoing audio before the transition starts
  postRoll: number;
  maxSeconds: number;
}

self.onmessage = (e: MessageEvent<PreviewRequest>) => {
  const r = e.data;
  try {
    const eng = WasmEngine.fromBytes(r.wasmBytes, r.sampleRate);
    const shifted = (d: PreviewDeck): DeckSnapshot => ({
      ...d.snapshot,
      position: d.snapshot.position - d.offset,
      duration: d.left.length / r.sampleRate,
      firstBeat: d.snapshot.firstBeat - d.offset,
      cue: d.snapshot.cue >= 0 ? d.snapshot.cue - d.offset : -1,
      hotCues: d.snapshot.hotCues.map((h) => (h >= 0 ? h - d.offset : -1)),
    });
    for (const d of [r.out, r.in]) {
      const up = new TrackUpload(eng, d.deck, 1, d.left, d.right, r.sampleRate);
      if (!up.ok) throw new Error('out of memory in preview engine');
      while (!up.step(1 << 20));
      const s = shifted(d);
      // the beat grid may start before the slice: express it with the first downbeat >= 0
      const bar = (4 * 60) / s.gridBpm;
      const first = s.gridBpm > 0 ? ((s.firstBeat % bar) + bar) % bar : 0;
      eng.deckCommand(d.deck, DeckCommand.SetBeatGrid, s.gridBpm, first);
      eng.deckCommand(d.deck, DeckCommand.SetTempo, s.tempo);
      eng.deckCommand(d.deck, DeckCommand.SetKeyShift, s.keyShift);
      eng.deckCommand(d.deck, DeckCommand.SetKeyLock, d.keyLock ? 1 : 0);
      eng.deckCommand(d.deck, DeckCommand.SetStretchQuality, d.stretchQuality);
      eng.deckCommand(d.deck, DeckCommand.Seek, s.position);
      eng.mixerCommand(MixerCommand.Trim, d.deck, r.mixer.trim[d.deck] ?? 0);
    }
    eng.mixerCommand(MixerCommand.MasterLevel, 0, r.mixer.masterLevel);
    eng.deckCommand(r.out.deck, DeckCommand.Play);
    const outSnap = shifted(r.out);
    const inSnap = shifted(r.in);
    const bar = (4 * 60) / outSnap.gridBpm;
    outSnap.firstBeat = ((outSnap.firstBeat % bar) + bar) % bar;
    const inBar = (4 * 60) / inSnap.gridBpm;
    inSnap.firstBeat = ((inSnap.firstBeat % inBar) + inBar) % inBar;
    outSnap.playing = true;
    inSnap.playing = false;
    const p = plan({ ...r.request, frame: 0, sampleRate: r.sampleRate, out: outSnap, in: inSnap, start: { atSeconds: r.preRoll } });
    executePlan(wasmTarget(eng), p);
    const total = Math.min(r.maxSeconds, (p.endFrame / r.sampleRate) + r.postRoll);
    const frames = Math.round(total * r.sampleRate);
    const left = new Float32Array(frames), right = new Float32Array(frames);
    for (let i = 0; i < frames; i += 1024) {
      const n = Math.min(1024, frames - i);
      eng.render(n);
      left.set(eng.output(0).subarray(0, n), i);
      right.set(eng.output(1).subarray(0, n), i);
    }
    (self as unknown as Worker).postMessage(
      { id: r.id, left, right, startAt: r.preRoll, summary: p.summary, warnings: p.warnings },
      [left.buffer, right.buffer],
    );
  } catch (err) {
    (self as unknown as Worker).postMessage({ id: r.id, error: String(err) });
  }
};
