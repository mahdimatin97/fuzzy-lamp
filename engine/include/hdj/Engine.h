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

    // --- Sync: a synced deck follows the other deck's tempo and beat phase.
    // When both decks are synced, the one synced first is the leader.
    void setSync(int deck, bool on);
    bool synced(int deck) const { return sync_[deck]; }
    bool isLeader(int deck) const;
    int leaderOf(int deck) const;  // -1 when the deck has no leader to follow
    // Follower beat phase error in beats (-0.5..0.5), or 0 when not measurable.
    double phaseError(int deck) const { return phaseError_[deck]; }

private:
    void updateSync(int frames);

    double sampleRate_;
    bool sync_[kNumDecks] = {};
    uint64_t syncOrder_[kNumDecks] = {};
    uint64_t syncCounter_ = 0;
    bool needsSnap_[kNumDecks] = {};
    bool wasPlaying_[kNumDecks] = {};
    double phaseError_[kNumDecks] = {};
    Deck decks_[kNumDecks];
    Mixer mixer_;
    Automation automation_;
    float deckBuf_[kNumDecks][2][kMaxBlock];
    float scratch_[4][kMaxBlock];
    uint64_t framesProcessed_ = 0;
};

}  // namespace hdj
