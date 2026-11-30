// Central mixer: every deck feeds a channel strip; strips are summed through the
// crossfader into the master bus (ending in a look-ahead safety limiter), and pre-fader
// "cue" signals feed a separate headphone bus.
//
//   deck ─► TRIM ─► 3-band isolator EQ ─► FILTER ─► meter ─┬─► fader ─► CUT ─► crossfader ─► master
//                                                          └─► (CUE on) ─► headphone bus
//
// Manual control and the AI automation scheduler write the SAME parameters here (through
// Engine::setMixerParam), so a transition performed by hand and one performed by the Smart
// Transition engine travel through an identical signal path.
#pragma once

#include "Config.h"
#include "Echo.h"
#include "Fx.h"
#include "Filters.h"
#include "Smoothing.h"

#include <vector>

namespace hdj {

// Peak meter: holds the maximum absolute sample since the last read.
class PeakMeter {
public:
    inline void push(float l, float r) {
        const float a = l < 0 ? -l : l, b = r < 0 ? -r : r;
        if (a > peakL_) peakL_ = a;
        if (b > peakR_) peakR_ = b;
    }
    float readLeft() const { return peakL_; }
    float readRight() const { return peakR_; }
    void reset() { peakL_ = peakR_ = 0.0f; }

private:
    float peakL_ = 0.0f, peakR_ = 0.0f;
};

// Brick-wall look-ahead limiter (hold + release + box smoothing). Guarantees the output
// never exceeds the ceiling without hard clipping.
class LookaheadLimiter {
public:
    void prepare(double sampleRate, float ceilingDb = -0.3f, float releaseMs = 80.0f);
    void process(float *l, float *r, int n);
    int latencyFrames() const { return lookahead_; }
    float minGain() const { return minGain_; }  // lowest gain since reset (1 = no limiting)
    void resetStats() { minGain_ = 1.0f; }

private:
    int lookahead_ = 64, window_ = 65;
    float ceiling_ = 0.966f;
    float releaseCoef_ = 0.0f;
    std::vector<float> delayL_, delayR_, holdBuf_, boxBuf_;
    int delayPos_ = 0, winPos_ = 0;
    float released_ = 1.0f;
    double boxSum_ = 0.0;
    float minGain_ = 1.0f;
};

enum class CrossfaderCurve : int { Smooth = 0, Linear = 1, Sharp = 2 };
enum class Assign : int { A = 0, Thru = 1, B = 2 };

class ChannelStrip {
public:
    void prepare(double sampleRate);
    void setFader(float position);  // 0..1 (audio taper)
    void setMute(bool muted);       // emergency cut: 3 ms fade, never a hard step
    void setTrim(float db);         // -24..+12 dB
    void setEq(int band, float db) { eq_.setBand(band, db); }
    void setFilter(float x) { filter_.setPosition(x); }
    void setCue(bool on) { cue_ = on; }
    void setAssign(Assign a) { assign_ = a; }
    TempoEcho &echo() { return echo_; }
    FxUnit &fx() { return fx_; }
    void setEchoBeats(float beats) { echoBeats_ = beats; }
    float echoBeats() const { return echoBeats_; }
    float fader() const { return faderPos_; }
    bool muted() const { return muted_; }
    float trim() const { return trimDb_; }
    float eq(int band) const { return eq_.band(band); }
    float filter() const { return filter_.position(); }
    bool cue() const { return cue_; }
    Assign assign() const { return assign_; }

    // Pre-fader stage in place (trim, EQ, filter, meter). Afterwards the block is what
    // the headphone cue bus hears.
    void processPreFader(float *l, float *r, int n);
    // Post-fader stage in place: fader, cut and this channel's crossfader gain.
    void processPostFader(float *l, float *r, int n, float xfGain);
    PeakMeter &meter() { return meter_; }

private:
    float faderPos_ = 1.0f, trimDb_ = 0.0f;
    bool muted_ = false, cue_ = false;
    Assign assign_ = Assign::Thru;
    SmoothedValue gain_, trim_, xf_;
    LinearRamp mute_;
    IsolatorEq eq_;
    DjFilter filter_;
    PeakMeter meter_;
    TempoEcho echo_;
    FxUnit fx_;
    float echoBeats_ = 0.75f;
};

class Mixer {
public:
    void prepare(double sampleRate);
    ChannelStrip &channel(int i) { return channels_[i]; }
    void setCrossfader(float position);  // -1 = full A, 0 = centre, +1 = full B
    void setCrossfaderCurve(CrossfaderCurve c) { curve_ = c; }
    void setMasterLevel(float position);  // 0..1, 0.8 = unity
    void setHeadphoneLevel(float position);  // 0..1, 0.8 = unity
    void setCueMix(float x);              // 0 = cue only .. 1 = master only
    float crossfader() const { return xfPos_; }
    CrossfaderCurve crossfaderCurve() const { return curve_; }
    float masterLevel() const { return masterPos_; }
    float headphoneLevel() const { return phonesPos_; }
    float cueMix() const { return cueMixPos_; }
    // Crossfader gain for a channel assigned to `side` at the current crossfader position.
    float crossfaderGain(Assign side) const;

    // Preview clip for this block (pre-rendered transition preview): added to the headphone
    // bus (toMaster = false) or the master bus. Pointers valid for the next process() only.
    void setPreviewBlock(const float *l, const float *r, bool toMaster) {
        previewL_ = l;
        previewR_ = r;
        previewToMaster_ = toMaster;
    }
    // Mixes the per-deck stereo blocks (modified in place) into master and headphone outputs.
    void process(float *const *deckL, float *const *deckR, float *outL, float *outR, float *phonesL,
                 float *phonesR, int n);

    PeakMeter &masterMeter() { return masterMeter_; }
    PeakMeter &phonesMeter() { return phonesMeter_; }
    LookaheadLimiter &limiter() { return limiter_; }
    bool clipped() const { return clipped_; }  // pre-limiter overs since last reset
    void resetClip() { clipped_ = false; }

private:
    ChannelStrip channels_[kNumDecks];
    float xfPos_ = 0.0f, masterPos_ = 0.8f, phonesPos_ = 0.8f, cueMixPos_ = 0.0f;
    CrossfaderCurve curve_ = CrossfaderCurve::Smooth;
    SmoothedValue master_, phones_, cueMix_;
    LookaheadLimiter limiter_, phonesLimiter_;
    PeakMeter masterMeter_, phonesMeter_;
    bool clipped_ = false;
    float cueL_[kMaxBlock], cueR_[kMaxBlock];
    const float *previewL_ = nullptr, *previewR_ = nullptr;
    bool previewToMaster_ = false;
};

}  // namespace hdj
