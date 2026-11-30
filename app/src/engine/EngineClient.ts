// Main-thread facade over the audio engine. The UI — and later the AI Smart Transition
// engine — talk ONLY to this class; it forwards commands to the AudioWorklet and exposes
// engine telemetry through a store. It knows nothing about React.

import workletUrl from './worklet/engine-processor.ts?worker&url';
import AnalysisWorker from '../analysis/analysis.worker.ts?worker';
import PreviewWorker from '../ai/preview.worker.ts?worker';
import type { PreviewDeck, PreviewRequest } from '../ai/preview.worker.ts';
import { fileSink, memorySink, toPcm, type BitDepth, type RecordingSink } from './recorder.ts';
import { executePlan, plan as planTransition, type DeckSnapshot, type PlanRequest, type PlanTarget, type TransitionPlan } from '../ai/planner.ts';
import { DeckCommand, MixerCommand } from './protocol.generated.ts';
import type { FromEngine, ToEngine } from './messages.ts';
import { NUM_DECKS, emptyDeck, type AutomationLane, type EngineTelemetry, type HeadphoneRouting } from './types.ts';
import { createStore } from '../state/store.ts';
import { decodeAudioFile } from '../audio/decode.ts';
import { readMetadata, type TrackMeta } from '../audio/metadata.ts';
import type { WaveformData } from '../analysis/waveform.ts';
import type { BeatGrid } from '../analysis/beats.ts';
import type { KeyResult } from '../analysis/key.ts';
import type { StructureResult } from '../analysis/structure.ts';

export type EngineStatus = 'off' | 'starting' | 'running' | 'suspended' | 'error';

export interface DeckInfo {
  meta: TrackMeta | null;
  file: File | null;
  waveform: WaveformData | null;
  grid: BeatGrid | null;
  gridSource: 'auto' | 'tag' | 'tap' | 'edit' | null;
  analyzing: boolean;
  stems: { status: 'none' | 'separating' | 'uploading' | 'ready' | 'error'; progress: number; error?: string };
  key: KeyResult | null; // detected key
  structure: StructureResult | null; // energy level + sections
  loading: null | { stage: 'reading' | 'decoding' | 'uploading'; progress: number; name: string };
  error: string | null;
  loadId: number;
}

export interface OutputDevice {
  id: string;
  label: string;
}

export interface EngineState {
  status: EngineStatus;
  error: string | null;
  sampleRate: number;
  requestedSampleRate: number | null;
  baseLatency: number;
  outputLatency: number;
  sinkId: string;
  sinkSupported: boolean;
  devices: OutputDevice[];
  memoryBytes: number;
  headphones: HeadphoneRouting;
  maxOutputChannels: number;
  stemService: { url: string; status: 'unknown' | 'online' | 'offline'; model?: string; sampleRate?: number };
  recording: { status: 'idle' | 'recording' | 'finishing'; startedAt: number; frames: number; peak: number; bits: BitDepth; toFile: boolean; fileName: string | null };
  telemetry: EngineTelemetry;
  telemetryAt: number; // performance.now() when telemetry arrived
  decks: DeckInfo[];
  log: { time: number; level: 'info' | 'warn' | 'error'; message: string }[];
}

const emptyTelemetry = (): EngineTelemetry => ({
  frame: 0,
  sampleRate: 0,
  decks: Array.from({ length: NUM_DECKS }, emptyDeck),
  mixer: {
    channelPeak: Array.from({ length: NUM_DECKS }, () => [0, 0] as [number, number]),
    masterPeak: [0, 0],
    limiterGain: 1,
    clipped: false,
    channelFader: new Array(NUM_DECKS).fill(1),
    channelMute: new Array(NUM_DECKS).fill(false),
    crossfader: 0,
    masterLevel: 0.8,
    trim: new Array(NUM_DECKS).fill(0),
    eq: Array.from({ length: NUM_DECKS }, () => [0, 0, 0] as [number, number, number]),
    filter: new Array(NUM_DECKS).fill(0),
    cue: new Array(NUM_DECKS).fill(false),
    assign: Array.from({ length: NUM_DECKS }, (_, i) => (i === 0 ? 0 : i === 1 ? 2 : 1)),
    crossfaderCurve: 0,
    headphoneLevel: 0.8,
    cueMix: 0,
    phonesPeak: [0, 0],
    automated: new Array(NUM_DECKS).fill(0),
    echoSend: new Array(NUM_DECKS).fill(0),
    previewPlaying: false,
    previewPosition: 0,
    previewLength: 0,
    eventsPending: 0,
    fx: Array.from({ length: NUM_DECKS }, () => ({ type: 0, on: false, wet: 0.5, param: 0.5, beats: 0.5 })),
  },
  dsp: { load: 0, peakLoad: 0, overloads: 0 },
});

const emptyDeckInfo = (): DeckInfo => ({ meta: null, file: null, waveform: null, grid: null, gridSource: null, analyzing: false, stems: { status: 'none', progress: 0 }, key: null, structure: null, loading: null, error: null, loadId: 0 });

export interface CachedAnalysis {
  waveform: WaveformData | null;
  grid: BeatGrid | null;
  gridSource: DeckInfo['gridSource'];
  key?: KeyResult | null;
  structure?: StructureResult | null;
  duration?: number;
}

/** Identity of a file for analysis caching (results are in seconds: sample-rate independent). */
export const fileKey = (f: { name: string; size: number; lastModified: number }) => `${f.name}|${f.size}|${f.lastModified}`;

/** Persistent analysis storage (the Phase 8 library provides an IndexedDB implementation). */
export interface AnalysisStore {
  get(key: string): Promise<CachedAnalysis | undefined>;
  put(key: string, value: CachedAnalysis): void;
}

type SinkContext = AudioContext & { setSinkId?: (id: string) => Promise<void>; sinkId?: string };

export class EngineClient {
  readonly store = createStore<EngineState>({
    status: 'off',
    error: null,
    sampleRate: 0,
    requestedSampleRate: null,
    baseLatency: 0,
    outputLatency: 0,
    sinkId: '',
    sinkSupported: false,
    devices: [],
    memoryBytes: 0,
    headphones: 'off',
    maxOutputChannels: 2,
    stemService: { url: 'http://127.0.0.1:8765', status: 'unknown' },
    recording: { status: 'idle', startedAt: 0, frames: 0, peak: 0, bits: 24, toFile: false, fileName: null },
    telemetry: emptyTelemetry(),
    telemetryAt: 0,
    decks: Array.from({ length: NUM_DECKS }, emptyDeckInfo),
    log: [],
  });

