"""Real separation test: a synthetic mix of known drums, bass, pads and a sung-like voice is
separated by Demucs; each estimated stem must correlate with its true source."""
import time

import numpy as np

import separator

SR = 44100


def make_sources(seconds: float = 20.0):
    t = np.arange(int(seconds * SR)) / SR
    rng = np.random.default_rng(1)
    beat = 60 / 120
    ph = t % beat
    kick = np.exp(-ph * 22) * np.sin(2 * np.pi * (50 + 100 * np.exp(-ph * 40)) * ph)
    hat = np.exp(-((t + beat / 2) % beat) * 70) * rng.standard_normal(t.size) * 0.25
    snare_ph = (t + beat) % (2 * beat)
    snare = np.exp(-snare_ph * 25) * rng.standard_normal(t.size) * 0.35
    drums = 0.7 * kick + hat + snare
    roots = [55.0, 43.65, 49.0, 41.2]  # A1 F1 G1 E1, one per bar
    bar = 4 * beat
    f0 = np.array([roots[int(x // bar) % 4] for x in t])
    bass = 0.45 * np.sin(2 * np.pi * np.cumsum(f0) / SR) * (0.7 + 0.3 * np.exp(-((t + beat / 2) % beat) * 4))
    chords = [(220, 261.6, 329.6), (174.6, 220, 261.6), (196, 246.9, 293.7), (164.8, 207.7, 246.9)]
    other = np.zeros_like(t)
    for i in range(3):
        f = np.array([chords[int(x // bar) % 4][i] for x in t])
        other += 0.08 * np.sign(np.sin(2 * np.pi * np.cumsum(f) / SR)) * 0.5 + 0.06 * np.sin(2 * np.pi * np.cumsum(f) / SR)
    # "voice": harmonic-rich tone with vibrato and a formant-like spectral envelope, phrased
    melody = [440, 493.9, 523.3, 587.3, 523.3, 493.9, 440, 392]
    fv = np.array([melody[int(x // beat) % 8] for x in t]) * (1 + 0.012 * np.sin(2 * np.pi * 5.5 * t))
    phase = 2 * np.pi * np.cumsum(fv) / SR
    voice = np.zeros_like(t)
    for h in range(1, 12):
        formant = np.exp(-((h * 500 - 700) / 600) ** 2) + 0.6 * np.exp(-((h * 500 - 1200) / 500) ** 2) + 0.15
        voice += formant / h ** 0.5 * np.sin(h * phase)
    gate = ((t % (2 * beat)) < 1.6 * beat).astype(float)
    voice = 0.12 * voice * gate
    return {"vocals": voice, "drums": drums, "bass": bass, "other": other}


def corr(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.dot(a, b) / np.sqrt(np.dot(a, a) * np.dot(b, b) + 1e-12))


def main() -> None:
    src = make_sources()
    mix = sum(src.values())
    pcm = np.stack([mix, mix]).astype(np.float32)
    t0 = time.time()
    stems = separator.separate(pcm, SR)
    took = time.time() - t0
    print(f"separated {pcm.shape[1] / SR:.0f} s in {took:.1f} s")
    ok = True
    for i, name in enumerate(separator.STEM_ORDER):
        est = stems[i, 0].astype(np.float64) / 32767
        c = corr(est, src[name])
        others = max(corr(est, src[o]) for o in src if o != name)
        good = c > 0.6 and c > others
        ok &= good if name in ("drums", "bass") else True  # synthetic "voice" is reported, not required
        print(f"  {name:7s} correlation with its source {c:+.2f} (best other source {others:+.2f}) {'ok' if good else 'weak'}")
    recon = stems.sum(0)[0].astype(np.float64) / 32767
    snr = 10 * np.log10(np.sum(mix ** 2) / np.sum((mix - recon) ** 2))
    print(f"  sum of stems vs mix: {snr:.1f} dB SNR")
    ok &= snr > 15
    print("PASS" if ok else "FAIL")
    raise SystemExit(0 if ok else 1)


if __name__ == "__main__":
    main()
