#include "hdj/Voices.h"

#include <algorithm>
#include <cmath>

namespace hdj {

namespace {
constexpr double kMaxRate = 2.5;          // highest source/output ratio a voice must handle (tempo × bend)
constexpr int64_t kHistoryOrigin = 1 << 20;  // keeps ring indices positive

int64_t nextPow2(int64_t v) {
    int64_t p = 1;
    while (p < v) p <<= 1;
    return p;
}
}  // namespace

// ---------------------------------------------------------------- DirectVoice

void DirectVoice::render(const TrackReader &reader, float *outL, float *outR, int n, double rate,
                         const float *gain) {
    double pos = pos_;
    float l, r;
    for (int i = 0; i < n; ++i) {
        reader.frameFrac(pos, l, r);
        outL[i] += l * gain[i];
        outR[i] += r * gain[i];
        pos = reader.advance(pos, rate);
    }
    pos_ = pos;
}

// ---------------------------------------------------------------- StretchVoice

void StretchVoice::prepare(double sampleRate, int quality) {
    sampleRate_ = sampleRate;
    quality_ = quality;
    // Default preset (120 ms blocks, 30 ms interval) gives the best quality for full mixes.
    // splitComputation spreads the FFT work evenly across render quanta, which matters far
    // more in a real-time audio callback than the extra interval of (hidden) latency.
    // Eco: 80 ms blocks with exactly 4x overlap (~27 % less CPU, lower latency). Measured:
    // the library's presetCheaper (2.5x overlap) and any block that is not exactly 4 intervals
    // leave discontinuities after outputSeek's pre-roll, so only 4x configurations are used.
    if (quality == 1) {
        const int interval = int(sampleRate * 0.02);
        stretch_.configure(kMaxChannels, interval * 4, interval, true);
    }
    else
        stretch_.configure(kMaxChannels, int(sampleRate * 0.03) * 4, int(sampleRate * 0.03), true);  // = presetDefault, exact 4x
    inputLatency_ = stretch_.inputLatency();
    outputLatency_ = stretch_.outputLatency();

    const int seekInput = inputLatency_ + int(std::ceil(kMaxRate * outputLatency_)) + 4;
    const int blockInput = int(std::ceil(kMaxBlock * kMaxRate)) + 4;
    const size_t inCap = size_t(std::max(seekInput, blockInput));
    inL_.assign(inCap, 0.0f);
    inR_.assign(inCap, 0.0f);
    outL_.assign(kMaxBlock, 0.0f);
    outR_.assign(kMaxBlock, 0.0f);

    const int64_t mapSize = nextPow2(int64_t(seekInput) + blockInput * 2 + inputLatency_ + 16);
    feedMap_.assign(size_t(mapSize), 0);
    feedMask_ = mapSize - 1;

    const int64_t histSize = nextPow2(int64_t(outputLatency_) + kMaxBlock * 2 + 16);
    history_.assign(size_t(histSize), 0.0);
    historyMask_ = histSize - 1;
    outCount_ = kHistoryOrigin;
    currentSemitones_ = 1.0e9;
}

void StretchVoice::setTranspose(double semitones) {
    if (semitones != currentSemitones_) {
        currentSemitones_ = semitones;
        stretch_.setTransposeSemitones(float(semitones), float(8000.0 / sampleRate_));
    }
}

int StretchVoice::feed(const TrackReader &reader, int count) {
    float l, r;
    for (int i = 0; i < count; ++i) {
        reader.frame(feedSource_, l, r);
        inL_[size_t(i)] = l;
        inR_[size_t(i)] = r;
        feedMap_[size_t(streamFed_ & feedMask_)] = feedSource_;
        ++streamFed_;
        feedSource_ = reader.advance(feedSource_, Frames(1));
    }
    return count;
}

void StretchVoice::start(const TrackReader &reader, Frames pos, double rate, double semitones) {
    rate = std::clamp(rate, 0.0, kMaxRate);
    setTranspose(semitones);
    streamFed_ = 0;
    feedSource_ = pos;
    feedFraction_ = 0.0;

    const int inputLength = stretch_.outputSeekLength(float(rate));
    feed(reader, inputLength);
    float *ins[2] = {inL_.data(), inR_.data()};
    stretch_.outputSeek(ins, inputLength);

    // Processing stream position = frames fed - inputLatency. outputSeek pre-rolled
    // `surplus` frames over outputLatency output samples, so the next outputLatency
    // samples correspond to stream positions 0 .. surplus.
    const int surplus = std::max(inputLength - inputLatency_, 0);
    const double rateEff = outputLatency_ > 0 ? double(surplus) / outputLatency_ : rate;
    for (int j = 0; j < outputLatency_; ++j)
        history_[size_t((outCount_ + j - outputLatency_) & historyMask_)] = j * rateEff;
}

void StretchVoice::render(const TrackReader &reader, float *outL, float *outR, int n, double rate,
                          double semitones, const float *gain) {
    rate = std::clamp(rate, 0.0, kMaxRate);
    setTranspose(semitones);

    feedFraction_ += rate * n;
    const int m = int(std::floor(feedFraction_));
    feedFraction_ -= m;

    const double procBefore = double(streamFed_ - inputLatency_);
    feed(reader, m);
    for (int i = 0; i < n; ++i)
        history_[size_t((outCount_ + i) & historyMask_)] = procBefore + double(m) * i / n;

    float *ins[2] = {inL_.data(), inR_.data()};
    float *outs[2] = {outL_.data(), outR_.data()};
    stretch_.process(ins, m, outs, n);
    for (int i = 0; i < n; ++i) {
        outL[i] += outL_[size_t(i)] * gain[i];
        outR[i] += outR_[size_t(i)] * gain[i];
    }
    outCount_ += n;
}

double StretchVoice::streamToSource(double s) const {
    if (s < 0) s = 0;
    const int64_t k = int64_t(std::floor(s));
    const double f = s - double(k);
    if (k >= streamFed_) return double(feedSource_);
    const Frames a = feedMap_[size_t(k & feedMask_)];
    if (k + 1 < streamFed_) {
        const Frames b = feedMap_[size_t((k + 1) & feedMask_)];
        if (b == a + 1) return double(a) + f;
    }
    return double(a);
}

double StretchVoice::heardPosition() const {
    return streamToSource(history_[size_t((outCount_ - outputLatency_) & historyMask_)]);
}

}  // namespace hdj
