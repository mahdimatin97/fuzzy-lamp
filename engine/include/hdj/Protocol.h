// HYBRID DJ PRO engine control protocol — SINGLE SOURCE OF TRUTH.
//
// Every command a host (UI, AI transition engine, MIDI layer) can send to the engine and
// every value it can query is listed here. scripts/gen-protocol.mjs parses these X-macros
// and generates app/src/engine/protocol.generated.ts, so the TypeScript side can never
// drift from the C++ side. Format: X(Name, id) followed by an optional /* args */ comment.
#pragma once

#define HDJ_PROTOCOL_VERSION 6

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
    X(Unload, 20)       /* */                                                 \
    X(ScratchBegin, 21) /* jog touched in vinyl mode */                       \
    X(ScratchRate, 22)  /* a = signed platter rate (-4..4, 1 = normal speed) */ \
    X(ScratchEnd, 23)   /* jog released */                                    \
    X(SetStretchQuality, 24) /* a = 0 high, 1 eco (less CPU) */               \
    X(SetBeatGrid, 25)  /* a = bpm (<= 0 clears), b = first downbeat seconds */ \
    X(SetQuantize, 26)  /* a = 0/1 */                                         \
    X(SetSync, 27)      /* a = 0/1: follow the other deck's tempo and phase */ \
    X(LoopBeats, 28)    /* a = beats (1/32 .. 64), auto loop from this beat */ \
    X(BeatJump, 29)     /* a = beats (+/-), keeps the phase */              \
    X(SetStemsEnabled, 30) /* a = 0/1: play from separated stems */           \
    X(SetStemGain, 31)  /* a = stem (0 vocals, 1 drums, 2 bass, 3 other), b = gain 0..1 */ \
    X(StemsAttached, 32) /* stems of the loaded track were uploaded */

// hdj_mixer_command(engine, cmd, channel, value)
// Continuous parameters (marked [auto]) can also be automated with hdj_automation_add using
// the same id and value units; a manual command on a parameter cancels its automation.
#define HDJ_MIXER_COMMANDS(X)                                                 \
    X(ChannelFader, 1)  /* [auto] channel, value 0..1 */                      \
    X(ChannelMute, 2)   /* channel, value 0/1 (emergency cut) */              \
    X(Crossfader, 3)    /* [auto] value -1..1 */                              \
    X(MasterLevel, 4)   /* [auto] value 0..1 (0.8 = unity) */                 \
    X(ResetMeters, 5)   /* */                                                 \
    X(Trim, 6)          /* [auto] channel, dB -24..+12 */                     \
    X(EqLow, 7)         /* [auto] channel, dB (<= -26 = kill) .. +6 */        \
    X(EqMid, 8)         /* [auto] channel, dB (<= -26 = kill) .. +6 */        \
    X(EqHigh, 9)        /* [auto] channel, dB (<= -26 = kill) .. +6 */        \
    X(Filter, 10)       /* [auto] channel, -1 low-pass .. 0 off .. +1 high-pass */ \
    X(Cue, 11)          /* channel, 0/1 headphone pre-fader listen (PFL) */   \
    X(CrossfaderCurve, 12) /* value 0 smooth, 1 linear, 2 sharp (scratch) */  \
    X(Assign, 13)       /* channel, value 0 = side A, 1 = THRU, 2 = side B */ \
    X(HeadphoneLevel, 14) /* [auto] value 0..1 (0.8 = unity) */               \
    X(CueMix, 15)       /* [auto] value 0 = cue only .. 1 = master only */     \
    X(DeckTempo, 16)    /* [auto] channel = deck, tempo ratio (transition tempo ramps) */ \
    X(EchoSend, 17)     /* [auto] channel, 0..1 post-fader tempo echo send */   \
    X(EchoFeedback, 18) /* [auto] channel, 0..0.95 */                         \
    X(EchoBeats, 19)    /* [auto] channel, delay in beats (e.g. 0.75) */       \
    X(PreviewStop, 20)  /* stop the preview clip */                           \
    X(PreviewPlay, 21)  /* value 0 = headphones, 1 = master: play the preview clip from 0 */ \
    X(FxType, 22)       /* channel, 0 echo 1 reverb 2 delay 3 flanger 4 phaser 5 beat repeat 6 roll 7 noise 8 filter 9 distortion 10 transient */ \
    X(FxOn, 23)         /* channel, 0/1 */                                    \
    X(FxWet, 24)        /* [auto] channel, 0..1 */                            \
    X(FxParam, 25)      /* [auto] channel, 0..1 */                            \
    X(FxBeats, 26)      /* channel, beats (1/32 .. 32) */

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
    X(CuePreviewing, 15)                                                      \
    X(Scratching, 16)                                                         \
    X(StretchQuality, 17)                                                     \
    X(StretchLatency, 18) /* seconds of (compensated) stretcher latency */  \
    X(GridBpm, 19)      /* original track BPM of the grid (0 = none) */       \
    X(FirstBeat, 20)    /* seconds of the first downbeat */                   \
    X(Quantize, 21)                                                           \
    X(Synced, 22)                                                             \
    X(Beats, 23)        /* beats since the first downbeat at the heard position */ \
    X(SyncLeader, 24)   /* 1 if another deck follows this one */              \
    X(PhaseError, 25)   /* synced follower phase error in beats */          \
    X(StemsReady, 26)                                                         \
    X(StemsEnabled, 27)                                                       \
    X(StemGain, 28)     /* index = stem */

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
    X(MasterLevel, 10)                                                        \
    X(Trim, 11)                                                               \
    X(EqLow, 12)                                                              \
    X(EqMid, 13)                                                              \
    X(EqHigh, 14)                                                             \
    X(Filter, 15)                                                             \
    X(Cue, 16)                                                                \
    X(Assign, 17)                                                             \
    X(CrossfaderCurve, 18)                                                    \
    X(HeadphoneLevel, 19)                                                     \
    X(CueMix, 20)                                                             \
    X(EngineFrame, 21)  /* frames rendered since start (automation clock) */  \
    X(PhonesPeakL, 22)  /* headphone bus peak since ResetMeters */            \
    X(PhonesPeakR, 23)                                                        \
    X(Automated, 24)    /* channel -> bitmask (1 << command id) of params under automation (global params report on every channel) */ \
    X(EchoSend, 25)                                                           \
    X(EchoFeedback, 26)                                                       \
    X(EchoBeats, 27)                                                          \
    X(PreviewPlaying, 28)                                                     \
    X(PreviewPosition, 29) /* seconds */                                      \
    X(PreviewLength, 30)   /* seconds */                                      \
    X(EventsPending, 31)   /* scheduled deck events not yet executed */      \
    X(FxType, 32)                                                             \
    X(FxOn, 33)                                                               \
    X(FxWet, 34)                                                              \
    X(FxParam, 35)                                                            \
    X(FxBeats, 36)

namespace hdj::protocol {
#define HDJ_ENUM_ENTRY(name, id) name = id,
enum class DeckCommand : int { HDJ_DECK_COMMANDS(HDJ_ENUM_ENTRY) };
enum class MixerCommand : int { HDJ_MIXER_COMMANDS(HDJ_ENUM_ENTRY) };
enum class DeckQuery : int { HDJ_DECK_QUERIES(HDJ_ENUM_ENTRY) };
enum class MixerQuery : int { HDJ_MIXER_QUERIES(HDJ_ENUM_ENTRY) };
#undef HDJ_ENUM_ENTRY
}  // namespace hdj::protocol
