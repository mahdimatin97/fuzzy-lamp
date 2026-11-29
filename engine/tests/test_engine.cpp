// HYBRID DJ PRO — engine acceptance tests (offline, sample-accurate, no sound card needed).
// Each test renders real engine output and measures it. Rendered audio is written to the
// output directory passed as argv[1] so it can be listened to.

#include "TestUtil.h"

#include <cstring>
#include <sys/stat.h>

using namespace hdj;
using namespace hdjtest;

namespace {
constexpr double SR = 48000.0;
std::string outDir = "test-output";

void save(const char *name, const Stereo &s) { writeWav(outDir + "/" + name + ".wav", s, int(SR)); }

double freqOf(const Stereo &s, double fromSec, double toSec, double lo, double hi) {
    const size_t a = size_t(fromSec * SR), b = size_t(toSec * SR);
    return dominantFrequency(s.l.data() + a, b - a, SR, lo, hi);
}
double powerAt(const Stereo &s, double fromSec, double toSec, double hz) {
    const size_t a = size_t(fromSec * SR), b = size_t(toSec * SR);
    return goertzelPower(s.l.data() + a, b - a, hz, SR);
}

// ----------------------------------------------------------------------------- tests

void testTwoDecksSimultaneous() {  // ACCEPTANCE TEST 1 + TEST 10
    Engine e(SR);
    e.deck(0).load(sineTrack(SR, 10, 440));
    e.deck(1).load(sineTrack(SR, 10, 660));
    e.deck(0).play();
    e.deck(1).play();
    Stereo out = render(e, 3.0);
    save("t1_two_decks", out);
    const double pA = powerAt(out, 1, 3, 440), pB = powerAt(out, 1, 3, 660), pN = powerAt(out, 1, 3, 550);
    CHECK(pA > 1e-3 && pB > 1e-3, "both tones must be present (A=%g B=%g)", pA, pB);
    CHECK(std::fabs(10 * std::log10(pA / pB)) < 0.5, "A and B balanced at centre crossfader (%.2f dB)",
          10 * std::log10(pA / pB));
    CHECK(pA > pN * 1e4, "mix is clean (no energy between tones) A=%g noise=%g", pA, pN);
    CHECK(std::fabs(e.deck(0).positionSeconds() - 3.0) < 0.01 && std::fabs(e.deck(1).positionSeconds() - 3.0) < 0.01,
          "both decks advanced 3 s (A=%.4f B=%.4f)", e.deck(0).positionSeconds(), e.deck(1).positionSeconds());
}

void testUnityIsBitExact() {
    Engine e(SR);
    auto t = sineTrack(SR, 4, 1000, 0.25f);
    std::vector<float> ref(t->left, t->left + t->frames);
    e.deck(0).load(std::move(t));
    e.mixer().setCrossfader(-1);  // A only, cos(0) = 1
    e.deck(0).play();
    Stereo out = render(e, 2.0);
    // Skip the 4 ms de-click fade-in and the limiter look-ahead delay.
    const int delay = e.mixer().limiter().latencyFrames();
    double maxErr = 0;
    for (size_t i = 10000; i < 90000; ++i) maxErr = std::max(maxErr, double(std::fabs(out.l[i] - ref[i - size_t(delay)])));
    CHECK(maxErr < 1e-6, "direct voice at 1.0x is bit-exact (max err %g)", maxErr);
    CHECK(e.deck(0).activeVoice() == VoiceKind::Direct, "unity tempo uses the direct voice");
}

void testTempoWithoutPitch() {  // ACCEPTANCE TEST 2
    for (double tempo : {0.92, 1.08, 1.25}) {
        Engine e(SR);
        e.deck(1).load(sineTrack(SR, 20, 440));
        e.mixer().setCrossfader(1);
        e.deck(1).setKeyLock(true);
        e.deck(1).setTempoRatio(tempo);
        e.deck(1).play();
        Stereo out = render(e, 4.0);
        if (tempo == 1.25) save("t2_tempo_125_keylock", out);
        const double f = freqOf(out, 1.0, 4.0, 350, 600);
        CHECK(std::fabs(f - 440) < 1.0, "tempo %.2f keeps pitch at 440 Hz (got %.2f)", tempo, f);
        const double pos = e.deck(1).positionSeconds();
        CHECK(std::fabs(pos - 4.0 * tempo) < 0.01, "tempo %.2f advances %.3f s in 4 s (got %.4f)", tempo, 4 * tempo, pos);
        CHECK(e.deck(1).activeVoice() == VoiceKind::Stretch, "key-locked tempo change uses the stretch voice");
    }
}

void testVinylMode() {
    Engine e(SR);
    e.deck(1).load(sineTrack(SR, 20, 440));
    e.mixer().setCrossfader(1);
    e.deck(1).setKeyLock(false);
    e.deck(1).setTempoRatio(1.1);
    e.deck(1).play();
    Stereo out = render(e, 3.0);
    const double f = freqOf(out, 1.0, 3.0, 350, 600);
    CHECK(std::fabs(f - 484) < 1.0, "key lock off: pitch follows tempo, 440*1.1=484 Hz (got %.2f)", f);
    CHECK(std::fabs(e.deck(1).positionSeconds() - 3.3) < 0.01, "vinyl tempo 1.1 advances 3.3 s (got %.4f)",
          e.deck(1).positionSeconds());
}

void testKeyWithoutTempo() {  // ACCEPTANCE TEST 3
    for (double semis : {-5.0, -1.0, 1.0, 2.0, 3.0, 7.0, 12.0}) {
        Engine e(SR);
        e.deck(1).load(sineTrack(SR, 20, 440));
        e.mixer().setCrossfader(1);
        e.deck(1).setKeyShift(semis);
        e.deck(1).play();
        Stereo out = render(e, 4.0);
        if (semis == 2.0) save("t3_key_plus2", out);
        const double expected = 440 * std::pow(2.0, semis / 12);
        const double f = freqOf(out, 1.0, 4.0, expected - 60, expected + 60);
        const double cents = 1200 * std::log2(f / expected);
        // Signalsmith Stretch's intrinsic accuracy on a pure sine is ~±10 cents (docs/LIMITATIONS.md).
        CHECK(std::fabs(cents) <= 10, "key shift %+.0f st -> %.2f Hz (got %.2f, %+.1f cents)", semis, expected, f, cents);
        CHECK(std::fabs(e.deck(1).positionSeconds() - 4.0) < 0.01, "key shift keeps tempo (pos %.4f, want 4.0)",
              e.deck(1).positionSeconds());
    }
}

void testTempoAndKeyIndependent() {
    Engine e(SR);
    e.deck(0).load(sineTrack(SR, 20, 440));
    e.mixer().setCrossfader(-1);
    e.deck(0).setTempoRatio(0.9);
    e.deck(0).setKeyShift(-3);
    e.deck(0).play();
    Stereo out = render(e, 4.0);
    const double expected = 440 * std::pow(2.0, -3.0 / 12);
    const double f = freqOf(out, 1.0, 4.0, 300, 500);
    CHECK(std::fabs(f - expected) < 1.0, "tempo 0.9 + key -3: %.2f Hz (got %.2f)", expected, f);
    CHECK(std::fabs(e.deck(0).positionSeconds() - 3.6) < 0.01, "tempo 0.9 advances 3.6 s (got %.4f)",
          e.deck(0).positionSeconds());
}

// Position reported by the deck must match what is actually heard, even through the
// stretcher's ~120 ms latency. Clicks every 0.5 s in the source are located in the output
// and compared to the reported position at that moment.
void testStretchPositionTracking() {
    for (double tempo : {1.0, 1.2}) {
        Engine e(SR);
        auto track = makeTrack(SR, 30, [](double t, int) {
            const double ph = std::fmod(t, 0.5);
            return ph < 0.002 ? float(0.8 * std::sin(2 * M_PI * 2000 * ph)) : 0.0f;
        });
        e.deck(0).load(std::move(track));
        e.mixer().setCrossfader(-1);
        e.deck(0).setKeyShift(tempo == 1.0 ? 1.0 : 0.0);  // force the stretch voice at 1.0 too
        e.deck(0).setTempoRatio(tempo);
        e.deck(0).play();
        std::vector<double> posAt;
        Stereo out = render(e, 6.0, 128, [&](double) { posAt.push_back(e.deck(0).positionSeconds()); });
        const int limiterDelay = e.mixer().limiter().latencyFrames();
        // find click onsets in output
        int matched = 0;
        double worst = 0;
        size_t i = size_t(0.3 * SR);
        while (i < out.size()) {
            if (std::fabs(out.l[i]) > 0.05) {
                const size_t onsetOut = i - size_t(limiterDelay);
                const double reported = posAt[onsetOut / 128] + double(onsetOut % 128) * tempo / SR;
                const double nearestClick = std::round(reported / 0.5) * 0.5;
                worst = std::max(worst, std::fabs(reported - nearestClick));
                ++matched;
                i += size_t(0.3 * SR);
            } else {
                ++i;
            }
        }
        CHECK(matched >= 8, "found clicks in output (%d)", matched);
        CHECK(worst < 0.004, "tempo %.1f: reported position matches heard audio within 4 ms (worst %.2f ms)", tempo,
              worst * 1000);
    }
}

void testCrossfader() {  // ACCEPTANCE TEST 5 (engine side)
    Engine e(SR);
    e.deck(0).load(sineTrack(SR, 20, 440));
    e.deck(1).load(sineTrack(SR, 20, 660));
    e.deck(0).play();
    e.deck(1).play();
    double xf = -1;
    Stereo out = render(e, 6.0, 128, [&](double t) {
        // sweep A -> B over seconds 1..5
        xf = std::clamp((t - 1.0) / 4.0 * 2.0 - 1.0, -1.0, 1.0);
        e.mixer().setCrossfader(float(xf));
    });
    save("t5_crossfader_sweep", out);
    const double a0 = powerAt(out, 0.2, 0.9, 440), b0 = powerAt(out, 0.2, 0.9, 660);
    const double a1 = powerAt(out, 5.2, 5.9, 440), b1 = powerAt(out, 5.2, 5.9, 660);
    CHECK(a0 > 1e-3 && b0 < a0 * 1e-6, "crossfader left: only A (A=%g B=%g)", a0, b0);
    CHECK(b1 > 1e-3 && a1 < b1 * 1e-6, "crossfader right: only B (A=%g B=%g)", a1, b1);
    // During the sweep the summed power should stay roughly constant (constant-power curve).
    const double am = powerAt(out, 2.8, 3.2, 440), bm = powerAt(out, 2.8, 3.2, 660);
    CHECK(std::fabs(10 * std::log10((am + bm) / a0)) < 1.0, "constant power through the sweep (%.2f dB)",
          10 * std::log10((am + bm) / a0));
    CHECK(maxSecondDiff(out.l, 1000, out.size()) < 0.01, "sweep is click-free (max d2 %g)",
          maxSecondDiff(out.l, 1000, out.size()));
}

void testJumpsAreClickFree() {
    Engine e(SR);
    // A low tone so any discontinuity stands out in the second difference.
    e.deck(0).load(sineTrack(SR, 30, 110, 0.8f));
    e.mixer().setCrossfader(-1);
    e.deck(0).setHotCue(0, 7.3712);
    e.deck(0).setHotCue(1, 2.1);
    e.deck(0).play();
    int step = 0;
    Stereo out = render(e, 4.0, 128, [&](double t) {
        if (step == 0 && t >= 1.0) { e.deck(0).hotCue(0); ++step; }
        if (step == 1 && t >= 2.0) { e.deck(0).setTempoRatio(1.06); ++step; }  // direct -> stretch
        if (step == 2 && t >= 2.5) { e.deck(0).hotCue(1); ++step; }           // jump in stretch mode
        if (step == 3 && t >= 3.0) { e.deck(0).setTempoRatio(1.0); ++step; }   // stretch -> direct
    });
    save("t_jumps_declick", out);
    const float smooth = float(0.8 * std::pow(2 * M_PI * 110 * 1.06 / SR, 2)) * 1.5f;
    const float worst = maxSecondDiff(out.l, 2000, out.size());
    CHECK(worst < std::max(smooth * 4, 0.002f), "hot cue jumps and voice switches are click-free (max d2 %g)", worst);
    CHECK(std::fabs(e.deck(0).positionSeconds() - (2.1 + 0.5 * 1.06 + 1.0)) < 0.02,
          "position after jumps is correct (%.4f)", e.deck(0).positionSeconds());
}

void testCueBehaviour() {
    Engine e(SR);
    e.deck(0).load(sineTrack(SR, 30, 440));
    Deck &d = e.deck(0);
    d.seekSeconds(5.0);
    d.cueDown(); d.cueUp();  // paused away from cue -> sets cue at 5.0
    CHECK(std::fabs(d.cueSeconds() - 5.0) < 1e-6, "CUE while paused sets the cue point (%.3f)", d.cueSeconds());
    d.cueDown();  // paused on cue: preview while held
    render(e, 0.5);
    CHECK(d.playing() && d.cuePreviewing(), "holding CUE previews");
    d.cueUp();
    render(e, 0.05);
    CHECK(!d.playing() && std::fabs(d.positionSeconds() - 5.0) < 1e-6, "releasing CUE returns to cue (%.4f)",
          d.positionSeconds());
    d.play();
    render(e, 1.0);
    CHECK(d.playing() && d.positionSeconds() > 5.9, "PLAY plays from cue (%.3f)", d.positionSeconds());
    d.cueDown(); d.cueUp();
    render(e, 0.05);
    CHECK(!d.playing() && std::fabs(d.positionSeconds() - 5.0) < 1e-6, "CUE while playing = back-cue (%.4f)",
          d.positionSeconds());
    // Preview latched by PLAY
    d.cueDown();
    d.play();
    d.cueUp();
    render(e, 0.5);
    CHECK(d.playing(), "PLAY during CUE preview keeps playing after release");
}

void testLoops() {
    for (double tempo : {1.0, 1.15}) {
        Engine e(SR);
        e.deck(0).load(sineTrack(SR, 30, 220));
        e.mixer().setCrossfader(-1);
        Deck &d = e.deck(0);
        d.setTempoRatio(tempo);
        d.seekSeconds(1.0);
        d.loopIn();
        d.play();
        bool outDone = false;
        double minPos = 1e9, maxPos = -1;
        Stereo out = render(e, 5.0, 128, [&](double t) {
            if (!outDone && d.positionSeconds() >= 1.5) { d.loopOut(); outDone = true; }
            if (t > 1.0) { minPos = std::min(minPos, d.positionSeconds()); maxPos = std::max(maxPos, d.positionSeconds()); }
        });
        CHECK(d.loopActive(), "loop active");
        CHECK(minPos >= 0.999 && maxPos <= 1.5 + 0.004, "tempo %.2f: playback stays inside loop [%.4f, %.4f]", tempo,
              minPos, maxPos);
        const float worst = maxSecondDiff(out.l, 2000, out.size());
        CHECK(worst < 0.003, "tempo %.2f: loop wraps are click-free (max d2 %g)", tempo, worst);
        d.scaleLoop(0.5);
        render(e, 1.0);
        CHECK(d.positionSeconds() >= 0.999 && d.positionSeconds() <= 1.25 + 0.004, "halved loop (%.4f)",
              d.positionSeconds());
        d.loopExit();
        render(e, 1.0);
        CHECK(d.positionSeconds() > 1.6, "loop exit continues playback past the loop (%.4f)", d.positionSeconds());
        if (tempo == 1.15) save("t_loops_stretch", out);
    }
}

void testEmergencyCut() {
    Engine e(SR);
    e.deck(0).load(sineTrack(SR, 10, 440, 0.8f));
    e.mixer().setCrossfader(-1);
    e.deck(0).play();
    bool cut = false;
    size_t cutAt = 0;
    Stereo out = render(e, 1.0, 128, [&](double t) {
        if (!cut && t >= 0.5) {
            e.mixer().channel(0).setMute(true);
            cut = true;
            cutAt = size_t(std::llround(t * SR)) + size_t(e.mixer().limiter().latencyFrames());
        }
    });
    CHECK(peak(out, cutAt + size_t(0.004 * SR)) < 1e-6, "emergency cut silences within 4 ms (peak %g)",
          peak(out, cutAt + size_t(0.004 * SR)));
    CHECK(maxSecondDiff(out.l, 1000, out.size()) < 0.01, "emergency cut is click-free");
    CHECK(e.deck(0).playing(), "deck keeps playing under the cut (can be un-muted in place)");
}

void testLimiterPreventsClipping() {
    Engine e(SR);
    e.deck(0).load(sineTrack(SR, 10, 100, 1.0f));
    e.deck(1).load(sineTrack(SR, 10, 150, 1.0f));
    e.mixer().setMasterLevel(1.0f);  // +3.9 dB
    e.deck(0).play();
    e.deck(1).play();
    Stereo out = render(e, 2.0);
    save("t_limiter", out);
    CHECK(e.mixer().clipped(), "bus was driven over 0 dBFS (pre-limiter)");
    CHECK(peak(out) <= dbToGain(-0.3f) + 1e-6f, "master never exceeds -0.3 dBFS (peak %g)", peak(out));
    CHECK(e.mixer().limiter().minGain() < 0.5f, "limiter engaged (min gain %g)", e.mixer().limiter().minGain());
}

void testEndOfTrackStops() {
    Engine e(SR);
    e.deck(0).load(sineTrack(SR, 1.0, 440));
    e.deck(0).play();
    render(e, 1.5);
    CHECK(!e.deck(0).playing(), "deck stops at end of track");
    CHECK(std::fabs(e.deck(0).positionSeconds() - 1.0) < 1e-3, "parked at end (%.4f)", e.deck(0).positionSeconds());
}

void testBlockSizeIndependence() {
    // Hosts use different buffer sizes (WebAudio 128, ASIO 64..2048): output must not depend on it.
    auto run = [](int block) {
        Engine e(SR);
        e.deck(0).load(sineTrack(SR, 10, 440));
        e.deck(0).setTempoRatio(1.07);
        e.deck(0).play();
        return render(e, 2.0, block);
    };
    Stereo a = run(128), b = run(1000);
    double diff = 0;
    for (size_t i = 0; i < a.size(); ++i) diff = std::max(diff, double(std::fabs(a.l[i] - b.l[i])));
    CHECK(diff < 0.02, "render is block-size independent (max diff %g)", diff);
}

}  // namespace

