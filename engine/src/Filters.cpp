#include "hdj/Filters.h"
#include "hdj/Config.h"

#include <algorithm>

namespace hdj {

void Biquad::setLowPass(double fc, double sr, double q) {
    const double w = 2 * M_PI * fc / sr, c = std::cos(w), alpha = std::sin(w) / (2 * q), a0 = 1 + alpha;
    b0 = float((1 - c) / 2 / a0);
    b1 = float((1 - c) / a0);
    b2 = b0;
    a1 = float(-2 * c / a0);
    a2 = float((1 - alpha) / a0);
}

void Biquad::setHighPass(double fc, double sr, double q) {
    const double w = 2 * M_PI * fc / sr, c = std::cos(w), alpha = std::sin(w) / (2 * q), a0 = 1 + alpha;
    b0 = float((1 + c) / 2 / a0);
    b1 = float(-(1 + c) / a0);
    b2 = b0;
    a1 = float(-2 * c / a0);
    a2 = float((1 - alpha) / a0);
}

// ------------------------------------------------------------------ isolator EQ

void IsolatorEq::prepare(double sampleRate) {
    for (auto &c : ch_) {
        c.lowSplit.set(250.0, sampleRate);
        c.highSplit.set(2500.0, sampleRate);
        c.lowAllpass.set(2500.0, sampleRate);
    }
    for (int b = 0; b < 3; ++b) {
        gain_[b].prepare(sampleRate, 0.01);
        setBand(b, db_[b]);
        gain_[b].snap(gain_[b].target());
    }
}

void IsolatorEq::setBand(int band, float db) {
    if (band < 0 || band > 2) return;
    db_[band] = std::clamp(db, -60.0f, 6.0f);
    gain_[band].setTarget(db_[band] <= kKillDb ? 0.0f : dbToGain(db_[band]));
}

void IsolatorEq::process(float *l, float *r, int n) {
    float *io[2] = {l, r};
    for (int i = 0; i < n; ++i) {
        const float gl = gain_[0].next(), gm = gain_[1].next(), gh = gain_[2].next();
        for (int c = 0; c < 2; ++c) {
            ChannelState &s = ch_[c];
            float low, rest, mid, high, lowA, lowB;
            s.lowSplit.split(io[c][i], low, rest);
            s.highSplit.split(rest, mid, high);
            s.lowAllpass.split(low, lowA, lowB);  // LP + HP of the same LR4 = all-pass
            io[c][i] = (lowA + lowB) * gl + mid * gm + high * gh;
        }
    }
}

// ------------------------------------------------------------------ DJ filter

namespace {
constexpr float kDeadZone = 0.02f;   // centre detent: filter off
constexpr float kBlendZone = 0.06f;  // dry -> filtered blend just outside the detent
}  // namespace

void DjFilter::prepare(double sampleRate) {
    sampleRate_ = sampleRate;
    pos_.prepare(sampleRate, 0.015);
    pos_.snap(target_);
    updateCoefficients(target_);
}

void DjFilter::setPosition(float x) {
    target_ = std::clamp(x, -1.0f, 1.0f);
    pos_.setTarget(target_);
}

void DjFilter::updateCoefficients(float x) {
    const float ax = std::fabs(x);
    // Mode only changes while the filter is fully dry (inside the dead zone), so it is inaudible.
    if (ax <= kDeadZone) highPass_ = x > 0;
    const float t = std::clamp((ax - kDeadZone) / (1.0f - kDeadZone), 0.0f, 1.0f);
    wet_ = std::clamp((ax - kDeadZone) / kBlendZone, 0.0f, 1.0f);
    double fc = highPass_ ? 20.0 * std::pow(400.0, double(t))     // 20 Hz -> 8 kHz
                          : 20000.0 * std::pow(0.003, double(t));  // 20 kHz -> 60 Hz
    fc = std::min(fc, 0.45 * sampleRate_);
    const float q = 0.75f + 0.55f * t;  // a little resonance as the sweep goes deeper
    g_ = float(std::tan(M_PI * fc / sampleRate_));
    k_ = 1.0f / q;
    a1_ = 1.0f / (1.0f + g_ * (g_ + k_));
    a2_ = g_ * a1_;
    a3_ = g_ * a2_;
}

void DjFilter::process(float *l, float *r, int n) {
    float *io[2] = {l, r};
    int i = 0;
    while (i < n) {
        // Coefficients follow the smoothed knob every 16 samples.
        const int chunk = std::min(16, n - i);
        float x = 0;
        for (int k = 0; k < chunk; ++k) x = pos_.next();
        updateCoefficients(x);
        for (int c = 0; c < 2; ++c) {
            float ic1 = ic1_[c], ic2 = ic2_[c];
            for (int k = i; k < i + chunk; ++k) {
                const float v0 = io[c][k];
                const float v3 = v0 - ic2;
                const float v1 = a1_ * ic1 + a2_ * v3;
                const float v2 = ic2 + a2_ * ic1 + a3_ * v3;
                ic1 = 2 * v1 - ic1;
                ic2 = 2 * v2 - ic2;
                const float y = highPass_ ? v0 - k_ * v1 - v2 : v2;
                io[c][k] = v0 + (y - v0) * wet_;  // filter state always runs, even when dry
            }
            // flush denormals
            ic1_[c] = std::fabs(ic1) < 1e-20f ? 0.0f : ic1;
            ic2_[c] = std::fabs(ic2) < 1e-20f ? 0.0f : ic2;
        }
        i += chunk;
    }
}

}  // namespace hdj
