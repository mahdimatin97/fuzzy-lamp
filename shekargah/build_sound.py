#!/usr/bin/env python3
"""Sound design for "Shekargah" (74.67 s).

Builds a voice-free soundtrack (ambience + foley/SFX + score) synced to the
edited video.  Sources: CC0 recordings (FSD50K CC0 subset, SFXMint CC0
samples) and sounds synthesised here.  Output: three stems and a full mix.

usage: python3 build_sound.py SND_DIR OUT_DIR
"""
import os, sys, subprocess
import numpy as np
from scipy import signal
import pedalboard as pb
import pyloudnorm as pyln
import soundfile as sf

SR = 48000
DUR = 74.667
N = int(DUR * SR)
SND = sys.argv[1]
OUT = sys.argv[2]
rng = np.random.default_rng(7)

# ----------------------------------------------------------------- helpers
_cache = {}
def load(name):
    """Load a sound as stereo float32 at SR (decoded with ffmpeg)."""
    if name in _cache:
        return _cache[name]
    for ext in ('.wav', '.mp3'):
        p = os.path.join(SND, name + ext)
        if os.path.exists(p):
            break
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', p, '-f', 'f32le', '-ac', '2',
                          '-ar', str(SR), '-'], capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.float32).reshape(-1, 2).copy()
    _cache[name] = x
    return x

def mono(x):
    return x.mean(1) if x.ndim == 2 else x

def st(x, pan=0.0, width=1.0):
    """Mono/stereo -> stereo with equal-power pan (-1..1)."""
    if x.ndim == 1:
        x = np.stack([x, x], 1)
    else:
        m = x.mean(1, keepdims=True)
        x = m + (x - m) * width
    a = (pan + 1) * np.pi / 4
    return x * np.array([np.cos(a), np.sin(a)]) * np.sqrt(2)

def seg(x, a, b=None):
    a = int(a * SR); b = None if b is None else int(b * SR)
    return x[a:b].copy()

def fade(x, fi=0.0, fo=0.0, shape=1.0):
    x = x.copy(); n = len(x)
    i = min(n, int(fi * SR)); o = min(n, int(fo * SR))
    if i > 0:
        e = np.linspace(0, 1, i) ** shape
        x[:i] *= e[:, None] if x.ndim == 2 else e
    if o > 0:
        e = np.linspace(1, 0, o) ** shape
        x[n - o:] *= e[:, None] if x.ndim == 2 else e
    return x

def rate(x, r):
    """Varispeed (pitch and speed together)."""
    if abs(r - 1) < 1e-3:
        return x
    up, down = int(round(1000 / r)), 1000
    g = np.gcd(up, down)
    return signal.resample_poly(x, up // g, down // g, axis=0).astype(np.float32)

def act(x, target=-20.0):
    """Normalise by the RMS of the active (non-silent) part."""
    m = mono(x) if x.ndim == 2 else x
    h = int(0.02 * SR); n = len(m) // h
    if n == 0:
        return rmsnorm(x, target)
    r = np.sqrt((m[:n * h].reshape(n, h) ** 2).mean(1))
    thr = r.max() * db(-30)
    a = np.sqrt(np.mean(r[r > thr] ** 2)) + 1e-9
    return x * db(target) / a

def db(v):
    return 10 ** (v / 20)

def norm(x, peak=-1.0):
    m = np.abs(x).max()
    return x * (db(peak) / m) if m > 0 else x

def rmsnorm(x, target=-20.0):
    r = np.sqrt(np.mean(x ** 2)) + 1e-9
    return x * db(target) / r

def sos(kind, f, order=2):
    return signal.butter(order, f, kind, fs=SR, output='sos')

def filt(x, kind, f, order=2):
    return signal.sosfilt(sos(kind, f, order), x, axis=0).astype(np.float32)

def env_curve(n, pts):
    """Piecewise-linear envelope from (time_fraction or seconds, value) points in seconds."""
    t = np.arange(n) / SR
    ts, vs = zip(*pts)
    return np.interp(t, ts, vs).astype(np.float32)

class Bus:
    def __init__(self, name):
        self.name = name
        self.x = np.zeros((N, 2), np.float32)
    def add(self, t, x, g=0.0, pan=0.0, width=1.0, fi=0.0, fo=0.0):
        y = st(fade(x, fi, fo), pan, width) * db(g)
        s = int(round(t * SR))
        if s < 0:
            y = y[-s:]; s = 0
        e = min(N, s + len(y))
        if e > s:
            self.x[s:e] += y[:e - s]
    def bed(self, t0, t1, x, g=0.0, fi=1.0, fo=1.0, pan=0.0, width=1.0, offset=0.0):
        """Loop a recording from t0 to t1 with crossfades."""
        L = int((t1 - t0) * SR)
        x = seg(x, offset) if offset else x
        xf = int(0.5 * SR)
        out = np.zeros((L,) + x.shape[1:], np.float32)
        pos = 0
        while pos < L:
            chunk = fade(x, 0.5 if pos else 0, 0.5)
            e = min(L, pos + len(chunk))
            out[pos:e] += chunk[:e - pos]
            pos += len(x) - xf
        self.add(t0, out, g, pan, width, fi, fo)

def reverb(x, room=0.8, damp=0.5, wet=0.4, dry=1.0, width=1.0, pre=0.0):
    r = pb.Pedalboard([pb.Reverb(room_size=room, damping=damp, wet_level=wet,
                                 dry_level=dry, width=width)])
    y = x
    if pre > 0:
        y = np.concatenate([np.zeros((int(pre * SR), 2), np.float32), x])[:len(x)]
        return x * dry + r(y.T.astype(np.float32), SR).T * 1.0 - y * dry
    return r(x.T.astype(np.float32), SR).T

def tail(x, sec):
    return np.concatenate([x, np.zeros((int(sec * SR),) + x.shape[1:], np.float32)])

def verb1(x, room=0.85, wet=0.5, dry=1.0, damp=0.5, extra=2.5):
    """Reverb a one-shot (adds a tail)."""
    y = st(x) if x.ndim == 1 else x
    y = tail(y, extra)
    return reverb(y, room, damp, wet, dry)

# ------------------------------------------------------------------ synth
def tvec(d):
    return np.arange(int(d * SR)) / SR

def noise(d, color='white'):
    n = int(d * SR)
    w = rng.standard_normal(n).astype(np.float32)
    if color == 'pink':
        b, a = [0.049922035, -0.095993537, 0.050612699, -0.004408786], [1, -2.494956002, 2.017265875, -0.522189400]
        w = signal.lfilter(b, a, w).astype(np.float32) * 4
    elif color == 'brown':
        w = np.cumsum(w); w = filt(w - np.mean(w), 'highpass', 20) * 0.02
    return w

def adsr(d, a=0.01, r=0.2, shape=1.0):
    n = int(d * SR); e = np.ones(n, np.float32)
    na, nr = min(n, int(a * SR)), min(n, int(r * SR))
    if na: e[:na] = np.linspace(0, 1, na) ** shape
    if nr: e[n - nr:] *= np.linspace(1, 0, nr) ** shape
    return e

def osc_saw(f, d, detune_cents=(-7, 0, 7), maxh=7000):
    t = tvec(d); y = np.zeros_like(t)
    for c in detune_cents:
        ff = f * 2 ** (c / 1200); ph = rng.random() * 2 * np.pi
        K = int(min(40, maxh / ff))
        for k in range(1, K + 1):
            y += np.sin(2 * np.pi * k * ff * t + ph * k) / k
    return (y / len(detune_cents) * 0.5).astype(np.float32)

def pad(freqs, d, a=1.5, r=2.0, cutoff=1800, g=1.0):
    y = sum(osc_saw(f, d) for f in freqs) / np.sqrt(len(freqs))
    y = filt(y, 'lowpass', cutoff, 2) * adsr(d, a, r, 1.5)
    return y * g

def sine_tone(f, d, partials=((1, 1.0),), vib=0.0, vibf=5.0):
    t = tvec(d)
    ph = 2 * np.pi * f * (t + vib / (2 * np.pi * vibf) * np.sin(2 * np.pi * vibf * t))
    return sum(a * np.sin(k * ph) for k, a in partials).astype(np.float32)

def boom(d=3.0, f0=62, f1=32, g=1.0):
    t = tvec(d)
    f = f1 + (f0 - f1) * np.exp(-t / 0.25)
    ph = 2 * np.pi * np.cumsum(f) / SR
    body = np.sin(ph) * np.exp(-t / 0.9)
    click = filt(noise(d), 'lowpass', 900) * np.exp(-t / 0.05) * 0.6
    return ((body + click) * g).astype(np.float32)

def taiko(g=1.0, f0=95):
    d = 1.2; t = tvec(d)
    f = f0 * (1 + 0.6 * np.exp(-t / 0.02))
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.28)
    skin = filt(noise(d), 'bandpass', [150, 1200]) * np.exp(-t / 0.03) * 0.5
    return ((body + skin) * g).astype(np.float32)

