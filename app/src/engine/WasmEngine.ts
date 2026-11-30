// Typed wrapper around the WebAssembly build of the C++ engine (engine/src -> hdj-engine.wasm).
// Runs inside the AudioWorklet in the app, and directly in Node for integration tests.
// Pure TypeScript, no DOM APIs.

import { DeckCommand, DeckQuery, MixerCommand, MixerQuery, PROTOCOL_VERSION } from './protocol.generated.ts';
import { NUM_DECKS, NUM_HOT_CUES, type DeckTelemetry, type MixerTelemetry } from './types.ts';

interface HdjExports {
  memory: WebAssembly.Memory;
  _initialize?: () => void;
  hdj_protocol_version(): number;
  hdj_create(sampleRate: number): number;
  hdj_destroy(engine: number): void;
  hdj_render(engine: number, frames: number): void;
  hdj_max_block(): number;
  hdj_output_channels(): number;
  hdj_output(engine: number, channel: number): number;
  hdj_track_create(frames: number, sampleRate: number): number;
  hdj_track_channel(track: number, channel: number): number;
  hdj_track_destroy(track: number): void;
  hdj_deck_load(engine: number, deck: number, track: number): void;
  hdj_deck_command(engine: number, deck: number, cmd: number, a: number, b: number, c: number): void;
  hdj_deck_query(engine: number, deck: number, what: number, index: number): number;
  hdj_mixer_command(engine: number, cmd: number, channel: number, value: number): void;
  hdj_mixer_query(engine: number, what: number, channel: number): number;
  hdj_automation_add(engine: number, param: number, channel: number, start: number, end: number, v0: number, v1: number, curve: number): number;
  hdj_automation_cancel(engine: number, param: number, channel: number): void;
  hdj_engine_frame(engine: number): number;
  hdj_event_add(engine: number, frame: number, deck: number, cmd: number, a: number, b: number, c: number): number;
  hdj_events_cancel(engine: number): void;
  hdj_preview_alloc(engine: number, frames: number): number;
  hdj_deck_stems_alloc(engine: number, deck: number): number;
  hdj_deck_stem_channel(engine: number, deck: number, stem: number, channel: number): number;
  hdj_deck_frames(engine: number, deck: number): number;
}

// The engine is built against WASI libc; it never does I/O, but libc references a few
// WASI functions (e.g. for abort messages). These stubs satisfy them safely.
function wasiImports(getMemory: () => WebAssembly.Memory): WebAssembly.Imports {
  return {
    wasi_snapshot_preview1: {
      fd_write: (_fd: number, iovs: number, iovsLen: number, nwritten: number) => {
        const view = new DataView(getMemory().buffer);
        let total = 0;
        for (let i = 0; i < iovsLen; i++) total += view.getUint32(iovs + i * 8 + 4, true);
        view.setUint32(nwritten, total, true);
        return 0;
      },
      fd_close: () => 0,
      fd_seek: () => 0,
      random_get: (ptr: number, len: number) => {
        const bytes = new Uint8Array(getMemory().buffer, ptr, len);
        for (let i = 0; i < len; i++) bytes[i] = (Math.random() * 256) | 0;
        return 0;
      },
      proc_exit: (code: number) => {
        throw new Error(`engine aborted (exit ${code})`);
      },
    },
  };
}

export class WasmEngine {
  readonly sampleRate: number;
  readonly maxBlock: number;
  private readonly x: HdjExports;
  private readonly handle: number;
  private outViews: Float32Array[] = [];
  private viewBuffer: ArrayBuffer | null = null;

  private constructor(x: HdjExports, sampleRate: number) {
    this.x = x;
    this.sampleRate = sampleRate;
    const version = x.hdj_protocol_version();
    if (version !== PROTOCOL_VERSION)
      throw new Error(`engine protocol ${version} does not match UI protocol ${PROTOCOL_VERSION}; rebuild`);
    this.handle = x.hdj_create(sampleRate);
    if (!this.handle) throw new Error('engine allocation failed');
    this.maxBlock = x.hdj_max_block();
  }

