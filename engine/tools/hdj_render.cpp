// hdj_render — offline mix of two real audio files through the exact engine used by the app.
//
//   hdj_render A.wav B.wav out.wav [--duration 40] [--b-start 10] [--xfade-start 12]
//              [--xfade-len 8] [--tempo-b 1.0] [--key-b 0] [--offset-b 0]
//
// Deck A starts at 0 s, deck B starts at --b-start (playing from --offset-b), and the
// crossfader sweeps A->B. Useful to verify (and listen to) real mixed output without a UI.
// Input: RIFF WAV, PCM 16/24/32-bit or float32, mono/stereo, at the render sample rate.

#include "hdj/Engine.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

using namespace hdj;

namespace {
struct Wav {
    int sampleRate = 0, channels = 0;
    std::vector<float> l, r;
};

bool readWav(const char *path, Wav &w) {
    FILE *f = std::fopen(path, "rb");
    if (!f) return false;
    std::vector<unsigned char> d;
    unsigned char buf[65536];
    size_t n;
    while ((n = std::fread(buf, 1, sizeof buf, f)) > 0) d.insert(d.end(), buf, buf + n);
    std::fclose(f);
    if (d.size() < 12 || std::memcmp(d.data(), "RIFF", 4) || std::memcmp(d.data() + 8, "WAVE", 4)) return false;
    int fmt = 0, bits = 0;
    size_t p = 12;
    auto u16 = [&](size_t o) { return unsigned(d[o] | (d[o + 1] << 8)); };
    auto u32 = [&](size_t o) { return unsigned(d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (unsigned(d[o + 3]) << 24)); };
    while (p + 8 <= d.size()) {
        const unsigned size = u32(p + 4);
        if (!std::memcmp(d.data() + p, "fmt ", 4)) {
            fmt = int(u16(p + 8));
            w.channels = int(u16(p + 10));
            w.sampleRate = int(u32(p + 12));
            bits = int(u16(p + 22));
            if (fmt == 0xFFFE) fmt = int(u16(p + 32));  // WAVE_FORMAT_EXTENSIBLE subformat
        } else if (!std::memcmp(d.data() + p, "data", 4)) {
            const size_t bytesPer = size_t(bits / 8), frames = std::min<size_t>(size, d.size() - p - 8) / (bytesPer * size_t(w.channels));
            w.l.resize(frames);
            w.r.resize(frames);
            const unsigned char *s = d.data() + p + 8;
            for (size_t i = 0; i < frames; ++i) {
                float v[2] = {0, 0};
                for (int c = 0; c < w.channels && c < 2; ++c) {
                    const unsigned char *x = s + (i * size_t(w.channels) + size_t(c)) * bytesPer;
                    if (fmt == 3 && bits == 32) { std::memcpy(&v[c], x, 4); }
                    else if (bits == 16) v[c] = float(int16_t(x[0] | (x[1] << 8))) / 32768.0f;
                    else if (bits == 24) v[c] = float(int32_t((x[0] << 8) | (x[1] << 16) | (unsigned(x[2]) << 24)) >> 8) / 8388608.0f;
                    else if (bits == 32) v[c] = float(int32_t(x[0] | (x[1] << 8) | (x[2] << 16) | (unsigned(x[3]) << 24))) / 2147483648.0f;
                }
                w.l[i] = v[0];
                w.r[i] = w.channels > 1 ? v[1] : v[0];
            }
            return fmt == 1 || fmt == 3;
        }
        p += 8 + size + (size & 1);
    }
    return false;
}

void writeWav(const char *path, const std::vector<float> &l, const std::vector<float> &r, int sr) {
    FILE *f = std::fopen(path, "wb");
    if (!f) { std::perror(path); return; }
    const uint32_t frames = uint32_t(l.size()), bytes = frames * 8;
    auto w32 = [&](uint32_t v) { std::fwrite(&v, 4, 1, f); };
    auto w16 = [&](uint16_t v) { std::fwrite(&v, 2, 1, f); };
    std::fwrite("RIFF", 1, 4, f); w32(36 + bytes); std::fwrite("WAVEfmt ", 1, 8, f);
    w32(16); w16(3); w16(2); w32(uint32_t(sr)); w32(uint32_t(sr) * 8); w16(8); w16(32);
    std::fwrite("data", 1, 4, f); w32(bytes);
    for (uint32_t i = 0; i < frames; ++i) { std::fwrite(&l[i], 4, 1, f); std::fwrite(&r[i], 4, 1, f); }
    std::fclose(f);
}

std::unique_ptr<Track> toTrack(const Wav &w) {
    std::unique_ptr<Track> t(Track::create(Frames(w.l.size()), w.sampleRate));
    if (!t) return t;
    std::memcpy(t->left, w.l.data(), w.l.size() * sizeof(float));
    std::memcpy(t->right, w.r.data(), w.r.size() * sizeof(float));
    return t;
}
}  // namespace

int main(int argc, char **argv) {
    if (argc < 4) {
        std::fprintf(stderr, "usage: %s A.wav B.wav out.wav [--duration s] [--b-start s] [--xfade-start s] "
                             "[--xfade-len s] [--tempo-b ratio] [--key-b semitones] [--offset-b s]\n", argv[0]);
        return 2;
    }
    double duration = 40, bStart = 10, xfStart = 12, xfLen = 8, tempoB = 1.0, keyB = 0, offsetB = 0;
    for (int i = 4; i + 1 < argc; i += 2) {
        const std::string k = argv[i];
        const double v = std::atof(argv[i + 1]);
        if (k == "--duration") duration = v;
        else if (k == "--b-start") bStart = v;
        else if (k == "--xfade-start") xfStart = v;
        else if (k == "--xfade-len") xfLen = v;
        else if (k == "--tempo-b") tempoB = v;
        else if (k == "--key-b") keyB = v;
        else if (k == "--offset-b") offsetB = v;
    }
    Wav a, b;
    if (!readWav(argv[1], a) || !readWav(argv[2], b)) { std::fprintf(stderr, "could not read input WAVs\n"); return 1; }
    if (a.sampleRate != b.sampleRate) { std::fprintf(stderr, "inputs must share a sample rate\n"); return 1; }
    const int sr = a.sampleRate;
    Engine e(sr);
    e.deck(0).load(toTrack(a));
    e.deck(1).load(toTrack(b));
    e.deck(1).setTempoRatio(tempoB);
    e.deck(1).setKeyShift(keyB);
    e.deck(1).seekSeconds(offsetB);
    e.mixer().setCrossfader(-1);
    e.deck(0).play();

    const size_t total = size_t(duration * sr);
    std::vector<float> l(total), r(total), c2(128), c3(128);
    bool bStarted = false;
    for (size_t done = 0; done < total; done += 128) {
        const double t = double(done) / sr;
        if (!bStarted && t >= bStart) { e.deck(1).play(); bStarted = true; }
        const double x = std::clamp((t - xfStart) / std::max(xfLen, 1e-3), 0.0, 1.0);
        e.mixer().setCrossfader(float(x * 2 - 1));
        const int n = int(std::min<size_t>(128, total - done));
        float *outs[4] = {l.data() + done, r.data() + done, c2.data(), c3.data()};
        e.process(outs, 4, n);
    }
    writeWav(argv[3], l, r, sr);
    std::printf("rendered %.1f s at %d Hz -> %s (limiter min gain %.3f)\n", duration, sr, argv[3],
                e.mixer().limiter().minGain());
    return 0;
}