def daf(g=1.0, open_=True):
    """Frame drum with ring jingles."""
    d = 0.6; t = tvec(d)
    f = 120 * (1 + 0.3 * np.exp(-t / 0.01))
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / (0.12 if open_ else 0.05)) * 0.8
    jing = filt(noise(d), 'bandpass', [4500, 11000]) * np.exp(-t / 0.09)
    grains = (rng.random(len(t)) < 0.004) * np.exp(-t / 0.15)
    jing = jing * 0.5 + filt(grains.astype(np.float32), 'highpass', 5000) * 1.5
    return ((body + jing * 0.45) * g).astype(np.float32)

def ney(notes, g=1.0):
    """notes: list of (start_s, dur_s, freq). Breathy reed flute."""
    total = max(s + d for s, d, f in notes) + 1.0
    y = np.zeros(int(total * SR), np.float32)
    for s, d, f in notes:
        tone = sine_tone(f, d, ((1, 1.0), (2, 0.28), (3, 0.12), (4, 0.05)), vib=0.004 * 2 * np.pi * 5, vibf=5.2)
        br = filt(noise(d), 'bandpass', [f * 1.5, min(f * 6, 20000)]) * 0.18
        e = adsr(d, 0.09, min(0.35, d * 0.5), 1.0)
        # slight pitch scoop already via vib; add a breath swell
        sw = 0.8 + 0.2 * np.sin(np.linspace(0, np.pi, len(e)))
        y[int(s * SR):int(s * SR) + len(e)] += (tone + br) * e * sw
    return y * g

def brass(freqs, d, g=1.0, a=0.25, r=1.2):
    y = sum(osc_saw(f, d, (-4, 4)) for f in freqs) / np.sqrt(len(freqs))
    t = tvec(d)
    cut = 400 + 2200 * np.minimum(1, t / max(a * 2, 0.01))
    # time-varying lowpass approximated by blending two filtered versions
    lo = filt(y, 'lowpass', 500); hi = filt(y, 'lowpass', 2600)
    m = (cut - 400) / 2200
    return ((lo * (1 - m) + hi * m) * adsr(d, a, r) * g).astype(np.float32)

def riser(d, f0=200, f1=6000, g=1.0, tone=True):
    t = tvec(d)
    fc = f0 * (f1 / f0) ** (t / d)
    n = noise(d)
    # sweep with STFT-free trick: modulate band by processing in short blocks
    y = np.zeros_like(n); blk = 2048
    for i in range(0, len(n), blk):
        c = fc[i]; lo, hi = c * 0.6, min(c * 1.6, SR / 2 - 100)
        y[i:i + blk] = signal.sosfilt(sos('bandpass', [lo, hi]), n[max(0, i - 4096):i + blk])[-len(n[i:i + blk]):]
    y *= (t / d) ** 2
    if tone:
        f = 110 * 2 ** (2 * t / d)
        y += np.sin(2 * np.pi * np.cumsum(f) / SR) * (t / d) ** 2 * 0.3
    return (y * g).astype(np.float32)

def whoosh(d=0.8, fpk=1500, g=1.0, q=0.7):
    t = tvec(d); n = noise(d)
    e = np.sin(np.pi * np.clip(t / d, 0, 1)) ** 2.5
    fc = fpk * (0.4 + 0.6 * np.sin(np.pi * t / d))
    y = np.zeros_like(n); blk = 1024
    for i in range(0, len(n), blk):
        c = fc[i]
        y[i:i + blk] = signal.sosfilt(sos('bandpass', [c * q, min(c / q, SR / 2 - 100)]), n[max(0, i - 4096):i + blk])[-len(n[i:i + blk]):]
    return (y * e * g).astype(np.float32)