  private ctx: SinkContext | null = null;
  private node: AudioWorkletNode | null = null;
  private wasmBytes: ArrayBuffer | null = null;
  private analysis: Worker | null = null;
  private analysisId = 0;
  private analysisWaiters = new Map<
    number,
    { waveform: (w: WaveformData) => void; beats: (g: BeatGrid | null) => void; tonal: (t: { key: KeyResult | null; structure: StructureResult | null }) => void }
  >();
  /** Analysis results of this session (persistent library storage is Phase 8). */
  private cache = new Map<string, CachedAnalysis>();
  private analysisStore: AnalysisStore | null = null;

  /** Plugs in persistent analysis storage: tracks are never analysed twice. */
  setAnalysisStore(store: AnalysisStore): void {
    this.analysisStore = store;
  }

  private remember(key: string, value: CachedAnalysis): void {
    this.cache.set(key, value);
    this.analysisStore?.put(key, value);
  }

  private async recall(key: string): Promise<CachedAnalysis | undefined> {
    const mem = this.cache.get(key);
    if (mem) return mem;
    const stored = await this.analysisStore?.get(key).catch(() => undefined);
    if (stored) this.cache.set(key, stored);
    return stored;
  }

  /**
   * Full analysis of a file without loading it on a deck (library background analysis):
   * waveform, beat grid, key, energy and structure. Uses the cache when available.
   */
  async analyzeFile(file: File): Promise<CachedAnalysis> {
    const key = fileKey(file);
    const known = await this.recall(key);
    if (known && known.key !== undefined) return known;
    const off = new OfflineAudioContext({ numberOfChannels: 2, length: 1, sampleRate: 44100 });
    const audio = await decodeAudioFile(off, await file.arrayBuffer());
    const job = this.analyze(audio.left, audio.right, audio.sampleRate);
    const [waveform, grid, tonal] = await Promise.all([job.waveform, job.beats, job.tonal]);
    const meta = readMetadata(file.name, await file.slice(0, 512 * 1024).arrayBuffer());
    const result: CachedAnalysis = {
      waveform,
      grid: grid && grid.confidence >= 0.2 ? grid : meta.tagBpm ? { bpm: meta.tagBpm, firstBeat: 0, beatsPerBar: 4, confidence: 0 } : null,
      gridSource: grid && grid.confidence >= 0.2 ? 'auto' : meta.tagBpm ? 'tag' : null,
      key: tonal.key,
      structure: tonal.structure,
      duration: audio.duration,
    };
    this.remember(key, result);
    return result;
  }
  private loadResolvers = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();
  private nextLoadId = 1;
  private nextAutomationId = 1;
  private previewReadyResolve: (() => void) | null = null;
  private previewId = 0;
  private stemWaiters = new Map<string, (ok: boolean) => void>();
  private rec: { sink: RecordingSink; bits: BitDepth } | null = null;
  private recStopped: ((frames: number) => void) | null = null;
  private recordTaps = new Set<(interleaved: Float32Array) => void>();

  // ------------------------------------------------------------------ mix recorder

  /** Raw access to the recorded master stream (tests, meters). Returns an unsubscribe function. */
  onRecordChunk(tap: (interleaved: Float32Array) => void): () => void {
    this.recordTaps.add(tap);
    return () => this.recordTaps.delete(tap);
  }

  /**
   * Starts recording the master output (post-limiter, independent of the output routing).
   * `toFile` streams straight into a file the user picks (Chromium) — unlimited length.
   */
  async startRecording(opts: { bits?: BitDepth; toFile?: boolean } = {}): Promise<void> {
    if (!this.ctx || this.rec) return;
    const bits = opts.bits ?? this.store.get().recording.bits;
    const sr = this.ctx.sampleRate;
    let sink: RecordingSink;
    let fileName: string | null = null;
    const picker = (window as unknown as { showSaveFilePicker?: (o: object) => Promise<FileSystemFileHandle> }).showSaveFilePicker;
    if (opts.toFile && picker) {
      const handle = await picker({ suggestedName: `hybrid-dj-mix-${stamp()}.wav`, types: [{ description: 'WAV audio', accept: { 'audio/wav': ['.wav'] } }] });
      sink = await fileSink(sr, bits, handle);
      fileName = handle.name;
    } else sink = memorySink(sr, bits);
    this.rec = { sink, bits };
    this.store.set({ recording: { status: 'recording', startedAt: Date.now(), frames: 0, peak: 0, bits, toFile: !!fileName, fileName } });
    this.send({ type: 'record', on: true });
    this.log('info', `recording the master output (${bits}-bit WAV${fileName ? ` → ${fileName}` : ''})`);
  }

  /** Stops recording; resolves with the WAV (null when it was streamed into a file). */
  async stopRecording(): Promise<{ blob: Blob | null; seconds: number; startedAt: number; fileName: string | null }> {
    const r = this.rec;
    const st = this.store.get().recording;
    if (!r) return { blob: null, seconds: 0, startedAt: 0, fileName: null };
    this.store.set((s) => ({ recording: { ...s.recording, status: 'finishing' } }));
    const frames = await new Promise<number>((resolve) => {
      this.recStopped = resolve;
      this.send({ type: 'record', on: false });
    });
    this.rec = null;
    const blob = await r.sink.finish(frames);
    const seconds = frames / (this.ctx?.sampleRate ?? 48000);
    this.store.set((s) => ({ recording: { ...s.recording, status: 'idle', frames } }));
    this.log('info', `recording finished: ${seconds.toFixed(1)} s`);
    return { blob, seconds, startedAt: st.startedAt, fileName: st.fileName };
  }
  private automationWaiters = new Map<number, (r: { accepted: number; rejected: number; startFrame: number }) => void>();

  // ------------------------------------------------------------------ lifecycle

