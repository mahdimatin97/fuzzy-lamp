// Messages between the main thread (EngineClient) and the AudioWorklet (engine-processor).
import type { AutomationLane, EngineTelemetry, HeadphoneRouting } from './types.ts';

export type ToEngine =
  | { type: 'deck'; deck: number; cmd: number; a?: number; b?: number; c?: number }
  | { type: 'mixer'; cmd: number; channel?: number; value?: number }
  | { type: 'load'; deck: number; loadId: number; sampleRate: number; left: Float32Array; right: Float32Array }
  | { type: 'telemetryRate'; hz: number }
  | { type: 'routing'; headphones: HeadphoneRouting }
  // lanes with start/end in seconds relative to the moment the worklet receives the message
  // (relative = true) or absolute engine frames (relative = false)
  | { type: 'automate'; lanes: AutomationLane[]; relative: boolean; requestId?: number }
  | { type: 'cancelAutomation'; param: number; channel: number }
  | { type: 'schedule'; events: { frame: number; deck: number; cmd: number; a?: number; b?: number; c?: number }[] }
  | { type: 'cancelEvents' }
  | { type: 'previewLoad'; left: Float32Array; right: Float32Array; play: boolean; toMaster: boolean }
  // int16 planar [stem][channel][frame] for the track currently on `deck` (must match loadId)
  | { type: 'record'; on: boolean }
  | { type: 'stemsLoad'; deck: number; loadId: number; data: Int16Array; frames: number };

export type FromEngine =
  | { type: 'ready'; sampleRate: number; protocolVersion: number; memoryBytes: number }
  | { type: 'error'; message: string }
  | { type: 'loadProgress'; deck: number; loadId: number; progress: number }
  | { type: 'loaded'; deck: number; loadId: number; frames: number }
  | { type: 'loadFailed'; deck: number; loadId: number; reason: string }
  | { type: 'telemetry'; telemetry: EngineTelemetry }
  | { type: 'automated'; requestId: number; accepted: number; rejected: number; startFrame: number }
  | { type: 'previewReady'; seconds: number }
  | { type: 'stemsLoaded'; deck: number; loadId: number; ok: boolean }
  // master output (post-limiter), interleaved stereo float32, in order
  | { type: 'recordChunk'; data: Float32Array; startFrame: number }
  | { type: 'recordStopped'; frames: number };

export interface ProcessorOptions {
  wasmBytes: ArrayBuffer;
}
