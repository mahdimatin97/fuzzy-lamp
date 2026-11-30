// A DJ deck: transport, cue logic, hot cues, loops, tempo and key.
//
// Every discontinuity (hot-cue jump, loop-out, Direct<->Stretch switch) is rendered as a
// short crossfade between two voice slots, so the deck never clicks. Start/stop use a
// de-click envelope. All methods run on the audio thread between process() calls (the host
// serialises commands into the render loop), so no locking is needed.
#pragma once

#include "Config.h"
#include "Smoothing.h"
#include "Track.h"
#include "Voices.h"

#include <algorithm>
#include <memory>

namespace hdj {

enum class VoiceKind : int { Direct = 0, Stretch = 1 };

class Deck {
public:
    void prepare(double sampleRate);

    // --- track
    void load(std::unique_ptr<Track> track);  // stops playback, resets cues/loops
    void unload();
    bool loaded() const { return track_ != nullptr; }
    double durationSeconds() const { return track_ ? double(track_->frames) / sampleRate_ : 0.0; }

    // --- transport
    void play();
    void pause();
    void togglePlay();
    void cueDown();  // CDJ-style CUE button (press)
    void cueUp();    // CUE button release
    void seekSeconds(double seconds);
    bool playing() const { return playing_ && !pendingStop_; }
    bool audible() const { return playing_; }
    bool cuePreviewing() const { return cuePreviewing_; }
    double positionSeconds() const { return heardPosition() / sampleRate_; }
    double cueSeconds() const { return double(cuePoint_) / sampleRate_; }

    // --- hot cues
    void hotCue(int index);  // set when empty, otherwise jump there and play
    void setHotCue(int index, double seconds);
    void clearHotCue(int index);
    double hotCueSeconds(int index) const;  // -1 when unset

    // --- loops
    void loopIn();
    void loopOut();
    void loopExit();
    void reloop();
    void setLoop(double startSeconds, double endSeconds, bool activate);
    void scaleLoop(double factor);  // 0.5 = halve, 2 = double
    bool loopActive() const { return reader_.loop().active; }
    double loopStartSeconds() const;
    double loopEndSeconds() const;

    // --- tempo / key
    void setTempoRatio(double ratio);    // 1.0 = original tempo (pitch fader)
    void setPitchBend(double amount);    // temporary offset, e.g. +0.04 while nudging
    void setKeyShift(double semitones);  // key shift / transpose, independent of tempo
    void setKeyLock(bool on);            // on = tempo changes keep pitch (master tempo)
    double tempoRatio() const { return tempoTarget_; }
    double keyShift() const { return semitones_; }
    bool keyLock() const { return keyLock_; }
    VoiceKind activeVoice() const { return cur_.kind; }
    double effectiveRate() const { return rate_; }

    // --- scratch (jog wheel in vinyl mode): while active the deck follows the platter. The
    // rate is signed (negative = backwards) and the direct voice is used, like real vinyl.
    void scratchBegin();
    void scratchRate(double rate);  // source frames per output frame, -4..4
    void scratchEnd();
    bool scratching() const { return scratching_; }

    // --- key-lock quality: 0 = high, 1 = eco (lower CPU). Switched with a crossfade.
    void setStretchQuality(int q);
    int stretchQuality() const { return stretchQuality_; }
    double stretchLatencySeconds() const;

    // --- beat grid (constant tempo): bpm <= 0 clears it
    void setBeatGrid(double bpm, double firstBeatSeconds);
    bool hasBeatGrid() const { return gridBpm_ > 0 && track_ != nullptr; }
    double gridBpm() const { return gridBpm_; }
    double gridFirstBeatSeconds() const { return gridFirst_ / sampleRate_; }
    double beatLengthFrames() const { return gridBpm_ > 0 ? 60.0 * sampleRate_ / gridBpm_ : 0.0; }
    double beatsAt(double frame) const { return (frame - gridFirst_) / beatLengthFrames(); }
    double heardBeats() const { return hasBeatGrid() ? beatsAt(heardPosition()) : 0.0; }
    // --- quantize: cue / hot cue / loop points snap to beats; hot-cue jumps keep the beat phase
    void setQuantize(bool on) { quantize_ = on; }
    bool quantize() const { return quantize_; }
    void loopBeats(double beats);  // auto loop of `beats` starting at the current beat
    void beatJump(double beats);   // jump +/- beats keeping the phase (moves an active loop too)
    // --- sync support (driven by Engine)
    void setSyncTempo(double ratio) { tempoTarget_ = std::clamp(ratio, 0.5, 2.0); }
    void setSyncBend(double b) { syncBend_ = b; }
    double syncBend() const { return syncBend_; }
    void phaseJump(double beats);  // seamless jump by a fraction of a beat (phase alignment)

