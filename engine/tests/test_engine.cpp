// HYBRID DJ PRO — engine acceptance tests (offline, sample-accurate, no sound card needed).
// Each test renders real engine output and measures it. Rendered audio is written to the
// output directory passed as argv[1] so it can be listened to.

#include "TestUtil.h"
#include "hdj/Protocol.h"

#include <array>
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
    // The deck itself is bit-exact at 1.0x. (The mixer's isolator EQ is an all-pass when flat:
    // level-transparent but not sample-identical, like analogue/digital DJ mixers.)
    Deck d;
    d.prepare(SR);
    auto t = sineTrack(SR, 4, 1000, 0.25f);
    std::vector<float> ref(t->left, t->left + t->frames);
    d.load(std::move(t));
    d.play();
    std::vector<float> l(96000, 0.0f), r(96000, 0.0f);
    for (size_t i = 0; i < l.size(); i += 128) d.process(&l[i], &r[i], 128);
    double maxErr = 0;
    for (size_t i = 400; i < l.size(); ++i) maxErr = std::max(maxErr, double(std::fabs(l[i] - ref[i])));
    CHECK(maxErr == 0.0, "direct voice at 1.0x is bit-exact (max err %g)", maxErr);
    CHECK(d.activeVoice() == VoiceKind::Direct, "unity tempo uses the direct voice");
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


// ============================================================================ Phase 2: mixer

struct Render4 { Stereo master, phones; };
Render4 render4(Engine &e, double seconds, const std::function<void(double)> &each = nullptr) {
    const size_t total = size_t(seconds * SR);
    Render4 r;
    for (auto *s : {&r.master, &r.phones}) { s->l.resize(total); s->r.resize(total); }
    for (size_t done = 0; done < total; done += 128) {
        const int n = int(std::min<size_t>(128, total - done));
        if (each) each(double(done) / SR);
        float *outs[4] = {r.master.l.data() + done, r.master.r.data() + done, r.phones.l.data() + done, r.phones.r.data() + done};
        e.process(outs, 4, n);
    }
    return r;
}

std::unique_ptr<Track> threeTones(double seconds) {
    return makeTrack(SR, seconds, [](double t, int) {
        return float(0.2 * (std::sin(2 * M_PI * 60 * t) + std::sin(2 * M_PI * 1000 * t) + std::sin(2 * M_PI * 10000 * t)));
    });
}

// Level (dB) of 60 Hz / 1 kHz / 10 kHz after the strip, relative to the same tones with a flat strip.
std::array<double, 3> stripResponse(const std::function<void(Engine &)> &setup) {
    auto measure = [](const std::function<void(Engine &)> &fn) {
        Engine e(SR);
        e.deck(0).load(threeTones(10));
        e.mixer().setCrossfader(-1);
        fn(e);
        e.deck(0).play();
        Stereo o = render(e, 2.0);
        return std::array<double, 3>{powerAt(o, 1, 2, 60), powerAt(o, 1, 2, 1000), powerAt(o, 1, 2, 10000)};
    };
    auto ref = measure([](Engine &) {});
    auto got = measure(setup);
    std::array<double, 3> db{};
    for (int i = 0; i < 3; ++i) db[i] = 10 * std::log10(std::max(got[i], 1e-30) / ref[i]);
    return db;
}

void testEqFlatIsTransparent() {
    Engine e(SR);
    e.deck(0).load(threeTones(10));
    e.mixer().setCrossfader(-1);
    e.deck(0).play();
    Stereo o = render(e, 2.0);
    // Each tone has amplitude 0.2 at the source: compare absolute levels.
    for (double hz : {60.0, 250.0, 1000.0, 2500.0, 10000.0}) {
        Engine e2(SR);
        e2.deck(0).load(sineTrack(SR, 10, hz, 0.2f));
        e2.mixer().setCrossfader(-1);
        e2.deck(0).play();
        Stereo o2 = render(e2, 1.5);
        const double rmsOut = rms(o2.l, size_t(0.5 * SR), o2.size());
        const double db = 20 * std::log10(rmsOut / (0.2 / std::sqrt(2.0)));
        CHECK(std::fabs(db) < 0.1, "flat EQ passes %.0f Hz at unity (%.3f dB)", hz, db);
    }
    (void)o;
}

void testEqKills() {
    auto low = stripResponse([](Engine &e) { e.setMixerParam(7, 0, -60, true); });
    CHECK(low[0] < -40 && std::fabs(low[1]) < 1.0 && std::fabs(low[2]) < 0.5, "LOW kill: 60 Hz %.1f dB, 1k %.1f, 10k %.1f", low[0], low[1], low[2]);
    auto mid = stripResponse([](Engine &e) { e.setMixerParam(8, 0, -60, true); });
    CHECK(mid[1] < -25 && std::fabs(mid[0]) < 0.5 && std::fabs(mid[2]) < 1.0, "MID kill: 1k %.1f dB, 60 Hz %.1f, 10k %.1f", mid[1], mid[0], mid[2]);
    auto high = stripResponse([](Engine &e) { e.setMixerParam(9, 0, -60, true); });
    CHECK(high[2] < -35 && std::fabs(high[0]) < 0.5 && std::fabs(high[1]) < 1.0, "HIGH kill: 10k %.1f dB, 60 Hz %.1f, 1k %.1f", high[2], high[0], high[1]);
    auto boost = stripResponse([](Engine &e) { e.setMixerParam(7, 0, 6, true); });
    CHECK(std::fabs(boost[0] - 6) < 0.5, "LOW +6 dB boosts 60 Hz by %.2f dB", boost[0]);
    auto trim = stripResponse([](Engine &e) { e.setMixerParam(6, 0, -6, true); });
    CHECK(std::fabs(trim[1] + 6) < 0.1 && std::fabs(trim[0] + 6) < 0.1, "TRIM -6 dB (%.2f / %.2f)", trim[0], trim[1]);
}

