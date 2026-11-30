// Beat-synced DJ effects unit (one per channel, post-fader).
//
//   ON     engages the effect (send effects keep their tails after OFF — "trails")
//   WET    depth / wet amount 0..1
//   PARAM  effect-specific 0..1 (feedback, decay, drive, cutoff, …)
//   BEATS  time division in beats (delay time, LFO period, repeat length)
//
// The beat length follows the deck's tempo (grid BPM × rate) every block.
#pragma once

#include "Echo.h"
#include "Filters.h"
#include "Smoothing.h"

#include <cstdint>
#include <vector>

namespace hdj {

enum class FxType : int {
    Echo = 0,
    Reverb = 1,
    Delay = 2,
    Flanger = 3,
    Phaser = 4,
    BeatRepeat = 5,
    Roll = 6,
    Noise = 7,
    Filter = 8,
    Distortion = 9,
    Transient = 10,
};
constexpr int kFxTypes = 11;

class FxUnit {
public:
    void prepare(double sampleRate);
    void setType(FxType t);
    void setOn(bool on);
    void setWet(float w) { wetTarget_ = w < 0 ? 0 : w > 1 ? 1 : w; }
    void setParam(float p) { param_ = p < 0 ? 0 : p > 1 ? 1 : p; }
    void setBeats(float b) { beats_ = b < 1.0f / 32 ? 1.0f / 32 : b > 32 ? 32 : b; }
    void setBeatSeconds(double s) { beatSec_ = s; }
    FxType type() const { return type_; }
    bool on() const { return on_; }
    float wet() const { return wetTarget_; }
    float param() const { return param_; }
    float beats() const { return beats_; }
    void process(float *l, float *r, int n);

private:
    void processEchoDelay(float *l, float *r, int n, bool pingPong);
    void processReverb(float *l, float *r, int n);
    void processModulated(float *l, float *r, int n, bool flanger);
    void processRepeat(float *l, float *r, int n, bool roll);
    void processNoise(float *l, float *r, int n);
    void processDistortion(float *l, float *r, int n);
    void processTransient(float *l, float *r, int n);
    void resetState();

    double sr_ = 48000, beatSec_ = 0.5;
    FxType type_ = FxType::Echo, pendingType_ = FxType::Echo;
    bool on_ = false, switching_ = false;
    float wetTarget_ = 0.5f, param_ = 0.5f, beats_ = 0.5f;
    SmoothedValue mix_;  // 0..1: effect engaged × wet (inserts) / input gate (sends)
    SmoothedValue wetS_;

    // delay / echo
    std::vector<float> dl_, dr_;
    int dSize_ = 0, dWrite_ = 0;
    double dTime_ = 0;
    float dampL_ = 0, dampR_ = 0;
    // reverb (8-line FDN)
    static constexpr int kLines = 8;
    std::vector<float> line_[kLines];
    int lineLen_[kLines] = {}, linePos_[kLines] = {};
    float lineLp_[kLines] = {};
    std::vector<float> pre_;
    int prePos_ = 0;
    // modulation (flanger / phaser)
    double lfo_ = 0;
    float apStateL_[6] = {}, apStateR_[6] = {};
    float fbL_ = 0, fbR_ = 0;
    // beat repeat / roll
    std::vector<float> rl_, rr_;
    int rLen_ = 0, rRec_ = 0, rPlay_ = 0;
    float rGain_ = 1;
    bool rCapturing_ = false;
    // noise
    uint32_t seed_ = 0x1234567u;
    DjFilter noiseFilter_, filter_;
    // transient
    float envFast_ = 0, envSlow_ = 0;
};

}  // namespace hdj