  /** Synchronous instantiation — allowed off the main thread (AudioWorklet, Node). */
  static fromBytes(bytes: BufferSource, sampleRate: number): WasmEngine {
    let memory: WebAssembly.Memory | null = null;
    const module = new WebAssembly.Module(bytes);
    const instance = new WebAssembly.Instance(module, wasiImports(() => memory!));
    const x = instance.exports as unknown as HdjExports;
    memory = x.memory;
    x._initialize?.();
    return new WasmEngine(x, sampleRate);
  }

  get memoryBytes(): number {
    return this.x.memory.buffer.byteLength;
  }

  /** Renders `frames` (<= maxBlock) frames; read the result with output(ch). */
  render(frames: number): void {
    this.x.hdj_render(this.handle, frames);
  }

  /** View of an engine output buffer (recreated if WASM memory grew). */
  output(channel: number): Float32Array {
    if (this.viewBuffer !== this.x.memory.buffer) {
      this.viewBuffer = this.x.memory.buffer;
      this.outViews = [];
      for (let c = 0; c < this.x.hdj_output_channels(); c++)
        this.outViews.push(new Float32Array(this.viewBuffer, this.x.hdj_output(this.handle, c), this.maxBlock));
    }
    return this.outViews[channel];
  }

  deckCommand(deck: number, cmd: number, a = 0, b = 0, c = 0): void {
    this.x.hdj_deck_command(this.handle, deck, cmd, a, b, c);
  }
  deckQuery(deck: number, what: number, index = 0): number {
    return this.x.hdj_deck_query(this.handle, deck, what, index);
  }
  mixerCommand(cmd: number, channel = 0, value = 0): void {
    this.x.hdj_mixer_command(this.handle, cmd, channel, value);
  }
  mixerQuery(what: number, channel = 0): number {
    return this.x.hdj_mixer_query(this.handle, what, channel);
  }

  // ---- automation (engine clock in frames)
  get frame(): number {
    return this.x.hdj_engine_frame(this.handle);
  }
  /** Schedules a lane; times are engine frames. Returns false if rejected. */
  automate(param: number, channel: number, startFrame: number, endFrame: number, from: number, to: number, curve = 0): boolean {
    return this.x.hdj_automation_add(this.handle, param, channel, startFrame, endFrame, from, to, curve) === 1;
  }
  /** param < 0: cancel all; 0: all params of a channel; otherwise that param. */
  cancelAutomation(param = -1, channel = 0): void {
    this.x.hdj_automation_cancel(this.handle, param, channel);
  }

  /** Deck command executed exactly at an engine frame. */
  scheduleEvent(frame: number, deck: number, cmd: number, a = 0, b = 0, c = 0): boolean {
    return this.x.hdj_event_add(this.handle, frame, deck, cmd, a, b, c) === 1;
  }
  cancelEvents(): void {
    this.x.hdj_events_cancel(this.handle);
  }
  /** Allocates the preview clip and returns its planar channel views (valid until memory grows). */
  previewAlloc(frames: number): number {
    return this.x.hdj_preview_alloc(this.handle, frames);
  }
  previewChannel(ptr: number, frames: number, channel: number): Float32Array {
    return new Float32Array(this.x.memory.buffer, ptr + channel * frames * 4, frames);
  }

  // ---- stems (vocals, drums, bass, other) for the track on a deck
  deckFrames(deck: number): number {
    return this.x.hdj_deck_frames(this.handle, deck);
  }
  stemsAlloc(deck: number): boolean {
    return this.x.hdj_deck_stems_alloc(this.handle, deck) === 1;
  }
  stemChannel(deck: number, stem: number, channel: number): Int16Array {
    return new Int16Array(this.x.memory.buffer, this.x.hdj_deck_stem_channel(this.handle, deck, stem, channel), this.deckFrames(deck));
  }

  // ---- track upload (see TrackUpload)
  createTrack(frames: number, sampleRate: number): number {
    return this.x.hdj_track_create(frames, sampleRate);
  }
  trackChannel(track: number, channel: number, frames: number): Float32Array {
    return new Float32Array(this.x.memory.buffer, this.x.hdj_track_channel(track, channel), frames);
  }
  destroyTrack(track: number): void {
    this.x.hdj_track_destroy(track);
  }
  loadTrack(deck: number, track: number): void {
    this.x.hdj_deck_load(this.handle, deck, track);
  }

