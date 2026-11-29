// Top-level engine: decks -> mixer -> outputs. Host-agnostic: the same object runs inside
// the browser AudioWorklet (compiled to WebAssembly), in native offline tests, and can be
// driven by a native JUCE device callback.
#pragma once

#include "Config.h"
#include "Deck.h"
#include "Mixer.h"

namespace hdj {

class Engine {
public:
    explicit Engine(double sampleRate);

    double sampleRate() const { return sampleRate_; }
    Deck &deck(int i) { return decks_[i]; }
    Mixer &mixer() { return mixer_; }

    // Renders `frames` frames into `numChannels` planar output buffers
    // (0/1 master, 2/3 headphone cue when present). Any block size is accepted.
    void process(float *const *out, int numChannels, int frames);

    uint64_t framesProcessed() const { return framesProcessed_; }

private:
    double sampleRate_;
    Deck decks_[kNumDecks];
    Mixer mixer_;
    float deckBuf_[kNumDecks][2][kMaxBlock];
    uint64_t framesProcessed_ = 0;
};

}  // namespace hdj