    // --- stems (vocals 0, drums 1, bass 2, other 3)
    Track *track() { return track_.get(); }
    void stemsAttached();                 // stems of the loaded track are filled and ready
    void setStemsEnabled(bool on);         // play from stems (crossfaded switch) or the original mix
    void setStemGain(int stem, float g);   // 0..1, smoothed
    bool stemsReady() const { return track_ && track_->stemsReady; }
    bool stemsEnabled() const { return stemsEnabled_; }
    float stemGain(int s) const { return (s >= 0 && s < Track::kStems) ? stemTarget_[s] : 0.0f; }

    // Renders and ADDS n (<= kMaxBlock) frames into outL/outR.
    void process(float *outL, float *outR, int n);

private:
    struct VoiceRef {
        VoiceKind kind = VoiceKind::Direct;
        int index = 0;
    };
    double heardPosition() const;
    double voicePosition(VoiceRef v) const;
    VoiceKind desiredVoice() const;
    double stretchSemitones() const;
    void renderVoice(VoiceRef v, float *outL, float *outR, int n, const float *gain);
    // Starts a new voice at `pos`; if audio is playing the old voice is crossfaded out.
    void startVoice(VoiceKind kind, Frames pos, int fadeFrames);
    void requestJump(Frames target, bool keepPlaying);
    void onLoopChanged();
    void stopNow(Frames parkAt);
    void maintainStretchQuality();
    Frames quantizeFrame(Frames f) const;  // nearest beat when quantize is on and a grid exists
    void renderChunk(float *outL, float *outR, int n);
    Frames secondsToFrames(double s) const;
    Frames clampFrame(Frames f) const;

    double sampleRate_ = 48000.0;
    std::unique_ptr<Track> track_;
    TrackReader reader_;
    DirectVoice direct_[2];
    StretchVoice stretch_[2];
    VoiceRef cur_, old_;
    bool fading_ = false;
    int fadePos_ = 0, fadeLen_ = 1;
    int jumpFade_ = 240, switchFade_ = 960;

    // Transport
    bool playing_ = false;      // producing audio (includes the stop fade)
    bool pendingStop_ = false;  // fading out towards a stop
    Frames stopTarget_ = -1;    // where to park after the fade (-1 = where playback ends up)
    Frames parked_ = 0;         // position while stopped
    LinearRamp envelope_;

    // Cue
    Frames cuePoint_ = 0;
    bool cuePreviewing_ = false;
    bool playLatched_ = false;
    Frames hotCues_[kNumHotCues];

    // Tempo & key
    double tempoTarget_ = 1.0, bend_ = 0.0, rate_ = 1.0;
    double semitones_ = 0.0;
    bool keyLock_ = true;

    // Scratch
    bool scratching_ = false, scratchWasPlaying_ = false;
    double scratchRate_ = 0.0;
    int stretchQuality_ = 0;

    // Beat grid / sync
    double gridBpm_ = 0.0, gridFirst_ = 0.0;  // first beat in frames
    bool quantize_ = false;
    double syncBend_ = 0.0;

    // Stems
    bool stemsEnabled_ = false;
    float stemTarget_[Track::kStems] = {1, 1, 1, 1};
    float stemCurrent_[Track::kStems] = {1, 1, 1, 1};

    float gainCur_[kMaxBlock];
    float gainOld_[kMaxBlock];
};

}  // namespace hdj
