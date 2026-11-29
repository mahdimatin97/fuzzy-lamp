// HYBRID DJ PRO — audio engine core
// Global compile-time configuration shared by every engine module.
#pragma once

#include <cstdint>

namespace hdj {

constexpr int kNumDecks = 2;        // Decks A and B (the engine is written for N decks)
constexpr int kMaxChannels = 2;     // Tracks are stored as planar stereo (mono is duplicated)
constexpr int kMaxBlock = 1024;     // Largest block the engine processes in one go (hosts may pass more; it is chunked)
constexpr int kNumHotCues = 8;
constexpr int kOutputChannels = 4;  // 0/1 = master L/R, 2/3 = headphone cue L/R (cue bus filled from Phase 2)

using Frames = int64_t;

inline float dbToGain(float db) { return db <= -120.0f ? 0.0f : __builtin_powf(10.0f, db * 0.05f); }

}  // namespace hdj