def shimmer(d, density=6, fmin=1800, fmax=6000, g=1.0, scale=None):
    y = np.zeros(int(d * SR), np.float32)
    k = int(d * density)
    for _ in range(k):
        s = rng.random() * d
        f = rng.choice(scale) if scale is not None else rng.uniform(fmin, fmax)
        dd = rng.uniform(0.6, 1.6)
        tt = tvec(dd)
        tone = np.sin(2 * np.pi * f * tt) * np.exp(-tt / (dd / 3)) * rng.uniform(0.3, 1)
        a = int(s * SR); b = min(len(y), a + len(tone))
        y[a:b] += tone[:b - a]
    return y * g

def creak(d, rate0=20, rate1=60, res=(650, 1400), g=1.0):
    """Friction creak: accelerating micro-clicks through wood resonances."""
    t = tvec(d); r = rate0 + (rate1 - rate0) * (t / d)
    ph = np.cumsum(r) / SR
    clicks = np.diff(np.floor(ph), prepend=0) > 0
    x = clicks.astype(np.float32) * rng.uniform(0.5, 1.0, len(t)).astype(np.float32)
    y = sum(filt(x, 'bandpass', [f * 0.92, f * 1.08], 2) for f in res)
    y += filt(noise(d), 'bandpass', [900, 3000]) * 0.03
    return (y * adsr(d, 0.05, 0.1) * g).astype(np.float32)

def karplus(f, d, damp=0.996, g=1.0):
    n = int(d * SR); p = int(SR / f)
    buf = rng.uniform(-1, 1, p); y = np.zeros(n, np.float32)
    for i in range(n):
        y[i] = buf[i % p]
        buf[i % p] = damp * 0.5 * (buf[i % p] + buf[(i + 1) % p])
    return y * g

def thump(f=70, d=0.6, g=1.0, click=0.3):
    t = tvec(d)
    y = np.sin(2 * np.pi * f * t * (1 + 0.5 * np.exp(-t / 0.02))) * np.exp(-t / (d / 4))
    y += filt(noise(d), 'bandpass', [300, 3000]) * np.exp(-t / 0.015) * click
    return (y * g).astype(np.float32)

def breath(d=0.5, lo=300, hi=2500, g=1.0, flutter=0.0):
    t = tvec(d); y = filt(noise(d), 'bandpass', [lo, hi])
    e = np.sin(np.pi * t / d) ** 1.5
    if flutter:
        e = e * (0.55 + 0.45 * np.sin(2 * np.pi * flutter * t))
    return (y * e * g).astype(np.float32)

def grit(d, g=1.0, lo=250, hi=4000, density=0.02):
    """Granular dirt / gravel texture."""
    n = int(d * SR)
    gr = (rng.random(n) < density).astype(np.float32) * rng.uniform(-1, 1, n).astype(np.float32)
    y = filt(gr, 'bandpass', [lo, hi]) * 3 + filt(noise(d), 'bandpass', [lo, hi]) * 0.25
    return (y * g).astype(np.float32)

def onsets(x, thr_db=-30, min_gap=0.12):
    m = mono(x); m = filt(m, 'highpass', 300)
    h = int(0.005 * SR)
    e = np.sqrt(np.convolve(m ** 2, np.ones(h) / h, 'same'))
    ed = 20 * np.log10(e + 1e-9); pk = ed.max()
    res = []; last = -1e9
    above = ed > pk + thr_db
    for i in np.flatnonzero(above[1:] & ~above[:-1]):
        if i - last > min_gap * SR:
            res.append(i); last = i
    return res

def hits_from(name, n_len=0.18, thr=-24, gap=0.12):
    x = mono(load(name))
    out = []
    for i in onsets(x, thr, gap):
        a = max(0, i - int(0.004 * SR)); b = a + int(n_len * SR)
        h = x[a:b]
        if len(h) == b - a:
            out.append(fade(norm(h, -3), 0.002, n_len * 0.5))
    return out

# -------------------------------------------------------- musical constants
D2 = 73.42
def nt(semi, base=D2):
    return base * 2 ** (semi / 12)
# Dastgah Shur on D: D, E-koron (+1.5), F, G, A, Bb, C
SHUR = [0, 1.5, 3, 5, 7, 8, 10]

# --------------------------------------------------------------- the build
amb, fx, mus = Bus('ambience'), Bus('sfx'), Bus('music')

# ===== 0.00 - 20.5  NIGHT SHOP (horror) ===================================
# Room tone of the closed shop: low mains hum + air
rt = filt(noise(21, 'pink'), 'lowpass', 900) * 0.08
hum = sine_tone(50, 21, ((1, 1), (2, 0.5), (3, 0.25), (6, 0.08))) * 0.006
amb.add(0, rt + hum, -6, fi=0.2, fo=1.0, width=0.6)
# computer fan + typing until the screen goes dark at 0.85
fx.add(0, seg(mono(load('fan')), 2, 3.0), -6, pan=-0.2, fo=0.05)
fx.add(0, seg(mono(load('typing')), 1.0, 1.85), -16, pan=-0.15, fo=0.08)
# screen off: switch click + power-down thunk + falling whine
fx.add(0.83, mono(load('click1')), -6, pan=-0.2)
pd = thump(90, 0.5, 0.5, 0.2)
whine = np.sin(2 * np.pi * np.cumsum(np.linspace(7800, 2000, int(0.5 * SR))) / SR) * np.exp(-tvec(0.5) / 0.15) * 0.02
fx.add(0.85, pd, -10, pan=-0.2)
fx.add(0.85, whine.astype(np.float32), -14, pan=-0.2)

