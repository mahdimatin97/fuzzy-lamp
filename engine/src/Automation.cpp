#include "hdj/Automation.h"

namespace hdj {

bool Automation::add(int param, int channel, double startFrame, double endFrame, float v0, float v1,
                     AutomationCurve curve) {
    if (param <= 0 || param >= 32 || endFrame < startFrame) return false;
    for (auto &l : lanes_) {
        if (l.used) continue;
        l = Lane{true, param, channel, startFrame, endFrame, v0, v1, curve};
        ++count_;
        return true;
    }
    return false;
}

void Automation::cancel(int param, int channel) {
    for (auto &l : lanes_) {
        if (!l.used) continue;
        const bool paramMatch = param == 0 || l.param == param;
        const bool channelMatch = l.channel == kGlobal || l.channel == channel;
        if (paramMatch && channelMatch) {
            l.used = false;
            --count_;
        }
    }
}

void Automation::cancelAll() {
    for (auto &l : lanes_) l.used = false;
    count_ = 0;
}

uint32_t Automation::automatedMask(int channel) const {
    uint32_t m = 0;
    for (const auto &l : lanes_)
        if (l.used && (l.channel == kGlobal || l.channel == channel)) m |= 1u << l.param;
    return m;
}

}  // namespace hdj
