// Track storage and sample-accurate reading (bounds, loop splicing, interpolation).
#pragma once

#include "Config.h"

#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <new>

namespace hdj {

// Decoded PCM for one track, planar float32, always stereo internally.
// Allocated by the host through the engine API and owned by the engine.
// Uses malloc so an allocation failure (very long file) is reported, never a crash.
// Memory is NOT zeroed: the host must fill every frame (avoids touching 100+ MB twice on
// the audio thread when a track is uploaded into the AudioWorklet).
struct Track {
    float *left = nullptr;
    float *right = nullptr;
    Frames frames = 0;
    double sampleRate = 48000.0;

    static Track *create(Frames n, double sr) {
        if (n <= 0) return nullptr;
        auto *t = new (std::nothrow) Track();
        if (!t) return nullptr;
        t->left = static_cast<float *>(std::malloc(size_t(n) * sizeof(float)));
        t->right = static_cast<float *>(std::malloc(size_t(n) * sizeof(float)));
        if (!t->left || !t->right) { delete t; return nullptr; }
        t->frames = n;
        t->sampleRate = sr;
        return t;
    }
    // Optional separated stems (vocals, drums, bass, other), 16-bit planar, same length.
    static constexpr int kStems = 4;
    int16_t *stem[kStems][2] = {};
    bool stemsReady = false;
    bool allocateStems() {
        for (int s = 0; s < kStems; ++s)
            for (int c = 0; c < 2; ++c) {
                if (!stem[s][c]) stem[s][c] = static_cast<int16_t *>(std::malloc(size_t(frames) * sizeof(int16_t)));
                if (!stem[s][c]) return false;
            }
        return true;
    }
    ~Track() {
        std::free(left);
        std::free(right);
        for (auto &s : stem)
            for (auto *p : s) std::free(p);
    }
    Track(const Track &) = delete;
    Track &operator=(const Track &) = delete;

private:
    Track() = default;
};

struct LoopRegion {
    bool active = false;
    Frames start = -1;  // inclusive (source frames)
    Frames end = -1;    // exclusive
    Frames length() const { return end - start; }
    bool valid() const { return start >= 0 && end > start; }
};

// 8-tap Kaiser-windowed sinc interpolator with a 512-phase table.
// Used for fractional positions (vinyl mode / pitch bend without key lock).
class SincInterpolator {
public:
    static constexpr int kTaps = 8;      // reads x-3 .. x+4
    static constexpr int kPhases = 512;
    SincInterpolator();
    // `get` is a callable int64 -> float returning a raw sample.
    template <class Get>
    inline float interpolate(Frames i, double frac, Get &&get) const {
        const double p = frac * kPhases;
        int ph = int(p);
        const float t = float(p - ph);
        const float *a = table_[ph];
        const float *b = table_[ph + 1];
        float acc = 0.0f;
        for (int k = 0; k < kTaps; ++k) {
            const float c = a[k] + (b[k] - a[k]) * t;
            acc += c * get(i - 3 + k);
        }
        return acc;
    }

private:
    float table_[kPhases + 1][kTaps];
};

const SincInterpolator &sincInterpolator();

// Reads frames from a track honouring track bounds (silence outside) and an
// active loop. Loop wraps are spliced with a short crossfade so they are click-free.
class TrackReader {
public:
    static constexpr int kSpliceFrames = 128;  // ~2.7 ms crossfade at loop points

    void setTrack(const Track *t) { track_ = t; }
    const Track *track() const { return track_; }
    Frames length() const { return track_ ? track_->frames : 0; }
    LoopRegion &loop() { return loop_; }
    const LoopRegion &loop() const { return loop_; }

    // Stem playback: when enabled, the track is rebuilt from its stems with per-stem gains.
    void setStemsEnabled(bool on) { stemsOn_ = on; }
    bool stemsActive() const { return stemsOn_ && track_ && track_->stemsReady; }
    void setStemGains(const float *g) {
        for (int s = 0; s < Track::kStems; ++s) stemGain_[s] = g[s] * (1.0f / 32768.0f);
    }

    inline void raw(Frames i, float &l, float &r) const {
        if (!track_ || i < 0 || i >= track_->frames) { l = r = 0.0f; return; }
        if (stemsOn_ && track_->stemsReady) {
            float a = 0, b = 0;
            for (int s = 0; s < Track::kStems; ++s) {
                a += float(track_->stem[s][0][i]) * stemGain_[s];
                b += float(track_->stem[s][1][i]) * stemGain_[s];
            }
            l = a;
            r = b;
            return;
        }
        l = track_->left[i];
        r = track_->right[i];
    }

    // Integer read with loop splice.
    inline void frame(Frames i, float &l, float &r) const {
        raw(i, l, r);
        if (loop_.active && loop_.valid()) {
            const Frames into = i - (loop_.end - kSpliceFrames);
            if (into >= 0 && i < loop_.end) {
                float l2, r2;
                raw(i - loop_.length(), l2, r2);
                // Raised-cosine weight: no slope discontinuity at either end of the splice.
                const float w = 0.5f - 0.5f * std::cos(float(M_PI) * float(into + 1) / float(kSpliceFrames + 1));
                l += (l2 - l) * w;
                r += (r2 - r) * w;
            }
        }
    }

    // Fractional read with loop splice.
    inline void frameFrac(double x, float &l, float &r) const {
        const double fl = std::floor(x);
        const Frames i = Frames(fl);
        const double frac = x - fl;
        if (frac == 0.0) { frame(i, l, r); return; }
        const auto &s = sincInterpolator();
        auto getL = [this](Frames k) { float a, b; frame(k, a, b); return a; };
        auto getR = [this](Frames k) { float a, b; frame(k, a, b); return b; };
        l = s.interpolate(i, frac, getL);
        r = s.interpolate(i, frac, getR);
    }

    // Advances a position and applies loop wrapping. A wrap happens only when the position
    // CROSSES the loop end, so a voice that is already beyond the end (e.g. the outgoing
    // voice of a loop-out crossfade) keeps playing linearly instead of jumping unspliced.
    template <class T>
    inline T advance(T x, T step) const {
        const T next = x + step;
        if (loop_.active && loop_.valid() && x < T(loop_.end) && next >= T(loop_.end)) {
            const T wrapped = next - T(loop_.length());
            return wrapped >= T(loop_.end) ? T(loop_.start) : wrapped;
        }
        return next;
    }

private:
    const Track *track_ = nullptr;
    LoopRegion loop_;
    bool stemsOn_ = false;
    float stemGain_[Track::kStems] = {1.0f / 32768, 1.0f / 32768, 1.0f / 32768, 1.0f / 32768};
};

}  // namespace hdj