# score: dark drone that breathes, growing until the shutter slams
drone = pad([nt(-12), nt(-5), nt(1, D2)], 20.6, a=0.6, r=0.3, cutoff=700, g=1.0)
sub = sine_tone(nt(-12), 20.6) * 0.25
dr = (drone + sub) * env_curve(len(drone), [(0, 0.35), (5, 0.5), (12, 0.65), (17, 0.9), (20.1, 1.0), (20.6, 0)])
mus.add(0.1, dr, -14, width=1.0, fi=1.2)
mus.add(0.4, mono(load('hollow-metallic-dark-horror-drone-01'))[:int(14 * SR)], -18, fi=2, fo=3)
mus.add(5.0, mono(load('tension-drone-01')), -20, fi=2, fo=2)
# glassy high cluster (bowed metal)
gl = sum(sine_tone(f, 15, ((1, 1),), vib=0.02, vibf=0.3) for f in (1174.7, 1244.5, 1661)) * adsr(15, 4, 4) * 0.08
mus.add(4.5, gl, -18, width=1.0)

# hand picks up the remote (3.55 touch, 4.25 lift) + clothes as he stands
fx.add(3.55, rate(mono(load('click1')), 0.7), -14, pan=0.2)
fx.add(4.2, breath(0.35, 1500, 7000, 0.2), -10, pan=0.2)
fx.add(5.0, breath(1.3, 1200, 7000, 0.12), -8)               # shirt rustle
# something off-screen makes him turn (8.1) - distant creak
cr = seg(mono(load('horror-creak-17')), 0.0, 2.5)
fx.add(7.75, verb1(cr, 0.9, 0.7, 0.5), -12, pan=0.8)
fx.add(8.35, breath(0.6, 1200, 6000, 0.12), -10)              # head turn
fx.add(9.65, breath(0.7, 1000, 6000, 0.12), -12, pan=0.3)
# 10.3-12.4 the thread on the floor moves like a snake
sl = filt(noise(2.3), 'bandpass', [1800, 7000]) * (0.35 + 0.65 * np.abs(np.sin(2 * np.pi * 1.3 * tvec(2.3)))) * adsr(2.3, 0.4, 0.8)
fx.add(10.25, verb1(sl * 0.25, 0.6, 0.25), -13, pan=0.25)
mus.add(10.3, shimmer(2.2, 4, 3000, 5200, 0.12), -14)
# heartbeat while he stares (12.5 - 16.4)
hb = mono(load('horror-heartbeat-34'))
fx.add(12.3, seg(hb, 0, 4.4), -6, fo=0.8)
# remote button press 16.2
fx.add(16.18, mono(load('click1')), -2, pan=0.1)
fx.add(16.2, rate(mono(load('click1')), 1.4), -10, pan=0.1)
# shutter motor + rolling slats 16.9 -> slam 20.15
motor = sine_tone(98, 3.6, ((1, 1), (2, 0.6), (3, 0.4), (5, 0.2))) * (1 + 0.1 * np.sin(2 * np.pi * 6 * tvec(3.6)))
motor = filt(motor, 'lowpass', 1200) * adsr(3.6, 0.25, 0.1) * 0.05
sh = mono(load('shutter1'))
slats_t = tvec(3.3)
slat = (np.diff(np.floor(np.cumsum(16 + 4 * np.sin(slats_t)) / SR), prepend=0) > 0).astype(np.float32)
slat = sum(filt(slat, 'bandpass', [f * 0.95, f * 1.05]) for f in (900, 2300, 3700)) * 0.6 * adsr(3.3, 0.3, 0.1)
shut = np.zeros(int(3.6 * SR), np.float32)
shut += motor
shut[:len(slat)] += slat
s1 = rmsnorm(seg(sh, 0.0, 3.6), -26)
shut[:len(s1)] += s1
fx.add(16.75, verb1(shut, 0.8, 0.35, 1.0, extra=1.5), -2, pan=0.0, fi=0.3, fo=0.2)
# slam: garage slam (peak ~0.9 s into the file) + sub boom + lights relay
gs = mono(load('garage_slam'))
fx.add(20.15 - 0.9, fade(seg(gs, 0, 3.0), 0.6, 1.5), -4)
fx.add(20.15, verb1(thump(55, 0.8, 1.0, 0.5), 0.85, 0.4), -6)
mus.add(19.9, boom(3.5, 70, 30), -6)
mus.add(17.0, riser(3.15, 150, 5000, 0.6), -14)
fx.add(20.42, thump(140, 0.25, 0.6, 0.6), -14, pan=0.4)    # light relay clunk
mus.add(20.15, verb1(mono(load('cinematic-boom-01'))[:int(2.2 * SR)], 0.8, 0.3), -14, fo=1.0)

# ===== 20.5 - 26.1  DEER IN THE DARK SHOP (mystery) =======================
amb.add(20.4, filt(noise(6, 'pink'), 'lowpass', 600) * 0.06, -8, fi=0.8, fo=0.6, width=0.5)
# magical appearance
mus.add(20.6, verb1(shimmer(4.5, 7, 0, 0, 0.15, scale=[nt(s, 587.3) for s in SHUR]), 0.9, 0.6), -12, fi=0.5)
mpad = pad([nt(0, 146.8), nt(7, 146.8), nt(15, 146.8), nt(19, 146.8)], 6.0, a=1.0, r=1.0, cutoff=1400)
mus.add(20.6, mpad, -22, width=1.0)
fx.add(20.9, verb1(rate(mono(load('owner-2026-09-22-short-magic-sparkle')), 0.8), 0.9, 0.5), -16)
# hooves on marble: hard taps pitched up into small hoof clicks, in the hall
taps = [act(h, -14) for h in hits_from('steps2', 0.16, -18, 0.15) + hits_from('steps1', 0.16, -20, 0.15)]
def hoof_marble(t, g=0.0, pan=0.0):
    h = taps[rng.integers(len(taps))]
    h = rate(h, rng.uniform(1.35, 1.6))
    h = filt(h, 'highpass', 250)
    fx.add(t, h, g + rng.uniform(-2, 1), pan)
steps_a = [21.05, 21.32, 21.6, 21.86, 22.15]
for i, t in enumerate(steps_a):
    hoof_marble(t, -15 + i * 1.2, -0.05)
# soft call as it looks into the lens
kid = mono(load('kid2'))
fx.add(22.55, verb1(rate(seg(kid, 0.0, 0.9), 0.92), 0.88, 0.55), -14, fo=0.15)
fx.add(23.25, breath(0.35, 400, 2500, 0.25, flutter=28), -18)
# walks to the carpet 23.55 - 26.1
t = 23.6
while t < 26.05:
    hoof_marble(t, -11, -0.3 + (t - 23.6) * 0.2)
    t += rng.uniform(0.24, 0.3)