void testFilter() {
    auto lp = stripResponse([](Engine &e) { e.setMixerParam(10, 0, -0.7f, true); });
    CHECK(lp[2] < -40 && lp[0] > -1.5, "LPF at -0.7: 10k %.1f dB, 60 Hz %.1f dB", lp[2], lp[0]);
    auto hp = stripResponse([](Engine &e) { e.setMixerParam(10, 0, 0.7f, true); });
    CHECK(hp[0] < -40 && hp[2] > -1.5, "HPF at +0.7: 60 Hz %.1f dB, 10k %.1f dB", hp[0], hp[2]);
    auto off = stripResponse([](Engine &e) { e.setMixerParam(10, 0, 0.01f, true); });
    CHECK(std::fabs(off[0]) < 0.01 && std::fabs(off[1]) < 0.01 && std::fabs(off[2]) < 0.01, "filter centre detent is bypass");
    // Full sweep LP -> HP and back must be click-free.
    Engine e(SR);
    e.deck(0).load(sineTrack(SR, 20, 220, 0.5f));
    e.mixer().setCrossfader(-1);
    e.deck(0).play();
    Stereo o = render(e, 4.0, 128, [&](double t) {
        const float x = float(std::sin(2 * M_PI * t / 4.0));  // -> +1 -> 0 -> -1 -> 0
        e.setMixerParam(10, 0, x, true);
    });
    save("p2_filter_sweep", o);
    const float worst = maxSecondDiff(o.l, 2000, o.size());
    CHECK(worst < 0.01, "filter sweep is click-free (max d2 %g)", worst);
}

void testCrossfaderCurvesAndAssign() {
    Engine e(SR);
    auto &m = e.mixer();
    m.setCrossfader(0);
    m.setCrossfaderCurve(CrossfaderCurve::Smooth);
    CHECK(std::fabs(m.crossfaderGain(Assign::A) - 0.7071f) < 1e-3, "smooth curve -3 dB at centre");
    m.setCrossfaderCurve(CrossfaderCurve::Linear);
    CHECK(std::fabs(m.crossfaderGain(Assign::B) - 0.5f) < 1e-3, "linear curve -6 dB at centre");
    m.setCrossfaderCurve(CrossfaderCurve::Sharp);
    CHECK(m.crossfaderGain(Assign::A) == 1.0f && m.crossfaderGain(Assign::B) == 1.0f, "sharp curve: both full at centre");
    m.setCrossfader(0.9f);  // 95% of travel from A to B
    CHECK(m.crossfaderGain(Assign::A) == 1.0f, "sharp curve: A still full at 95%% travel");
    m.setCrossfader(1.0f);
    CHECK(m.crossfaderGain(Assign::A) == 0.0f && m.crossfaderGain(Assign::Thru) == 1.0f, "sharp curve cuts at the end; THRU ignores crossfader");
}

void testHeadphoneCue() {
    Engine e(SR);
    e.deck(0).load(sineTrack(SR, 10, 440));
    e.deck(1).load(sineTrack(SR, 10, 660));
    e.mixer().setCrossfader(1);                  // audience hears only B
    e.setMixerParam(1, 0, 0.0f, true);           // A fader down
    e.setMixerParam(11, 0, 1.0f, true);          // CUE on A
    e.setMixerParam(15, 0, 0.0f, true);          // phones = cue only
    e.deck(0).play();
    e.deck(1).play();
    Render4 r = render4(e, 2.0);
    save("p2_phones_cue_A", r.phones);
    const size_t a = size_t(SR), b = size_t(2 * SR);
    auto pw = [&](const Stereo &s, double hz) { return goertzelPower(s.l.data() + a, b - a, hz, SR); };
    CHECK(pw(r.phones, 440) > 1e-3 && pw(r.phones, 660) < 1e-9, "phones hear deck A (pre-fader) only");
    CHECK(pw(r.master, 660) > 1e-3 && pw(r.master, 440) < 1e-9, "master carries only deck B (A not leaking)");
    e.setMixerParam(15, 0, 1.0f, true);          // phones = master
    Render4 r2 = render4(e, 1.0);
    const size_t c = size_t(0.5 * SR), d = size_t(SR);
    CHECK(goertzelPower(r2.phones.l.data() + c, d - c, 660, SR) > 1e-3 && goertzelPower(r2.phones.l.data() + c, d - c, 440, SR) < 1e-9,
          "CUE/MASTER knob at master: phones hear the master mix");
}

