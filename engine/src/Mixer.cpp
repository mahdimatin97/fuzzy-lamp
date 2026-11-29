#include "hdj/Mixer.h"

#include <algorithm>
#include <cmath>

namespace hdj {

// ------------------------------------------------------------------ limiter

void LookaheadLimiter::prepare(double sampleRate, float ceilingDb, float releaseMs) {
    lookahead_ = std::max(16, int(0.0015 * sampleRate));  // 1.5 ms delay
    window_ = lookahead_ + 1;  // hold/box window must span the delay plus the current sample
    ceiling_ = dbToGain(ceilingDb);
    releaseCoef_ = 1.0f - std::exp(-1.0f / (releaseMs * 0.001f * float(sampleRate)));
    delayL_.assign(size_t(lookahead_), 0.0f);
    delayR_.assign(size_t(lookahead_), 0.0f);
    holdBuf_.assign(size_t(window_), 1.0f);
    boxBuf_.assign(size_t(window_), 1.0f);
    delayPos_ = winPos_ = 0;
    released_ = 1.0f;
    boxSum_ = double(window_);
    minGain_ = 1.0f;
}

void LookaheadLimiter::process(float *l, float *r, int n) {
    const int W = window_;
    for (int i = 0; i < n; ++i) {
        const float peak = std::max(std::fabs(l[i]), std::fabs(r[i]));
        const float required = peak > ceiling_ ? ceiling_ / peak : 1.0f;

        // Hold: minimum required gain over the window (covers the delayed output sample).
        holdBuf_[size_t(winPos_)] = required;
        float held = 1.0f;
        for (int k = 0; k < W; ++k) held = std::min(held, holdBuf_[size_t(k)]);

        // Instant attack (smoothed by the box filter below), exponential release.
        if (held < released_) released_ = held;
        else released_ += (held - released_) * releaseCoef_;

        // Box filter turns the gain step into a ramp that completes exactly when the
        // delayed peak reaches the output, so the ceiling holds without hard clipping.
        boxSum_ += double(released_) - double(boxBuf_[size_t(winPos_)]);
        boxBuf_[size_t(winPos_)] = released_;
        const float gain = std::min(float(boxSum_ / W), 1.0f);
        if (++winPos_ == W) {
            winPos_ = 0;
            double s = 0.0;  // re-derive the running sum to cancel floating-point drift
            for (int k = 0; k < W; ++k) s += boxBuf_[size_t(k)];
            boxSum_ = s;
        }

        const float dl = delayL_[size_t(delayPos_)], dr = delayR_[size_t(delayPos_)];
        delayL_[size_t(delayPos_)] = l[i];
        delayR_[size_t(delayPos_)] = r[i];
        if (++delayPos_ == lookahead_) delayPos_ = 0;
        // Final safety clamp (guards float rounding only).
        l[i] = std::clamp(dl * gain, -ceiling_, ceiling_);
        r[i] = std::clamp(dr * gain, -ceiling_, ceiling_);
        if (gain < minGain_) minGain_ = gain;
    }
}

// ------------------------------------------------------------------ channel strip

void ChannelStrip::prepare(double sampleRate) {
    gain_.prepare(sampleRate, 0.008);
    xf_.prepare(sampleRate, 0.004);
    mute_.setLength(int(0.003 * sampleRate));
    setFader(faderPos_);
    gain_.snap(gain_.target());
    mute_.snap(muted_ ? 0.0f : 1.0f);
}

void ChannelStrip::setFader(float position) {
    faderPos_ = std::clamp(position, 0.0f, 1.0f);
    gain_.setTarget(faderPos_ * faderPos_);  // audio taper: 50% travel ~ -12 dB
}

void ChannelStrip::setMute(bool muted) {
    muted_ = muted;
    mute_.rampTo(muted ? 0.0f : 1.0f);
}

void ChannelStrip::process(float *l, float *r, int n, float xfGain) {
    xf_.setTarget(xfGain);
    for (int i = 0; i < n; ++i) {
        meter_.push(l[i], r[i]);
        const float g = gain_.next() * mute_.next() * xf_.next();
        l[i] *= g;
        r[i] *= g;
    }
}

// ------------------------------------------------------------------ mixer

void Mixer::prepare(double sampleRate) {
    for (auto &c : channels_) c.prepare(sampleRate);
    master_.prepare(sampleRate, 0.01);
    setMasterLevel(masterPos_);
    master_.snap(master_.target());
    limiter_.prepare(sampleRate);
}

void Mixer::setCrossfader(float position) { xfPos_ = std::clamp(position, -1.0f, 1.0f); }

void Mixer::setMasterLevel(float position) {
    masterPos_ = std::clamp(position, 0.0f, 1.0f);
    const float x = masterPos_ / 0.8f;
    master_.setTarget(x * x);  // 0.8 -> 0 dB, 1.0 -> +3.9 dB
}

void Mixer::process(float *const *deckL, float *const *deckR, float *outL, float *outR, int n) {
    // Constant-power crossfader: both channels at -3 dB in the centre.
    const float x = (xfPos_ + 1.0f) * 0.5f;
    const float xfGain[2] = {std::cos(x * float(M_PI) * 0.5f), std::sin(x * float(M_PI) * 0.5f)};

    std::fill(outL, outL + n, 0.0f);
    std::fill(outR, outR + n, 0.0f);
    for (int d = 0; d < kNumDecks; ++d) {
        channels_[d].process(deckL[d], deckR[d], n, xfGain[d < 2 ? d : 1]);
        for (int i = 0; i < n; ++i) {
            outL[i] += deckL[d][i];
            outR[i] += deckR[d][i];
        }
    }
    for (int i = 0; i < n; ++i) {
        const float g = master_.next();
        outL[i] *= g;
        outR[i] *= g;
        if (std::fabs(outL[i]) > 1.0f || std::fabs(outR[i]) > 1.0f) clipped_ = true;
    }
    limiter_.process(outL, outR, n);
    for (int i = 0; i < n; ++i) masterMeter_.push(outL[i], outR[i]);
}

}  // namespace hdj