mus.add(23.5, riser(2.7, 300, 7000, 0.35, tone=False), -16)

# ===== 26.1 - 30.9  INTO THE CARPET (transition) ===========================
mus.add(25.85, mono(load('magic-scifi-portal-32')), -8)
mus.add(25.9, whoosh(1.0, 1200, 0.6), -6)
mus.add(26.1, verb1(shimmer(2.5, 10, 0, 0, 0.12, scale=[nt(s, 1174.7) for s in SHUR]), 0.9, 0.6), -12)
amb.add(25.9, filt(noise(3.2, 'pink'), 'bandpass', [200, 3000]) * 0.05, -10, fi=0.4, fo=0.6, width=1.0)
for t in (26.95, 27.25, 27.55):                          # deer bounds over the weave
    fx.add(t, thump(110, 0.25, 0.6, 0.15), -14)
mus.add(27.45, whoosh(0.7, 900, 0.5), -10)
mus.add(28.35, whoosh(0.8, 600, 0.6), -8)              # into the fur
amb.add(28.4, filt(noise(0.7, 'pink'), 'lowpass', 2000) * 0.2, -12, fi=0.2, fo=0.3)
# grass macro 29.0 - 30.9: close rustle + breeze rising
gr = filt(noise(2.2), 'bandpass', [2500, 9000]) * (0.4 + 0.6 * np.abs(np.sin(2 * np.pi * 0.9 * tvec(2.2))))
amb.add(28.9, gr * 0.2, -8, fi=0.4, fo=0.5)
amb.add(28.9, mono(load('breeze1')), -10, fi=1.0, fo=2.0, pan=0.0)
# reverse swell into the open valley
rv = verb1(pad([nt(0, 146.8), nt(7, 146.8), nt(12, 146.8)], 1.2, 0.01, 0.2, 2500), 0.95, 0.9, 0.0, extra=2.5)
rv = rv[::-1]
mus.add(30.95 - len(rv) / SR, rv, -10)

# ===== 30.9 - 53.2  THE HUNTING GROUND (epic) ===============================
# beds: stream, birds, wind, insects (riders' world)
amb.bed(30.85, 53.4, mono(load('stream2')), -20, fi=0.6, fo=0.25, pan=-0.3)
amb.bed(30.85, 53.4, mono(load('stream1')), -14, fi=0.6, fo=0.25, pan=-0.5)
amb.bed(30.85, 53.4, rmsnorm(mono(load('birds1')), -24), -6, fi=0.8, fo=0.25, pan=0.3)
amb.bed(30.85, 53.4, rmsnorm(mono(load('birds2')), -24), -10, fi=0.8, fo=0.25, pan=-0.2)
amb.bed(30.85, 53.4, rmsnorm(mono(load('windburst')), -24), -10, fi=0.8, fo=0.25, width=1.0)
amb.bed(36.0, 53.4, rmsnorm(seg(mono(load('cicada')), 0, 10), -26), -14, fi=2, fo=0.25, pan=0.6)
fx.add(31.6, verb1(mono(load('hawk')), 0.7, 0.35), -16, pan=0.6)   # raptor over the valley
fx.add(44.9, verb1(mono(load('hawk')), 0.7, 0.35), -20, pan=-0.6)

# pastoral opening on the ney (Shur), before the run
def shur(deg, octv=0, base=293.66):
    o, i = divmod(deg, 7)
    return base * 2 ** ((SHUR[i] + 12 * (o + octv)) / 12)
mus.add(31.0, pad([nt(0, D2), nt(7, D2), nt(12, D2)], 3.0, 1.2, 1.0, 1200), -20)
mus.add(31.2, verb1(ney([(0, 0.9, shur(4)), (0.85, 0.5, shur(3)), (1.3, 1.0, shur(2)), (2.2, 0.9, shur(1))], 0.2), 0.8, 0.45), -12)

# --- deer runs in 33.5, stops in a dust slide 34.5 - 35.1
mus.add(33.45, boom(3.0, 65, 32), -6)
mus.add(33.45, verb1(taiko(1.0, 85), 0.8, 0.4), -6)
gal = act(mono(load('gallop1')), -20)
deer_run = rate(seg(gal, 6.0, 7.6), 1.35)
fx.add(33.55, filt(deer_run, 'highpass', 150), -6, pan=-0.4, fi=0.1, fo=0.2)
fx.add(34.45, grit(0.8, 0.5) * adsr(0.8, 0.05, 0.5), -10, pan=0.1)
fx.add(34.5, rmsnorm(seg(mono(load('footsteps-sand-01')), 0.2, 1.0), -20), -8)
fx.add(35.25, rate(seg(mono(load('kid1')), 0.0, 1.3), 1.0), -16, pan=0.1, fo=0.3)   # alert call
fx.add(35.7, breath(0.4, 400, 2500, 0.25, flutter=30), -16)

# --- epic groove 33.5 - 41.3 (96 bpm), lighter in the close-ups 39.3-41.3
BPM = 96.0; beat = 60 / BPM
def groove(t0, t1, intensity=1.0, double=False):
    t = t0; k = 0
    while t < t1 - 0.01:
        pos = k % 8
        if pos in (0, 3, 6) or (double and pos in (2, 5, 7)):
            mus.add(t, taiko(1.0 if pos == 0 else 0.7, 88 if pos == 0 else 105), -8 - (0 if pos == 0 else 3) + 6 * np.log10(intensity + 1e-3), pan=rng.uniform(-0.2, 0.2))
        mus.add(t, daf(0.5 if pos % 2 else 0.8), -16 + 6 * np.log10(intensity + 1e-3), pan=0.3)
        if double:
            mus.add(t + beat / 2, daf(0.4, False), -19, pan=0.35)
        t += beat; k += 1
groove(33.45, 39.3, 1.0)
groove(39.3, 41.3, 0.35)
# low-string ostinato on D with a Persian E-koron neighbour
def ostinato(t0, t1, g=-14, step=None):
    step = step or beat / 2
    pat = [0, 0, 1.5, 0, 0, 3, 1.5, 0]
    t = t0; k = 0
    while t < t1 - 0.01:
        n = pad([nt(pat[k % 8]), nt(pat[k % 8] + 12)], step * 0.95, 0.01, 0.08, 1800)
        mus.add(t, n, g, pan=-0.15)
        t += step; k += 1
