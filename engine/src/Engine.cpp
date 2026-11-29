#include "hdj/Engine.h"

#include <algorithm>
#include <cstring>

namespace hdj {

Engine::Engine(double sampleRate) : sampleRate_(sampleRate) {
    for (auto &d : decks_) d.prepare(sampleRate);
    mixer_.prepare(sampleRate);
}

void Engine::process(float *const *out, int numChannels, int frames) {
    int offset = 0;
    while (offset < frames) {
        const int n = std::min(kMaxBlock, frames - offset);
        float *dl[kNumDecks], *dr[kNumDecks];
        for (int d = 0; d < kNumDecks; ++d) {
            dl[d] = deckBuf_[d][0];
            dr[d] = deckBuf_[d][1];
            std::memset(dl[d], 0, sizeof(float) * size_t(n));
            std::memset(dr[d], 0, sizeof(float) * size_t(n));
            decks_[d].process(dl[d], dr[d], n);
        }
        float *ol = numChannels > 0 ? out[0] + offset : nullptr;
        float *or_ = numChannels > 1 ? out[1] + offset : nullptr;
        float scratchL[kMaxBlock], scratchR[kMaxBlock];
        mixer_.process(dl, dr, ol ? ol : scratchL, or_ ? or_ : scratchR, n);
        // Headphone cue bus (channels 2/3) is implemented in Phase 2; silent until then.
        for (int c = 2; c < numChannels; ++c) std::memset(out[c] + offset, 0, sizeof(float) * size_t(n));
        offset += n;
    }
    framesProcessed_ += uint64_t(frames);
}

}  // namespace hdj
