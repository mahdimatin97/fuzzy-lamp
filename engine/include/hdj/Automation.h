// Sample-accurate parameter automation, executed inside the audio callback.
//
// The Smart Transition engine (Phase 5) turns a transition plan into lanes: "move parameter
// P of channel C from v0 to v1 between engine frames F0 and F1 with curve K". Lanes write the
// same mixer parameters a DJ moves by hand. A manual move of a parameter cancels every lane
// on that parameter (manual takeover — the DJ always wins).
#pragma once

#include <cstdint>

namespace hdj {

enum class AutomationCurve : int { Linear = 0, SCurve = 1, Step = 2 };

class Automation {
public:
    static constexpr int kMaxLanes = 128;
    static constexpr int kGlobal = -1;  // channel value for global parameters

    // Returns false when the lane table is full or the lane is invalid.
    bool add(int param, int channel, double startFrame, double endFrame, float v0, float v1, AutomationCurve curve);
    void cancel(int param, int channel);  // param 0 = every parameter of that channel; channel ignored for globals
    void cancelAll();
    bool empty() const { return count_ == 0; }
    // Bitmask (1 << param) of parameters with pending/running lanes for a channel (globals included).
    uint32_t automatedMask(int channel) const;

    // Applies all lanes due at `frame` through `apply(param, channel, value)`; finished lanes
    // apply their end value once and are released.
    template <class Apply>
    void evaluate(double frame, Apply &&apply) {
        if (!count_) return;
        for (auto &l : lanes_) {
            if (!l.used || frame < l.start) continue;
            float v;
            if (l.curve == AutomationCurve::Step || frame >= l.end) {
                v = l.v1;
            } else {
                float t = float((frame - l.start) / (l.end - l.start));
                if (l.curve == AutomationCurve::SCurve) t = t * t * (3.0f - 2.0f * t);
                v = l.v0 + (l.v1 - l.v0) * t;
            }
            apply(l.param, l.channel, v);
            if (frame >= l.end) {
                l.used = false;
                --count_;
            }
        }
    }

private:
    struct Lane {
        bool used = false;
        int param = 0, channel = 0;
        double start = 0, end = 0;
        float v0 = 0, v1 = 0;
        AutomationCurve curve = AutomationCurve::Linear;
    };
    Lane lanes_[kMaxLanes];
    int count_ = 0;
};

}  // namespace hdj
