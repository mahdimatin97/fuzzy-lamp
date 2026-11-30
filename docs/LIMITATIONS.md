# Technical limitations (current: Phase 8)

Honest list of what the software does **not** do yet, or does with known constraints.

## Not implemented yet (by phase)


## Known constraints

* **Library storage is the browser's**: imported files are copied into IndexedDB (subject to
  the browser's quota — usually a large share of free disk; the app asks for persistent
  storage). ADD FOLDER references files instead of copying them on Chromium browsers (File
  System Access API) and asks for read permission again after a restart; elsewhere it imports
  copies. Clearing site data removes the library. Stems are not stored in the browser (the
  stem service keeps its own cache).
* **Library size**: the table renders the first 400 matches of a view (search narrows it);
  background analysis takes ~1–2 s per track.

* **Stem separation is offline preparation**, not real time: it needs the local Python service
  (`python stems/server.py`, PyTorch + Demucs, ~80 MB model downloaded on first use) and takes
  about 1.2× the track length on a 4-core CPU (much faster with a CUDA GPU). The deck keeps
  playing the original mix meanwhile; results are cached per track. Separation quality is
  Demucs' (excellent on drums/bass, very good on vocals; some bleed in "other").
* **Stem memory**: 4 stereo 16-bit stems add ~92 MB per 10 minutes at 48 kHz per deck.
* **Effects**: one effect per channel at a time (not chains); switching type while ON fades the
  old effect out (its tail is dropped); FX parameters are automatable (WET, PARAM) but the AI
  transitions only use the echo, filter and EQ so far.

* **Smart transitions assume a steady outgoing deck**: the start point is computed from the
  current position and tempo. Moving the outgoing tempo, looping or jumping after a
  transition was scheduled shifts the musical alignment (the incoming deck still beat-syncs
  when it starts). Touching an automated control takes it over; ABORT cancels the rest.
* **Preview** re-decodes both files and renders up to 75 s offline (a few seconds of work);
  while a deck is playing it needs a headphone output (split or 3-4).
* **AI recommendation** is rule-based (tempo gap, grid confidence, key relation, energy
  difference, detected drop / hot cue A, remaining time) — transparent, not a trained model.
* **Key detection** finds one global key per track (no key changes). Ambiguous material (a
  single repeated chord, atonal or heavily percussive music) gets low confidence — shown with
  a "?" and not used for harmonic decisions below 30 %. Relative major/minor (e.g. Am / C)
  is the most common confusion; both share the Camelot number.
* **Song structure** is derived from energy and band levels on the beat grid (not from
  melody/lyrics), so "verse" vs "chorus" is an energy distinction; sections are found on 4/8-bar
  phrases and need a reliable beat grid. Loop-based tracks with no arrangement get one section.

* **Beat grids are constant-tempo.** Live drummers, tempo changes or old recordings with
  drifting tempo get a single average BPM (lower confidence); Sync then corrects drift
  continuously with up to ±2 % rate correction. Dynamic grids are not implemented.
* **Downbeat detection** uses low-frequency energy accents; on tracks with an identical
  kick/bass on every beat it can be off by one or more beats — use the grid's DOWNBEAT button
  at a bar start. BPM octave errors (half/double) can be fixed with ½× / 2×.
* **Analysis results** are cached for the browser session only (persistent library: Phase 8).
  A 6-minute track takes ~1–2 s to analyse in the worker.

* **Scratching** is a direct "vinyl" model: no motor torque/inertia simulation, no platter
  start/brake time, and the browser's pointer events (~60–120 Hz) limit how fast hand
  movements are tracked. A controller/MIDI jog (later) gives better resolution.
* **Changing key-lock quality** reconfigures the stretchers on the audio thread (a one-off
  allocation); it is crossfaded, but avoid switching it mid-set on a slow machine.

* **EQ phase**: the isolator EQ is always in the signal path. With all bands at 0 dB it is an
  all-pass (level-flat within 0.1 dB, but phase-shifted around 250 Hz / 2.5 kHz), like
  hardware DJ-mixer isolators, so the master is no longer sample-identical to the file even
  at unity tempo. Bypassing it when flat would cause an audible notch the moment a knob moves.
* **Headphone output**: needs either one stereo output in *split* mode (master mono left,
  cue mono right, with a Y-splitter) or a 4+ channel interface (*3-4* mode). Sending the cue to
  a second, separate audio device is not supported (two clocks would drift).
* **Automation** has no UI of its own yet; it is driven by `EngineClient.automate()` and will
  be used by the Smart Transition engine in Phase 5. Mixer parameters only (deck tempo
  automation arrives with Sync in Phase 4/5).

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