// ACCEPTANCE TEST 6 at engine level: a bass swap scheduled on the automation clock.
void testBassSwapAutomation() {
    Engine e(SR);
    // Deck A: 50 Hz bass + 3 kHz hats; deck B: 80 Hz bass + 5 kHz hats.
    e.deck(0).load(makeTrack(SR, 20, [](double t, int) { return float(0.3 * std::sin(2 * M_PI * 50 * t) + 0.1 * std::sin(2 * M_PI * 3000 * t)); }));
    e.deck(1).load(makeTrack(SR, 20, [](double t, int) { return float(0.3 * std::sin(2 * M_PI * 80 * t) + 0.1 * std::sin(2 * M_PI * 5000 * t)); }));
    e.mixer().setCrossfader(0);
    e.setMixerParam(7, 1, -60, true);  // incoming deck B starts with its bass killed
    e.deck(0).play();
    e.deck(1).play();
    const double swap = 2.0 * SR;  // "downbeat" at 2 s
    auto &au = e.automation();
    CHECK(au.add(7, 0, swap, swap, 0, -60, AutomationCurve::Step), "schedule A bass out");
    CHECK(au.add(7, 1, swap, swap, -60, 0, AutomationCurve::Step), "schedule B bass in");
    CHECK(au.add(3, Automation::kGlobal, swap, swap + 2 * SR, 0, 1, AutomationCurve::SCurve), "schedule crossfade to B");
    Stereo o = render(e, 5.0);
    save("p2_bass_swap", o);
    auto pw = [&](double from, double to, double hz) { return powerAt(o, from, to, hz); };
    CHECK(pw(1.0, 1.9, 50) > 1e-3 && pw(1.0, 1.9, 80) < pw(1.0, 1.9, 50) * 1e-3, "before swap: only A's bass");
    CHECK(pw(2.1, 3.0, 80) > 1e-3 && pw(2.1, 3.0, 50) < pw(2.1, 3.0, 80) * 1e-3, "after swap: only B's bass");
    CHECK(pw(1.0, 1.9, 5000) > 1e-4 && pw(2.1, 3.0, 3000) > 1e-4, "highs of both decks overlap during the blend");
    CHECK(pw(4.2, 5.0, 3000) < pw(4.2, 5.0, 5000) * 1e-4, "after the crossfade only deck B remains");
    CHECK(au.empty(), "finished lanes are released");
    // Low-frequency overlap check: never both basses at full level in the same 50 ms window.
    bool overlap = false;
    for (double t = 1.0; t < 3.0; t += 0.05)
        if (pw(t, t + 0.05, 50) > 1e-3 && pw(t, t + 0.05, 80) > 1e-3) overlap = true;
    CHECK(!overlap, "no window where both basses play at full level");
}

void testManualTakeover() {
    Engine e(SR);
    e.automation().add(3, Automation::kGlobal, 0, SR * 4, -1, 1, AutomationCurve::Linear);
    render(e, 1.0);
    CHECK(std::fabs(e.mixer().crossfader() - (-0.5f)) < 0.01, "automation moves the crossfader (%.3f at 1 s)", e.mixer().crossfader());
    CHECK(e.automation().automatedMask(0) & (1u << 3), "crossfader reported as automated");
    e.setMixerParam(3, 0, -0.8f, true);  // DJ grabs the crossfader
    render(e, 1.0);
    CHECK(std::fabs(e.mixer().crossfader() + 0.8f) < 1e-6, "manual move cancels automation (stays at %.3f)", e.mixer().crossfader());
    CHECK(e.automation().empty(), "lane removed after takeover");
    // Automating one channel's EQ is not cancelled by touching another channel.
    e.automation().add(7, 1, 0, 1e9, 0, -10, AutomationCurve::Linear);
    e.setMixerParam(7, 0, -3, true);
    CHECK(!e.automation().empty(), "takeover is per parameter and channel");
}

void testAutomationTiming() {
    Engine e(SR);
    const double at = 12345;
    e.automation().add(1, 0, at, at, 1, 0, AutomationCurve::Step);  // fader A to 0 exactly at frame 12345
    e.deck(0).load(sineTrack(SR, 5, 440));
    e.mixer().setCrossfader(-1);
    e.deck(0).play();
    render(e, 0.5);
    CHECK(e.mixer().channel(0).fader() == 0.0f, "step lane applied");
    // Applied within one automation tick (32 frames) of the requested frame: verified via a second engine.
    Engine e2(SR);
    e2.automation().add(1, 0, at, at, 1, 0, AutomationCurve::Step);
    float out0[128], out1[128], z[128];
    float *outs[4] = {out0, out1, z, z};
    double appliedAt = -1;
    for (int f = 0; f < 20000; f += 16) {
        e2.process(outs, 4, 16);
        if (appliedAt < 0 && e2.mixer().channel(0).fader() == 0.0f) appliedAt = double(e2.framesProcessed());
    }
    CHECK(appliedAt >= at && appliedAt - at <= 32, "applied at frame %.0f (requested %.0f)", appliedAt, at);
}

// ============================================================================ Phase 3: tempo/pitch

void testScratchWhilePlaying() {
    Engine e(SR);
    e.deck(0).load(sineTrack(SR, 30, 440));
    e.mixer().setCrossfader(-1);
    Deck &d = e.deck(0);
    d.seekSeconds(2.0);
    d.play();
    render(e, 0.5);
    d.scratchBegin();
    render(e, 0.1);  // hand holds the platter
    const double held = d.positionSeconds();
    render(e, 0.3);
    CHECK(std::fabs(d.positionSeconds() - held) < 0.002, "touching the platter stops the record (%.4f -> %.4f)", held, d.positionSeconds());
    d.scratchRate(-1.0);
    Stereo back = render(e, 0.5);
    CHECK(std::fabs(d.positionSeconds() - (held - 0.5)) < 0.02, "pulling back 1x for 0.5 s rewinds 0.5 s (%.3f)", d.positionSeconds());
    const double fb = dominantFrequency(back.l.data() + 4800, back.size() - 4800, SR, 300, 600);
    CHECK(std::fabs(fb - 440) < 2, "backwards at 1x still sounds at 440 Hz (%.1f)", fb);
    d.scratchRate(2.0);
    const double p0 = d.positionSeconds();
    Stereo fwd = render(e, 0.5);
    CHECK(std::fabs(d.positionSeconds() - (p0 + 1.0)) < 0.03, "forward 2x for 0.5 s advances 1 s (%.3f)", d.positionSeconds() - p0);
    const double ff = dominantFrequency(fwd.l.data() + 4800, fwd.size() - 4800, SR, 600, 1100);
    CHECK(std::fabs(ff - 880) < 3, "2x scratch doubles the pitch like vinyl (%.1f)", ff);
    d.scratchEnd();
    const double p1 = d.positionSeconds();
    render(e, 1.0);
    CHECK(d.playing() && std::fabs(d.positionSeconds() - p1 - 1.0) < 0.02, "release resumes playback at tempo (%.3f s/s)", d.positionSeconds() - p1);
}

