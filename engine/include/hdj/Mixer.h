// Central mixer: every deck feeds a channel strip; strips are summed through the
// crossfader into the master bus, which ends in a look-ahead safety limiter.
//
// Manual control and (later) AI automation both write the SAME parameters here, so a
// transition performed by hand and one performed by the Smart Transition engine travel
// through an identical signal path.
#pragma once

#include "Config.h"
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

// Brick-wall look-ahead limiter (hold + release + box smoothing). Guarantees the master
// output never exceeds the ceiling without hard clipping (Phase 1 clip protection).
class LookaheadLimiter {
public:
    void prepare(double sampleRate, float ceilingDb = -0.3f, float releaseMs = 80.0f);
    void process(float *l, float *r, int n);
    int latencyFrames() const { return lookahead_; }
    // Lowest gain applied since last reset (1 = no limiting).
    float minGain() const { return minGain_; }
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

class ChannelStrip {
public:
    void prepare(double sampleRate);
    void setFader(float position);  // 0..1 (audio taper)
    void setMute(bool muted);       // emergency cut: 3 ms fade, never a hard step
    float fader() const { return faderPos_; }
    bool muted() const { return muted_; }
    // Applies the strip to a stereo block in place. `xfGain` is this channel's crossfader gain.
    void process(float *l, float *r, int n, float xfGain);
    PeakMeter &meter() { return meter_; }

private:
    float faderPos_ = 1.0f;
    bool muted_ = false;
    SmoothedValue gain_;
    LinearRamp mute_;
    SmoothedValue xf_;
    PeakMeter meter_;  // pre-fader (gain staging), like a hardware channel meter
};

class Mixer {
public:
    void prepare(double sampleRate);
    ChannelStrip &channel(int i) { return channels_[i]; }
    void setCrossfader(float position);  // -1 = full A, 0 = centre, +1 = full B
    void setMasterLevel(float position);  // 0..1, 0.8 = unity
    float crossfader() const { return xfPos_; }
    float masterLevel() const { return masterPos_; }
    // Mixes the per-deck stereo blocks into the master output.
    void process(float *const *deckL, float *const *deckR, float *outL, float *outR, int n);

    PeakMeter &masterMeter() { return masterMeter_; }
    LookaheadLimiter &limiter() { return limiter_; }
    bool clipped() const { return clipped_; }  // pre-limiter overs since last reset
    void resetClip() { clipped_ = false; }

private:
    ChannelStrip channels_[kNumDecks];
    float xfPos_ = 0.0f, masterPos_ = 0.8f;
    SmoothedValue master_;
    LookaheadLimiter limiter_;
    PeakMeter masterMeter_;
    bool clipped_ = false;
};

}  // namespace hdj
