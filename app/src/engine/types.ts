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
}

export interface DspTelemetry {
  load: number; // 0..1 average DSP time / available time
  peakLoad: number; // worst single render quantum in the window
  overloads: number; // render quanta that exceeded their real-time budget (cumulative)
}

export interface EngineTelemetry {
  frame: number; // engine frame counter at snapshot time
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
});