void testScratchWhileStopped() {
    Engine e(SR);
    e.deck(0).load(sineTrack(SR, 30, 440));
    Deck &d = e.deck(0);
    d.seekSeconds(5.0);
    d.scratchBegin();
    d.scratchRate(1.0);
    render(e, 0.5);
    CHECK(d.audible() && std::fabs(d.positionSeconds() - 5.5) < 0.02, "scratching a stopped deck moves the audio (%.3f)", d.positionSeconds());
    d.scratchEnd();
    render(e, 0.2);
    CHECK(!d.playing() && std::fabs(d.positionSeconds() - 5.5) < 0.02, "release on a stopped deck stays stopped where the hand left it (%.3f)", d.positionSeconds());
    d.seekSeconds(0.2);
    d.scratchBegin();
    d.scratchRate(-2.0);
    render(e, 0.5);
    CHECK(d.positionSeconds() >= 0.0 && d.positionSeconds() < 0.01, "cannot scratch before the start (%.4f)", d.positionSeconds());
    d.scratchEnd();
}

void testScratchFromKeyLock() {
    Engine e(SR);
    e.deck(0).load(sineTrack(SR, 30, 440));
    e.mixer().setCrossfader(-1);
    Deck &d = e.deck(0);
    d.setTempoRatio(1.1);
    d.play();
    render(e, 0.5);
    CHECK(d.activeVoice() == VoiceKind::Stretch, "key-locked deck uses the stretch voice");
    d.scratchBegin();
    render(e, 0.1);
    CHECK(d.activeVoice() == VoiceKind::Direct, "scratching switches to the direct (vinyl) voice");
    d.scratchEnd();
    Stereo o = render(e, 2.0);
    CHECK(d.activeVoice() == VoiceKind::Stretch, "release returns to key lock");
    const double f = dominantFrequency(o.l.data() + size_t(SR), size_t(SR), SR, 350, 550);
    CHECK(std::fabs(f - 440) < 1.5, "pitch is key-locked again after release (%.2f Hz)", f);
}

void testStretchQualitySwitch() {
    Engine e(SR);
    e.deck(0).load(sineTrack(SR, 30, 220, 0.8f));
    e.mixer().setCrossfader(-1);
    Deck &d = e.deck(0);
    d.setTempoRatio(1.2);
    d.play();
    const double highLatency = d.stretchLatencySeconds();
    bool switched = false;
    Stereo o = render(e, 3.0, 128, [&](double t) {
        if (!switched && t >= 1.0) { d.setStretchQuality(1); switched = true; }
    });
    save("p3_quality_switch", o);
    CHECK(d.stretchQuality() == 1 && std::fabs(d.stretchLatencySeconds() - highLatency) > 0.001,
          "eco preset active (latency %.0f -> %.0f ms)", highLatency * 1000, d.stretchLatencySeconds() * 1000);
    const double f = dominantFrequency(o.l.data() + size_t(2 * SR), size_t(SR), SR, 180, 260);
    CHECK(std::fabs(1200 * std::log2(f / 220)) < 10, "eco keeps the pitch (%.2f Hz)", f);
    CHECK(std::fabs(d.positionSeconds() - 3.0 * 1.2) < 0.02, "no time lost across the switch (%.3f)", d.positionSeconds());
    const float worst = maxSecondDiff(o.l, size_t(0.9 * SR), size_t(1.2 * SR));
    CHECK(worst < 0.01, "quality switch is click-free (max d2 %g)", worst);
}

void testWideTempoRange() {  // ±50 % fader range: 60–200 BPM territory
    for (double tempo : {0.6, 1.5}) {
        Engine e(SR);
        e.deck(0).load(sineTrack(SR, 30, 440));
        e.mixer().setCrossfader(-1);
        e.deck(0).setTempoRatio(tempo);
        e.deck(0).play();
        Stereo o = render(e, 3.0);
        const double f = dominantFrequency(o.l.data() + size_t(SR), size_t(2 * SR), SR, 350, 550);
        CHECK(std::fabs(1200 * std::log2(f / 440)) < 10, "tempo %.1fx keeps pitch (%.2f Hz)", tempo, f);
        CHECK(std::fabs(e.deck(0).positionSeconds() - 3 * tempo) < 0.01, "tempo %.1fx duration exact (%.3f)", tempo, e.deck(0).positionSeconds());
    }
}

// ============================================================================ Phase 4: grid & sync

// Click track: short burst at `hz` on every beat of a `bpm` grid starting at `first`.
std::unique_ptr<Track> clickTrack(double bpm, double first, double hz, double seconds = 40) {
    return makeTrack(SR, seconds, [=](double t, int) {
        const double beat = 60.0 / bpm;
        if (t < first) return 0.0f;
        const double ph = std::fmod(t - first, beat);
        return ph < 0.004 ? float(0.8 * std::sin(2 * M_PI * hz * ph)) : 0.0f;
    });
}

std::vector<double> onsets(const std::vector<float> &x, double thresh = 0.1) {
    std::vector<double> r;
    for (size_t i = 1; i < x.size(); ++i)
        if (std::fabs(x[i]) > thresh) {
            r.push_back(double(i) / SR);
            i += size_t(0.1 * SR);
        }
    return r;
}

// Worst distance (s) from each onset in `a` to the nearest onset in `b`.
double alignment(const std::vector<double> &a, const std::vector<double> &b) {
    double worst = 0;
    for (double t : a) {
        double best = 1e9;
        for (double u : b) best = std::min(best, std::fabs(t - u));
        worst = std::max(worst, best);
    }
    return worst;
}

