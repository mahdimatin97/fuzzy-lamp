/// <reference path="./worklet-globals.d.ts" />
// AudioWorklet host for the C++ engine. Runs on the browser's real-time audio thread.
//
//  - Instantiates hdj-engine.wasm synchronously (bytes are passed in processorOptions).
//  - Applies commands from the main thread between render quanta (message events are
//    dispatched on this thread, so engine state is never touched concurrently).
//  - Uploads decoded tracks in bounded chunks so loading never interrupts playback.
//  - Publishes telemetry (positions, meters, DSP load) ~30 times per second.

import type { FromEngine, ProcessorOptions, ToEngine } from '../messages.ts';
import type { HeadphoneRouting } from '../types.ts';
import { StemUpload, TrackUpload, WasmEngine } from '../WasmEngine.ts';
import { NUM_DECKS } from '../types.ts';
import { MixerCommand, PROTOCOL_VERSION } from '../protocol.generated.ts';

const UPLOAD_FRAMES_PER_QUANTUM = 96_000; // ~0.75 MB of copying per 2.7 ms quantum

const now: () => number =
  typeof (globalThis as { performance?: Performance }).performance?.now === 'function'
    ? () => (globalThis as { performance: Performance }).performance.now()
    : () => Date.now();

class EngineProcessor extends AudioWorkletProcessor {
  private engine: WasmEngine | null = null;
  private uploads: TrackUpload[] = [];
  private stemUploads: StemUpload[] = [];
  private deckLoadIds: number[] = [0, 0];
  private telemetryInterval = 0;
  private quantaSinceTelemetry = 0;
  private busyMs = 0;
  private peakQuantumMs = 0;
  private overloads = 0;
  private frames = 0;
  private failed = false;
  private headphones: HeadphoneRouting = 'off';
  // mix recorder: master (post-limiter) captured independently of the output routing
  private rec: { buf: Float32Array; fill: number; total: number; startFrame: number } | null = null;
  private preview: { left: Float32Array; right: Float32Array; ptr: number; offset: number; play: boolean; toMaster: boolean } | null = null;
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
        case 'routing':
          this.headphones = msg.headphones;
          break;
        case 'record':
          if (msg.on && !this.rec) this.rec = { buf: new Float32Array(16384 * 2), fill: 0, total: 0, startFrame: this.frames };
          else if (!msg.on && this.rec) {
            this.flushRecording();
            this.post({ type: 'recordStopped', frames: this.rec.total });
            this.rec = null;
          }
          break;
        case 'automate': {
          const base = msg.relative ? engine.frame : 0;
          const k = msg.relative ? sampleRate : 1;
          let accepted = 0;
          for (const l of msg.lanes) {
            if (engine.automate(l.param, l.channel, base + l.start * k, base + l.end * k, l.from, l.to, l.curve ?? 0)) accepted++;
          }
          this.post({ type: 'automated', requestId: msg.requestId ?? 0, accepted, rejected: msg.lanes.length - accepted, startFrame: base });
          break;
        }
        case 'cancelAutomation':
          engine.cancelAutomation(msg.param, msg.channel);
          break;
        case 'schedule':
          for (const ev of msg.events) engine.scheduleEvent(ev.frame, ev.deck, ev.cmd, ev.a ?? 0, ev.b ?? 0, ev.c ?? 0);
          break;
        case 'cancelEvents':
          engine.cancelEvents();
          break;
        case 'stemsLoad': {
          if (this.deckLoadIds[msg.deck] !== msg.loadId) {
            this.post({ type: 'stemsLoaded', deck: msg.deck, loadId: msg.loadId, ok: false });
            break;
          }
          const up = new StemUpload(engine, msg.deck, msg.loadId, msg.data, msg.frames);
          if (!up.ok) this.post({ type: 'stemsLoaded', deck: msg.deck, loadId: msg.loadId, ok: false });
          else this.stemUploads.push(up);
          break;
        }
        case 'previewLoad': {
          const ptr = engine.previewAlloc(msg.left.length);
          this.preview = { left: msg.left, right: msg.right, ptr, offset: 0, play: msg.play, toMaster: msg.toMaster };
          break;
        }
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

  private flushRecording(): void {
    const r = this.rec;
    if (!r || r.fill === 0) return;
    const data = r.buf.slice(0, r.fill * 2);
    this.post({ type: 'recordChunk', data, startFrame: r.startFrame + r.total - r.fill });
    r.fill = 0;
  }

  /** Maps engine outputs (0/1 master, 2/3 headphones) to the device channels. */
  private route(out: Float32Array[], n: number, engine: WasmEngine): void {
    const mL = engine.output(0), mR = engine.output(1), pL = engine.output(2), pR = engine.output(3);
    if (this.headphones === 'split' && out.length >= 2) {
      // Split cue: master (mono) left, headphones (mono) right — for a single stereo headphone jack.
      for (let i = 0; i < n; i++) {
        out[0][i] = 0.5 * (mL[i] + mR[i]);
        out[1][i] = 0.5 * (pL[i] + pR[i]);
      }
      for (let c = 2; c < out.length; c++) out[c].fill(0);
      return;
    }
    out[0]?.set(mL.subarray(0, n));
    out[1]?.set(mR.subarray(0, n));
    if (out.length >= 4) {
      if (this.headphones === 'multichannel') {
        out[2].set(pL.subarray(0, n));
        out[3].set(pR.subarray(0, n));
      } else {
        out[2].fill(0);
        out[3].fill(0);
      }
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
          this.deckLoadIds[up.deck] = up.loadId;
          this.stemUploads = this.stemUploads.filter((s) => s.deck !== up.deck); // stale stems
          this.post({ type: 'loaded', deck: up.deck, loadId: up.loadId, frames: up.frames });
        } else if (this.quantaSinceTelemetry === 0) {
          this.post({ type: 'loadProgress', deck: up.deck, loadId: up.loadId, progress: up.progress });
        }
      }

      // 1a. stems upload (int16, 4 stems × 2 channels per frame: fewer frames per quantum)
      if (this.stemUploads.length) {
        const su = this.stemUploads[0];
        if (su.step(UPLOAD_FRAMES_PER_QUANTUM / 4)) {
          this.stemUploads.shift();
          this.post({ type: 'stemsLoaded', deck: su.deck, loadId: su.loadId, ok: true });
        }
      }

      // 1b. preview clip upload (chunked like tracks)
      if (this.preview) {
        const pv = this.preview;
        const frames = pv.left.length;
        const n = Math.min(UPLOAD_FRAMES_PER_QUANTUM, frames - pv.offset);
        engine.previewChannel(pv.ptr, frames, 0).set(pv.left.subarray(pv.offset, pv.offset + n), pv.offset);
        engine.previewChannel(pv.ptr, frames, 1).set(pv.right.subarray(pv.offset, pv.offset + n), pv.offset);
        pv.offset += n;
        if (pv.offset >= frames) {
          this.preview = null;
          if (pv.play) engine.mixerCommand(MixerCommand.PreviewPlay, 0, pv.toMaster ? 1 : 0);
          this.post({ type: 'previewReady', seconds: frames / sampleRate });
        }
      }

      // 2. render
      const n = out[0]?.length ?? 128;
      engine.render(n);
      this.route(out, n, engine);
      if (this.rec) {
        const r = this.rec, mL = engine.output(0), mR = engine.output(1);
        for (let i = 0; i < n; i++) {
          r.buf[2 * r.fill] = mL[i];
          r.buf[2 * r.fill + 1] = mR[i];
          r.fill++;
          r.total++;
          if (r.fill * 2 === r.buf.length) this.flushRecording();
        }
      }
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