  async start(sampleRate?: number): Promise<void> {
    if (this.ctx) return;
    this.store.set({ status: 'starting', error: null, requestedSampleRate: sampleRate ?? null });
    try {
      this.wasmBytes ??= await (await fetch(`${import.meta.env.BASE_URL}engine/hdj-engine.wasm`)).arrayBuffer();
      const ctx = new AudioContext({ latencyHint: 'interactive', ...(sampleRate ? { sampleRate } : {}) }) as SinkContext;
      this.ctx = ctx;
      await ctx.audioWorklet.addModule(workletUrl);
      const node = new AudioWorkletNode(ctx, 'hdj-engine', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [4], // 0/1 master, 2/3 headphones (routed per setHeadphoneRouting)
        processorOptions: { wasmBytes: this.wasmBytes.slice(0) },
      });
      this.node = node;
      const ready = new Promise<void>((resolve, reject) => {
        node.port.onmessage = (e: MessageEvent<FromEngine>) => {
          if (e.data.type === 'ready') {
            this.store.set({ memoryBytes: e.data.memoryBytes });
            resolve();
          } else if (e.data.type === 'error') reject(new Error(e.data.message));
          this.onMessage(e.data);
        };
      });
      node.onprocessorerror = () => this.fail('audio processor crashed');
      // Discrete: extra engine channels are dropped (not down-mixed into the master) unless a
      // multichannel device is selected for the headphone bus.
      ctx.destination.channelInterpretation = 'discrete';
      ctx.destination.channelCount = 2;
      node.connect(ctx.destination);
      if (ctx.state !== 'running') await ctx.resume();
      await ready;
      ctx.onstatechange = () => this.updateContextInfo();
      this.store.set({ maxOutputChannels: ctx.destination.maxChannelCount });
      this.applyRouting(this.store.get().headphones);
      if (this.store.get().sinkId && ctx.setSinkId) await ctx.setSinkId(this.store.get().sinkId).catch(() => {});
      this.updateContextInfo();
      this.log('info', `engine running at ${ctx.sampleRate} Hz (base latency ${(ctx.baseLatency * 1000).toFixed(1)} ms)`);
      void this.refreshDevices();
      navigator.mediaDevices?.addEventListener?.('devicechange', () => void this.refreshDevices());
    } catch (err) {
      this.fail(`could not start audio engine: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  }

  private async stop(): Promise<void> {
    this.node?.disconnect();
    this.node = null;
    await this.ctx?.close().catch(() => {});
    this.ctx = null;
  }

  private fail(message: string): void {
    this.log('error', message);
    this.store.set({ status: 'error', error: message });
  }

  private log(level: 'info' | 'warn' | 'error', message: string): void {
    this.store.set((s) => ({ log: [...s.log.slice(-199), { time: Date.now(), level, message }] }));
  }

  private updateContextInfo(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const status: EngineStatus = ctx.state === 'running' ? 'running' : ctx.state === 'suspended' ? 'suspended' : 'off';
    this.store.set({
      status: this.store.get().status === 'error' ? 'error' : status,
      sampleRate: ctx.sampleRate,
      baseLatency: ctx.baseLatency ?? 0,
      outputLatency: ctx.outputLatency ?? 0,
      sinkSupported: typeof ctx.setSinkId === 'function',
      sinkId: ctx.sinkId ?? this.store.get().sinkId,
    });
  }

  async resume(): Promise<void> {
    await this.ctx?.resume();
    this.updateContextInfo();
  }

  /** Switch 44.1 / 48 kHz: restarts the engine and reloads both decks, keeping their state. */
  async setSampleRate(rate: number): Promise<void> {
    if (this.ctx && this.ctx.sampleRate === rate) return;
    const before = this.store.get();
    const snapshot = before.telemetry.decks.map((d, i) => ({ d, file: before.decks[i].file }));
    const mixer = before.telemetry.mixer;
    await this.stop();
    this.store.set({ status: 'off', telemetry: emptyTelemetry() });
    await this.start(rate);
    for (let ch = 0; ch < NUM_DECKS; ch++) {
      this.setChannelFader(ch, mixer.channelFader[ch]);
      this.setChannelMute(ch, mixer.channelMute[ch]);
    }
    for (let ch = 0; ch < NUM_DECKS; ch++) {
      this.setTrim(ch, mixer.trim[ch]);
      mixer.eq[ch].forEach((db, band) => this.setEq(ch, band as 0 | 1 | 2, db));
      this.setFilter(ch, mixer.filter[ch]);
      this.setCue(ch, mixer.cue[ch]);
      this.setAssign(ch, mixer.assign[ch]);
    }
    this.setCrossfader(mixer.crossfader);
    this.setCrossfaderCurve(mixer.crossfaderCurve);
    this.setMasterLevel(mixer.masterLevel);
    this.setHeadphoneLevel(mixer.headphoneLevel);
    this.setCueMix(mixer.cueMix);
    await Promise.all(
      snapshot.map(async ({ d, file }, deck) => {
        if (!file) return;
        await this.loadFile(deck, file);
        this.setTempo(deck, d.tempo);
        this.setKeyShift(deck, d.keyShift);
        this.setKeyLock(deck, d.keyLock);
        this.setStretchQuality(deck, d.stretchQuality);
        this.seek(deck, d.position);
        d.hotCues.forEach((t, i) => t >= 0 && this.send({ type: 'deck', deck, cmd: DeckCommand.SetHotCue, a: i, b: t }));
        if (d.loopStart >= 0 && d.loopEnd > d.loopStart) this.setLoop(deck, d.loopStart, d.loopEnd, d.loopActive);
        const prevGrid = before.decks[deck].grid;
        if (prevGrid) this.setBeatGrid(deck, prevGrid, before.decks[deck].gridSource);
        this.setQuantize(deck, d.quantize);
        if (d.synced) this.setSync(deck, true);
        if (d.playing) this.play(deck);
      }),
    );
    this.log('info', `sample rate changed to ${rate} Hz`);
  }

  async refreshDevices(requestLabels = false): Promise<void> {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      if (requestLabels) {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        s.getTracks().forEach((t) => t.stop());
      }
      const all = await navigator.mediaDevices.enumerateDevices();
      const outs = all.filter((d) => d.kind === 'audiooutput');
      this.store.set({
        devices: outs.map((d, i) => ({ id: d.deviceId, label: d.label || (d.deviceId === 'default' ? 'System default' : `Output ${i + 1}`) })),
      });
    } catch (err) {
      this.log('warn', `could not list audio outputs: ${String(err)}`);
    }
  }

  async setOutputDevice(id: string): Promise<void> {
    const ctx = this.ctx;
    if (!ctx?.setSinkId) {
      this.log('warn', 'this browser cannot route audio to a specific output device');
      return;
    }
    try {
      await ctx.setSinkId(id === 'default' ? '' : id);
      this.store.set({ sinkId: id });
      this.updateContextInfo();
      this.log('info', `output device: ${this.store.get().devices.find((d) => d.id === id)?.label ?? id}`);
    } catch (err) {
      this.log('error', `could not switch output device: ${String(err)}`);
    }
  }

  // ------------------------------------------------------------------ messages

  private send(msg: ToEngine, transfer: Transferable[] = []): void {
    this.node?.port.postMessage(msg, transfer);
  }

  private onMessage(msg: FromEngine): void {
    switch (msg.type) {
      case 'telemetry':
        this.store.set({ telemetry: msg.telemetry, telemetryAt: performance.now() });
        break;
      case 'error':
        this.fail(msg.message);
        break;
      case 'loadProgress':
        this.patchDeck(msg.deck, (d) =>
          d.loadId === msg.loadId && d.loading ? { loading: { ...d.loading, stage: 'uploading', progress: msg.progress } } : {},
        );
        break;
      case 'automated':
        this.automationWaiters.get(msg.requestId)?.(msg);
        this.automationWaiters.delete(msg.requestId);
        break;
      case 'recordChunk': {
        const r = this.rec;
        if (!r) break;
        let pk = 0;
        for (let i = 0; i < msg.data.length; i++) pk = Math.max(pk, Math.abs(msg.data[i]));
        void r.sink.write(toPcm(msg.data, r.bits));
        this.recordTaps.forEach((tap) => tap(msg.data));
        this.store.set((s) => ({ recording: { ...s.recording, frames: s.recording.frames + msg.data.length / 2, peak: Math.max(pk, s.recording.peak * 0.9) } }));
        break;
      }
      case 'recordStopped':
        this.recStopped?.(msg.frames);
        this.recStopped = null;
        break;
      case 'stemsLoaded':
        this.stemWaiters.get(`${msg.deck}:${msg.loadId}`)?.(msg.ok);
        this.stemWaiters.delete(`${msg.deck}:${msg.loadId}`);
        break;
      case 'previewReady':
        this.previewReadyResolve?.();
        this.previewReadyResolve = null;
        break;
      case 'loaded':
        this.loadResolvers.get(msg.loadId)?.resolve();
        this.loadResolvers.delete(msg.loadId);
        break;
      case 'loadFailed':
        this.loadResolvers.get(msg.loadId)?.reject(new Error(msg.reason));
        this.loadResolvers.delete(msg.loadId);
        break;
    }
  }

  private patchDeck(deck: number, fn: (d: DeckInfo) => Partial<DeckInfo>): void {
    this.store.set((s) => {
      const decks = s.decks.slice();
      decks[deck] = { ...decks[deck], ...fn(decks[deck]) };
      return { decks };
    });
  }

  // ------------------------------------------------------------------ loading

  private analyze(left: Float32Array, right: Float32Array, sampleRate: number) {
    if (!this.analysis) {
      this.analysis = new AnalysisWorker();
      this.analysis.onmessage = (
        e: MessageEvent<{ id: number; kind: string; waveform?: WaveformData; grid?: BeatGrid | null; key?: KeyResult | null; structure?: StructureResult | null; message?: string }>,
      ) => {
        const w = this.analysisWaiters.get(e.data.id);
        if (!w) return;
        if (e.data.kind === 'waveform') w.waveform(e.data.waveform!);
        else if (e.data.kind === 'beats') w.beats(e.data.grid ?? null);
        else if (e.data.kind === 'tonal') {
          w.tonal({ key: e.data.key ?? null, structure: e.data.structure ?? null });
          this.analysisWaiters.delete(e.data.id);
        } else if (e.data.kind === 'error') this.log('warn', `analysis: ${e.data.message}`);
      };
    }
    const id = ++this.analysisId;
    let resolveW!: (w: WaveformData) => void, resolveB!: (g: BeatGrid | null) => void;
    let resolveT!: (t: { key: KeyResult | null; structure: StructureResult | null }) => void;
    const waveform = new Promise<WaveformData>((r) => (resolveW = r));
    const beats = new Promise<BeatGrid | null>((r) => (resolveB = r));
    const tonal = new Promise<{ key: KeyResult | null; structure: StructureResult | null }>((r) => (resolveT = r));
    this.analysisWaiters.set(id, { waveform: resolveW, beats: resolveB, tonal: resolveT });
    const l = left.slice(), r = right.slice();
    this.analysis.postMessage({ id, left: l, right: r, sampleRate }, [l.buffer, r.buffer]);
    return { waveform, beats, tonal };
  }

  /** Decodes a file and loads it into a deck. Resolves when the deck can play it. */
  async loadFile(deck: number, file: File): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || !this.node) throw new Error('engine not running');
    const loadId = this.nextLoadId++;
    this.patchDeck(deck, () => ({ loadId, error: null, loading: { stage: 'reading', progress: 0, name: file.name } }));
    const current = () => this.store.get().decks[deck].loadId === loadId;
    try {
      const data = await file.arrayBuffer();
      if (!current()) return;
      const meta = readMetadata(file.name, data);
      this.patchDeck(deck, (d) => (d.loading ? { loading: { ...d.loading, stage: 'decoding' } } : {}));
      const audio = await decodeAudioFile(ctx, data);
      if (!current()) return;
      const key = fileKey(file);
      const recalled = await this.recall(key);
      // a complete analysis (incl. key/structure) is reused; a partial one is redone
      const cached = recalled && recalled.key !== undefined && recalled.waveform ? recalled : undefined;
      const job = cached ? null : this.analyze(audio.left, audio.right, audio.sampleRate);
      this.patchDeck(deck, (d) => (d.loading ? { loading: { ...d.loading, stage: 'uploading', progress: 0 } } : {}));
      const loaded = new Promise<void>((resolve, reject) => this.loadResolvers.set(loadId, { resolve, reject }));
      this.send(
        { type: 'load', deck, loadId, sampleRate: audio.sampleRate, left: audio.left, right: audio.right },
        [audio.left.buffer, audio.right.buffer],
      );
      await loaded;
      if (!current()) return;
      this.patchDeck(deck, () => ({ meta, file, loading: null, waveform: null, grid: null, gridSource: null, analyzing: true }));
      this.log(
        'info',
        `deck ${'AB'[deck]}: ${meta.artist ? meta.artist + ' – ' : ''}${meta.title} ` +
          `(${audio.duration.toFixed(1)} s, ${audio.sourceSampleRate} Hz ${audio.sourceChannels}ch)`,
      );
      if (cached) {
        this.log('info', `deck ${'AB'[deck]}: analysis from the library cache (no re-analysis)`);
        this.patchDeck(deck, () => ({ waveform: cached.waveform, analyzing: false, key: cached.key ?? null, structure: cached.structure ?? null }));
        if (cached.grid) this.setBeatGrid(deck, cached.grid, cached.gridSource ?? 'auto');
        return;
      }
      const waveform = await job!.waveform;
      if (current()) this.patchDeck(deck, () => ({ waveform }));
      const t0 = performance.now();
      const grid = await job!.beats;
      this.remember(key, { waveform, grid, gridSource: grid ? 'auto' : null, duration: audio.duration });
      if (!current()) return;
      this.patchDeck(deck, () => ({ analyzing: false }));
      if (grid && grid.confidence >= 0.2) {
        this.setBeatGrid(deck, grid, 'auto');
        this.log('info', `deck ${'AB'[deck]}: ${grid.bpm} BPM (confidence ${Math.round(grid.confidence * 100)} %, ${Math.round(performance.now() - t0)} ms)`);
      } else if (meta.tagBpm) {
        this.setBeatGrid(deck, { bpm: meta.tagBpm, firstBeat: 0, beatsPerBar: 4, confidence: 0 }, 'tag');
        this.log('warn', `deck ${'AB'[deck]}: no reliable beat found, using tag BPM ${meta.tagBpm}`);
      } else {
        this.log('warn', `deck ${'AB'[deck]}: no reliable beat found (tap the tempo or edit the grid)`);
      }
      const tonal = await job!.tonal;
      const c = this.cache.get(key);
      if (c) this.remember(key, { ...c, key: tonal.key, structure: tonal.structure });
      if (!current()) return;
      this.patchDeck(deck, () => ({ key: tonal.key, structure: tonal.structure }));
      if (tonal.key)
        this.log('info', `deck ${'AB'[deck]}: key ${tonal.key.key.name} (${tonal.key.key.number}${tonal.key.key.letter}, ${Math.round(tonal.key.confidence * 100)} %)` +
          (tonal.structure ? `, energy ${tonal.structure.energyLevel}/10, ${tonal.structure.sections.map((x) => x.label).join(' → ')}` : ''));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (current()) this.patchDeck(deck, () => ({ loading: null, error: `could not load ${file.name}: ${message}` }));
      this.log('error', `deck ${'AB'[deck]}: could not load ${file.name}: ${message}`);
      throw err;
    }
  }

  // ------------------------------------------------------------------ deck commands

  private deck(deck: number, cmd: number, a = 0, b = 0, c = 0): void {
    this.send({ type: 'deck', deck, cmd, a, b, c });
  }
  play(d: number) { this.deck(d, DeckCommand.Play); }
  pause(d: number) { this.deck(d, DeckCommand.Pause); }
  togglePlay(d: number) { this.deck(d, DeckCommand.TogglePlay); }
  cueDown(d: number) { this.deck(d, DeckCommand.CueDown); }
  cueUp(d: number) { this.deck(d, DeckCommand.CueUp); }
  seek(d: number, seconds: number) { this.deck(d, DeckCommand.Seek, seconds); }
  hotCue(d: number, i: number) { this.deck(d, DeckCommand.HotCue, i); }
  clearHotCue(d: number, i: number) { this.deck(d, DeckCommand.ClearHotCue, i); }
  loopIn(d: number) { this.deck(d, DeckCommand.LoopIn); }
  loopOut(d: number) { this.deck(d, DeckCommand.LoopOut); }
  loopExit(d: number) { this.deck(d, DeckCommand.LoopExit); }
  reloop(d: number) { this.deck(d, DeckCommand.Reloop); }
  setLoop(d: number, start: number, end: number, active: boolean) { this.deck(d, DeckCommand.SetLoop, start, end, active ? 1 : 0); }
  scaleLoop(d: number, factor: number) { this.deck(d, DeckCommand.ScaleLoop, factor); }
  setTempo(d: number, ratio: number) { this.deck(d, DeckCommand.SetTempo, ratio); }
  setBend(d: number, amount: number) { this.deck(d, DeckCommand.SetBend, amount); }
  setKeyShift(d: number, semitones: number) { this.deck(d, DeckCommand.SetKeyShift, semitones); }
  setKeyLock(d: number, on: boolean) { this.deck(d, DeckCommand.SetKeyLock, on ? 1 : 0); }
  scratchBegin(d: number) { this.deck(d, DeckCommand.ScratchBegin); }
  scratchRate(d: number, rate: number) { this.deck(d, DeckCommand.ScratchRate, rate); }
  scratchEnd(d: number) { this.deck(d, DeckCommand.ScratchEnd); }
  setStretchQuality(d: number, q: 0 | 1) { this.deck(d, DeckCommand.SetStretchQuality, q); }
  setQuantize(d: number, on: boolean) { this.deck(d, DeckCommand.SetQuantize, on ? 1 : 0); }
  setSync(d: number, on: boolean) { this.deck(d, DeckCommand.SetSync, on ? 1 : 0); }
  loopBeats(d: number, beats: number) { this.deck(d, DeckCommand.LoopBeats, beats); }
  beatJump(d: number, beats: number) { this.deck(d, DeckCommand.BeatJump, beats); }

  /** Sets (or clears with null) a deck's beat grid; also stored in the session analysis cache. */
  setBeatGrid(d: number, grid: BeatGrid | null, source: DeckInfo['gridSource']) {
    this.deck(d, DeckCommand.SetBeatGrid, grid ? grid.bpm : 0, grid ? grid.firstBeat : 0);
    this.patchDeck(d, () => ({ grid, gridSource: grid ? source : null }));
    const info = this.store.get().decks[d];
    if (info.file) {
      const key = fileKey(info.file);
      const c = this.cache.get(key);
      this.remember(key, { ...c, waveform: c?.waveform ?? info.waveform, grid, gridSource: grid ? source : null });
    }
  }

  // ---- effects (beat FX unit per channel)
  setFx(ch: number, patch: Partial<{ type: number; on: boolean; wet: number; param: number; beats: number }>) {
    if (patch.type !== undefined) this.mixer(MixerCommand.FxType, ch, patch.type);
    if (patch.wet !== undefined) this.mixer(MixerCommand.FxWet, ch, patch.wet);
    if (patch.param !== undefined) this.mixer(MixerCommand.FxParam, ch, patch.param);
    if (patch.beats !== undefined) this.mixer(MixerCommand.FxBeats, ch, patch.beats);
    if (patch.on !== undefined) this.mixer(MixerCommand.FxOn, ch, patch.on ? 1 : 0);
  }

  // ---- stems
  setStemsEnabled(d: number, on: boolean) { this.deck(d, DeckCommand.SetStemsEnabled, on ? 1 : 0); }
  setStemGain(d: number, stem: number, gain: number) { this.deck(d, DeckCommand.SetStemGain, stem, gain); }

  setStemServiceUrl(url: string) {
    this.store.set((s) => ({ stemService: { ...s.stemService, url: url.replace(/\/$/, ''), status: 'unknown' } }));
    void this.checkStemService();
  }

  async checkStemService(): Promise<boolean> {
    const { url } = this.store.get().stemService;
    try {
      const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(4000) });
      const j = await r.json();
      this.store.set((s) => ({ stemService: { ...s.stemService, status: 'online', model: j.model, sampleRate: j.sampleRate } }));
      return true;
    } catch {
      this.store.set((s) => ({ stemService: { ...s.stemService, status: 'offline' } }));
      return false;
    }
  }

  /**
   * Separates the track on a deck into vocals / drums / bass / other with the local stem
   * service (Demucs) and loads the stems into the deck. Offline preparation: playback goes on.
   */
  async separateStems(deck: number): Promise<void> {
    const ctx = this.ctx;
    const info = this.store.get().decks[deck];
    if (!ctx || !info.file) throw new Error('load a track first');
    const loadId = info.loadId;
    const set = (stems: DeckInfo['stems']) => this.patchDeck(deck, (d) => (d.loadId === loadId ? { stems } : {}));
    try {
      if (!(await this.checkStemService())) throw new Error(`stem service not reachable at ${this.store.get().stemService.url} (start: python stems/server.py)`);
      const { url, sampleRate: modelRate = 44100 } = this.store.get().stemService;
      set({ status: 'separating', progress: 0 });
      // decode again and resample to the model rate (the engine copy lives in the worklet)
      const audio = await decodeAudioFile(ctx, await info.file.arrayBuffer());
      const resample = async (chs: Float32Array[], from: number, to: number) => {
        if (from === to) return chs;
        const frames = Math.round((chs[0].length * to) / from);
        const off = new OfflineAudioContext({ numberOfChannels: chs.length, length: frames, sampleRate: to });
        const buf = new AudioBuffer({ numberOfChannels: chs.length, length: chs[0].length, sampleRate: from });
        chs.forEach((c, i) => buf.copyToChannel(c, i));
        const src = new AudioBufferSourceNode(off, { buffer: buf });
        src.connect(off.destination);
        src.start();
        const out = await off.startRendering();
        return chs.map((_, i) => out.getChannelData(i).slice());
      };
      const [l, r] = await resample([audio.left, audio.right], audio.sampleRate, modelRate);
      const inter = new Float32Array(l.length * 2);
      for (let i = 0; i < l.length; i++) {
        inter[2 * i] = l[i];
        inter[2 * i + 1] = r[i];
      }
      const job = await (await fetch(`${url}/jobs?sampleRate=${modelRate}`, { method: 'POST', body: inter, headers: { 'Content-Type': 'application/octet-stream' } })).json();
      this.log('info', `deck ${'AB'[deck]}: stem separation started (${(l.length / modelRate).toFixed(0)} s of audio)`);
      for (;;) {
        await new Promise((res) => setTimeout(res, 1000));
        const st = await (await fetch(`${url}/jobs/${job.id}`)).json();
        if (st.status === 'error') throw new Error(st.error);
        set({ status: 'separating', progress: st.progress ?? 0 });
        if (st.status === 'done') break;
        if (this.store.get().decks[deck].loadId !== loadId) return; // track changed meanwhile
      }
      const raw = new Int16Array(await (await fetch(`${url}/jobs/${job.id}/stems`)).arrayBuffer());
      const srcFrames = raw.length / 8;
      set({ status: 'uploading', progress: 1 });
      // to the engine rate, back to int16 planar
      const outFrames = Math.round((srcFrames * ctx.sampleRate) / modelRate);
      const data = new Int16Array(outFrames * 8);
      for (let s = 0; s < 4; s++) {
        const chs = [0, 1].map((c) => {
          const f = new Float32Array(srcFrames);
          const seg = raw.subarray((s * 2 + c) * srcFrames, (s * 2 + c + 1) * srcFrames);
          for (let i = 0; i < srcFrames; i++) f[i] = seg[i] / 32768;
          return f;
        });
        const res = await resample(chs, modelRate, ctx.sampleRate);
        res.forEach((ch, c) => {
          const dst = data.subarray((s * 2 + c) * outFrames, (s * 2 + c + 1) * outFrames);
          for (let i = 0; i < outFrames && i < ch.length; i++) dst[i] = Math.max(-32768, Math.min(32767, Math.round(ch[i] * 32768)));
        });
      }
      const done = new Promise<boolean>((res) => this.stemWaiters.set(`${deck}:${loadId}`, res));
      this.send({ type: 'stemsLoad', deck, loadId, data, frames: outFrames }, [data.buffer]);
      if (!(await done)) throw new Error('the deck changed track or the engine is out of memory');
      set({ status: 'ready', progress: 1 });
      this.log('info', `deck ${'AB'[deck]}: stems ready (vocals, drums, bass, other)`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({ status: 'error', progress: 0, error: message });
      this.log('error', `deck ${'AB'[deck]}: stems — ${message}`);
      throw err;
    }
  }

  eject(d: number) {
    this.deck(d, DeckCommand.Unload);
    this.patchDeck(d, () => emptyDeckInfo());
  }

  // ------------------------------------------------------------------ mixer commands

  private mixer(cmd: number, channel = 0, value = 0): void {
    this.send({ type: 'mixer', cmd, channel, value });
  }
  setChannelFader(ch: number, pos: number) { this.mixer(MixerCommand.ChannelFader, ch, pos); }
  setChannelMute(ch: number, muted: boolean) { this.mixer(MixerCommand.ChannelMute, ch, muted ? 1 : 0); }
  setCrossfader(pos: number) { this.mixer(MixerCommand.Crossfader, 0, pos); }
  setMasterLevel(pos: number) { this.mixer(MixerCommand.MasterLevel, 0, pos); }
  setTrim(ch: number, db: number) { this.mixer(MixerCommand.Trim, ch, db); }
  setEq(ch: number, band: 0 | 1 | 2, db: number) {
    this.mixer([MixerCommand.EqLow, MixerCommand.EqMid, MixerCommand.EqHigh][band], ch, db);
  }
  setFilter(ch: number, x: number) { this.mixer(MixerCommand.Filter, ch, x); }
  setCue(ch: number, on: boolean) { this.mixer(MixerCommand.Cue, ch, on ? 1 : 0); }
  setAssign(ch: number, side: number) { this.mixer(MixerCommand.Assign, ch, side); }
  setCrossfaderCurve(curve: number) { this.mixer(MixerCommand.CrossfaderCurve, 0, curve); }
  setHeadphoneLevel(pos: number) { this.mixer(MixerCommand.HeadphoneLevel, 0, pos); }
  setCueMix(x: number) { this.mixer(MixerCommand.CueMix, 0, x); }

  // ------------------------------------------------------------------ headphones

  /**
   * Headphone (cue) output routing:
   *  - 'off'          master on outputs 1/2 only
   *  - 'split'        master (mono) on the left, headphones (mono) on the right
   *  - 'multichannel' master on outputs 1/2, headphones on outputs 3/4 (4+ channel interface)
   */
  setHeadphoneRouting(mode: HeadphoneRouting): void {
    if (mode === 'multichannel' && this.store.get().maxOutputChannels < 4) {
      this.log('warn', 'the selected output has fewer than 4 channels; use split cue or a multichannel interface');
      return;
    }
    this.store.set({ headphones: mode });
    this.applyRouting(mode);
    this.log('info', `headphone routing: ${mode}`);
  }

  private applyRouting(mode: HeadphoneRouting): void {
    const ctx = this.ctx;
    if (!ctx) return;
    ctx.destination.channelCount = mode === 'multichannel' ? Math.min(4, ctx.destination.maxChannelCount) : 2;
    this.send({ type: 'routing', headphones: mode });
  }

  // ------------------------------------------------------------------ automation

  /**
   * Schedules mixer automation inside the audio thread. Lane times are seconds from the moment
   * the engine receives the request. This is the interface the Smart Transition engine uses;
   * touching a control manually cancels its lanes (manual takeover).
   */
  automate(lanes: AutomationLane[]): Promise<{ accepted: number; rejected: number; startFrame: number }> {
    const requestId = this.nextAutomationId++;
    return new Promise((resolve) => {
      this.automationWaiters.set(requestId, resolve);
      this.send({ type: 'automate', lanes, relative: true, requestId });
    });
  }

  /** param < 0 cancels all automation; 0 = all params of a channel. */
  cancelAutomation(param = -1, channel = 0): void {
    this.send({ type: 'cancelAutomation', param, channel });
  }

  // ------------------------------------------------------------------ smart transitions

  /** Deck state for the transition planner (telemetry + analysis). */
  snapshot(deck: number): DeckSnapshot {
    const st = this.store.get();
    const t = st.telemetry.decks[deck];
    const info = st.decks[deck];
    return {
      deck,
      loaded: t.loaded,
      playing: t.playing,
      position: t.position,
      duration: t.duration,
      gridBpm: t.gridBpm,
      firstBeat: t.firstBeat,
      tempo: t.tempo,
      cue: t.cue,
      hotCues: t.hotCues,
      loopActive: t.loopActive,
      confidence: info.grid?.confidence ?? (t.gridBpm > 0 ? 0.6 : 0),
      key: info.key && info.key.confidence >= 0.3 ? info.key.key.name : info.meta?.tagKey ?? null,
      keySource: info.key && info.key.confidence >= 0.3 ? 'detected' : info.meta?.tagKey ? 'tag' : null,
      keyShift: t.keyShift,
      energy: info.structure?.energyLevel,
      sections: info.structure?.sections,
      stemsReady: t.stemsReady,
    };
  }

  /** Engine frame + sample rate of the latest telemetry (plans use absolute engine frames). */
  clock(): { frame: number; sampleRate: number } {
    const st = this.store.get();
    // the snapshot is up to one telemetry period old; positions in it match this frame exactly
    return { frame: st.telemetry.frame, sampleRate: st.telemetry.sampleRate || st.sampleRate };
  }

  private readonly target: PlanTarget = {
    deckCommand: (d, cmd, a, b, c) => this.deck(d, cmd, a, b, c),
    mixerCommand: (cmd, ch, v) => this.mixer(cmd, ch, v),
    automate: (lanes) => {
      if (lanes.length) this.send({ type: 'automate', lanes: lanes.map((l) => ({ ...l })), relative: false });
    },
    schedule: (events) => {
      if (events.length) this.send({ type: 'schedule', events: events.map(({ frame, deck, cmd, a, b, c }) => ({ frame, deck, cmd, a, b, c })) });
    },
  };

  /** Runs a transition plan in the engine (all timing is sample-accurate in the audio thread). */
  executeTransition(plan: TransitionPlan): void {
    executePlan(this.target, plan);
    this.log('info', `smart transition: ${plan.summary[0]}`);
  }

  /** Stops all scheduled transition automation and events; the mix stays where it is. */
  abortTransition(): void {
    this.cancelAutomation(-1, 0);
    this.send({ type: 'cancelEvents' });
  }

  /**
   * Renders the planned transition offline with a second engine instance and plays it in the
   * headphones (or on the master when `toMaster`). Resolves when playback starts.
   */
  async previewTransition(req: Omit<PlanRequest, 'frame' | 'sampleRate' | 'out' | 'in'>, outDeck: number, inDeck: number, toMaster: boolean): Promise<{ seconds: number; summary: string[] }> {
    const st = this.store.get();
    const ctx = this.ctx;
    if (!ctx || !this.wasmBytes) throw new Error('engine not running');
    const fOut = st.decks[outDeck].file, fIn = st.decks[inDeck].file;
    if (!fOut || !fIn) throw new Error('both decks need a track');
    const sr = ctx.sampleRate;
    const outSnap = this.snapshot(outDeck), inSnap = this.snapshot(inDeck);
    const barOut = outSnap.gridBpm > 0 ? (4 * 60) / (outSnap.gridBpm * outSnap.tempo) : 2;
    // Preview the transition as it would happen from the next phrase: start 2 bars before it.
    const live = planTransition({ ...req, frame: 0, sampleRate: sr, out: outSnap, in: inSnap });
    const preRoll = 2 * barOut;
    const outStart = outSnap.position + (live.startIn - preRoll) * outSnap.tempo;
    const maxSeconds = 75;
    const decode = async (file: File) => decodeAudioFile(ctx, await file.arrayBuffer());
    const [aOut, aIn] = await Promise.all([decode(fOut), decode(fIn)]);
    const slice = (a: { left: Float32Array; right: Float32Array }, from: number, seconds: number) => {
      const s0 = Math.max(0, Math.floor(from * sr));
      const s1 = Math.min(a.left.length, Math.ceil((from + seconds) * sr));
      return { left: a.left.slice(s0, s1), right: a.right.slice(s0, s1), offset: s0 / sr };
    };
    const span = maxSeconds * 2.1 + 2;
    const so = slice(aOut, outStart - 1, span);
    const si = slice(aIn, Math.max(0, live.inEntry - 1), span);
    const t = st.telemetry.decks;
    const mk = (deck: number, s: ReturnType<typeof slice>, snap: DeckSnapshot): PreviewDeck => ({
      deck,
      left: s.left,
      right: s.right,
      offset: s.offset,
      snapshot: { ...snap, position: deck === outDeck ? outStart : snap.position, playing: deck === outDeck },
      stretchQuality: t[deck].stretchQuality,
      keyLock: t[deck].keyLock,
    });
    const request: PreviewRequest = {
      id: ++this.previewId,
      wasmBytes: this.wasmBytes.slice(0),
      sampleRate: sr,
      out: mk(outDeck, so, outSnap),
      in: mk(inDeck, si, inSnap),
      mixer: { trim: st.telemetry.mixer.trim, masterLevel: 0.8 },
      request: { ...req, crossfader: outDeck === 0 ? -1 : 1 },
      preRoll,
      postRoll: 2 * barOut,
      maxSeconds,
    };
    const worker = new PreviewWorker();
    const result = await new Promise<{ left: Float32Array; right: Float32Array; summary: string[]; error?: string }>((resolve) => {
      worker.onmessage = (e) => resolve(e.data);
      worker.postMessage(request, [request.wasmBytes, so.left.buffer, so.right.buffer, si.left.buffer, si.right.buffer]);
    });
    worker.terminate();
    if (result.error) throw new Error(result.error);
    const ready = new Promise<void>((resolve) => (this.previewReadyResolve = resolve));
    this.send({ type: 'previewLoad', left: result.left, right: result.right, play: true, toMaster }, [result.left.buffer, result.right.buffer]);
    await ready;
    const seconds = result.left.length / sr;
    this.log('info', `preview ready (${seconds.toFixed(1)} s) → ${toMaster ? 'master' : 'headphones'}`);
    return { seconds, summary: result.summary };
  }

  /** Pre-listen to a file (e.g. from the library) in the headphones without loading it on a deck. */
  async previewFile(file: File, fromSeconds: number | null, seconds = 30, toMaster = false): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) throw new Error('engine not running');
    const audio = await decodeAudioFile(ctx, await file.arrayBuffer());
    const start = Math.max(0, Math.min(audio.duration - 1, fromSeconds ?? audio.duration * 0.3));
    const s0 = Math.floor(start * audio.sampleRate);
    const s1 = Math.min(audio.left.length, s0 + Math.floor(seconds * audio.sampleRate));
    const left = audio.left.slice(s0, s1), right = audio.right.slice(s0, s1);
    // short fades so the excerpt starts and ends cleanly
    const fade = Math.min(2048, left.length >> 2);
    for (let i = 0; i < fade; i++) {
      const g = i / fade;
      left[i] *= g; right[i] *= g;
      left[left.length - 1 - i] *= g; right[right.length - 1 - i] *= g;
    }
    const ready = new Promise<void>((resolve) => (this.previewReadyResolve = resolve));
    this.send({ type: 'previewLoad', left, right, play: true, toMaster }, [left.buffer, right.buffer]);
    await ready;
  }

  stopPreview(): void {
    this.mixer(MixerCommand.PreviewStop, 0, 0);
  }

  /** Position extrapolated to "now" from the last telemetry, for smooth 60 fps visuals. */
  livePosition(deck: number): number {
    const s = this.store.get();
    const d = s.telemetry.decks[deck];
    if (!d.playing) return d.position;
    let pos = d.position + (d.rate * (performance.now() - s.telemetryAt)) / 1000;
    if (d.loopActive && d.loopEnd > d.loopStart && pos >= d.loopEnd) {
      pos = d.loopStart + ((pos - d.loopEnd) % (d.loopEnd - d.loopStart));
    }
    return Math.min(pos, d.duration);
  }
}

const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');

export const engine = new EngineClient();
