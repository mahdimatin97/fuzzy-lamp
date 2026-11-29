// Top-level engine: decks -> mixer -> outputs, plus the automation scheduler.
// Host-agnostic: the same object runs inside the browser AudioWorklet (WebAssembly), in
// native offline tests, and can be driven by a native JUCE device callback.
#pragma once

#include "Automation.h"
#include "Config.h"
#include "Deck.h"
#include "Mixer.h"

#include <vector>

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

    // --- Deck commands (protocol DeckCommand), immediately or scheduled on the engine clock.
    void deckCommand(int deck, int cmd, double a, double b, double c);
    bool scheduleDeckCommand(double frame, int deck, int cmd, double a, double b, double c);
    void cancelEvents();
    int eventsPending() const;

    // --- Preview clip (offline-rendered transition preview), played to phones or master.
    float *allocatePreview(int frames);  // returns interleaved-free planar [L..., R...] storage
    void playPreview(bool toMaster);
    void stopPreview() { previewPlaying_ = false; }
    bool previewPlaying() const { return previewPlaying_; }
    double previewPosition() const { return double(previewPos_) / sampleRate_; }
    double previewLength() const { return double(previewFrames_) / sampleRate_; }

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
    void runDueEvents();
    double nextEventFrame() const;
    void updateEchoTimes();

    struct Event {
        bool used = false;
        double frame = 0;
        int deck = 0, cmd = 0;
        double a = 0, b = 0, c = 0;
        uint64_t seq = 0;
    };
    static constexpr int kMaxEvents = 64;
    Event events_[kMaxEvents];
    uint64_t eventSeq_ = 0;
    std::vector<float> preview_;
    int previewFrames_ = 0, previewPos_ = 0;
    bool previewPlaying_ = false, previewToMaster_ = false;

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
