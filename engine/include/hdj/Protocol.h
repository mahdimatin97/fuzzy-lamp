// HYBRID DJ PRO engine control protocol — SINGLE SOURCE OF TRUTH.
//
// Every command a host (UI, AI transition engine, MIDI layer) can send to the engine and
// every value it can query is listed here. scripts/gen-protocol.mjs parses these X-macros
// and generates app/src/engine/protocol.generated.ts, so the TypeScript side can never
// drift from the C++ side. Format: X(Name, id) followed by an optional /* args */ comment.
#pragma once

#define HDJ_PROTOCOL_VERSION 1

// hdj_deck_command(engine, deck, cmd, a, b, c)
#define HDJ_DECK_COMMANDS(X)                                                  \
    X(Play, 1)          /* */                                                 \
    X(Pause, 2)         /* */                                                 \
    X(TogglePlay, 3)    /* */                                                 \
    X(CueDown, 4)       /* */                                                 \
    X(CueUp, 5)         /* */                                                 \
    X(Seek, 6)          /* a = seconds */                                     \
    X(HotCue, 7)        /* a = index: set if empty, else jump + play */       \
    X(SetHotCue, 8)     /* a = index, b = seconds */                          \
    X(ClearHotCue, 9)   /* a = index */                                       \
    X(LoopIn, 10)       /* */                                                 \
    X(LoopOut, 11)      /* */                                                 \
    X(LoopExit, 12)     /* */                                                 \
    X(Reloop, 13)       /* */                                                 \
    X(SetLoop, 14)      /* a = start s, b = end s, c = activate (0/1) */      \
    X(ScaleLoop, 15)    /* a = factor (0.5 halve, 2 double) */                \
    X(SetTempo, 16)     /* a = tempo ratio (1 = original) */                  \
    X(SetBend, 17)      /* a = temporary rate offset (-0.5..0.5) */           \
    X(SetKeyShift, 18)  /* a = semitones (-12..12) */                         \
    X(SetKeyLock, 19)   /* a = 0/1 */                                         \
    X(Unload, 20)       /* */

// hdj_mixer_command(engine, cmd, channel, value)
#define HDJ_MIXER_COMMANDS(X)                                                 \
    X(ChannelFader, 1)  /* channel, value 0..1 */                             \
    X(ChannelMute, 2)   /* channel, value 0/1 (emergency cut) */              \
    X(Crossfader, 3)    /* value -1..1 */                                     \
    X(MasterLevel, 4)   /* value 0..1 (0.8 = unity) */                        \
    X(ResetMeters, 5)   /* */

// hdj_deck_query(engine, deck, what, index)
#define HDJ_DECK_QUERIES(X)                                                   \
    X(Loaded, 1)                                                              \
    X(Playing, 2)                                                             \
    X(Position, 3)      /* seconds (sample that is being heard) */            \
    X(Duration, 4)      /* seconds */                                         \
    X(Cue, 5)           /* seconds */                                         \
    X(HotCue, 6)        /* index -> seconds or -1 */                          \
    X(LoopActive, 7)                                                          \
    X(LoopStart, 8)     /* seconds or -1 */                                   \
    X(LoopEnd, 9)       /* seconds or -1 */                                   \
    X(Tempo, 10)        /* target tempo ratio */                              \
    X(EffectiveRate, 11) /* smoothed rate incl. bend */                       \
    X(KeyShift, 12)     /* semitones */                                       \
    X(KeyLock, 13)                                                            \
    X(Voice, 14)        /* 0 = direct (bit-exact / vinyl), 1 = stretch */     \
    X(CuePreviewing, 15)

// hdj_mixer_query(engine, what, channel)
#define HDJ_MIXER_QUERIES(X)                                                  \
    X(ChannelPeakL, 1)  /* channel; pre-fader peak since ResetMeters */       \
    X(ChannelPeakR, 2)                                                        \
    X(MasterPeakL, 3)   /* post-limiter */                                    \
    X(MasterPeakR, 4)                                                         \
    X(LimiterGain, 5)   /* lowest limiter gain since ResetMeters */           \
    X(Clipped, 6)       /* 1 if the pre-limiter bus exceeded 0 dBFS */        \
    X(ChannelFader, 7)                                                        \
    X(ChannelMute, 8)                                                         \
    X(Crossfader, 9)                                                          \
    X(MasterLevel, 10)

namespace hdj::protocol {
#define HDJ_ENUM_ENTRY(name, id) name = id,
enum class DeckCommand : int { HDJ_DECK_COMMANDS(HDJ_ENUM_ENTRY) };
enum class MixerCommand : int { HDJ_MIXER_COMMANDS(HDJ_ENUM_ENTRY) };
enum class DeckQuery : int { HDJ_DECK_QUERIES(HDJ_ENUM_ENTRY) };
enum class MixerQuery : int { HDJ_MIXER_QUERIES(HDJ_ENUM_ENTRY) };
#undef HDJ_ENUM_ENTRY
}  // namespace hdj::protocol
