// Playback "voices": the two ways a deck can turn track samples into audio.
//
//  DirectVoice  — reads the track directly. Bit-exact at 1.0x; at other rates it
//                 resamples with a windowed-sinc interpolator, so tempo and pitch
//                 move together ("vinyl" mode, key lock off).
//  StretchVoice — Signalsmith Stretch phase-vocoder time-stretch / pitch-shift.
//                 Tempo and key are independent (key lock, key shift, transpose).
//
// The deck chooses a voice and crossfades between them when the choice changes.
#pragma once

#include "Config.h"
#include "Track.h"

#include <signalsmith-stretch/signalsmith-stretch.h>

#include <vector>

namespace hdj {

class DirectVoice {
public:
    void setPosition(double pos) { pos_ = pos; }
    double position() const { return pos_; }
    // Renders n frames at `rate` (source frames per output frame), ADDING `gain`-weighted
    // audio to out. `gainStart`..`gainEnd` is ramped linearly over the block.
    void render(const TrackReader &reader, float *outL, float *outR, int n, double rate, const float *gain);

private:
    double pos_ = 0.0;
};

class StretchVoice {
public:
    // quality 0 = high (120 ms blocks), 1 = eco (80 ms blocks: ~27 % less CPU, slightly less smooth bass).
    // Allocates: call outside the steady-state render path.
    void prepare(double sampleRate, int quality = 0);
    int quality() const { return quality_; }
    // Restart output at source position `pos` with zero perceived latency (uses Signalsmith's
    // outputSeek pre-roll), so play/cue/hot-cue are instant even though the STFT has latency.
    void start(const TrackReader &reader, Frames pos, double rate, double semitones);
    void render(const TrackReader &reader, float *outL, float *outR, int n, double rate, double semitones,
                const float *gain);
    // Source position (frames) of the sample that will be heard next.
    double heardPosition() const;
    Frames feedSource() const { return feedSource_; }
    int inputLatency() const { return inputLatency_; }
    int outputLatency() const { return outputLatency_; }

private:
    void setTranspose(double semitones);
    int feed(const TrackReader &reader, int count);  // fills inBuf_ with `count` frames, returns count
    double streamToSource(double streamPos) const;

    signalsmith::stretch::SignalsmithStretch<float> stretch_{0x484a44L};
    double sampleRate_ = 48000.0;
    int quality_ = 0;
    int inputLatency_ = 0, outputLatency_ = 0;
    double currentSemitones_ = 1.0e9;

    // Input stream bookkeeping: every frame fed to the stretcher gets a stream index;
    // feedMap_ maps stream index -> source frame so loops/jumps are tracked exactly.
    Frames feedSource_ = 0;      // next source frame to feed
    int64_t streamFed_ = 0;      // number of frames fed since start()
    double feedFraction_ = 0.0;  // fractional input frames carried between blocks
    std::vector<Frames> feedMap_;
    int64_t feedMask_ = 0;

    // Output history: processing stream position at each output sample. The audio heard
    // at output sample o was processed at history_[o - outputLatency].
    std::vector<double> history_;
    int64_t historyMask_ = 0;
    int64_t outCount_ = 0;

    std::vector<float> inL_, inR_, outL_, outR_;
};

}  // namespace hdj
