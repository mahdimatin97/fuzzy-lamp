#include "hdj/Engine.h"
#include "hdj/Protocol.h"


#include <algorithm>
#include <cmath>
#include <cstring>

namespace hdj {

using protocol::DeckCommand;
using protocol::MixerCommand;

namespace {
constexpr int kAutomationResolution = 32;  // frames between automation evaluations (0.67 ms)
}

Engine::Engine(double sampleRate) : sampleRate_(sampleRate) {
    for (auto &d : decks_) d.prepare(sampleRate);
    mixer_.prepare(sampleRate);
}

bool Engine::isAutomatable(int id) {
    switch (MixerCommand(id)) {
        case MixerCommand::ChannelFader:
        case MixerCommand::Crossfader:
        case MixerCommand::MasterLevel:
        case MixerCommand::Trim:
        case MixerCommand::EqLow:
        case MixerCommand::EqMid:
        case MixerCommand::EqHigh:
        case MixerCommand::Filter:
        case MixerCommand::HeadphoneLevel:
        case MixerCommand::CueMix:
        case MixerCommand::DeckTempo:
        case MixerCommand::EchoSend:
        case MixerCommand::EchoFeedback:
        case MixerCommand::EchoBeats:
        case MixerCommand::FxWet:
        case MixerCommand::FxParam: return true;
        default: return false;
    }
}

bool Engine::isGlobal(int id) {
    switch (MixerCommand(id)) {
        case MixerCommand::Crossfader:
        case MixerCommand::MasterLevel:
        case MixerCommand::CrossfaderCurve:
        case MixerCommand::HeadphoneLevel:
        case MixerCommand::CueMix:
        case MixerCommand::ResetMeters:
        case MixerCommand::PreviewStop:
        case MixerCommand::PreviewPlay: return true;
        default: return false;
    }
}

void Engine::setMixerParam(int id, int channel, float value, bool manual) {
    if (manual && isAutomatable(id)) automation_.cancel(id, isGlobal(id) ? Automation::kGlobal : channel);
    const bool ch = channel >= 0 && channel < kNumDecks;
    Mixer &m = mixer_;
    switch (MixerCommand(id)) {
        case MixerCommand::ChannelFader: if (ch) m.channel(channel).setFader(value); break;
        case MixerCommand::ChannelMute: if (ch) m.channel(channel).setMute(value != 0.0f); break;
        case MixerCommand::Crossfader: m.setCrossfader(value); break;
        case MixerCommand::MasterLevel: m.setMasterLevel(value); break;
        case MixerCommand::Trim: if (ch) m.channel(channel).setTrim(value); break;
        case MixerCommand::EqLow: if (ch) m.channel(channel).setEq(0, value); break;
        case MixerCommand::EqMid: if (ch) m.channel(channel).setEq(1, value); break;
        case MixerCommand::EqHigh: if (ch) m.channel(channel).setEq(2, value); break;
        case MixerCommand::Filter: if (ch) m.channel(channel).setFilter(value); break;
        case MixerCommand::Cue: if (ch) m.channel(channel).setCue(value != 0.0f); break;
        case MixerCommand::CrossfaderCurve:
            m.setCrossfaderCurve(CrossfaderCurve(std::clamp(int(value), 0, 2)));
            break;
        case MixerCommand::Assign: if (ch) m.channel(channel).setAssign(Assign(std::clamp(int(value), 0, 2))); break;
        case MixerCommand::HeadphoneLevel: m.setHeadphoneLevel(value); break;
        case MixerCommand::CueMix: m.setCueMix(value); break;
        case MixerCommand::DeckTempo: if (ch) decks_[channel].setTempoRatio(value); break;
        case MixerCommand::EchoSend: if (ch) m.channel(channel).echo().setSend(value); break;
        case MixerCommand::EchoFeedback: if (ch) m.channel(channel).echo().setFeedback(value); break;
        case MixerCommand::EchoBeats: if (ch) m.channel(channel).setEchoBeats(std::clamp(value, 0.0625f, 8.0f)); break;
        case MixerCommand::FxType: if (ch) m.channel(channel).fx().setType(FxType(std::clamp(int(value), 0, kFxTypes - 1))); break;
        case MixerCommand::FxOn: if (ch) m.channel(channel).fx().setOn(value != 0.0f); break;
        case MixerCommand::FxWet: if (ch) m.channel(channel).fx().setWet(value); break;
        case MixerCommand::FxParam: if (ch) m.channel(channel).fx().setParam(value); break;
        case MixerCommand::FxBeats: if (ch) m.channel(channel).fx().setBeats(value); break;
        case MixerCommand::PreviewStop: stopPreview(); break;
        case MixerCommand::PreviewPlay: playPreview(value != 0.0f); break;
        case MixerCommand::ResetMeters:
            for (int i = 0; i < kNumDecks; ++i) m.channel(i).meter().reset();
            m.masterMeter().reset();
            m.phonesMeter().reset();
            m.limiter().resetStats();
            m.resetClip();
            break;
    }
}

// ------------------------------------------------------------------ deck commands & events

void Engine::deckCommand(int deck, int cmd, double a, double b, double c) {
    if (deck < 0 || deck >= kNumDecks) return;
    Engine &e = *this;
    Deck &d = decks_[deck];
    switch (DeckCommand(cmd)) {
        case DeckCommand::Play: d.play(); break;
        case DeckCommand::Pause: d.pause(); break;
        case DeckCommand::TogglePlay: d.togglePlay(); break;
        case DeckCommand::CueDown: d.cueDown(); break;
        case DeckCommand::CueUp: d.cueUp(); break;
        case DeckCommand::Seek: d.seekSeconds(a); break;
        case DeckCommand::HotCue: d.hotCue(int(a)); break;
        case DeckCommand::SetHotCue: d.setHotCue(int(a), b); break;
        case DeckCommand::ClearHotCue: d.clearHotCue(int(a)); break;
        case DeckCommand::LoopIn: d.loopIn(); break;
        case DeckCommand::LoopOut: d.loopOut(); break;
        case DeckCommand::LoopExit: d.loopExit(); break;
        case DeckCommand::Reloop: d.reloop(); break;
        case DeckCommand::SetLoop: d.setLoop(a, b, c != 0.0); break;
        case DeckCommand::ScaleLoop: d.scaleLoop(a); break;
        case DeckCommand::SetTempo: d.setTempoRatio(a); break;
        case DeckCommand::SetBend: d.setPitchBend(a); break;
        case DeckCommand::SetKeyShift: d.setKeyShift(a); break;
        case DeckCommand::SetKeyLock: d.setKeyLock(a != 0.0); break;
        case DeckCommand::Unload: d.unload(); break;
        case DeckCommand::ScratchBegin: d.scratchBegin(); break;
        case DeckCommand::ScratchRate: d.scratchRate(a); break;
        case DeckCommand::ScratchEnd: d.scratchEnd(); break;
        case DeckCommand::SetStretchQuality: d.setStretchQuality(int(a)); break;
        case DeckCommand::SetBeatGrid: d.setBeatGrid(a, b); break;
        case DeckCommand::SetQuantize: d.setQuantize(a != 0.0); break;
        case DeckCommand::SetSync: e.setSync(deck, a != 0.0); break;
        case DeckCommand::LoopBeats: d.loopBeats(a); break;
        case DeckCommand::BeatJump: d.beatJump(a); break;
        case DeckCommand::SetStemsEnabled: d.setStemsEnabled(a != 0.0); break;
        case DeckCommand::SetStemGain: d.setStemGain(int(a), float(b)); break;
        case DeckCommand::StemsAttached: d.stemsAttached(); break;
    }
}

bool Engine::scheduleDeckCommand(double frame, int deck, int cmd, double a, double b, double c) {
    if (deck < 0 || deck >= kNumDecks) return false;
    for (auto &ev : events_) {
        if (ev.used) continue;
        ev = Event{true, frame, deck, cmd, a, b, c, ++eventSeq_};
        return true;
    }
    return false;
}

void Engine::cancelEvents() {
    for (auto &ev : events_) ev.used = false;
}

int Engine::eventsPending() const {
    int n = 0;
    for (const auto &ev : events_) n += ev.used ? 1 : 0;
    return n;
}

double Engine::nextEventFrame() const {
    double f = 1.0e300;  // "no event" (no infinity: the WASM build uses -ffast-math)
    for (const auto &ev : events_)
        if (ev.used) f = std::min(f, ev.frame);
    return f;
}

void Engine::runDueEvents() {
    const double now = double(framesProcessed_);
    // execute due events in scheduling order (stable for events on the same frame)
    for (;;) {
        Event *next = nullptr;
        for (auto &ev : events_)
            if (ev.used && ev.frame <= now && (!next || ev.seq < next->seq)) next = &ev;
        if (!next) break;
        next->used = false;
        deckCommand(next->deck, next->cmd, next->a, next->b, next->c);
    }
}

// ------------------------------------------------------------------ preview clip

float *Engine::allocatePreview(int frames) {
    previewPlaying_ = false;
    previewFrames_ = std::max(0, frames);
    preview_.assign(size_t(previewFrames_) * 2, 0.0f);  // one-off allocation
    previewPos_ = 0;
    return preview_.data();
}

void Engine::playPreview(bool toMaster) {
    if (previewFrames_ <= 0) return;
    previewPos_ = 0;
    previewToMaster_ = toMaster;
    previewPlaying_ = true;
}

// ------------------------------------------------------------------ echo timing

void Engine::updateEchoTimes() {
    for (int d = 0; d < kNumDecks; ++d) {
        auto &strip = mixer_.channel(d);
        const Deck &dk = decks_[d];
        const double bpm = dk.hasBeatGrid() ? dk.gridBpm() * std::max(dk.effectiveRate(), 0.25) : 120.0;
        strip.echo().setDelaySeconds(strip.echoBeats() * 60.0 / bpm);
        strip.fx().setBeatSeconds(60.0 / bpm);
    }
}

// ------------------------------------------------------------------ sync

void Engine::setSync(int deck, bool on) {
    if (deck < 0 || deck >= kNumDecks) return;
    if (on && !sync_[deck]) {
        syncOrder_[deck] = ++syncCounter_;
        needsSnap_[deck] = true;
    }
    sync_[deck] = on;
    if (!on) {
        decks_[deck].setSyncBend(0.0);
        phaseError_[deck] = 0.0;
    }
}

int Engine::leaderOf(int deck) const {
    if (!sync_[deck]) return -1;
    for (int o = 0; o < kNumDecks; ++o) {
        if (o == deck) continue;
        // a synced deck that engaged later follows us, not the other way round
        if (sync_[o] && syncOrder_[o] > syncOrder_[deck]) continue;
        if (decks_[o].hasBeatGrid()) return o;
    }
    return -1;
}

bool Engine::isLeader(int deck) const {
    for (int o = 0; o < kNumDecks; ++o)
        if (o != deck && leaderOf(o) == deck) return true;
    return false;
}

void Engine::updateSync(int frames) {
    constexpr double kTau = 0.75;       // seconds to pull a phase error in
    constexpr double kMaxCorr = 0.02;   // at most ±2 % rate correction
    for (int d = 0; d < kNumDecks; ++d) {
        Deck &f = decks_[d];
        const bool playingNow = f.playing();
        if (playingNow && !wasPlaying_[d]) needsSnap_[d] = true;  // (re)started: align at once
        wasPlaying_[d] = playingNow;

        const int li = leaderOf(d);
        if (li < 0 || !f.hasBeatGrid()) {
            f.setSyncBend(0.0);
            phaseError_[d] = 0.0;
            continue;
        }
        Deck &l = decks_[li];
        if (l.playing() && !wasPlaying_[li]) needsSnap_[d] = true;

        // Tempo: match the leader's BPM; a factor of 2 is allowed (87 <-> 174).
        const double leaderBpm = l.gridBpm() * l.tempoRatio();
        double m = 1.0;
        for (double cand : {0.5, 2.0})
            if (std::fabs(std::log2(leaderBpm * cand / f.gridBpm())) < std::fabs(std::log2(leaderBpm * m / f.gridBpm()))) m = cand;
        f.setSyncTempo(leaderBpm * m / f.gridBpm());

        // Phase: compare beat fractions (leader beats scaled by m).
        if (!(playingNow && l.playing())) {
            f.setSyncBend(0.0);
            phaseError_[d] = 0.0;
            continue;
        }
        const double lb = l.heardBeats() * m, fb = f.heardBeats();
        double err = (lb - std::floor(lb)) - (fb - std::floor(fb));
        err -= std::round(err);  // -> [-0.5, 0.5]
        phaseError_[d] = err;
        if (needsSnap_[d]) {
            needsSnap_[d] = false;
            if (std::fabs(err) > 0.005) {
                f.phaseJump(err);  // seamless crossfaded jump onto the leader's beat
                f.setSyncBend(0.0);
                continue;
            }
        }
        // Continuous phase lock: proportional rate correction (beat seconds * err / tau).
        const double beatSec = 60.0 / (f.gridBpm() * std::max(f.tempoRatio(), 0.01));
        f.setSyncBend(std::clamp(err * beatSec / kTau, -kMaxCorr, kMaxCorr));
    }
    (void)frames;
}

void Engine::process(float *const *out, int numChannels, int frames) {
    int offset = 0;
    while (offset < frames) {
        int n = std::min(kMaxBlock, frames - offset);
        runDueEvents();
        {
            // split the block so the next scheduled event lands exactly on its frame
            const double next = nextEventFrame();
            if (next < double(framesProcessed_) + n) n = std::max(1, int(next - double(framesProcessed_)));
        }
        updateEchoTimes();
        if (previewPlaying_) {
            const int left = previewFrames_ - previewPos_;
            if (left <= 0) {
                previewPlaying_ = false;
            } else {
                n = std::min(n, left);
                mixer_.setPreviewBlock(preview_.data() + previewPos_, preview_.data() + previewFrames_ + previewPos_, previewToMaster_);
                previewPos_ += n;
            }
        }
        if (sync_[0] || sync_[1]) {
            n = std::min(n, 128);
            updateSync(n);
        } else {
            for (int d = 0; d < kNumDecks; ++d) wasPlaying_[d] = decks_[d].playing();
        }
        if (!automation_.empty()) {
            n = std::min(n, kAutomationResolution);
            automation_.evaluate(double(framesProcessed_), [this](int p, int c, float v) { setMixerParam(p, c, v, false); });
        }
        float *dl[kNumDecks], *dr[kNumDecks];
        for (int d = 0; d < kNumDecks; ++d) {
            dl[d] = deckBuf_[d][0];
            dr[d] = deckBuf_[d][1];
            std::memset(dl[d], 0, sizeof(float) * size_t(n));
            std::memset(dr[d], 0, sizeof(float) * size_t(n));
            decks_[d].process(dl[d], dr[d], n);
        }
        float *o[4];
        for (int c = 0; c < 4; ++c) o[c] = c < numChannels ? out[c] + offset : scratch_[c];
        mixer_.process(dl, dr, o[0], o[1], o[2], o[3], n);
        offset += n;
        framesProcessed_ += uint64_t(n);
    }
}

}  // namespace hdj
