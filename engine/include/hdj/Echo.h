// Tempo-synced stereo echo (post-fader channel effect). Used by the "Echo Out" transition and
// the Phase 7 effects section. The send controls how much of the channel enters the delay; the
// tail keeps ringing after the send or the fader closes, which is what makes an echo-out work.
#pragma once

#include "Smoothing.h"

#include <vector>

namespace hdj {

class TempoEcho {
public:
    void prepare(double sampleRate, double maxSeconds = 4.0);
    void setSend(float s);          // 0..1
    void setFeedback(float f);      // 0..0.95
    void setDelaySeconds(double s);  // follows tempo; glides to avoid zipper noise
    float send() const { return sendTarget_; }
    float feedback() const { return fbTarget_; }
    bool active() const { return !silent_ || sendTarget_ > 0.0f; }
    // Adds the echo of (l, r) to (l, r) in place.
    void process(float *l, float *r, int n);

private:
    double sampleRate_ = 48000;
    std::vector<float> bufL_, bufR_;
    int size_ = 0, write_ = 0;
    double delay_ = 0.375 * 48000, delayTarget_ = 0.375 * 48000;
    float sendTarget_ = 0, fbTarget_ = 0.55f;
    SmoothedValue send_, fb_;
    float dampL_ = 0, dampR_ = 0, dampCoef_ = 0.3f;
    int quietSamples_ = 0;
    bool silent_ = true;
};

}  // namespace hdj
