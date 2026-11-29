#include "hdj/Engine.h"
#include "hdj/Protocol.h"

#include <algorithm>
#include <cstring>

namespace hdj {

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
        case MixerCommand::CueMix: return true;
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
        case MixerCommand::ResetMeters: return true;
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
        case MixerCommand::ResetMeters:
            for (int i = 0; i < kNumDecks; ++i) m.channel(i).meter().reset();
            m.masterMeter().reset();
            m.phonesMeter().reset();
            m.limiter().resetStats();
            m.resetClip();
            break;
    }
}

void Engine::process(float *const *out, int numChannels, int frames) {
    int offset = 0;
    while (offset < frames) {
        int n = std::min(kMaxBlock, frames - offset);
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
