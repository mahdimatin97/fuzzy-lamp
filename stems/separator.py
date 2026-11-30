"""Stem separation with Demucs (htdemucs): vocals, drums, bass, other.

Offline preparation, as the brief allows: real-time separation of full mixes is too
expensive on a CPU, so tracks are separated once, cached by content hash, and the stems are
then played by the audio engine in real time with per-stem gains.
"""

from __future__ import annotations

import hashlib
import os
import threading
from pathlib import Path
from typing import Callable

import numpy as np
import torch
from demucs.apply import apply_model
from demucs.pretrained import get_model

STEM_ORDER = ["vocals", "drums", "bass", "other"]  # order used by the audio engine
MODEL_NAME = os.environ.get("HDJ_DEMUCS_MODEL", "htdemucs")
CACHE_DIR = Path(os.environ.get("HDJ_STEM_CACHE", Path(__file__).parent / "cache"))

_model = None
_model_lock = threading.Lock()


def load_model():
    global _model
    with _model_lock:
        if _model is None:
            torch.set_num_threads(max(1, os.cpu_count() or 1))
            m = get_model(MODEL_NAME)  # downloads the weights on first use
            m.eval()
            _model = m
    return _model


def content_key(pcm: np.ndarray, sample_rate: int) -> str:
    h = hashlib.sha1()
    h.update(str(sample_rate).encode())
    h.update(pcm.tobytes())
    return f"{MODEL_NAME}-{h.hexdigest()}"


def separate(pcm: np.ndarray, sample_rate: int, progress: Callable[[float], None] | None = None) -> np.ndarray:
    """pcm: float32 (2, n) at the model sample rate. Returns int16 (4 stems, 2, n) in STEM_ORDER."""
    model = load_model()
    if sample_rate != model.samplerate:
        raise ValueError(f"send audio at {model.samplerate} Hz (got {sample_rate})")
    key = content_key(pcm, sample_rate)
    cached = CACHE_DIR / f"{key}.npy"
    if cached.exists():
        if progress:
            progress(1.0)
        return np.load(cached)

    wav = torch.from_numpy(pcm.astype(np.float32))
    ref = wav.mean(0)
    mean, std = ref.mean(), ref.std() + 1e-8
    wav = (wav - mean) / std
    n = wav.shape[1]
    # Outer chunks give progress feedback; Demucs splits further internally. Chunks overlap
    # by 2 s and are crossfaded so the seams are inaudible.
    chunk, overlap = 60 * sample_rate, 2 * sample_rate
    out = torch.zeros(len(model.sources), 2, n)
    weight = torch.zeros(n)
    start = 0
    while start < n:
        end = min(n, start + chunk)
        a = max(0, start - overlap)
        with torch.no_grad():
            est = apply_model(model, wav[None, :, a:end], device="cpu", shifts=0, split=True, overlap=0.25, progress=False)[0]
        w = torch.ones(end - a)
        ramp = min(overlap, end - a)
        if a > 0:
            w[:ramp] = torch.linspace(0, 1, ramp)
        out[:, :, a:end] += est * w
        weight[a:end] += w
        if progress:
            progress(end / n)
        start = end
    out = out / weight.clamp_min(1e-6)
    out = out * std + mean
    order = [model.sources.index(s) for s in STEM_ORDER]
    stems = out[order].numpy()
    pcm16 = np.clip(np.round(stems * 32767.0), -32768, 32767).astype(np.int16)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    np.save(cached, pcm16)
    return pcm16
