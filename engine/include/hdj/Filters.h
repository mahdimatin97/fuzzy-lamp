// Channel-strip DSP building blocks: 3-band isolator EQ and the sweepable DJ filter.
#pragma once

#include "Smoothing.h"

#include <cmath>

namespace hdj {

// Transposed direct-form II biquad (one channel).
struct Biquad {
    float b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
    float z1 = 0, z2 = 0;
    inline float process(float x) {
        const float y = b0 * x + z1;
        z1 = b1 * x - a1 * y + z2;
        z2 = b2 * x - a2 * y;
        return y;
    }
    void reset() { z1 = z2 = 0; }
    // RBJ cookbook Butterworth sections (Q = 1/sqrt(2)).
    void setLowPass(double fc, double sr, double q = M_SQRT1_2);
    void setHighPass(double fc, double sr, double q = M_SQRT1_2);
};

// 4th-order Linkwitz–Riley crossover (two cascaded Butterworth biquads per side).
// LP + HP sums to an all-pass: flat magnitude, so a flat EQ is transparent in level.
struct LR4 {
    Biquad lp[2], hp[2];
    void set(double fc, double sr) {
        for (auto &b : lp) b.setLowPass(fc, sr);
        for (auto &b : hp) b.setHighPass(fc, sr);
    }
    inline void split(float x, float &low, float &high) {
        low = lp[1].process(lp[0].process(x));
        high = hp[1].process(hp[0].process(x));
    }
};

// DJ-mixer style 3-band isolator EQ (crossovers 250 Hz / 2.5 kHz). Each band goes from
// full kill (silence) to +6 dB. The low band passes through an all-pass matched to the upper
// crossover so the three bands stay phase-aligned and sum flat.
class IsolatorEq {
public:
    static constexpr float kKillDb = -26.0f;  // at or below this a band is fully killed
    void prepare(double sampleRate);
    void setBand(int band, float db);  // 0 low, 1 mid, 2 high
    float band(int b) const { return db_[b]; }
    void process(float *l, float *r, int n);

private:
    struct ChannelState {
        LR4 lowSplit, highSplit, lowAllpass;
    } ch_[2];
    float db_[3] = {0, 0, 0};
    SmoothedValue gain_[3];
};

// One-knob DJ filter: left of centre = low-pass sweep (20 kHz -> 60 Hz), right = high-pass
// sweep (20 Hz -> 8 kHz), centre = bypass. Topology-preserving-transform state-variable
// filter (Simper), which stays stable and click-free under fast modulation.
class DjFilter {
public:
    void prepare(double sampleRate);
    void setPosition(float x);  // -1..1
    float position() const { return target_; }
    void process(float *l, float *r, int n);

private:
    void updateCoefficients(float x);
    double sampleRate_ = 48000;
    float target_ = 0.0f;
    SmoothedValue pos_;
    float g_ = 0, k_ = 1.4f, a1_ = 1, a2_ = 0, a3_ = 0;
    bool highPass_ = false;
    float wet_ = 0.0f;
    float ic1_[2] = {0, 0}, ic2_[2] = {0, 0};
};

}  // namespace hdj
