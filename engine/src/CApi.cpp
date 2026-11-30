#include "hdj/Engine.h"
#include "hdj/Protocol.h"
#include "hdj/hdj_api.h"

#include <cstdlib>
#include <memory>
#include <new>

using namespace hdj;
using namespace hdj::protocol;

namespace {
struct Host {
    explicit Host(double sr) : engine(sr) {
        for (int c = 0; c < kOutputChannels; ++c) ptrs[c] = out[c];
    }
    Engine engine;
    float out[kOutputChannels][kMaxBlock] = {};
    float *ptrs[kOutputChannels];
};
Host *host(void *p) { return static_cast<Host *>(p); }
bool validDeck(int d) { return d >= 0 && d < kNumDecks; }
}  // namespace

extern "C" {

int hdj_protocol_version(void) { return HDJ_PROTOCOL_VERSION; }

void *hdj_create(double sampleRate) { return new (std::nothrow) Host(sampleRate); }
void hdj_destroy(void *engine) { delete host(engine); }
double hdj_sample_rate(void *engine) { return host(engine)->engine.sampleRate(); }

int hdj_max_block(void) { return kMaxBlock; }
int hdj_output_channels(void) { return kOutputChannels; }
float *hdj_output(void *engine, int channel) {
    return (channel >= 0 && channel < kOutputChannels) ? host(engine)->out[channel] : nullptr;
}

void hdj_render(void *engine, int frames) {
    Host *h = host(engine);
    if (frames > kMaxBlock) frames = kMaxBlock;
    h->engine.process(h->ptrs, kOutputChannels, frames);
}

void *hdj_track_create(double frames, double sampleRate) {
    if (frames <= 0) return nullptr;
    return Track::create(Frames(frames), sampleRate);
}
float *hdj_track_channel(void *track, int channel) {
    auto *t = static_cast<Track *>(track);
    return channel == 0 ? t->left : t->right;
}
void hdj_track_destroy(void *track) { delete static_cast<Track *>(track); }

void hdj_deck_load(void *engine, int deck, void *track) {
    if (!validDeck(deck)) { delete static_cast<Track *>(track); return; }
    host(engine)->engine.deck(deck).load(std::unique_ptr<Track>(static_cast<Track *>(track)));
}

void hdj_deck_command(void *engine, int deck, int cmd, double a, double b, double c) {
    host(engine)->engine.deckCommand(deck, cmd, a, b, c);
}

double hdj_deck_query(void *engine, int deck, int what, int index) {
    if (!validDeck(deck)) return 0.0;
    Engine &e = host(engine)->engine;
    Deck &d = e.deck(deck);
    switch (DeckQuery(what)) {
        case DeckQuery::Loaded: return d.loaded();
        case DeckQuery::Playing: return d.playing();
        case DeckQuery::Position: return d.positionSeconds();
        case DeckQuery::Duration: return d.durationSeconds();
        case DeckQuery::Cue: return d.cueSeconds();
        case DeckQuery::HotCue: return d.hotCueSeconds(index);
        case DeckQuery::LoopActive: return d.loopActive();
        case DeckQuery::LoopStart: return d.loopStartSeconds();
        case DeckQuery::LoopEnd: return d.loopEndSeconds();
        case DeckQuery::Tempo: return d.tempoRatio();
        case DeckQuery::EffectiveRate: return d.effectiveRate();
        case DeckQuery::KeyShift: return d.keyShift();
        case DeckQuery::KeyLock: return d.keyLock();
        case DeckQuery::Voice: return int(d.activeVoice());
        case DeckQuery::CuePreviewing: return d.cuePreviewing();
        case DeckQuery::Scratching: return d.scratching();
        case DeckQuery::StretchQuality: return d.stretchQuality();
        case DeckQuery::StretchLatency: return d.stretchLatencySeconds();
        case DeckQuery::GridBpm: return d.hasBeatGrid() ? d.gridBpm() : 0.0;
        case DeckQuery::FirstBeat: return d.gridFirstBeatSeconds();
        case DeckQuery::Quantize: return d.quantize();
        case DeckQuery::Synced: return e.synced(deck);
        case DeckQuery::Beats: return d.heardBeats();
        case DeckQuery::SyncLeader: return e.isLeader(deck);
        case DeckQuery::PhaseError: return e.phaseError(deck);
        case DeckQuery::StemsReady: return d.stemsReady();
        case DeckQuery::StemsEnabled: return d.stemsEnabled();
        case DeckQuery::StemGain: return d.stemGain(index);
    }
    return 0.0;
}

void hdj_mixer_command(void *engine, int cmd, int channel, double value) {
    host(engine)->engine.setMixerParam(cmd, channel, float(value), true);
}

double hdj_mixer_query(void *engine, int what, int channel) {
    Engine &e = host(engine)->engine;
    Mixer &m = e.mixer();
    const bool ch = validDeck(channel);
    switch (MixerQuery(what)) {
        case MixerQuery::ChannelPeakL: return ch ? m.channel(channel).meter().readLeft() : 0.0;
        case MixerQuery::ChannelPeakR: return ch ? m.channel(channel).meter().readRight() : 0.0;
        case MixerQuery::MasterPeakL: return m.masterMeter().readLeft();
        case MixerQuery::MasterPeakR: return m.masterMeter().readRight();
        case MixerQuery::LimiterGain: return m.limiter().minGain();
        case MixerQuery::Clipped: return m.clipped();
        case MixerQuery::ChannelFader: return ch ? m.channel(channel).fader() : 0.0;
        case MixerQuery::ChannelMute: return ch ? m.channel(channel).muted() : 0.0;
        case MixerQuery::Crossfader: return m.crossfader();
        case MixerQuery::MasterLevel: return m.masterLevel();
        case MixerQuery::Trim: return ch ? m.channel(channel).trim() : 0.0;
        case MixerQuery::EqLow: return ch ? m.channel(channel).eq(0) : 0.0;
        case MixerQuery::EqMid: return ch ? m.channel(channel).eq(1) : 0.0;
        case MixerQuery::EqHigh: return ch ? m.channel(channel).eq(2) : 0.0;
        case MixerQuery::Filter: return ch ? m.channel(channel).filter() : 0.0;
        case MixerQuery::Cue: return ch ? m.channel(channel).cue() : 0.0;
        case MixerQuery::Assign: return ch ? int(m.channel(channel).assign()) : 0.0;
        case MixerQuery::CrossfaderCurve: return int(m.crossfaderCurve());
        case MixerQuery::HeadphoneLevel: return m.headphoneLevel();
        case MixerQuery::CueMix: return m.cueMix();
        case MixerQuery::EngineFrame: return double(e.framesProcessed());
        case MixerQuery::PhonesPeakL: return m.phonesMeter().readLeft();
        case MixerQuery::PhonesPeakR: return m.phonesMeter().readRight();
        case MixerQuery::Automated: return double(e.automation().automatedMask(channel));
        case MixerQuery::EchoSend: return ch ? m.channel(channel).echo().send() : 0.0;
        case MixerQuery::EchoFeedback: return ch ? m.channel(channel).echo().feedback() : 0.0;
        case MixerQuery::EchoBeats: return ch ? m.channel(channel).echoBeats() : 0.0;
        case MixerQuery::PreviewPlaying: return e.previewPlaying();
        case MixerQuery::PreviewPosition: return e.previewPosition();
        case MixerQuery::PreviewLength: return e.previewLength();
        case MixerQuery::EventsPending: return e.eventsPending();
        case MixerQuery::FxType: return ch ? int(m.channel(channel).fx().type()) : 0.0;
        case MixerQuery::FxOn: return ch ? m.channel(channel).fx().on() : 0.0;
        case MixerQuery::FxWet: return ch ? m.channel(channel).fx().wet() : 0.0;
        case MixerQuery::FxParam: return ch ? m.channel(channel).fx().param() : 0.0;
        case MixerQuery::FxBeats: return ch ? m.channel(channel).fx().beats() : 0.0;
    }
    return 0.0;
}

int hdj_automation_add(void *engine, int param, int channel, double startFrame, double endFrame, double v0,
                       double v1, int curve) {
    if (!Engine::isAutomatable(param)) return 0;
    const int c = Engine::isGlobal(param) ? Automation::kGlobal : channel;
    return host(engine)->engine.automation().add(param, c, startFrame, endFrame, float(v0), float(v1),
                                                AutomationCurve(curve < 0 || curve > 2 ? 0 : curve)) ? 1 : 0;
}

void hdj_automation_cancel(void *engine, int param, int channel) {
    if (param < 0) host(engine)->engine.automation().cancelAll();
    else host(engine)->engine.automation().cancel(param, channel);
}

double hdj_engine_frame(void *engine) { return double(host(engine)->engine.framesProcessed()); }

int hdj_event_add(void *engine, double frame, int deck, int cmd, double a, double b, double c) {
    return host(engine)->engine.scheduleDeckCommand(frame, deck, cmd, a, b, c) ? 1 : 0;
}
void hdj_events_cancel(void *engine) { host(engine)->engine.cancelEvents(); }
float *hdj_preview_alloc(void *engine, int frames) { return host(engine)->engine.allocatePreview(frames); }

int hdj_deck_stems_alloc(void *engine, int deck) {
    if (!validDeck(deck)) return 0;
    Track *t = host(engine)->engine.deck(deck).track();
    return t && t->allocateStems() ? 1 : 0;
}
int16_t *hdj_deck_stem_channel(void *engine, int deck, int stem, int channel) {
    if (!validDeck(deck) || stem < 0 || stem >= Track::kStems || channel < 0 || channel > 1) return nullptr;
    Track *t = host(engine)->engine.deck(deck).track();
    return t ? t->stem[stem][channel] : nullptr;
}
double hdj_deck_frames(void *engine, int deck) {
    if (!validDeck(deck)) return 0;
    Track *t = host(engine)->engine.deck(deck).track();
    return t ? double(t->frames) : 0.0;
}

void *hdj_alloc(int bytes) { return std::malloc(size_t(bytes)); }
void hdj_free(void *p) { std::free(p); }

}  // extern "C"
