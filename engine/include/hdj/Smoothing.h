// Click-free parameter smoothing primitives.
#pragma once

#include <cmath>

namespace hdj {

// One-pole exponential smoother. Used for every user-facing gain so that
// fader/knob moves (manual or automated) never produce zipper noise.
class SmoothedValue {
public:
    void prepare(double sampleRate, double timeConstantSeconds) {
        coef_ = 1.0f - std::exp(-1.0 / (timeConstantSeconds * sampleRate));
    }
    void setTarget(float t) { target_ = t; }
    void snap(float v) { target_ = current_ = v; }
    float target() const { return target_; }
    float current() const { return current_; }
    bool settled() const { return current_ == target_; }

    inline float next() {
        if (current_ != target_) {
            const float next = current_ + (target_ - current_) * coef_;
            // Snap when within -100 dB or when float precision stalls the approach
            // (otherwise a gain could freeze a few ULPs short of its target forever).
            current_ = (next == current_ || std::fabs(target_ - next) < 1.0e-5f) ? target_ : next;
        }
        return current_;
    }

private:
    float coef_ = 1.0f;
    float target_ = 0.0f;
    float current_ = 0.0f;
};

// Linear ramp of a fixed duration. Used for de-click envelopes where the
// exact length of the fade matters (pause, jumps, emergency cut).
class LinearRamp {
public:
    void setLength(int samples) { length_ = samples < 1 ? 1 : samples; }
    void rampTo(float t) {
        target_ = t;
        step_ = (target_ - value_) / float(length_);
        remaining_ = (value_ == target_) ? 0 : length_;
    }
    void snap(float v) { value_ = target_ = v; remaining_ = 0; step_ = 0; }
    inline float next() {
        if (remaining_ > 0) {
            value_ += step_;
            if (--remaining_ == 0) value_ = target_;
        }
        return value_;
    }
    float value() const { return value_; }
    float target() const { return target_; }
    bool ramping() const { return remaining_ > 0; }
    int remaining() const { return remaining_; }

private:
    int length_ = 1;
    int remaining_ = 0;
    float value_ = 0.0f, target_ = 0.0f, step_ = 0.0f;
};

}  // namespace hdj