void testSyncTempoAndPhase() {  // ACCEPTANCE TEST 4
    Engine e(SR);
    e.deck(0).load(clickTrack(124, 0.100, 1000));
    e.deck(1).load(clickTrack(128, 0.350, 3000));
    e.deck(0).setBeatGrid(124, 0.100);
    e.deck(1).setBeatGrid(128, 0.350);
    // A -> master only, B -> headphones only, so each deck's audio can be measured separately.
    e.mixer().setCrossfader(-1);
    e.setMixerParam(11, 1, 1, true);  // CUE B
    e.setMixerParam(15, 0, 0, true);  // phones = cue
    e.deck(0).seekSeconds(3.0);
    e.deck(1).seekSeconds(7.77);      // arbitrary phase
    e.deck(0).play();
    e.deck(1).play();
    render4(e, 1.0);
    CHECK(std::fabs(e.phaseError(1)) < 1e-9, "not synced yet: no correction");
    e.setSync(1, true);
    render4(e, 0.5);
    CHECK(std::fabs(e.deck(1).tempoRatio() - 124.0 / 128.0) < 1e-6, "SYNC matches tempo: B at %.4f (124/128 = %.4f)", e.deck(1).tempoRatio(), 124.0 / 128);
    CHECK(e.isLeader(0) && e.leaderOf(1) == 0, "deck A leads, B follows");
    Render4 r = render4(e, 6.0);
    save("p4_sync_master_A", r.master);
    save("p4_sync_phones_B", r.phones);
    const auto a = onsets(r.master.l), b = onsets(r.phones.l);
    CHECK(a.size() > 8 && b.size() > 8, "clicks found (%zu / %zu)", a.size(), b.size());
    const double worst = alignment(b, a);
    CHECK(worst < 0.003, "B's beats land on A's beats within 3 ms (worst %.2f ms)", worst * 1000);
    CHECK(std::fabs(e.phaseError(1)) < 0.01, "reported phase error %.4f beats", e.phaseError(1));

    // Leader tempo change: follower stays locked.
    e.deck(0).setTempoRatio(1.04);
    render4(e, 3.0);
    Render4 r2 = render4(e, 4.0);
    CHECK(std::fabs(e.deck(1).tempoRatio() - 124.0 * 1.04 / 128.0) < 1e-6, "follower tracks leader tempo change");
    const double worst2 = alignment(onsets(r2.phones.l), onsets(r2.master.l));
    CHECK(worst2 < 0.004, "still phase-locked after leader tempo change (worst %.2f ms)", worst2 * 1000);
    CHECK(e.deck(1).activeVoice() == VoiceKind::Stretch, "follower keeps its pitch (key lock / stretch)");

    // Un-sync keeps the matched tempo and removes corrections.
    e.setSync(1, false);
    render4(e, 0.2);
    CHECK(e.deck(1).syncBend() == 0.0 && std::fabs(e.deck(1).tempoRatio() - 124.0 * 1.04 / 128.0) < 1e-6, "sync off keeps the tempo, no more corrections");
}

void testSyncOnPlayAndOctave() {
    Engine e(SR);
    e.deck(0).load(clickTrack(87, 0.0, 1000));
    e.deck(1).load(clickTrack(174, 0.21, 3000));
    e.deck(0).setBeatGrid(87, 0.0);
    e.deck(1).setBeatGrid(174, 0.21);
    e.mixer().setCrossfader(-1);
    e.setMixerParam(11, 1, 1, true);
    e.setMixerParam(15, 0, 0, true);
    e.deck(0).play();
    render4(e, 2.0);
    e.setSync(1, true);  // B stopped while syncing: aligns the moment it starts
    e.deck(1).seekSeconds(5.123);
    e.deck(1).play();
    render4(e, 0.5);
    CHECK(std::fabs(e.deck(1).tempoRatio() - 1.0) < 1e-6, "174 BPM syncs to 87 BPM as double time (tempo %.4f)", e.deck(1).tempoRatio());
    Render4 r = render4(e, 4.0);
    // every A click (87) must coincide with a B click (174)
    const double worst = alignment(onsets(r.master.l), onsets(r.phones.l));
    CHECK(worst < 0.003, "double-time beats aligned on play (worst %.2f ms)", worst * 1000);
}

void testQuantizeAndBeatLoops() {
    Engine e(SR);
    const double bpm = 120, first = 0.25, beat = 0.5;
    e.deck(0).load(clickTrack(bpm, first, 1000));
    Deck &d = e.deck(0);
    d.setBeatGrid(bpm, first);
    d.setQuantize(true);
    d.seekSeconds(3.13);  // between beats 5 (2.75) and 6 (3.25)
    d.hotCue(0);
    CHECK(std::fabs(d.hotCueSeconds(0) - 3.25) < 1e-4, "quantized hot cue snaps to the nearest beat (%.4f)", d.hotCueSeconds(0));
    d.seekSeconds(10.0);
    d.play();
    render(e, 0.3);  // now 0.3 s = 0.6 beat past beat at 10.25 -> offset +0.05 s past beat 10.25
    const double offsetBefore = std::fmod(d.positionSeconds() - first, beat);
    d.hotCue(0);
    render(e, 0.05);
    const double offsetAfter = std::fmod(d.positionSeconds() - first, beat);
    CHECK(std::fabs(offsetAfter - std::fmod(offsetBefore + 0.05, beat)) < 0.003, "quantized hot-cue jump keeps the beat phase (%.4f -> %.4f)", offsetBefore, offsetAfter);
    // auto loop of 4 beats from the current beat
    d.loopBeats(4);
    const double ls = d.loopStartSeconds(), le = d.loopEndSeconds();
    CHECK(std::fabs(std::fmod(ls - first, beat)) < 1e-4 || std::fabs(std::fmod(ls - first, beat) - beat) < 1e-4, "loop starts on a beat (%.4f)", ls);
    CHECK(std::fabs((le - ls) - 4 * beat) < 1e-4, "4-beat loop is exactly 2.000 s (%.4f)", le - ls);
    render(e, 5.0);
    CHECK(d.positionSeconds() >= ls - 1e-3 && d.positionSeconds() < le + 1e-3, "playing inside the beat loop");
    d.loopBeats(0.5);
    CHECK(std::fabs((d.loopEndSeconds() - d.loopStartSeconds()) - 0.25) < 1e-4, "1/2-beat loop");
    d.loopExit();
    render(e, 0.1);
    const double p0 = d.positionSeconds();
    d.beatJump(8);
    render(e, 0.05);
    CHECK(std::fabs(d.positionSeconds() - p0 - 4.0 - 0.05) < 0.004, "beat jump +8 beats = +4 s (%.4f)", d.positionSeconds() - p0);
    // quantized loop in/out
    d.seekSeconds(20.1);
    render(e, 0.1);
    d.loopIn();
    render(e, 1.0);
    d.loopOut();
    CHECK(std::fabs(std::fmod(d.loopStartSeconds() - first, beat)) < 1e-4 && std::fabs(std::fmod(d.loopEndSeconds() - first, beat)) < 1e-4,
          "quantized loop in/out land on beats (%.4f-%.4f)", d.loopStartSeconds(), d.loopEndSeconds());
}

