#include "hdj/Deck.h"

#include <algorithm>
#include <cmath>

namespace hdj {

namespace {
constexpr double kMinTempo = 0.5, kMaxTempo = 2.0;
constexpr double kMaxTotalRate = 2.5;
constexpr double kRateEpsilon = 1.0e-6;
}  // namespace

void Deck::prepare(double sampleRate) {
    sampleRate_ = sampleRate;
    for (auto &s : stretch_) s.prepare(sampleRate);
    envelope_.setLength(int(0.004 * sampleRate));  // 4 ms start/stop de-click
    jumpFade_ = int(0.005 * sampleRate);            // 5 ms crossfade for jumps
    switchFade_ = int(0.020 * sampleRate);          // 20 ms crossfade for Direct<->Stretch
    sincInterpolator();                             // build the table off the hot path
    for (auto &h : hotCues_) h = -1;
}

// ------------------------------------------------------------------ track

void Deck::load(std::unique_ptr<Track> track) {
    stopNow(0);
    track_ = std::move(track);
    reader_.setTrack(track_.get());
    reader_.loop() = LoopRegion{};
    cuePoint_ = 0;
    for (auto &h : hotCues_) h = -1;
    cur_ = VoiceRef{};
    gridBpm_ = 0;
    gridFirst_ = 0;
    syncBend_ = 0;
    reader_.setStemsEnabled(stemsEnabled_);
}

void Deck::unload() {
    stopNow(0);
    reader_.setTrack(nullptr);
    reader_.loop() = LoopRegion{};
    track_.reset();
    for (auto &h : hotCues_) h = -1;
    cuePoint_ = 0;
}

Frames Deck::secondsToFrames(double s) const { return Frames(std::llround(s * sampleRate_)); }

Frames Deck::clampFrame(Frames f) const {
    if (!track_) return 0;
    return std::clamp<Frames>(f, 0, track_->frames);
}

// ------------------------------------------------------------------ voices

VoiceKind Deck::desiredVoice() const {
    if (scratching_) return VoiceKind::Direct;  // vinyl: signed rate, no stretching
    // Sync's tiny phase corrections (<= 2 %) never force a voice switch on their own.
    const double total = tempoTarget_ * (1.0 + bend_);
    const bool stretchNeeded =
        (keyLock_ && std::fabs(total - 1.0) > kRateEpsilon) || std::fabs(semitones_) > kRateEpsilon;
    return stretchNeeded ? VoiceKind::Stretch : VoiceKind::Direct;
}

double Deck::stretchSemitones() const {
    // With key lock off the deck behaves like vinyl: pitch follows speed, plus any key shift.
    return semitones_ + (keyLock_ ? 0.0 : 12.0 * std::log2(std::max(rate_, 1.0e-3)));
}

double Deck::voicePosition(VoiceRef v) const {
    return v.kind == VoiceKind::Direct ? direct_[v.index].position() : stretch_[v.index].heardPosition();
}

double Deck::heardPosition() const { return playing_ ? voicePosition(cur_) : double(parked_); }

void Deck::startVoice(VoiceKind kind, Frames pos, int fadeFrames) {
    // Pick a slot of the requested kind that is not the current voice nor the fading one.
    VoiceRef nv{kind, 0};
    auto busy = [&](int i) {
        return (playing_ && cur_.kind == kind && cur_.index == i) || (fading_ && old_.kind == kind && old_.index == i);
    };
    if (busy(0)) nv.index = 1;
    if (busy(nv.index)) nv.index = (playing_ && cur_.kind == kind) ? 1 - cur_.index : 0;  // drop fading voice

    if (kind == VoiceKind::Direct)
        direct_[nv.index].setPosition(double(pos));
    else
        stretch_[nv.index].start(reader_, pos, rate_, stretchSemitones());

    if (playing_) {
        old_ = cur_;
        fading_ = true;
        fadePos_ = 0;
        fadeLen_ = std::max(1, fadeFrames);
    } else {
        fading_ = false;
    }
    cur_ = nv;
}

void Deck::renderVoice(VoiceRef v, float *outL, float *outR, int n, const float *gain) {
    if (v.kind == VoiceKind::Direct)
        direct_[v.index].render(reader_, outL, outR, n, rate_, gain);
    else
        stretch_[v.index].render(reader_, outL, outR, n, rate_, stretchSemitones(), gain);
}

// ------------------------------------------------------------------ transport

void Deck::stopNow(Frames parkAt) {
    playing_ = false;
    pendingStop_ = false;
    stopTarget_ = -1;
    fading_ = false;
    cuePreviewing_ = false;
    playLatched_ = false;
    scratching_ = false;
    parked_ = clampFrame(parkAt);
    envelope_.snap(0.0f);
}

void Deck::play() {
    if (!track_) return;
    if (cuePreviewing_) {  // PLAY while holding CUE: keep playing after release
        playLatched_ = true;
        return;
    }
    if (pendingStop_) {  // cancel a stop that is still fading out
        pendingStop_ = false;
        if (stopTarget_ >= 0) startVoice(desiredVoice(), stopTarget_, jumpFade_);
        stopTarget_ = -1;
        envelope_.rampTo(1.0f);
        return;
    }
    if (playing_) return;
    if (parked_ >= track_->frames) return;
    rate_ = std::clamp(tempoTarget_ * (1.0 + bend_), 0.0, kMaxTotalRate);  // no stale smoothing from a stop
    startVoice(desiredVoice(), parked_, 0);
    playing_ = true;
    envelope_.snap(0.0f);
    envelope_.rampTo(1.0f);
}

void Deck::pause() {
    if (!playing_ || pendingStop_) return;
    cuePreviewing_ = false;
    playLatched_ = false;
    pendingStop_ = true;
    stopTarget_ = -1;
    envelope_.rampTo(0.0f);
}

void Deck::togglePlay() {
    if (playing()) pause();
    else play();
}

void Deck::requestJump(Frames target, bool keepPlaying) {
    target = clampFrame(target);
    if (!playing_) {
        parked_ = target;
        return;
    }
    if (pendingStop_) {
        stopTarget_ = target;
        return;
    }
    if (keepPlaying) {
        startVoice(desiredVoice(), target, jumpFade_);
    } else {
        pendingStop_ = true;
        stopTarget_ = target;
        envelope_.rampTo(0.0f);
    }
}

void Deck::cueDown() {
    if (!track_) return;
    if (playing()) {
        if (!cuePreviewing_) requestJump(cuePoint_, false);  // back-cue: return to cue and stop
        return;
    }
    if (pendingStop_) return;
    if (parked_ != cuePoint_) {  // paused elsewhere: set a new cue point here
        cuePoint_ = quantizeFrame(parked_);
        parked_ = cuePoint_;
        return;
    }
    // paused on the cue point: preview while held
    play();
    cuePreviewing_ = true;
    playLatched_ = false;
}

void Deck::cueUp() {
    if (!cuePreviewing_) return;
    cuePreviewing_ = false;
    if (!playLatched_) requestJump(cuePoint_, false);
    playLatched_ = false;
}

void Deck::seekSeconds(double seconds) {
    if (!track_) return;
    requestJump(secondsToFrames(seconds), true);
}

// ------------------------------------------------------------------ hot cues

void Deck::hotCue(int index) {
    if (!track_ || index < 0 || index >= kNumHotCues) return;
    if (hotCues_[index] < 0) {
        hotCues_[index] = clampFrame(quantizeFrame(Frames(std::llround(heardPosition()))));
        return;
    }
    if (cuePreviewing_) playLatched_ = true;
    if (!playing_) {
        parked_ = hotCues_[index];
        play();
    } else {
        Frames target = hotCues_[index];
        if (quantize_ && hasBeatGrid()) {
            // keep the running beat phase: land on the cue's beat at the same offset into the beat
            const double heard = heardPosition();
            const double beat = beatLengthFrames();
            const double offset = heard - (gridFirst_ + std::round(beatsAt(heard)) * beat);
            target = clampFrame(Frames(std::llround(double(target) + offset)));
        }
        requestJump(target, true);
        if (pendingStop_) play();
    }
}

void Deck::setHotCue(int index, double seconds) {
    if (!track_ || index < 0 || index >= kNumHotCues) return;
    hotCues_[index] = clampFrame(secondsToFrames(seconds));
}

void Deck::clearHotCue(int index) {
    if (index >= 0 && index < kNumHotCues) hotCues_[index] = -1;
}

double Deck::hotCueSeconds(int index) const {
    if (index < 0 || index >= kNumHotCues || hotCues_[index] < 0) return -1.0;
    return double(hotCues_[index]) / sampleRate_;
}

// ------------------------------------------------------------------ loops

namespace {
Frames minLoopFrames(double sr) { return std::max<Frames>(TrackReader::kSpliceFrames * 2, Frames(0.01 * sr)); }
}  // namespace

double Deck::loopStartSeconds() const {
    const auto &L = reader_.loop();
    return L.start < 0 ? -1.0 : double(L.start) / sampleRate_;
}
double Deck::loopEndSeconds() const {
    const auto &L = reader_.loop();
    return L.end < 0 ? -1.0 : double(L.end) / sampleRate_;
}

void Deck::onLoopChanged() {
    if (!playing_ || pendingStop_) return;
    const LoopRegion &L = reader_.loop();
    const Frames hp = Frames(std::llround(heardPosition()));
    Frames target = hp;
    if (L.active && L.valid() && hp >= L.end) target = L.start + ((hp - L.end) % L.length());
    // A stretch voice has already consumed ~100 ms of input ahead of what is heard, under the
    // old loop settings, so it is restarted at the heard position (crossfaded, inaudible).
    const bool restart = target != hp || cur_.kind == VoiceKind::Stretch;
    if (restart) startVoice(desiredVoice(), target, jumpFade_);
}

void Deck::loopIn() {
    if (!track_) return;
    auto &L = reader_.loop();
    const bool wasActive = L.active;
    L.start = clampFrame(quantizeFrame(Frames(std::llround(heardPosition()))));
    L.end = -1;
    L.active = false;
    if (wasActive) onLoopChanged();
}

void Deck::loopOut() {
    if (!track_) return;
    auto &L = reader_.loop();
    if (L.start < 0) return;
    Frames end = clampFrame(Frames(std::llround(heardPosition())));
    if (quantize_ && hasBeatGrid()) {
        end = quantizeFrame(end);
        if (end <= L.start) end = L.start + Frames(std::llround(beatLengthFrames()));
    }
    if (end - L.start < minLoopFrames(sampleRate_)) return;
    L.end = end;
    L.active = true;
    onLoopChanged();
}

void Deck::loopExit() {
    auto &L = reader_.loop();
    if (!L.active) return;
    L.active = false;
    onLoopChanged();
}

void Deck::reloop() {
    auto &L = reader_.loop();
    if (!track_ || !L.valid()) return;
    L.active = true;
    requestJump(L.start, true);
}

void Deck::setLoop(double startSeconds, double endSeconds, bool activate) {
    if (!track_) return;
    auto &L = reader_.loop();
    const Frames s = clampFrame(secondsToFrames(startSeconds));
    const Frames e = clampFrame(secondsToFrames(endSeconds));
    if (e - s < minLoopFrames(sampleRate_)) return;
    L.start = s;
    L.end = e;
    L.active = activate;
    onLoopChanged();
}

void Deck::scaleLoop(double factor) {
    auto &L = reader_.loop();
    if (!track_ || !L.valid() || factor <= 0) return;
    const Frames len = std::max(minLoopFrames(sampleRate_), Frames(std::llround(double(L.length()) * factor)));
    L.end = clampFrame(L.start + len);
    if (L.active) onLoopChanged();
}

// ------------------------------------------------------------------ beat grid

void Deck::setBeatGrid(double bpm, double firstBeatSeconds) {
    if (!(bpm > 0) || bpm > 999) {
        gridBpm_ = 0;
        return;
    }
    gridBpm_ = bpm;
    gridFirst_ = firstBeatSeconds * sampleRate_;
}

Frames Deck::quantizeFrame(Frames f) const {
    if (!quantize_ || !hasBeatGrid()) return f;
    const double beat = beatLengthFrames();
    return clampFrame(Frames(std::llround(gridFirst_ + std::round((double(f) - gridFirst_) / beat) * beat)));
}

void Deck::loopBeats(double beats) {
    if (!hasBeatGrid() || beats <= 0) return;
    const double beat = beatLengthFrames();
    const double heard = heardPosition();
    // Auto loops start on the current beat (or exactly here when quantize is off).
    const double start = quantize_ ? gridFirst_ + std::floor(beatsAt(heard) + 1e-6) * beat : heard;
    auto &L = reader_.loop();
    L.start = clampFrame(Frames(std::llround(start)));
    L.end = clampFrame(Frames(std::llround(start + beats * beat)));
    if (L.end - L.start < minLoopFrames(sampleRate_)) return;
    L.active = true;
    onLoopChanged();
}

void Deck::beatJump(double beats) {
    if (!hasBeatGrid() || !track_) return;
    const double delta = beats * beatLengthFrames();
    auto &L = reader_.loop();
    if (L.active && L.valid()) {
        L.start = clampFrame(Frames(std::llround(double(L.start) + delta)));
        L.end = clampFrame(Frames(std::llround(double(L.end) + delta)));
    }
    requestJump(Frames(std::llround(heardPosition() + delta)), true);
}

void Deck::phaseJump(double beats) {
    if (!playing() || !hasBeatGrid()) return;
    requestJump(Frames(std::llround(heardPosition() + beats * beatLengthFrames())), true);
}

// ------------------------------------------------------------------ stems

void Deck::stemsAttached() {
    if (!track_) return;
    track_->stemsReady = true;
    if (stemsEnabled_) setStemsEnabled(true);
}

void Deck::setStemsEnabled(bool on) {
    stemsEnabled_ = on;
    const bool was = reader_.stemsActive();
    reader_.setStemsEnabled(on);
    // The stretch voice has consumed audio ahead of the playhead: restart (crossfaded) so the
    // switch between mix and stems is heard immediately and without a click.
    if (was != reader_.stemsActive() && playing_ && !pendingStop_)
        startVoice(desiredVoice(), Frames(std::llround(heardPosition())), jumpFade_);
}

void Deck::setStemGain(int stem, float g) {
    if (stem >= 0 && stem < Track::kStems) stemTarget_[stem] = std::clamp(g, 0.0f, 1.0f);
}

// ------------------------------------------------------------------ tempo & key

void Deck::setTempoRatio(double ratio) { tempoTarget_ = std::clamp(ratio, kMinTempo, kMaxTempo); }
void Deck::setPitchBend(double amount) { bend_ = std::clamp(amount, -0.5, 0.5); }
void Deck::setKeyShift(double semitones) { semitones_ = std::clamp(semitones, -12.0, 12.0); }
void Deck::setKeyLock(bool on) { keyLock_ = on; }

// ------------------------------------------------------------------ scratch

void Deck::scratchBegin() {
    if (!track_ || scratching_) return;
    scratching_ = true;
    scratchWasPlaying_ = playing();
    scratchRate_ = 0.0;  // a hand on the platter holds the record
    cuePreviewing_ = false;
    playLatched_ = false;
    if (pendingStop_) {
        pendingStop_ = false;
        if (stopTarget_ >= 0) startVoice(VoiceKind::Direct, stopTarget_, jumpFade_);
        stopTarget_ = -1;
        envelope_.rampTo(1.0f);
    } else if (!playing_) {
        rate_ = 0.0;
        startVoice(VoiceKind::Direct, parked_, 0);
        playing_ = true;
        envelope_.snap(0.0f);
        envelope_.rampTo(1.0f);
    }
}

void Deck::scratchRate(double rate) { scratchRate_ = std::clamp(rate, -4.0, 4.0); }

void Deck::scratchEnd() {
    if (!scratching_) return;
    scratching_ = false;
    if (!scratchWasPlaying_) pause();  // released while stopped: stay where the hand left it
    // else: the platter spins back up to the tempo (rate smoothing) and the voice switches
    // back to stretch if key lock needs it.
}

// ------------------------------------------------------------------ key-lock quality

void Deck::setStretchQuality(int q) { stretchQuality_ = std::clamp(q, 0, 1); }

double Deck::stretchLatencySeconds() const {
    const auto &s = stretch_[cur_.kind == VoiceKind::Stretch ? cur_.index : 0];
    return double(s.inputLatency() + s.outputLatency()) / sampleRate_;
}

void Deck::maintainStretchQuality() {
    for (int i = 0; i < 2; ++i) {
        if (stretch_[i].quality() == stretchQuality_) continue;
        const bool inUse = (playing_ && cur_.kind == VoiceKind::Stretch && cur_.index == i) ||
                           (fading_ && old_.kind == VoiceKind::Stretch && old_.index == i);
        if (!inUse) stretch_[i].prepare(sampleRate_, stretchQuality_);  // one-off reconfiguration
    }
    // The audible voice still uses the old preset: crossfade into the reconfigured slot.
    if (playing_ && !pendingStop_ && !fading_ && cur_.kind == VoiceKind::Stretch &&
        stretch_[cur_.index].quality() != stretchQuality_)
        startVoice(VoiceKind::Stretch, Frames(std::llround(heardPosition())), switchFade_);
}

// ------------------------------------------------------------------ render

void Deck::renderChunk(float *outL, float *outR, int n) {
    for (int i = 0; i < n; ++i) {
        const float e = envelope_.next();
        if (fading_) {
            const float t = float(fadePos_ + i + 1) / float(fadeLen_);
            const float w = 0.5f - 0.5f * std::cos(float(M_PI) * std::min(t, 1.0f));
            gainCur_[i] = e * w;
            gainOld_[i] = e * (1.0f - w);
        } else {
            gainCur_[i] = e;
        }
    }
    renderVoice(cur_, outL, outR, n, gainCur_);
    if (fading_) {
        renderVoice(old_, outL, outR, n, gainOld_);
        fadePos_ += n;
        if (fadePos_ >= fadeLen_) fading_ = false;
    }
}

void Deck::process(float *outL, float *outR, int n) {
    if (!track_ || n <= 0) return;
    maintainStretchQuality();
    // stem gains glide (~15 ms) per block
    {
        const float k = 1.0f - std::exp(-float(n) / (0.015f * float(sampleRate_)));
        for (int s = 0; s < Track::kStems; ++s) {
            stemCurrent_[s] += (stemTarget_[s] - stemCurrent_[s]) * k;
            if (std::fabs(stemTarget_[s] - stemCurrent_[s]) < 1e-4f) stemCurrent_[s] = stemTarget_[s];
        }
        reader_.setStemGains(stemCurrent_);
    }
    if (!playing_) return;

    // Smooth tempo changes (pitch fader, bend) over ~20 ms; the platter follows a scratching
    // hand much faster (~6 ms) and may run backwards.
    const double target = scratching_ ? scratchRate_ : std::clamp(tempoTarget_ * (1.0 + bend_ + syncBend_), 0.0, kMaxTotalRate);
    const double tau = scratching_ ? 0.006 : 0.02;
    rate_ += (target - rate_) * (1.0 - std::exp(-double(n) / (tau * sampleRate_)));
    if (std::fabs(target - rate_) < 1.0e-7) rate_ = target;

    // Switch between bit-exact/vinyl playback and key-locked stretching when needed.
    if (!fading_ && !pendingStop_ && desiredVoice() != cur_.kind)
        startVoice(desiredVoice(), Frames(std::llround(heardPosition())), scratching_ ? jumpFade_ : switchFade_);

    int done = 0;
    while (done < n && playing_) {
        int chunk = n - done;
        if (envelope_.ramping()) chunk = std::min(chunk, envelope_.remaining());
        if (fading_) chunk = std::min(chunk, fadeLen_ - fadePos_);
        chunk = std::max(chunk, 1);
        renderChunk(outL + done, outR + done, chunk);
        done += chunk;

        if (pendingStop_ && !envelope_.ramping()) {
            const Frames park = stopTarget_ >= 0 ? stopTarget_ : Frames(std::llround(heardPosition()));
            stopNow(park);
        } else if (scratching_) {
            // the hand can pull the record back to the start, not before it
            if (cur_.kind == VoiceKind::Direct && direct_[cur_.index].position() < 0.0) direct_[cur_.index].setPosition(0.0);
        } else if (!reader_.loop().active && heardPosition() >= double(track_->frames)) {
            stopNow(track_->frames);  // end of track
        }
    }
}

}  // namespace hdj