  // ---- telemetry
  deckTelemetry(d: number): DeckTelemetry {
    const q = (w: number, i = 0) => this.deckQuery(d, w, i);
    const hotCues: number[] = [];
    for (let i = 0; i < NUM_HOT_CUES; i++) hotCues.push(q(DeckQuery.HotCue, i));
    return {
      loaded: q(DeckQuery.Loaded) !== 0,
      playing: q(DeckQuery.Playing) !== 0,
      position: q(DeckQuery.Position),
      duration: q(DeckQuery.Duration),
      cue: q(DeckQuery.Cue),
      hotCues,
      loopActive: q(DeckQuery.LoopActive) !== 0,
      loopStart: q(DeckQuery.LoopStart),
      loopEnd: q(DeckQuery.LoopEnd),
      tempo: q(DeckQuery.Tempo),
      rate: q(DeckQuery.EffectiveRate),
      keyShift: q(DeckQuery.KeyShift),
      keyLock: q(DeckQuery.KeyLock) !== 0,
      voice: q(DeckQuery.Voice) === 1 ? 'stretch' : 'direct',
      cuePreviewing: q(DeckQuery.CuePreviewing) !== 0,
      scratching: q(DeckQuery.Scratching) !== 0,
      stretchQuality: q(DeckQuery.StretchQuality) === 1 ? 1 : 0,
      stretchLatency: q(DeckQuery.StretchLatency),
      gridBpm: q(DeckQuery.GridBpm),
      firstBeat: q(DeckQuery.FirstBeat),
      quantize: q(DeckQuery.Quantize) !== 0,
      synced: q(DeckQuery.Synced) !== 0,
      beats: q(DeckQuery.Beats),
      syncLeader: q(DeckQuery.SyncLeader) !== 0,
      phaseError: q(DeckQuery.PhaseError),
      stemsReady: q(DeckQuery.StemsReady) !== 0,
      stemsEnabled: q(DeckQuery.StemsEnabled) !== 0,
      stemGains: [0, 1, 2, 3].map((i) => q(DeckQuery.StemGain, i)),
    };
  }

  /** Reads mixer meters/state and resets the peak meters for the next window. */
  mixerTelemetry(): MixerTelemetry {
    const q = (w: number, ch = 0) => this.mixerQuery(w, ch);
    const channelPeak: [number, number][] = [];
    const channelFader: number[] = [], channelMute: boolean[] = [], trim: number[] = [], filter: number[] = [];
    const eq: [number, number, number][] = [], cue: boolean[] = [], assign: number[] = [], automated: number[] = [];
    for (let d = 0; d < NUM_DECKS; d++) {
      channelPeak.push([q(MixerQuery.ChannelPeakL, d), q(MixerQuery.ChannelPeakR, d)]);
      channelFader.push(q(MixerQuery.ChannelFader, d));
      channelMute.push(q(MixerQuery.ChannelMute, d) !== 0);
      trim.push(q(MixerQuery.Trim, d));
      eq.push([q(MixerQuery.EqLow, d), q(MixerQuery.EqMid, d), q(MixerQuery.EqHigh, d)]);
      filter.push(q(MixerQuery.Filter, d));
      cue.push(q(MixerQuery.Cue, d) !== 0);
      assign.push(q(MixerQuery.Assign, d));
      automated.push(q(MixerQuery.Automated, d));
    }
    const t: MixerTelemetry = {
      channelPeak,
      masterPeak: [q(MixerQuery.MasterPeakL), q(MixerQuery.MasterPeakR)],
      limiterGain: q(MixerQuery.LimiterGain),
      clipped: q(MixerQuery.Clipped) !== 0,
      channelFader,
      channelMute,
      crossfader: q(MixerQuery.Crossfader),
      masterLevel: q(MixerQuery.MasterLevel),
      trim,
      eq,
      filter,
      cue,
      assign,
      crossfaderCurve: q(MixerQuery.CrossfaderCurve),
      headphoneLevel: q(MixerQuery.HeadphoneLevel),
      cueMix: q(MixerQuery.CueMix),
      phonesPeak: [q(MixerQuery.PhonesPeakL), q(MixerQuery.PhonesPeakR)],
      automated,
      echoSend: automated.map((_, d) => q(MixerQuery.EchoSend, d)),
      previewPlaying: q(MixerQuery.PreviewPlaying) !== 0,
      previewPosition: q(MixerQuery.PreviewPosition),
      previewLength: q(MixerQuery.PreviewLength),
      eventsPending: q(MixerQuery.EventsPending),
      fx: automated.map((_, d) => ({
        type: q(MixerQuery.FxType, d),
        on: q(MixerQuery.FxOn, d) !== 0,
        wet: q(MixerQuery.FxWet, d),
        param: q(MixerQuery.FxParam, d),
        beats: q(MixerQuery.FxBeats, d),
      })),
    };
    this.mixerCommand(MixerCommand.ResetMeters);
    return t;
  }
}