// ============================================================================ Phase 5: transition engine support

void testScheduledEvents() {
    Engine e(SR);
    e.deck(0).load(clickTrack(120, 0.0, 1000));
    e.mixer().setCrossfader(-1);
    const double at = 30000;  // play exactly at engine frame 30000
    CHECK(e.scheduleDeckCommand(at, 0, int(protocol::DeckCommand::Play), 0, 0, 0), "event scheduled");
    CHECK(e.eventsPending() == 1, "one pending event");
    Stereo o = render(e, 1.0);
    size_t first = 0;
    while (first < o.size() && std::fabs(o.l[first]) < 1e-9f) ++first;
    const size_t expected = size_t(at) + size_t(e.mixer().limiter().latencyFrames());
    // the click starts with sin(0) = 0, so the first audible sample is 1 frame after the start
    CHECK(first >= expected && first <= expected + 1, "deck starts on the scheduled frame (first sample %zu, want %zu)", first, expected);
    CHECK(e.eventsPending() == 0, "event consumed");
    e.scheduleDeckCommand(1e9, 0, int(protocol::DeckCommand::Pause), 0, 0, 0);
    e.cancelEvents();
    CHECK(e.eventsPending() == 0, "events cancelled");
}

void testEchoOut() {
    Engine e(SR);
    e.deck(0).load(clickTrack(120, 0.0, 1000, 20));
    e.deck(0).setBeatGrid(120, 0.0);
    e.mixer().setCrossfader(-1);
    e.setMixerParam(19, 0, 0.5f, true);   // echo 1/2 beat = 0.25 s
    e.setMixerParam(18, 0, 0.5f, true);   // feedback
    e.deck(0).seekSeconds(1.0);
    e.deck(0).play();
    render(e, 0.2);
    e.setMixerParam(17, 0, 1.0f, true);   // send on
    render(e, 1.0);
    e.setMixerParam(1, 0, 0.0f, true);    // fader cut: dry gone, the tail keeps ringing
    e.setMixerParam(17, 0, 0.0f, true);
    Stereo tail = render(e, 2.0);
    save("p5_echo_tail", tail);
    const double early = rms(tail.l, size_t(0.05 * SR), size_t(0.6 * SR));
    const double late = rms(tail.l, size_t(1.5 * SR), size_t(2.0 * SR));
    CHECK(early > 0.01, "echo tail continues after the fader closes (rms %.4f)", early);
    CHECK(late < early * 0.3, "tail decays (%.4f -> %.4f)", early, late);
    // repeats are a half beat apart at 120 BPM
    const auto rep = onsets(tail.l, 0.02);
    bool spacing = rep.size() >= 2;
    for (size_t i = 1; i < rep.size() && i < 4; ++i) spacing = spacing && std::fabs((rep[i] - rep[i - 1]) - 0.25) < 0.01;
    CHECK(spacing, "echo repeats every 1/2 beat (%zu repeats found)", rep.size());
}

void testPreviewClip() {
    Engine e(SR);
    float *buf = e.allocatePreview(int(SR));
    for (int i = 0; i < int(SR); ++i) buf[i] = buf[int(SR) + i] = 0.3f * float(std::sin(2 * M_PI * 500 * i / SR));
    e.setMixerParam(15, 0, 0.0f, true);  // phones: cue bus
    e.playPreview(false);
    Render4 r = render4(e, 1.5);
    CHECK(peak(r.phones, 0, size_t(SR)) > 0.2 && peak(r.master) < 1e-6, "preview plays in the headphones only");
    CHECK(!e.previewPlaying() && peak(r.phones, size_t(1.1 * SR)) < 1e-6, "preview stops at its end");
}

void testTempoAutomation() {
    Engine e(SR);
    e.deck(1).load(sineTrack(SR, 20, 440));
    e.deck(1).play();
    e.automation().add(16, 1, 0, SR * 2, 1.0f, 1.06f, AutomationCurve::Linear);
    render(e, 1.0);
    CHECK(std::fabs(e.deck(1).tempoRatio() - 1.03) < 0.002, "tempo ramp mid-way (%.4f)", e.deck(1).tempoRatio());
    render(e, 1.5);
    CHECK(std::fabs(e.deck(1).tempoRatio() - 1.06) < 1e-6, "tempo ramp done (%.4f)", e.deck(1).tempoRatio());
}

// ============================================================================ Phase 7: effects & stems

struct FxRig {
    Engine e{SR};
    explicit FxRig(std::unique_ptr<Track> t, bool play = true) {
        e.deck(0).load(std::move(t));
        e.deck(0).setBeatGrid(120, 0.0);
        e.mixer().setCrossfader(-1);
        if (play) e.deck(0).play();
    }
    void fx(int type, float wet, float param, float beats) {
        e.setMixerParam(22, 0, float(type), true);
        e.setMixerParam(24, 0, wet, true);
        e.setMixerParam(25, 0, param, true);
        e.setMixerParam(26, 0, beats, true);
    }
    void on(bool v) { e.setMixerParam(23, 0, v ? 1.0f : 0.0f, true); }
};

