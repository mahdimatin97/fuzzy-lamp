// Shared engine-facing types (main thread, AudioWorklet and tests). No DOM dependencies.

export const NUM_DECKS = 2;
export const NUM_HOT_CUES = 8;

export interface DeckTelemetry {
  loaded: boolean;
  playing: boolean;
  position: number; // seconds being heard (latency-compensated by the engine)
  duration: number;
  cue: number;
  hotCues: number[]; // seconds or -1
  loopActive: boolean;
  loopStart: number; // seconds or -1
  loopEnd: number;
  tempo: number; // target ratio
  rate: number; // effective smoothed rate incl. bend
  keyShift: number; // semitones
  keyLock: boolean;
  voice: 'direct' | 'stretch';
  cuePreviewing: boolean;
  scratching: boolean;
  stretchQuality: 0 | 1; // 0 high, 1 eco
  stretchLatency: number; // seconds (compensated by the engine)
  gridBpm: number; // 0 = no beat grid
  firstBeat: number; // seconds of the first downbeat
  quantize: boolean;
  synced: boolean;
  beats: number; // beats since the first downbeat at the heard position
  syncLeader: boolean;
  phaseError: number; // beats, when synced
  stemsReady: boolean;
  stemsEnabled: boolean;
  stemGains: number[]; // vocals, drums, bass, other
}

export interface MixerTelemetry {
  channelPeak: [number, number][]; // per deck, pre-fader L/R (linear)
  masterPeak: [number, number];
  limiterGain: number; // lowest gain in the window (1 = no limiting)
  clipped: boolean; // bus exceeded 0 dBFS before the limiter
  channelFader: number[];
  channelMute: boolean[];
  crossfader: number;
  masterLevel: number;
  trim: number[]; // dB per channel
  eq: [number, number, number][]; // low/mid/high dB per channel
  filter: number[]; // -1..1 per channel
  cue: boolean[];
  assign: number[]; // 0 A, 1 THRU, 2 B
  crossfaderCurve: number; // 0 smooth, 1 linear, 2 sharp
  headphoneLevel: number;
  cueMix: number;
  phonesPeak: [number, number];
  automated: number[]; // per channel bitmask (1 << MixerCommand id)
  echoSend: number[];
  previewPlaying: boolean;
  previewPosition: number;
  previewLength: number;
  eventsPending: number;
  fx: { type: number; on: boolean; wet: number; param: number; beats: number }[];
}

export type HeadphoneRouting = 'off' | 'split' | 'multichannel';

export interface AutomationLane {
  param: number; // automatable MixerCommand id
  channel: number; // deck index (ignored for global params)
  start: number; // seconds from now (or engine frame when absolute)
  end: number;
  from: number;
  to: number;
  curve?: 0 | 1 | 2; // linear, S-curve, step
}

export interface DspTelemetry {
  load: number; // 0..1 average DSP time / available time
  peakLoad: number; // worst single render quantum in the window
  overloads: number; // render quanta that exceeded their real-time budget (cumulative)
}

export interface EngineTelemetry {
  frame: number; // engine frame counter at snapshot time (automation clock)
  sampleRate: number;
  decks: DeckTelemetry[];
  mixer: MixerTelemetry;
  dsp: DspTelemetry;
}

export const emptyDeck = (): DeckTelemetry => ({
  loaded: false,
  playing: false,
  position: 0,
  duration: 0,
  cue: 0,
  hotCues: new Array(NUM_HOT_CUES).fill(-1),
  loopActive: false,
  loopStart: -1,
  loopEnd: -1,
  tempo: 1,
  rate: 1,
  keyShift: 0,
  keyLock: true,
  voice: 'direct',
  cuePreviewing: false,
  scratching: false,
  stretchQuality: 0,
  stretchLatency: 0,
  gridBpm: 0,
  firstBeat: 0,
  quantize: false,
  synced: false,
  beats: 0,
  syncLeader: false,
  phaseError: 0,
  stemsReady: false,
  stemsEnabled: false,
  stemGains: [1, 1, 1, 1],
});