ostinato(33.45, 41.3, -15)
mus.add(33.45, pad([nt(0, D2 / 2), nt(7, D2 / 2)], 8.0, 1.0, 1.5, 400), -12)
# heroic brass/ney line over it
mel = [(0, 1.2, shur(4)), (1.25, 0.6, shur(5)), (1.9, 0.6, shur(4)), (2.5, 1.2, shur(3)),
       (3.75, 0.6, shur(2)), (4.4, 0.6, shur(3)), (5.0, 1.8, shur(1))]
mus.add(34.7, verb1(ney(mel, 0.22), 0.8, 0.4), -10)
mus.add(34.7, brass([shur(0, -1), shur(4, -1)], 5.2, 0.5, 0.8, 1.5), -18)

# --- riders arrive at a walk 36.0 - 39.3 (two horses on dry ground + tack)
hw = act(mono(load('hwalk2')), -20)
fx.add(36.0, seg(hw, 0.3, 3.6), -8, pan=-0.35, fi=0.3, fo=0.3)
hw3 = act(mono(load('hwalk3')), -20)
fx.add(36.1, seg(hw3, 1.0, 4.4), -9, pan=0.3, fi=0.3, fo=0.3)
jing = act(mono(load('keys-jingling-01')), -20)
for t in (36.3, 37.2, 38.1):
    fx.add(t, seg(jing, 0.2, 0.7), -24, pan=rng.uniform(-0.4, 0.4), fi=0.05, fo=0.2)
fx.add(38.3, breath(0.7, 250, 2000, 0.4, flutter=22), -12, pan=-0.3)     # horse snort
fx.add(39.3, breath(1.2, 1500, 7000, 0.1), -14)                          # cloaks
fx.add(40.7, breath(0.6, 250, 2000, 0.35, flutter=24), -18, pan=0.5)

# --- the shot 41.3 - 43.5
mus.add(41.3, riser(0.75, 400, 3500, 0.5), -14)
fx.add(41.32, creak(0.62, 18, 70, (520, 1250, 2100), 0.6), -10, pan=0.1)           # bow draw
fx.add(41.4, filt(noise(0.5), 'bandpass', [2000, 8000]) * adsr(0.5, 0.2, 0.2) * 0.05, -6)  # string past ear
fx.add(41.98, karplus(98, 0.7, 0.993, 0.5) * np.exp(-tvec(0.7) / 0.15), -8, pan=0.1)       # release twang
fx.add(41.98, whoosh(0.3, 2500, 0.6), -10)
fx.add(42.1, mono(load('arrow-flyby-01')), -4, pan=-0.3)
fx.add(42.4, mono(load('arrow-impact-01')), -6, pan=0.15)
fx.add(42.42, mono(load('fruit-slice-01')), -6, pan=0.15)
fx.add(42.43, seg(mono(load('gore-squish-01')), 0, 0.6), -14, pan=0.15, fo=0.3)
mus.add(42.38, boom(2.5, 80, 40, 0.8), -10)
mus.add(42.38, verb1(shimmer(1.8, 14, 2500, 7000, 0.1), 0.85, 0.5), -12)
# seeds raining through leaves 42.5 - 43.6
seeds = np.zeros(int(1.3 * SR), np.float32)
for i in range(110):
    s = rng.random() ** 1.6 * 1.2
    d = 0.03; tt = tvec(d)
    c = np.sin(2 * np.pi * rng.uniform(2500, 6000) * tt) * np.exp(-tt / 0.006) * rng.uniform(0.2, 1)
    a = int(s * SR); seeds[a:a + len(c)] += c
fx.add(42.48, seeds * 0.5, -10, pan=0.25, width=1.0)
fx.add(42.5, filt(noise(1.1), 'bandpass', [3000, 9000]) * adsr(1.1, 0.02, 0.9) * 0.05, -10, pan=0.25)

# --- grazing 43.5 - 46.0: deer + rabbits nibbling fallen seeds
groove(43.5, 46.0, 0.35)
crunch = mono(load('apple-bite-01'))
cbits = [act(h, -20) for h in hits_from('apple-bite-01', 0.25, -20, 0.2)]
for t in (43.7, 44.15, 44.6, 45.0, 45.45):
    if cbits:
        fx.add(t, rate(cbits[rng.integers(len(cbits))], rng.uniform(1.1, 1.4)), -14, pan=rng.uniform(-0.3, 0.3))
for t in (43.9, 44.4, 45.2, 45.7):
    fx.add(t, breath(0.12, 2000, 8000, 0.25), -14, pan=rng.uniform(-0.5, 0.5))   # rabbit sniffs
mus.add(43.5, verb1(ney([(0, 0.4, shur(4, 1)), (0.45, 0.4, shur(5, 1)), (0.9, 0.8, shur(4, 1)), (1.8, 0.7, shur(2, 1))], 0.12), 0.8, 0.4), -14)

# --- the chase 46.03 - 53.2 (double-time drums, galloping, wind)
mus.add(45.95, boom(2.5, 70, 35, 0.9), -8)
groove(46.03, 53.15, 1.0, double=True)
ostinato(46.03, 53.15, -13, step=beat / 2)
mus.add(46.03, pad([nt(0, D2 / 2), nt(7, D2 / 2), nt(12, D2 / 2)], 7.2, 0.5, 0.3, 600), -12)
mus.add(46.03, brass([shur(0, -1), shur(4, -1), shur(0)], 3.0, 0.6, 0.4, 0.8), -16)
mus.add(49.05, brass([shur(5, -2), shur(1, -1), shur(5, -1)], 2.2, 0.6, 0.3, 0.6), -16)
mus.add(51.0, brass([shur(0, -1), shur(4, -1), shur(0)], 2.2, 0.6, 0.2, 1.2), -15)
g4, g5 = act(mono(load('gallop4')), -20), act(mono(load('gallop5')), -20)
fx.add(46.03, seg(g4, 0.4, 3.4), -4, pan=-0.3, fi=0.05, fo=0.3)
fx.add(46.03, seg(g5, 0.2, 3.2), -7, pan=0.25, fi=0.05, fo=0.3)
fx.add(46.03, filt(rate(seg(gal, 3.0, 6.9), 1.35), 'highpass', 150), -9, pan=0.5, fi=0.1, fo=0.3)
fx.add(46.3, whoosh(0.7, 900, 0.5), -12, pan=-0.6)
fx.add(47.05, whoosh(0.6, 700, 0.8), -6, pan=0.2)          # tree trunk passes the lens
fx.add(48.5, breath(0.5, 250, 2000, 0.4, flutter=26), -14, pan=-0.2)
# POV 49.0 - 51.2: close hooves, rushing air, horse breathing on each stride
fx.add(49.0, seg(g4, 4.0, 6.4), -1, fi=0.05, fo=0.2)
wind_rush = filt(noise(2.3, 'pink'), 'lowpass', 1200) * (0.7 + 0.3 * np.sin(2 * np.pi * 0.7 * tvec(2.3)))
amb.add(49.0, wind_rush * 0.4, -6, fi=0.2, fo=0.3, width=1.0)
for t in np.arange(49.15, 51.1, 0.45):
    fx.add(t, breath(0.22, 200, 1500, 0.3), -16)
