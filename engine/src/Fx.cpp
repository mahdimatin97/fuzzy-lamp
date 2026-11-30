#include "hdj/Fx.h"
#include "hdj/Config.h"

#include <algorithm>
#include <cmath>

namespace hdj {

namespace {
constexpr int kFdnBase[8] = {1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617};  // Freeverb-style lengths @44.1k
bool isSend(FxType t) { return t == FxType::Echo || t == FxType::Delay || t == FxType::Reverb; }
}  // namespace

void FxUnit::prepare(double sampleRate) {
    sr_ = sampleRate;
    mix_.prepare(sampleRate, 0.006);
    wetS_.prepare(sampleRate, 0.02);
    wetS_.snap(wetTarget_);
    dSize_ = int(4.5 * sampleRate);
    dl_.assign(size_t(dSize_), 0.0f);
    dr_.assign(size_t(dSize_), 0.0f);
    for (int i = 0; i < kLines; ++i) {
        lineLen_[i] = int(kFdnBase[i] * sampleRate / 44100.0);
        line_[i].assign(size_t(lineLen_[i]), 0.0f);
    }
    pre_.assign(size_t(0.03 * sampleRate) + 1, 0.0f);
    rl_.assign(size_t(4.5 * sampleRate), 0.0f);
    rr_.assign(size_t(4.5 * sampleRate), 0.0f);
    noiseFilter_.prepare(sampleRate);
    filter_.prepare(sampleRate);
    resetState();
}

void FxUnit::resetState() {
    std::fill(dl_.begin(), dl_.end(), 0.0f);
    std::fill(dr_.begin(), dr_.end(), 0.0f);
    for (auto &l : line_) std::fill(l.begin(), l.end(), 0.0f);
    std::fill(pre_.begin(), pre_.end(), 0.0f);
    dWrite_ = prePos_ = 0;
    dampL_ = dampR_ = fbL_ = fbR_ = 0;
    for (int i = 0; i < 6; ++i) apStateL_[i] = apStateR_[i] = 0;
    for (auto &v : lineLp_) v = 0;
    for (auto &p : linePos_) p = 0;
    envFast_ = envSlow_ = 0;
    lfo_ = 0;
    dTime_ = 0;
}

void FxUnit::setType(FxType t) {
    if (t == type_ && !switching_) return;
    pendingType_ = t;
    if (mix_.current() == 0.0f && !on_) {
        type_ = t;
        resetState();
        switching_ = false;
    } else {
        switching_ = true;  // fade the old effect out, then switch (no clicks)
    }
}

void FxUnit::setOn(bool on) {
    if (on && !on_ && (type_ == FxType::BeatRepeat || type_ == FxType::Roll)) {
        rCapturing_ = true;  // capture starts at the moment of engagement
        rRec_ = rPlay_ = 0;
        rGain_ = 1;
    }
    on_ = on;
}

void FxUnit::process(float *l, float *r, int n) {
    const bool target = on_ && !switching_;
    mix_.setTarget(target ? 1.0f : 0.0f);
    wetS_.setTarget(wetTarget_);
    if (switching_ && mix_.current() == 0.0f) {
        // old effect faded out (its tail is dropped on a type change)
        type_ = pendingType_;
        switching_ = false;
        resetState();
        if (on_ && (type_ == FxType::BeatRepeat || type_ == FxType::Roll)) {
            rCapturing_ = true;
            rRec_ = rPlay_ = 0;
            rGain_ = 1;
        }
        mix_.setTarget(on_ ? 1.0f : 0.0f);
    }
    // nothing to do: fully off and no tail-carrying effect
    if (!target && mix_.current() == 0.0f && !isSend(type_)) return;
    switch (type_) {
        case FxType::Echo: processEchoDelay(l, r, n, true); break;
        case FxType::Delay: processEchoDelay(l, r, n, false); break;
        case FxType::Reverb: processReverb(l, r, n); break;
        case FxType::Flanger: processModulated(l, r, n, true); break;
        case FxType::Phaser: processModulated(l, r, n, false); break;
        case FxType::BeatRepeat: processRepeat(l, r, n, false); break;
        case FxType::Roll: processRepeat(l, r, n, true); break;
        case FxType::Noise: processNoise(l, r, n); break;
        case FxType::Filter: {
            filter_.setPosition(param_ * 2.0f - 1.0f);
            float bl[kMaxBlock], br[kMaxBlock];
            std::copy(l, l + n, bl);
            std::copy(r, r + n, br);
            filter_.process(bl, br, n);
            for (int i = 0; i < n; ++i) {
                const float m = mix_.next() * wetS_.next();
                l[i] += (bl[i] - l[i]) * m;
                r[i] += (br[i] - r[i]) * m;
            }
            break;
        }
        case FxType::Distortion: processDistortion(l, r, n); break;
        case FxType::Transient: processTransient(l, r, n); break;
    }
}

// ---------------------------------------------------------------- echo / delay (send)

void FxUnit::processEchoDelay(float *l, float *r, int n, bool pingPong) {
    const double target = std::clamp(beats_ * beatSec_ * sr_, 16.0, double(dSize_ - 4));
    if (dTime_ <= 0) dTime_ = target;
    const float fb = 0.2f + param_ * 0.72f;  // 0.2 .. 0.92
    const float damp = float(1.0 - std::exp(-2 * M_PI * 5000.0 / sr_));
    for (int i = 0; i < n; ++i) {
        dTime_ += (target - dTime_) * 0.0005;
        double rp = dWrite_ - dTime_;
        while (rp < 0) rp += dSize_;
        const int i0 = int(rp), i1 = (i0 + 1) % dSize_;
        const float f = float(rp - i0);
        const float yl = dl_[size_t(i0)] + (dl_[size_t(i1)] - dl_[size_t(i0)]) * f;
        const float yr = dr_[size_t(i0)] + (dr_[size_t(i1)] - dr_[size_t(i0)]) * f;
        dampL_ += (yl - dampL_) * damp;
        dampR_ += (yr - dampR_) * damp;
        const float g = mix_.next(), w = wetS_.next();
        if (pingPong) {
            dl_[size_t(dWrite_)] = l[i] * g + dampR_ * fb;
            dr_[size_t(dWrite_)] = r[i] * g + dampL_ * fb;
        } else {
            dl_[size_t(dWrite_)] = l[i] * g + dampL_ * fb;
            dr_[size_t(dWrite_)] = r[i] * g + dampR_ * fb;
        }
        dWrite_ = (dWrite_ + 1) % dSize_;
        l[i] += dampL_ * w;
        r[i] += dampR_ * w;
    }
}

// ---------------------------------------------------------------- reverb (send, 8-line FDN)

void FxUnit::processReverb(float *l, float *r, int n) {
    const float decay = 0.72f + param_ * 0.26f;  // feedback per pass -> ~0.5 s .. 8 s
    const float damp = 0.35f;
    const int preLen = int(pre_.size());
    for (int i = 0; i < n; ++i) {
        const float g = mix_.next(), w = wetS_.next();
        // pre-delay
        const float in = (l[i] + r[i]) * 0.5f * g;
        const float delayed = pre_[size_t(prePos_)];
        pre_[size_t(prePos_)] = in;
        prePos_ = (prePos_ + 1) % preLen;
        float out[kLines];
        float sum = 0;
        for (int k = 0; k < kLines; ++k) {
            out[k] = line_[k][size_t(linePos_[k])];
            sum += out[k];
        }
        // Householder feedback matrix: x - 2/N * sum
        const float h = sum * (2.0f / kLines);
        for (int k = 0; k < kLines; ++k) {
            float v = (out[k] - h) * decay;
            lineLp_[k] += (v - lineLp_[k]) * (1.0f - damp);
            line_[k][size_t(linePos_[k])] = lineLp_[k] + delayed * 0.35f;
            if (++linePos_[k] == lineLen_[k]) linePos_[k] = 0;
        }
        const float yl = (out[0] - out[1] + out[2] - out[3] + out[4] - out[5] + out[6] - out[7]) * 0.35f;
        const float yr = (out[0] + out[1] - out[2] - out[3] + out[4] + out[5] - out[6] - out[7]) * 0.35f;
        l[i] += yl * w;
        r[i] += yr * w;
    }
}

// ---------------------------------------------------------------- flanger / phaser (insert)

void FxUnit::processModulated(float *l, float *r, int n, bool flanger) {
    const double period = std::max(0.05, beats_ * beatSec_);  // LFO period in seconds
    const double inc = 1.0 / (period * sr_);
    if (flanger) {
        const float fb = param_ * 0.85f;
        for (int i = 0; i < n; ++i) {
            lfo_ += inc;
            if (lfo_ >= 1) lfo_ -= 1;
            const double sl = 0.5 - 0.5 * std::cos(2 * M_PI * lfo_);
            const double srr = 0.5 - 0.5 * std::cos(2 * M_PI * (lfo_ + 0.25));
            const float m = mix_.next() * wetS_.next();
            const float inL = l[i] + fbL_ * fb, inR = r[i] + fbR_ * fb;
            dl_[size_t(dWrite_)] = inL;
            dr_[size_t(dWrite_)] = inR;
            auto tap = [&](std::vector<float> &buf, double ms) {
                double rp = dWrite_ - ms * 0.001 * sr_;
                while (rp < 0) rp += dSize_;
                const int i0 = int(rp), i1 = (i0 + 1) % dSize_;
                const float f = float(rp - i0);
                return buf[size_t(i0)] + (buf[size_t(i1)] - buf[size_t(i0)]) * f;
            };
            const float yl = tap(dl_, 0.3 + 3.7 * sl), yr = tap(dr_, 0.3 + 3.7 * srr);
            fbL_ = yl;
            fbR_ = yr;
            dWrite_ = (dWrite_ + 1) % dSize_;
            l[i] = l[i] * (1 - 0.5f * m) + yl * 0.5f * m * 2.0f * 0.5f;
            r[i] = r[i] * (1 - 0.5f * m) + yr * 0.5f * m;
        }
    } else {
        const float fb = param_ * 0.7f;
        for (int i = 0; i < n; ++i) {
            lfo_ += inc;
            if (lfo_ >= 1) lfo_ -= 1;
            const float m = mix_.next() * wetS_.next();
            auto stages = [&](float x, float *st, double phase, float &fbState) {
                const double sweep = 0.5 - 0.5 * std::cos(2 * M_PI * phase);
                const double fc = 200.0 * std::pow(15.0, sweep);  // 200 Hz .. 3 kHz
                const float t = float(std::tan(M_PI * fc / sr_));
                const float a = (t - 1) / (t + 1);
                float y = x + fbState * fb;
                for (int s = 0; s < 6; ++s) {
                    const float out = a * y + st[s];
                    st[s] = y - a * out;
                    y = out;
                }
                fbState = y;
                return y;
            };
            const float yl = stages(l[i], apStateL_, lfo_, fbL_);
            const float yr = stages(r[i], apStateR_, lfo_ + 0.25, fbR_);
            // classic phaser: dry + all-pass chain -> moving notches
            l[i] = l[i] + (0.5f * (l[i] + yl) - l[i]) * m;
            r[i] = r[i] + (0.5f * (r[i] + yr) - r[i]) * m;
        }
    }
}

// ---------------------------------------------------------------- beat repeat / roll (buffer)

void FxUnit::processRepeat(float *l, float *r, int n, bool roll) {
    const int period = std::clamp(int(beats_ * beatSec_ * sr_), 256, int(rl_.size()) - 200);
    const int fade = std::min(128, period / 4);
    rLen_ = period + fade;          // capture `fade` extra samples for the seam
    const int seam = period;        // [period, period + fade) blends into [0, fade)
    // Seamless loop with an exact musical period: after the wrap playback continues at `fade`,
    // so one cycle (fade .. period + fade) lasts exactly `period` samples.
    auto seamed = [&](int pos, float &yl, float &yr) {
        yl = rl_[size_t(pos)];
        yr = rr_[size_t(pos)];
        if (pos >= seam) {
            const int k = pos - seam;
            const float w = 0.5f - 0.5f * std::cos(float(M_PI) * float(k + 1) / float(fade + 1));
            yl += (rl_[size_t(k)] - yl) * w;
            yr += (rr_[size_t(k)] - yr) * w;
        }
    };
    for (int i = 0; i < n; ++i) {
        const float m = mix_.next() * wetS_.next();
        float yl = l[i], yr = r[i];
        if (rCapturing_) {
            // first pass: record the live signal (it is what we hear), blending into the loop start at the end
            rl_[size_t(rRec_)] = l[i];
            rr_[size_t(rRec_)] = r[i];
            seamed(rRec_, yl, yr);
            if (++rRec_ >= rLen_) {
                rCapturing_ = false;
                rPlay_ = fade;
                if (!roll) rGain_ *= 1.0f - param_ * 0.5f;
            }
        } else if (on_ || m > 0) {
            seamed(rPlay_, yl, yr);
            yl *= rGain_;
            yr *= rGain_;
            if (++rPlay_ >= rLen_) {
                rPlay_ = fade;
                // beat repeat fades each repeat (PARAM = decay); roll keeps looping at full level
                if (!roll) rGain_ *= 1.0f - param_ * 0.5f;
            }
        }
        l[i] += (yl - l[i]) * m;
        r[i] += (yr - r[i]) * m;
    }
}

// ---------------------------------------------------------------- noise (insert, additive)

void FxUnit::processNoise(float *l, float *r, int n) {
    float nl[kMaxBlock], nr[kMaxBlock];
    for (int i = 0; i < n; ++i) {
        seed_ = seed_ * 1664525u + 1013904223u;
        nl[i] = (float(seed_ >> 8) / 8388608.0f - 1.0f) * 0.3f;
        seed_ = seed_ * 1664525u + 1013904223u;
        nr[i] = (float(seed_ >> 8) / 8388608.0f - 1.0f) * 0.3f;
    }
    // PARAM sweeps a high-pass from dark (0.5) to bright hiss (1); below 0.5 low-pass
    noiseFilter_.setPosition(param_ * 2.0f - 1.0f);
    noiseFilter_.process(nl, nr, n);
    for (int i = 0; i < n; ++i) {
        const float m = mix_.next() * wetS_.next();
        l[i] += nl[i] * m;
        r[i] += nr[i] * m;
    }
}

// ---------------------------------------------------------------- distortion (insert)

void FxUnit::processDistortion(float *l, float *r, int n) {
    const float drive = 1.0f + param_ * 30.0f;
    const float makeup = 1.0f / std::tanh(drive * 0.5f) * 0.5f;
    const float tone = float(1.0 - std::exp(-2 * M_PI * 7000.0 / sr_));
    for (int i = 0; i < n; ++i) {
        const float m = mix_.next() * wetS_.next();
        dampL_ += (std::tanh(drive * l[i]) * makeup - dampL_) * tone;
        dampR_ += (std::tanh(drive * r[i]) * makeup - dampR_) * tone;
        l[i] += (dampL_ - l[i]) * m;
        r[i] += (dampR_ - r[i]) * m;
    }
}

// ---------------------------------------------------------------- transient shaper (insert)

void FxUnit::processTransient(float *l, float *r, int n) {
    const float aF = float(1 - std::exp(-1.0 / (0.001 * sr_))), rF = float(1 - std::exp(-1.0 / (0.03 * sr_)));
    const float aS = float(1 - std::exp(-1.0 / (0.02 * sr_))), rS = float(1 - std::exp(-1.0 / (0.2 * sr_)));
    const float amount = (param_ * 2.0f - 1.0f) * 2.0f;  // -2 (soften attacks) .. +2 (punch)
    for (int i = 0; i < n; ++i) {
        const float x = std::max(std::fabs(l[i]), std::fabs(r[i]));
        envFast_ += (x - envFast_) * (x > envFast_ ? aF : rF);
        envSlow_ += (x - envSlow_) * (x > envSlow_ ? aS : rS);
        const float t = (envFast_ - envSlow_) / (envSlow_ + 1e-4f);  // > 0 during attacks
        const float g = std::clamp(1.0f + amount * std::max(0.0f, t), 0.25f, 4.0f);
        const float m = mix_.next() * wetS_.next();
        const float gg = 1.0f + (g - 1.0f) * m;
        l[i] *= gg;
        r[i] *= gg;
    }
}

}  // namespace hdj
