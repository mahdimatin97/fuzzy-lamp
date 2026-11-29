# Technical limitations (current: Phase 1)

Honest list of what the software does **not** do yet, or does with known constraints.

## Not implemented yet (by phase)

* **Phase 2** — trim/gain knob, 3-band EQ, channel filters, crossfader curve selection,
  headphone cue bus. Engine outputs 4 channels; channels 2/3 (cue) are silent until then.
* **Phase 4** — BPM detection, beat grid, Sync, beat loops, quantize. The BPM readout only
  shows a value when the file has a BPM tag (shown × current tempo); otherwise "—".
* **Phase 5/6** — Smart DJ (AI) mode, Smart Switch, transitions, key detection, Camelot,
  energy and phrase analysis. No AI controls are shown in the UI until they work.
* **Phase 7** — effects and stem separation.
* **Phase 8** — persistent library, playlists, history. The track tray holds the files
  imported in the current session only.

## Known constraints

* **Pitch accuracy of Signalsmith Stretch on pure tones**: measured on isolated sine waves,
  key shifts are within ±10 cents (mean ≈ 2.5 cents; the worst cases are low pure tones).
  This is intrinsic to the library (identical when calling it directly, independent of block
  size) and not audible on full music mixes, but the acceptance tests use a 10-cent
  tolerance. Tempo changes do not alter pitch measurably (< 1 Hz at 440 Hz).
* **Stretcher latency**: ~90–120 ms internal latency is fully compensated for start/cue/jump
  (pre-roll) and for the reported position, but a *live* tempo or key change becomes audible
  after that latency.
* **Vinyl mode (key lock off) above +8 %**: the sinc resampler keeps 94 % of the band; at
  large speed-ups some content above ~20 kHz can alias.
* **Browser host**: no ASIO/exclusive mode; latency is whatever the browser/OS provides
  (shown in the top bar). Output-device selection needs `AudioContext.setSinkId`
  (Chrome/Edge 110+); elsewhere the system default output is used. Device names appear only
  after granting audio permission (the "names" link).
* **Sample-rate change** (44.1 ↔ 48 kHz) restarts the engine and re-decodes loaded tracks;
  playback state, cues, loops and tempo are restored, but there is a short gap.
* **Memory**: tracks are stored as 32-bit float stereo in WASM memory (~23 MB per minute at
  48 kHz; 4 GB address space). A 10-minute track uses ~230 MB.
* **DSP-load meter**: AudioWorklets have no high-resolution clock in some browsers, so the
  load is averaged over ~1 s from a 1 ms clock; it is an estimate.
* **AIFF**: PCM and AIFF-C `sowt`/`fl32` are supported; compressed AIFF-C variants are not.
  Other formats depend on the browser decoder (MP3, WAV, FLAC, AAC/M4A, OGG in Chrome).
* **Headless verification**: automated tests verify the rendered audio numerically and the
  real browser pipeline via telemetry; they do not listen through speakers.