# skid 51.25 - 52.9
mus.add(51.2, boom(2.0, 75, 38, 0.8), -10)
fx.add(51.3, filt(rate(seg(gal, 10.0, 10.6), 1.3), 'highpass', 150), -12, pan=0.2, fo=0.2)
sk = grit(1.6, 0.7, 200, 5000, 0.05) * env_curve(int(1.6 * SR), [(0, 0), (0.08, 1), (0.9, 0.7), (1.6, 0)])
fx.add(51.45, sk, -6, pan=0.15)
fx.add(51.5, rmsnorm(seg(mono(load('sand-pour-01')), 0, 1.4), -20), -8, pan=0.2)
fx.add(51.5, rmsnorm(seg(mono(load('footsteps-sand-01')), 1.0, 2.2), -20), -10, pan=0.2)
fx.add(52.1, breath(0.9, 300, 3000, 0.08), -12)            # dust cloud settles
fx.add(52.4, breath(0.6, 250, 2000, 0.35, flutter=24), -14, pan=-0.4)

# ===== 53.2 - 57.0  BENEATH THE CARPET EDGE (the pomegranate falls) ========
amb.add(53.2, filt(noise(3.8, 'pink'), 'lowpass', 700) * 0.06, -8, fi=0.2, fo=0.8)
amb.add(53.2, filt(rmsnorm(mono(load('birds1')), -24)[:int(3.8 * SR)], 'lowpass', 1500), -14, fi=0.2, fo=0.8)
mus.add(53.2, verb1(sine_tone(nt(24, D2), 3.5, ((1, 1), (2, 0.2))) * adsr(3.5, 0.3, 1.5) * 0.05, 0.9, 0.6), -10)
fx.add(53.25, thump(200, 0.12, 0.4, 0.6), -14)               # rolls off the edge
fx.add(53.38, whoosh(0.5, 2200, 0.5), -14)                   # falls past the fringe
fx.add(54.15, thump(300, 0.08, 0.25, 0.8), -20)              # a seed follows
# 55.7 looking down through the fringe: it lands far below on the shop floor
fx.add(55.6, whoosh(0.4, 1500, 0.4), -14)
fx.add(55.95, verb1(thump(120, 0.4, 0.9, 0.7), 0.95, 0.75, 0.6, extra=3), -17)
for i, t in enumerate((56.25, 56.45, 56.6)):
    fx.add(t, verb1(thump(240, 0.06, 0.3, 0.9), 0.95, 0.6, 0.5, extra=1.5), -24 - 4 * i)

# ===== 57.0 - 62.9  THE LASSO & THE CONVERSATION (calm) ====================
amb.bed(57.0, 65.2, mono(load('stream1')), -20, fi=0.4, fo=0.4, pan=-0.5)
amb.bed(57.0, 65.2, rmsnorm(mono(load('birds2')), -24), -14, fi=0.4, fo=0.4)
amb.bed(57.0, 65.2, rmsnorm(mono(load('windburst')), -24), -14, fi=0.4, fo=0.4, width=1.0)
fx.add(57.05, breath(0.5, 300, 2500, 0.3, flutter=30), -18, pan=0.2)     # deer breath
for t in (57.45, 57.7, 57.92):                                          # lasso swings
    fx.add(t, whoosh(0.32, 1100, 0.7), -10, pan=-0.1)
fx.add(58.05, whoosh(0.45, 1500, 0.6), -10, pan=0.15)                   # the throw
fx.add(58.3, rmsnorm(seg(mono(load('rope-release-01')), 0, 0.8), -22), -12, pan=0.15)
fx.add(59.4, creak(1.1, 8, 14, (380, 900), 0.4), -14)                   # rope pulled in the fist
fx.add(59.45, breath(1.0, 1500, 7000, 0.12), -14)                       # leather/cloth
fx.add(60.6, breath(0.6, 1500, 7000, 0.12), -14)
fx.add(61.4, breath(0.5, 250, 2000, 0.3, flutter=24), -22, pan=0.6)     # horse, off to the side
mus.add(57.0, pad([nt(0, 146.8), nt(7, 146.8), nt(10, 146.8)], 6.0, 1.0, 1.0, 1300), -20)
mus.add(57.2, verb1(ney([(0, 1.0, shur(2)), (1.0, 0.6, shur(3)), (1.6, 1.4, shur(4)), (3.2, 0.6, shur(3)), (3.8, 1.6, shur(1))], 0.15), 0.8, 0.45), -16)

# ===== 62.9 - 65.1  SUNSET (resolution) ===================================
mus.add(62.85, verb1(daf(0.8), 0.9, 0.5), -12)
mus.add(62.9, pad([nt(0, D2), nt(7, D2), nt(12, D2), nt(16, D2), nt(19, D2)], 3.0, 0.4, 1.3, 2000), -12)
mus.add(62.9, brass([nt(0, D2), nt(7, D2), nt(16, D2)], 2.6, 0.5, 0.5, 1.2), -16)
mus.add(62.95, verb1(rmsnorm(mono(load('gong'))[:int(4 * SR)], -24), 0.9, 0.4), -10, fo=1.5)
amb.add(62.9, mono(load('breeze1'))[:int(2.4 * SR)], -12, fi=0.3, fo=0.6)

