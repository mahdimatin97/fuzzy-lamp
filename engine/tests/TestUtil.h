// Small, dependency-free helpers for the engine acceptance tests.
#pragma once

#include "hdj/Engine.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace hdjtest {

struct Stereo {
    std::vector<float> l, r;
    size_t size() const { return l.size(); }
};

inline int &failures() { static int f = 0; return f; }
inline int &checks() { static int c = 0; return c; }

#define CHECK(cond, ...)                                                        \
    do {                                                                        \
        ++hdjtest::checks();                                                    \
        if (!(cond)) {                                                          \
            ++hdjtest::failures();                                              \
            std::printf("    FAIL %s:%d: %s — ", __FILE__, __LINE__, #cond);     \
            std::printf(__VA_ARGS__);                                           \
            std::printf("\n");                                                  \
        }                                                                       \
    } while (0)

inline std::unique_ptr<hdj::Track> makeTrack(double sr, double seconds,
                                             const std::function<float(double t, int ch)> &fn) {
    const auto n = hdj::Frames(seconds * sr);
    std::unique_ptr<hdj::Track> t(hdj::Track::create(n, sr));
    for (hdj::Frames i = 0; i < n; ++i) {
        const double time = double(i) / sr;
        t->left[i] = fn(time, 0);
        t->right[i] = fn(time, 1);
    }
    return t;
}

inline std::unique_ptr<hdj::Track> sineTrack(double sr, double seconds, double hz, float amp = 0.5f) {
    return makeTrack(sr, seconds, [=](double t, int) { return amp * float(std::sin(2 * M_PI * hz * t)); });
}

// Renders `seconds` of engine output in host-sized blocks, optionally calling `each`
// before every block with the current output time.
inline Stereo render(hdj::Engine &e, double seconds, int block = 128,
                     const std::function<void(double)> &each = nullptr) {
    const size_t total = size_t(seconds * e.sampleRate());
    Stereo s;
    s.l.resize(total);
    s.r.resize(total);
    std::vector<float> c2(static_cast<size_t>(block)), c3(static_cast<size_t>(block));
    size_t done = 0;
    while (done < total) {
        const int n = int(std::min<size_t>(size_t(block), total - done));
        if (each) each(double(done) / e.sampleRate());
        float *outs[4] = {s.l.data() + done, s.r.data() + done, c2.data(), c3.data()};
        e.process(outs, 4, n);
        done += size_t(n);
    }
    return s;
}

inline double goertzelPower(const float *x, size_t n, double hz, double sr) {
    const double w = 2 * M_PI * hz / sr, c = 2 * std::cos(w);
    double s1 = 0, s2 = 0;
    for (size_t i = 0; i < n; ++i) {
        // Hann window keeps leakage from neighbouring tones out of the measurement.
        const double win = 0.5 - 0.5 * std::cos(2 * M_PI * double(i) / double(n - 1));
        const double s0 = x[i] * win + c * s1 - s2;
        s2 = s1;
        s1 = s0;
    }
    return (s1 * s1 + s2 * s2 - c * s1 * s2) / double(n * n);
}

// Frequency of the strongest component in [lo, hi] (Goertzel scan + parabolic refinement).
inline double dominantFrequency(const float *x, size_t n, double sr, double lo, double hi, double step = 0.5) {
    double best = lo, bestP = -1, prevP = 0, nextP = 0;
    std::vector<double> powers;
    for (double f = lo; f <= hi; f += step) powers.push_back(goertzelPower(x, n, f, sr));
    size_t bi = 0;
    for (size_t i = 0; i < powers.size(); ++i)
        if (powers[i] > bestP) { bestP = powers[i]; bi = i; }
    best = lo + double(bi) * step;
    if (bi > 0 && bi + 1 < powers.size()) {
        prevP = powers[bi - 1];
        nextP = powers[bi + 1];
        const double denom = prevP - 2 * bestP + nextP;
        if (std::fabs(denom) > 1e-30) best += step * 0.5 * (prevP - nextP) / denom;
    }
    return best;
}

inline float peak(const Stereo &s, size_t from = 0, size_t to = SIZE_MAX) {
    float p = 0;
    to = std::min(to, s.size());
    for (size_t i = from; i < to; ++i) p = std::max(p, std::max(std::fabs(s.l[i]), std::fabs(s.r[i])));
    return p;
}

inline double rms(const std::vector<float> &x, size_t from, size_t to) {
    double acc = 0;
    to = std::min(to, x.size());
    for (size_t i = from; i < to; ++i) acc += double(x[i]) * x[i];
    return to > from ? std::sqrt(acc / double(to - from)) : 0.0;
}

// Largest second difference |x[i+1] - 2x[i] + x[i-1]|: a click detector that ignores the
// smooth slope of low/mid-frequency content.
inline float maxSecondDiff(const std::vector<float> &x, size_t from, size_t to) {
    float m = 0;
    to = std::min(to, x.size() - 1);
    for (size_t i = std::max<size_t>(from, 1); i < to; ++i) m = std::max(m, std::fabs(x[i + 1] - 2 * x[i] + x[i - 1]));
    return m;
}

inline void writeWav(const std::string &path, const Stereo &s, int sr) {
    FILE *f = std::fopen(path.c_str(), "wb");
    if (!f) return;
    const uint32_t frames = uint32_t(s.size()), dataBytes = frames * 2 * 2;
    auto w32 = [&](uint32_t v) { std::fwrite(&v, 4, 1, f); };
    auto w16 = [&](uint16_t v) { std::fwrite(&v, 2, 1, f); };
    std::fwrite("RIFF", 1, 4, f); w32(36 + dataBytes); std::fwrite("WAVEfmt ", 1, 8, f);
    w32(16); w16(1); w16(2); w32(uint32_t(sr)); w32(uint32_t(sr) * 4); w16(4); w16(16);
    std::fwrite("data", 1, 4, f); w32(dataBytes);
    for (uint32_t i = 0; i < frames; ++i) {
        for (float v : {s.l[i], s.r[i]}) {
            const int16_t q = int16_t(std::lround(std::fmax(-1.0, std::fmin(1.0, double(v))) * 32767.0));
            std::fwrite(&q, 2, 1, f);
        }
    }
    std::fclose(f);
}

}  // namespace hdjtest
