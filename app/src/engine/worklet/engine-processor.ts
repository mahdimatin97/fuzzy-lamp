/// <reference path="./worklet-globals.d.ts" />
// AudioWorklet host for the C++ engine. Runs on the browser's real-time audio thread.
//
//  - Instantiates hdj-engine.wasm synchronously (bytes are passed in processorOptions).
//  - Applies commands from the main thread between render quanta (message events are
//    dispatched on this thread, so engine state is never touched concurrently).
//  - Uploads decoded tracks in bounded chunks so loading never interrupts playback.
//  - Publishes telemetry (positions, meters, DSP load) ~30 times per second.

import type { FromEngine, ProcessorOptions, ToEngine } from '../messages.ts';
import { TrackUpload, WasmEngine } from '../WasmEngine.ts';
import { NUM_DECKS } from '../types.ts';
import { PROTOCOL_VERSION } from '../protocol.generated.ts';

const UPLOAD_FRAMES_PER_QUANTUM = 96_000; // ~0.75 MB of copying per 2.7 ms quantum

const now: () => number =
  typeof (globalThis as { performance?: Performance }).performance?.now === 'function'
    ? () => (globalThis as { performance: Performance }).performance.now()
    : () => Date.now();

class EngineProcessor extends AudioWorkletProcessor {
  private engine: WasmEngine | null = null;
  private uploads: TrackUpload[] = [];
  private telemetryInterval = 0;
  private quantaSinceTelemetry = 0;
  private busyMs = 0;
  private peakQuantumMs = 0;
  private overloads = 0;
  private frames = 0;
  private failed = false;
  private loadAvg = 0; // smoothed over ~1 s: the worklet clock may only have 1 ms resolution

  constructor(options: AudioWorkletNodeOptions) {
    super(options);
    this.setTelemetryRate(30);
    try {
      const { wasmBytes } = options.processorOptions as ProcessorOptions;
      this.engine = WasmEngine.fromBytes(wasmBytes, sampleRate);
      this.post({
        type: 'ready',
        sampleRate,
        protocolVersion: PROTOCOL_VERSION,
        memoryBytes: this.engine.memoryBytes,
      });
    } catch (err) {
      this.failed = true;
      this.post({ type: 'error', message: `engine failed to start: ${String(err)}` });
    }
    this.port.onmessage = (e: MessageEvent<ToEngine>) => this.handle(e.data);
  }

  private post(msg: FromEngine): void {
    this.port.postMessage(msg);
  }

  private setTelemetryRate(hz: number): void {
    this.telemetryInterval = Math.max(1, Math.round(sampleRate / 128 / hz));
  }

  private handle(msg: ToEngine): void {
    const engine = this.engine;
    if (!engine) return;
    try {
      switch (msg.type) {
        case 'deck':
          engine.deckCommand(msg.deck, msg.cmd, msg.a ?? 0, msg.b ?? 0, msg.c ?? 0);
          break;
        case 'mixer':
          engine.mixerCommand(msg.cmd, msg.channel ?? 0, msg.value ?? 0);
          break;
        case 'telemetryRate':
          this.setTelemetryRate(msg.hz);
          break;
        case 'load': {
          // A newer load for the same deck supersedes one still uploading.
          this.uploads = this.uploads.filter((u) => {
            if (u.deck !== msg.deck) return true;
            u.cancel();
            return false;
          });
          const up = new TrackUpload(engine, msg.deck, msg.loadId, msg.left, msg.right, msg.sampleRate);
          if (!up.ok) {
            this.post({ type: 'loadFailed', deck: msg.deck, loadId: msg.loadId, reason: 'out of engine memory' });
          } else {
            this.uploads.push(up);
          }
          break;
        }
      }
    } catch (err) {
      this.post({ type: 'error', message: String(err) });
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const engine = this.engine;
    const out = outputs[0];
    if (!engine || this.failed) {
      for (const ch of out) ch.fill(0);
      return true;
    }
    const t0 = now();
    try {
      // 1. continue track uploads (bounded work per quantum)
      if (this.uploads.length) {
        const up = this.uploads[0];
        if (up.step(UPLOAD_FRAMES_PER_QUANTUM)) {
          this.uploads.shift();
          this.post({ type: 'loaded', deck: up.deck, loadId: up.loadId, frames: up.frames });
        } else if (this.quantaSinceTelemetry === 0) {
          this.post({ type: 'loadProgress', deck: up.deck, loadId: up.loadId, progress: up.progress });
        }
      }

      // 2. render
      const n = out[0]?.length ?? 128;
      engine.render(n);
      for (let c = 0; c < out.length; c++) out[c].set(engine.output(c).subarray(0, n));
      this.frames += n;
    } catch (err) {
      this.failed = true;
      this.post({ type: 'error', message: `engine crashed: ${String(err)}` });
      for (const ch of out) ch.fill(0);
      return true;
    }

    // 3. DSP load accounting
    const dt = now() - t0;
    const budgetMs = (128 / sampleRate) * 1000;
    this.busyMs += dt;
    if (dt > this.peakQuantumMs) this.peakQuantumMs = dt;
    if (dt > budgetMs) this.overloads++;

    // 4. telemetry
    if (++this.quantaSinceTelemetry >= this.telemetryInterval) {
      const windowMs = this.quantaSinceTelemetry * budgetMs;
      this.loadAvg += (this.busyMs / windowMs - this.loadAvg) * 0.08;
      const decks = [];
      for (let d = 0; d < NUM_DECKS; d++) decks.push(engine.deckTelemetry(d));
      this.post({
        type: 'telemetry',
        telemetry: {
          frame: this.frames,
          sampleRate,
          decks,
          mixer: engine.mixerTelemetry(),
          dsp: {
            load: this.loadAvg,
            peakLoad: this.peakQuantumMs / budgetMs,
            overloads: this.overloads,
          },
        },
      });
      this.quantaSinceTelemetry = 0;
      this.busyMs = 0;
      this.peakQuantumMs = 0;
    }
    return true;
  }
}

registerProcessor('hdj-engine', EngineProcessor);
