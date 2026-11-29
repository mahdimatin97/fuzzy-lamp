#include "hdj/Echo.h"

#include <algorithm>
#include <cmath>

namespace hdj {

void TempoEcho::prepare(double sampleRate, double maxSeconds) {
    sampleRate_ = sampleRate;
    size_ = int(maxSeconds * sampleRate) + 4;
    bufL_.assign(size_t(size_), 0.0f);
    bufR_.assign(size_t(size_), 0.0f);
    write_ = 0;
    send_.prepare(sampleRate, 0.01);
    fb_.prepare(sampleRate, 0.02);
    send_.snap(sendTarget_);
    fb_.snap(fbTarget_);
    delay_ = delayTarget_ = std::min(0.375 * sampleRate, double(size_ - 4));
    dampCoef_ = float(1.0 - std::exp(-2 * M_PI * 6000.0 / sampleRate));  // darker repeats
}

void TempoEcho::setSend(float s) {
    sendTarget_ = std::clamp(s, 0.0f, 1.0f);
    send_.setTarget(sendTarget_);
}

void TempoEcho::setFeedback(float f) {
    fbTarget_ = std::clamp(f, 0.0f, 0.95f);
    fb_.setTarget(fbTarget_);
}

void TempoEcho::setDelaySeconds(double s) {
    delayTarget_ = std::clamp(s * sampleRate_, 16.0, double(size_ - 4));
}

void TempoEcho::process(float *l, float *r, int n) {
    if (silent_ && sendTarget_ == 0.0f && send_.current() == 0.0f) {
        delay_ = delayTarget_;  // nothing ringing: jump straight to the new time
        return;
    }
    float peak = 0;
    for (int i = 0; i < n; ++i) {
        delay_ += (delayTarget_ - delay_) * 0.0005;  // slow glide (tape-style) on tempo changes
        double rp = double(write_) - delay_;
        while (rp < 0) rp += size_;
        const int i0 = int(rp);
        const int i1 = i0 + 1 == size_ ? 0 : i0 + 1;
        const float f = float(rp - i0);
        const float dl = bufL_[size_t(i0)] + (bufL_[size_t(i1)] - bufL_[size_t(i0)]) * f;
        const float dr = bufR_[size_t(i0)] + (bufR_[size_t(i1)] - bufR_[size_t(i0)]) * f;
        dampL_ += (dl - dampL_) * dampCoef_;
        dampR_ += (dr - dampR_) * dampCoef_;
        const float s = send_.next(), fb = fb_.next();
        // ping-pong: each repeat crosses to the other side
        bufL_[size_t(write_)] = l[i] * s + dampR_ * fb;
        bufR_[size_t(write_)] = r[i] * s + dampL_ * fb;
        if (++write_ == size_) write_ = 0;
        l[i] += dampL_;
        r[i] += dampR_;
        peak = std::max(peak, std::max(std::fabs(dampL_), std::fabs(dampR_)));
    }
    if (peak < 1e-5f && sendTarget_ == 0.0f) {
        quietSamples_ += n;
        if (quietSamples_ > size_) {  // tail fully decayed: clear and idle
            std::fill(bufL_.begin(), bufL_.end(), 0.0f);
            std::fill(bufR_.begin(), bufR_.end(), 0.0f);
            dampL_ = dampR_ = 0;
            silent_ = true;
        }
    } else {
        quietSamples_ = 0;
        silent_ = false;
    }
}

}  // namespace hdj
