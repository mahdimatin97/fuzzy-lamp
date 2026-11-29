// Top-level engine: decks -> mixer -> outputs, plus the automation scheduler.
// Host-agnostic: the same object runs inside the browser AudioWorklet (WebAssembly), in
// native offline tests, and can be driven by a native JUCE device callback.
#pragma once

#include "Automation.h"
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
    Automation &automation() { return automation_; }

    // Mixer parameter by protocol id (MixerCommand). `manual` = from a human/UI control:
    // cancels any automation on that parameter first (manual takeover).
    void setMixerParam(int id, int channel, float value, bool manual);
    static bool isAutomatable(int id);
    static bool isGlobal(int id);

    // Renders `frames` frames into `numChannels` planar output buffers
    // (0/1 master, 2/3 headphones). Any block size is accepted.
    void process(float *const *out, int numChannels, int frames);

    uint64_t framesProcessed() const { return framesProcessed_; }

private:
    double sampleRate_;
    Deck decks_[kNumDecks];
    Mixer mixer_;
    Automation automation_;
    float deckBuf_[kNumDecks][2][kMaxBlock];
    float scratch_[4][kMaxBlock];
    uint64_t framesProcessed_ = 0;
};

}  // namespace hdj
