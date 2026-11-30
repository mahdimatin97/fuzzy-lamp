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
    trim_.prepare(sampleRate, 0.01);
    xf_.prepare(sampleRate, 0.004);
    mute_.setLength(int(0.003 * sampleRate));
    eq_.prepare(sampleRate);
    filter_.prepare(sampleRate);
    echo_.prepare(sampleRate);
    fx_.prepare(sampleRate);
    setFader(faderPos_);
    setTrim(trimDb_);
    gain_.snap(gain_.target());
    trim_.snap(trim_.target());
    mute_.snap(muted_ ? 0.0f : 1.0f);
}

void ChannelStrip::setFader(float position) {
    faderPos_ = std::clamp(position, 0.0f, 1.0f);
    gain_.setTarget(faderPos_ * faderPos_);  // audio taper: 50% travel ~ -12 dB
}

void ChannelStrip::setTrim(float db) {
    trimDb_ = std::clamp(db, -24.0f, 12.0f);
    trim_.setTarget(dbToGain(trimDb_));
}

void ChannelStrip::setMute(bool muted) {
    muted_ = muted;
    mute_.rampTo(muted ? 0.0f : 1.0f);
}

void ChannelStrip::processPreFader(float *l, float *r, int n) {
    if (!(trim_.settled() && trim_.current() == 1.0f)) {
        for (int i = 0; i < n; ++i) {
            const float g = trim_.next();
            l[i] *= g;
            r[i] *= g;
        }
    }
    eq_.process(l, r, n);
    filter_.process(l, r, n);
    for (int i = 0; i < n; ++i) meter_.push(l[i], r[i]);
}

void ChannelStrip::processPostFader(float *l, float *r, int n, float xfGain) {
    xf_.setTarget(xfGain);
    for (int i = 0; i < n; ++i) {
        const float g = gain_.next() * mute_.next() * xf_.next();
        l[i] *= g;
        r[i] *= g;
    }
    fx_.process(l, r, n);    // beat FX unit (post-fader: tails continue after the fader closes)
    echo_.process(l, r, n);  // post-fader: the tail rings on after the fader/crossfader closes
}

// ------------------------------------------------------------------ mixer

void Mixer::prepare(double sampleRate) {
    for (int d = 0; d < kNumDecks; ++d) {
        channels_[d].setAssign(d == 0 ? Assign::A : d == 1 ? Assign::B : Assign::Thru);
        channels_[d].prepare(sampleRate);
    }
    master_.prepare(sampleRate, 0.01);
    phones_.prepare(sampleRate, 0.01);
    cueMix_.prepare(sampleRate, 0.01);
    setMasterLevel(masterPos_);
    setHeadphoneLevel(phonesPos_);
    setCueMix(cueMixPos_);
    master_.snap(master_.target());
    phones_.snap(phones_.target());
    cueMix_.snap(cueMix_.target());
    limiter_.prepare(sampleRate);
    phonesLimiter_.prepare(sampleRate);
}

void Mixer::setCrossfader(float position) { xfPos_ = std::clamp(position, -1.0f, 1.0f); }

void Mixer::setMasterLevel(float position) {
    masterPos_ = std::clamp(position, 0.0f, 1.0f);
    const float x = masterPos_ / 0.8f;
    master_.setTarget(x * x);  // 0.8 -> 0 dB, 1.0 -> +3.9 dB
}

void Mixer::setHeadphoneLevel(float position) {
    phonesPos_ = std::clamp(position, 0.0f, 1.0f);
    const float x = phonesPos_ / 0.8f;
    phones_.setTarget(x * x);
}

void Mixer::setCueMix(float x) {
    cueMixPos_ = std::clamp(x, 0.0f, 1.0f);
    cueMix_.setTarget(cueMixPos_);
}

float Mixer::crossfaderGain(Assign side) const {
    if (side == Assign::Thru) return 1.0f;
    const float x = (xfPos_ + 1.0f) * 0.5f;    // 0 = full A, 1 = full B
    const float t = side == Assign::A ? x : 1.0f - x;  // travel towards the other side
    switch (curve_) {
        case CrossfaderCurve::Smooth: return std::cos(t * float(M_PI) * 0.5f);  // constant power
        case CrossfaderCurve::Linear: return 1.0f - t;                          // -6 dB in centre
        case CrossfaderCurve::Sharp: return std::clamp((1.0f - t) / 0.04f, 0.0f, 1.0f);  // cut / scratch
    }
    return 1.0f;
}

void Mixer::process(float *const *deckL, float *const *deckR, float *outL, float *outR, float *phonesL,
                    float *phonesR, int n) {
    std::fill(outL, outL + n, 0.0f);
    std::fill(outR, outR + n, 0.0f);
    std::fill(cueL_, cueL_ + n, 0.0f);
    std::fill(cueR_, cueR_ + n, 0.0f);
    for (int d = 0; d < kNumDecks; ++d) {
        ChannelStrip &ch = channels_[d];
        ch.processPreFader(deckL[d], deckR[d], n);
        if (ch.cue()) {
            for (int i = 0; i < n; ++i) {
                cueL_[i] += deckL[d][i];
                cueR_[i] += deckR[d][i];
            }
        }
        ch.processPostFader(deckL[d], deckR[d], n, crossfaderGain(ch.assign()));
        for (int i = 0; i < n; ++i) {
            outL[i] += deckL[d][i];
            outR[i] += deckR[d][i];
        }
    }
    if (previewL_ && previewToMaster_) {
        for (int i = 0; i < n; ++i) {
            outL[i] += previewL_[i];
            outR[i] += previewR_[i];
        }
    } else if (previewL_) {
        for (int i = 0; i < n; ++i) {
            cueL_[i] += previewL_[i];
            cueR_[i] += previewR_[i];
        }
    }
    previewL_ = previewR_ = nullptr;
    for (int i = 0; i < n; ++i) {
        const float g = master_.next();
        outL[i] *= g;
        outR[i] *= g;
        if (std::fabs(outL[i]) > 1.0f || std::fabs(outR[i]) > 1.0f) clipped_ = true;
    }
    limiter_.process(outL, outR, n);
    for (int i = 0; i < n; ++i) masterMeter_.push(outL[i], outR[i]);

    // Headphones: blend of the cue bus and the (limited) master, then level and its own limiter.
    for (int i = 0; i < n; ++i) {
        const float m = cueMix_.next(), g = phones_.next();
        phonesL[i] = (cueL_[i] * (1.0f - m) + outL[i] * m) * g;
        phonesR[i] = (cueR_[i] * (1.0f - m) + outR[i] * m) * g;
    }
    phonesLimiter_.process(phonesL, phonesR, n);
    for (int i = 0; i < n; ++i) phonesMeter_.push(phonesL[i], phonesR[i]);
}

}  // namespace hdj