bool finiteAndBounded(const Stereo &s) {
    for (size_t i = 0; i < s.size(); ++i)
        if (!std::isfinite(s.l[i]) || std::fabs(s.l[i]) > 0.97f) return false;
    return true;
}

void testFxEchoDelayReverb() {
    for (int type : {0, 2}) {  // echo (ping-pong), delay
        FxRig r(clickTrack(30, 0.5, 1000, 20));  // a click every 2 s
        r.fx(type, 1.0f, 0.3f, 0.5f);             // 1/2 beat @120 = 0.25 s
        r.on(true);
        Stereo o = render(r.e, 1.4);
        const auto on = onsets(o.l, 0.02);
        CHECK(on.size() >= 2 && std::fabs((on[1] - on[0]) - 0.25) < 0.01, "%s repeats 1/2 beat later (%.3f s)", type ? "delay" : "echo", on.size() >= 2 ? on[1] - on[0] : -1);
        CHECK(finiteAndBounded(o), "output finite and within the ceiling");
    }
    FxRig r(clickTrack(30, 0.5, 1000, 20));
    r.fx(1, 1.0f, 0.6f, 1.0f);
    r.on(true);
    Stereo wet = render(r.e, 1.2);
    const double tail = rms(wet.l, size_t(0.62 * SR), size_t(0.9 * SR));
    CHECK(tail > 0.003, "reverb tail after the click (rms %.4f)", tail);
    r.on(false);  // trails: switching off keeps the tail ringing
    Stereo after = render(r.e, 0.3);
    CHECK(rms(after.l, 0, size_t(0.05 * SR)) > 0.0005, "reverb trail continues after OFF");
    save("p7_reverb", wet);
}

void testFxModulation() {
    // white-ish noise source: notch sweeps show up as level changes at a fixed frequency
    for (int type : {3, 4}) {
        FxRig r(makeTrack(SR, 20, [](double t, int) {
            uint32_t x = uint32_t(t * SR) * 2654435761u;
            return float(((x >> 8) & 0xffff) / 32768.0 - 1.0) * 0.3f;
        }));
        r.fx(type, 1.0f, 0.5f, 2.0f);  // LFO period 1 s
        r.on(true);
        Stereo o = render(r.e, 2.0);
        double lo = 1e9, hi = 0;
        for (double t = 0.5; t < 1.5; t += 0.05) {
            const double p = powerAt(o, t, t + 0.05, 1000);
            lo = std::min(lo, p);
            hi = std::max(hi, p);
        }
        CHECK(10 * std::log10(hi / lo) > 6, "%s sweeps notches through 1 kHz (%.1f dB swing)", type == 3 ? "flanger" : "phaser", 10 * std::log10(hi / lo));
        CHECK(finiteAndBounded(o), "output finite and within the ceiling");
    }
}

void testFxRepeatRoll() {
    // a tone whose pitch rises continuously: any repetition is detectable
    auto chirp = []() { return makeTrack(SR, 20, [](double t, int) { return float(0.5 * std::sin(2 * M_PI * (200 * t + 40 * t * t))); }); };
    for (int type : {6, 5}) {
        FxRig r(chirp());
        r.fx(type, 1.0f, type == 5 ? 0.6f : 0.0f, 0.5f);  // 0.25 s slices
        render(r.e, 1.0);
        r.on(true);
        Stereo o = render(r.e, 1.5);
        // after the capture, segments 0.25 s apart are identical (looped slice) up to the repeat gain
        const size_t a = size_t(0.30 * SR), b = size_t(0.55 * SR), len = size_t(0.2 * SR);
        double num = 0, da = 0, db = 0;
        for (size_t i = 0; i < len; ++i) {
            num += double(o.l[a + i]) * o.l[b + i];
            da += double(o.l[a + i]) * o.l[a + i];
            db += double(o.l[b + i]) * o.l[b + i];
        }
        const double corr = num / std::sqrt(da * db + 1e-12);
        CHECK(corr > 0.98, "%s loops the captured slice (correlation %.3f)", type == 6 ? "roll" : "beat repeat", corr);
        if (type == 5) CHECK(std::sqrt(db / da) < 0.85, "beat repeat decays each repeat (%.2f)", std::sqrt(db / da));
        else CHECK(std::fabs(std::sqrt(db / da) - 1) < 0.05, "roll repeats at full level");
        r.on(false);
        Stereo back = render(r.e, 0.5);
        CHECK(maxSecondDiff(back.l, 0, back.size()) < 0.05, "release back to the live track is click-free");
    }
}