# ===== 65.1 - 67.5  BACK THROUGH THE CLOUDS INTO THE SHOP ==================
mus.add(64.75, whoosh(1.2, 700, 0.9), -6)
mus.add(65.0, riser(0.6, 800, 6000, 0.4, tone=False), -14)
mus.add(65.45, verb1(shimmer(2.0, 9, 0, 0, 0.14, scale=[nt(s, 1174.7) for s in SHUR]), 0.9, 0.6), -12)
mus.add(65.5, mono(load('magic-scifi-portal-32')), -14)
amb.add(65.9, filt(noise(1.8, 'pink'), 'lowpass', 800) * 0.07, -8, fi=0.5, fo=0.2)

# ===== 67.5 - 74.67  MORNING IN THE SHOP ==================================
# shutter rolls up, daylight and street noise come in
up = np.zeros(int(1.9 * SR), np.float32)
up += filt(sine_tone(98, 1.9, ((1, 1), (2, 0.6), (3, 0.4), (5, 0.2))), 'lowpass', 1200) * adsr(1.9, 0.15, 0.3) * 0.05
sl2 = (np.diff(np.floor(np.cumsum(np.full(int(1.7 * SR), 18.0)) / SR), prepend=0) > 0).astype(np.float32)
sl2 = sum(filt(sl2, 'bandpass', [f * 0.95, f * 1.05]) for f in (900, 2300, 3700)) * 0.5 * adsr(1.7, 0.2, 0.3)
up[:len(sl2)] += sl2
up += rmsnorm(seg(sh, 2.0, 3.9), -28)
fx.add(67.45, verb1(up, 0.8, 0.35, 1.0, extra=1.2), -4, fi=0.1)
amb.add(67.5, filt(noise(7.2, 'pink'), 'lowpass', 900) * 0.06, -10, fi=0.3, width=0.6)
amb.add(67.7, rmsnorm(seg(mono(load('traffic2')), 2, 9.2), -24), -8, fi=1.2, fo=0.8, pan=-0.2, width=1.0)
amb.add(67.7, rmsnorm(seg(mono(load('birds2')), 0, 7.0), -24), -18, fi=1.5, fo=0.8, pan=-0.4)
# man walks in and picks the pomegranate up
sn = hits_from('sneaker', 0.25, -20, 0.25)
for i, t in enumerate((68.55, 68.95, 69.35, 69.72, 70.05)):
    if sn:
        fx.add(t, sn[i % len(sn)], -16 + i * 1.5, pan=-0.3 + i * 0.12)
fx.add(70.0, breath(0.6, 1200, 7000, 0.15), -12)                 # bends, shirt
fx.add(70.3, thump(380, 0.08, 0.3, 0.5), -16)                    # fingers close on the fruit
fx.add(70.65, breath(0.7, 1200, 7000, 0.12), -14)                # stands up
mus.add(67.6, pad([nt(0, 146.8), nt(7, 146.8), nt(15, 146.8)], 4.6, 1.5, 1.2, 1500), -22)
# final zoom into the carpet gazelle 72.1 -> end
mus.add(71.6, riser(1.0, 400, 5000, 0.35, tone=False), -16)
mus.add(72.05, verb1(rmsnorm(mono(load('single-harp-pluck-01')), -20), 0.9, 0.5), -8)
mus.add(72.1, verb1(shimmer(2.4, 8, 0, 0, 0.14, scale=[nt(s, 587.3) for s in SHUR]), 0.92, 0.6), -12, fo=0.4)
mus.add(72.1, pad([nt(0, D2), nt(7, D2), nt(12, D2), nt(16, D2)], 2.6, 0.3, 0.8, 1800), -14)
mus.add(72.15, verb1(rmsnorm(mono(load('temple-bell-01'))[:int(2.5 * SR)], -22), 0.9, 0.3), -12, fo=0.6)
fx.add(73.0, verb1(rate(seg(kid, 0.0, 0.9), 0.9), 0.95, 0.8, 0.2), -20, fo=0.2)   # echo of the gazelle

# ------------------------------------------------------------- mastering
def master_bus(b):
    x = b.x
    x = signal.sosfilt(sos('highpass', 28), x, axis=0).astype(np.float32)
    if b.name == 'music':   # keep the low end from swamping dialogue / SFX
        lo = signal.sosfilt(sos('lowpass', 110), x, axis=0).astype(np.float32)
        x = x - lo * (1 - db(-4))
    return x

stems = {b.name: master_bus(b) for b in (amb, fx, mus)}
# stem balance
stems['ambience'] *= db(0)
stems['sfx'] *= db(0)
stems['music'] *= db(-4)
mix = sum(stems.values())
# end fade
mix = fade(mix, 0.0, 0.6)
for k in stems:
    stems[k] = fade(stems[k], 0.0, 0.6)

meter = pyln.Meter(SR)
L = meter.integrated_loudness(mix)
target = -18.0            # leaves room for the dub (dialogue sits on top)
lim = pb.Pedalboard([pb.Limiter(threshold_db=-2.0, release_ms=150)])
gain = db(target - L)
for _ in range(4):        # iterate: limiter changes loudness a little
    mix_out = lim((mix * gain).T.astype(np.float32), SR).T * db(-1.0)
    Lo = meter.integrated_loudness(mix_out)
    gain *= db(target - Lo)
os.makedirs(OUT, exist_ok=True)
sf.write(os.path.join(OUT, 'shekargah_soundtrack_mix.wav'), mix_out, SR, subtype='PCM_24')
# stems: same gain for all, no limiting, kept under -1 dBFS so they sum cleanly
pk = max(np.abs(v).max() for v in stems.values())
sg = min(gain, db(-1.0) / pk)
for k, v in stems.items():
    sf.write(os.path.join(OUT, f'stem_{k}.wav'), v * sg, SR, subtype='PCM_24')
print('loudness in', round(L, 1), 'LUFS -> out', round(meter.integrated_loudness(mix_out), 1),
      'peak', round(20 * np.log10(np.abs(mix_out).max()), 2), 'stem gain', round(20*np.log10(sg),1))
for k, v in stems.items():
    print(k, 'LUFS', round(meter.integrated_loudness(v * sg), 1), 'peak', round(20 * np.log10(np.abs(v * sg).max() + 1e-9), 1))
