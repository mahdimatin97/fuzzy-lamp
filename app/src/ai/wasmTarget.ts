// PlanTarget for a WasmEngine instance (offline preview worker and tests).
import type { WasmEngine } from '../engine/WasmEngine.ts';
import type { DeckSnapshot, PlanTarget } from './planner.ts';

export function wasmTarget(e: WasmEngine): PlanTarget {
  return {
    deckCommand: (d, cmd, a, b, c) => e.deckCommand(d, cmd, a, b, c),
    mixerCommand: (cmd, ch, v) => e.mixerCommand(cmd, ch, v),
    automate: (lanes) => lanes.forEach((l) => e.automate(l.param, l.channel, l.start, l.end, l.from, l.to, l.curve)),
    schedule: (events) => events.forEach((ev) => e.scheduleEvent(ev.frame, ev.deck, ev.cmd, ev.a ?? 0, ev.b ?? 0, ev.c ?? 0)),
  };
}

export function wasmSnapshot(e: WasmEngine, deck: number, extra: Partial<DeckSnapshot> = {}): DeckSnapshot {
  const t = e.deckTelemetry(deck);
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
    confidence: 1,
    keyShift: t.keyShift,
    ...extra,
  };
}
