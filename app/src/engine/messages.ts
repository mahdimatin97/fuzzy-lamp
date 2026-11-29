// Messages between the main thread (EngineClient) and the AudioWorklet (engine-processor).
import type { EngineTelemetry } from './types.ts';

export type ToEngine =
  | { type: 'deck'; deck: number; cmd: number; a?: number; b?: number; c?: number }
  | { type: 'mixer'; cmd: number; channel?: number; value?: number }
  | { type: 'load'; deck: number; loadId: number; sampleRate: number; left: Float32Array; right: Float32Array }
  | { type: 'telemetryRate'; hz: number };

export type FromEngine =
  | { type: 'ready'; sampleRate: number; protocolVersion: number; memoryBytes: number }
  | { type: 'error'; message: string }
  | { type: 'loadProgress'; deck: number; loadId: number; progress: number }
  | { type: 'loaded'; deck: number; loadId: number; frames: number }
  | { type: 'loadFailed'; deck: number; loadId: number; reason: string }
  | { type: 'telemetry'; telemetry: EngineTelemetry };

export interface ProcessorOptions {
  wasmBytes: ArrayBuffer;
}