int main(int argc, char **argv) {
    if (argc > 1) outDir = argv[1];
    ::mkdir(outDir.c_str(), 0755);
    struct T { const char *name; void (*fn)(); } tests[] = {
        {"TEST 1/10: two decks play simultaneously into a real mix", testTwoDecksSimultaneous},
        {"unity playback is bit-exact", testUnityIsBitExact},
        {"TEST 2: BPM change without pitch change (key lock)", testTempoWithoutPitch},
        {"vinyl mode (key lock off)", testVinylMode},
        {"TEST 3: key change without tempo change", testKeyWithoutTempo},
        {"tempo and key are independent", testTempoAndKeyIndependent},
        {"heard position is latency-compensated", testStretchPositionTracking},
        {"TEST 5: crossfader blend", testCrossfader},
        {"hot cue jumps / voice switches are click-free", testJumpsAreClickFree},
        {"CDJ cue behaviour", testCueBehaviour},
        {"loops (direct + stretch)", testLoops},
        {"emergency cut", testEmergencyCut},
        {"limiter prevents clipping", testLimiterPreventsClipping},
        {"end of track", testEndOfTrackStops},
        {"block-size independence", testBlockSizeIndependence},
    };
    for (auto &t : tests) {
        const int before = failures();
        std::printf("• %s\n", t.name);
        t.fn();
        std::printf("  %s\n", failures() == before ? "ok" : "FAILED");
    }
    std::printf("\n%d checks, %d failures\n", checks(), failures());
    return failures() == 0 ? 0 : 1;
}