void testFxNoiseFilterDistortionTransient() {
    {  // noise works even on a stopped deck (risers over silence)
        FxRig r(sineTrack(SR, 10, 440), false);
        r.fx(7, 1.0f, 0.8f, 1.0f);
        r.on(true);
        Stereo o = render(r.e, 0.5);
        CHECK(rms(o.l, size_t(0.1 * SR), o.size()) > 0.01, "noise generator audible");
    }
    {  // filter: low-pass end removes a 5 kHz tone
        FxRig r(sineTrack(SR, 10, 5000, 0.4f));
        Stereo dry = render(r.e, 0.5);
        r.fx(8, 1.0f, 0.1f, 1.0f);
        r.on(true);
        Stereo wet = render(r.e, 0.8);
        const double d = 10 * std::log10(powerAt(wet, 0.4, 0.8, 5000) / powerAt(dry, 0.1, 0.5, 5000));
        CHECK(d < -20, "FX filter low-pass cuts 5 kHz by %.1f dB", d);
    }
    {  // distortion: adds odd harmonics
        FxRig r(sineTrack(SR, 10, 220, 0.4f));
        r.fx(9, 1.0f, 0.7f, 1.0f);
        r.on(true);
        Stereo o = render(r.e, 0.8);
        const double h3 = 10 * std::log10(powerAt(o, 0.3, 0.8, 660) / powerAt(o, 0.3, 0.8, 220));
        CHECK(h3 > -25, "distortion 3rd harmonic at %.1f dB", h3);
        CHECK(finiteAndBounded(o), "distortion output bounded");
    }
    {  // transient shaper: boosts / softens attacks
        auto hits = []() {
            return makeTrack(SR, 20, [](double t, int) {
                const double ph = std::fmod(t, 0.5);
                return float((0.15 + 0.35 * std::exp(-ph * 60)) * std::sin(2 * M_PI * 150 * t));
            });
        };
        auto attackRatio = [&](float param) {
            FxRig r(hits());
            r.fx(10, 1.0f, param, 1.0f);
            r.on(true);
            Stereo o = render(r.e, 1.2);
            const size_t lat = size_t(r.e.mixer().limiter().latencyFrames());
            return peak(o, size_t(0.5 * SR) + lat, size_t(0.52 * SR) + lat) / peak(o, size_t(0.8 * SR) + lat, size_t(0.95 * SR) + lat);
        };
        const double neutral = attackRatio(0.5), punch = attackRatio(1.0), soft = attackRatio(0.0);
        CHECK(punch > neutral * 1.3 && soft < neutral * 0.85, "transient shaper attack/sustain ratio: soft %.2f, neutral %.2f, punch %.2f", soft, neutral, punch);
    }
}

void testStems() {
    // four stems with distinct tones; the "mix" is their sum
    const double f[4] = {880, 220, 55, 440};  // vocals, drums, bass, other
    auto t = makeTrack(SR, 10, [&](double tt, int) {
        double v = 0;
        for (double hz : f) v += 0.12 * std::sin(2 * M_PI * hz * tt);
        return float(v);
    });
    Track *raw = t.get();
    Engine e(SR);
    e.deck(0).load(std::move(t));
    CHECK(raw->allocateStems(), "stems allocated");
    for (int s = 0; s < 4; ++s)
        for (Frames i = 0; i < raw->frames; ++i) {
            const int16_t v = int16_t(std::lround(0.12 * std::sin(2 * M_PI * f[s] * double(i) / SR) * 32767));
            raw->stem[s][0][i] = raw->stem[s][1][i] = v;
        }
    e.deck(0).stemsAttached();
    e.mixer().setCrossfader(-1);
    e.deck(0).play();
    render(e, 0.5);
    e.deck(0).setStemsEnabled(true);
    e.deck(0).setStemGain(0, 0.0f);  // vocals out
    Stereo o = render(e, 1.0);
    save("p7_stems_vocals_out", o);
    const double voc = powerAt(o, 0.4, 1.0, 880), other = powerAt(o, 0.4, 1.0, 440), bass = powerAt(o, 0.4, 1.0, 55);
    CHECK(voc < other * 1e-4 && bass > 1e-4, "vocal stem removed, other stems intact (vocals %.2e, other %.2e)", voc, other);
    CHECK(maxSecondDiff(o.l, 0, o.size()) < 0.02, "switching mix -> stems and muting a stem is click-free");
    e.deck(0).setStemGain(0, 1.0f);
    e.deck(0).setStemGain(1, 0.0f);
    e.deck(0).setStemGain(2, 0.0f);
    e.deck(0).setStemGain(3, 0.0f);
    Stereo a = render(e, 1.0);
    CHECK(powerAt(a, 0.4, 1.0, 880) > 5e-4 && powerAt(a, 0.4, 1.0, 220) < 1e-7, "acapella: only the vocal stem plays (880 Hz %.2e, 220 Hz %.2e, 440 Hz %.2e)",
          powerAt(a, 0.4, 1.0, 880), powerAt(a, 0.4, 1.0, 220), powerAt(a, 0.4, 1.0, 440));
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
        {"P2: flat EQ is level-transparent", testEqFlatIsTransparent},
        {"P2: EQ kills, boost, trim", testEqKills},
        {"P2: DJ filter LPF/HPF/bypass/sweep", testFilter},
        {"P2: crossfader curves and assign", testCrossfaderCurvesAndAssign},
        {"P2: headphone cue bus", testHeadphoneCue},
        {"TEST 6: bass swap via automation", testBassSwapAutomation},
        {"P2: manual takeover of automation", testManualTakeover},
        {"P2: automation timing", testAutomationTiming},
        {"P3: scratch while playing (vinyl mode)", testScratchWhilePlaying},
        {"P3: scratch a stopped deck", testScratchWhileStopped},
        {"P3: scratch from key lock and back", testScratchFromKeyLock},
        {"P3: key-lock quality switch", testStretchQualitySwitch},
        {"P3: wide tempo range", testWideTempoRange},
        {"TEST 4: SYNC tempo + beat phase", testSyncTempoAndPhase},
        {"P4: sync on play, double-time", testSyncOnPlayAndOctave},
        {"P4: quantize, beat loops, beat jump", testQuantizeAndBeatLoops},
        {"P5: sample-accurate scheduled deck events", testScheduledEvents},
        {"P5: tempo echo with tail (echo out)", testEchoOut},
        {"P5: preview clip in headphones", testPreviewClip},
        {"P5: tempo automation", testTempoAutomation},
        {"P7: echo / delay / reverb (with trails)", testFxEchoDelayReverb},
        {"P7: flanger / phaser", testFxModulation},
        {"P7: beat repeat / roll", testFxRepeatRoll},
        {"P7: noise / filter / distortion / transient", testFxNoiseFilterDistortionTransient},
        {"P7: stem playback and per-stem gains", testStems},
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