/**
 * Copies decoded PCM into a WASM track in bounded chunks so that uploading a long file
 * never stalls the audio thread (the other deck keeps playing glitch-free).
 */
export class TrackUpload {
  readonly frames: number;
  readonly deck: number;
  readonly loadId: number;
  private readonly engine: WasmEngine;
  private readonly left: Float32Array;
  private readonly right: Float32Array;
  private offset = 0;
  private track = 0;

  constructor(engine: WasmEngine, deck: number, loadId: number, left: Float32Array, right: Float32Array, sampleRate: number) {
    this.engine = engine;
    this.deck = deck;
    this.loadId = loadId;
    this.left = left;
    this.right = right;
    this.frames = left.length;
    this.track = engine.createTrack(this.frames, sampleRate);
  }

  get ok(): boolean {
    return this.track !== 0;
  }
  get progress(): number {
    return this.frames ? this.offset / this.frames : 1;
  }

  /** Copies up to `maxFrames`; returns true when finished (track handed to the deck). */
  step(maxFrames: number): boolean {
    if (!this.track) return true;
    const n = Math.min(maxFrames, this.frames - this.offset);
    if (n > 0) {
      // Fresh views each step: WASM memory may have grown since the last one.
      this.engine.trackChannel(this.track, 0, this.frames).set(this.left.subarray(this.offset, this.offset + n), this.offset);
      this.engine.trackChannel(this.track, 1, this.frames).set(this.right.subarray(this.offset, this.offset + n), this.offset);
      this.offset += n;
    }
    if (this.offset >= this.frames) {
      this.engine.loadTrack(this.deck, this.track);
      this.track = 0;
      return true;
    }
    return false;
  }

  cancel(): void {
    if (this.track) this.engine.destroyTrack(this.track);
    this.track = 0;
  }
}

/** Copies separated stems (int16 planar [stem][channel][frame]) into a deck in bounded chunks. */
export class StemUpload {
  readonly deck: number;
  readonly loadId: number;
  private readonly data: Int16Array;
  private readonly frames: number;
  private readonly engine: WasmEngine;
  private offset = 0;
  readonly ok: boolean;

  constructor(engine: WasmEngine, deck: number, loadId: number, data: Int16Array, frames: number) {
    this.engine = engine;
    this.deck = deck;
    this.loadId = loadId;
    this.data = data;
    this.frames = frames;
    this.ok = engine.stemsAlloc(deck);
  }

  /** Returns true when all stems are copied and the deck has been told they are ready. */
  step(maxFrames: number): boolean {
    if (!this.ok) return true;
    const deckFrames = this.engine.deckFrames(this.deck);
    const n = Math.min(maxFrames, deckFrames - this.offset);
    if (n > 0) {
      for (let s = 0; s < 4; s++)
        for (let c = 0; c < 2; c++) {
          const view = this.engine.stemChannel(this.deck, s, c);
          const src = this.data.subarray((s * 2 + c) * this.frames, (s * 2 + c + 1) * this.frames);
          const avail = Math.max(0, Math.min(n, this.frames - this.offset));
          view.set(src.subarray(this.offset, this.offset + avail), this.offset);
          if (avail < n) view.fill(0, this.offset + avail, this.offset + n);
        }
      this.offset += n;
    }
    if (this.offset >= deckFrames) {
      this.engine.deckCommand(this.deck, DeckCommand.StemsAttached);
      return true;
    }
    return false;
  }
}
