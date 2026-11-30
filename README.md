# HYBRID DJ PRO

Professional DJ mixing software with a real-time C++ audio engine — two independent decks
with real time-stretching (tempo without pitch) and pitch-shifting (key without tempo), a
central mixer, and (from Phase 5) an AI Smart Transition engine that drives the same mixer.

**Current status: all 9 phases complete** — audio engine, two decks, full mixer, beat grid &
Sync, AI Smart DJ with 10 transition styles, key/structure analysis, effects, stems, library,
**mix recorder**, installable offline app; the 10 acceptance tests pass on real MP3/FLAC/AAC/AIFF/WAV
files ([report](docs/ACCEPTANCE_REPORT.md)). راهنمای فارسی: [docs/USER_GUIDE.fa.md](docs/USER_GUIDE.fa.md). See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the
design, pipeline, engine choice, roadmap and risks, [docs/TESTING.md](docs/TESTING.md) for
the acceptance-test status and [docs/LIMITATIONS.md](docs/LIMITATIONS.md) for what is not
there yet.

![console](docs/images/console.png)

![library](docs/images/library.png)

## What works

* **Engine**: C++17 core compiled to WebAssembly, running inside an AudioWorklet on the
  browser's real-time audio thread. Every sample is produced by the engine (no
  `playbackRate`, no browser playback nodes).
* **Two independent decks**: load (button, drag-and-drop, track tray), play/pause, CDJ-style
  CUE (set / back-cue / hold-to-preview), 8 hot cues, loop in/out/exit/reloop/halve/double,
  click-to-seek overview, scrollable detail waveform (RGB frequency colouring), jog wheel
  (visual platter + pitch bend), tempo fader ±8/16/50 %, **key lock** (Signalsmith Stretch),
  **key shift −12…+12 semitones**, pitch-bend buttons (bend grows while held). Unity tempo is
  bit-exact. Jog wheel in **VINYL** mode scratches (forwards/backwards, hold to stop) or in
  **NUDGE** mode bends the tempo. **TAP** tempo, click the BPM to type a target BPM, BPM limits
  (default 60–200), key-lock quality High/Eco in settings.
* **Mixer**: per channel TRIM, 3-band isolator EQ (HI/MID/LOW, +6 dB to full KILL), one-knob
  LPF/HPF filter, headphone CUE (pre-fader), channel fader with meter, emergency CUT, A/THRU/B
  assign; crossfader with SMOOTH/LINEAR/SHARP curves; master level, look-ahead safety limiter
  (−0.3 dBFS), LIM/OVER lamps; headphones LEVEL and CUE/MASTER blend, routed as split cue or to
  outputs 3-4 of a multichannel interface.
* **Beat grid & Sync**: automatic BPM, beat grid and downbeat analysis on load (with
  confidence), grid editing (shift, ½×/2×, DOWNBEAT), beat and bar lines on the waveform,
  bar.beat counter, **SYNC** (tempo + beat-phase lock, the first synced deck leads),
  **Q**uantize, auto beat loops ½–16, beat jump ±4/±16, master BPM in the top bar.
* **Track analysis**: key detection (Camelot, with tuning), energy level 1–10, and song structure
  (intro, verse, chorus, breakdown, build-up, drop, outro) drawn as a coloured strip on the
  waveforms, with the current section on each deck.
* **Library** (bottom tab LIBRARY, ▴ to expand): import files or add a folder; every track is
  analysed once in the background (BPM, key, energy, structure) and everything — tracks,
  analysis, playlists, play history, settings — is kept in the browser across restarts. Search
  with `bpm:120-128 key:8A energy:6+`, sort any column, keys coloured by harmonic match to the
  track on air, *Compatible with A/B* views, 30-second headphone pre-listen, playlists with M3U
  export, history with CSV export. Double-click or drag a row onto a deck to load it.
* **Effects** (bottom tab FX & STEMS): per-deck beat-synced FX unit — Echo, Reverb, Delay,
  Flanger, Phaser, Beat Repeat, Roll, Noise, Filter, Distortion, Transient shaper — with ON,
  WET, PARAM and BEATS; echo/delay/reverb tails ring on after OFF.
* **Stems**: SEPARATE STEMS sends the track to the local Demucs service; then VOCALS / DRUMS /
  BASS / OTHER pads mute (click) or solo (shift-click) each stem live. With stems on both decks
  the AI blends swap the vocals on a downbeat so two vocals never overlap.
* **AI Smart DJ** (top bar: MANUAL / AI SMART DJ, bottom tab): analysis of the current and
  next track, BPM / key compatibility, recommended transition with confidence, structure-aware 10 styles
  (Smooth Blend, Classic DJ Mix, Beat Sync Mix, Bass Swap, Filter Sweep, Echo Out, Build Up &
  Drop, Quick Cut, Long Blend, Custom Manual), 4/8/16/32 bars or custom seconds, start on the
  next bar / phrase / outro, **PREVIEW** (rendered by the engine, heard in the headphones),
  **SMART SWITCH** in Assisted, Semi-auto (GO) or Full-auto, **MANUAL SWITCH**, **ABORT**.
* **Automation scheduler** (for the AI transitions): sample-accurate parameter ramps inside
  the audio thread; touching a control takes it over. Automated controls glow purple.
* **Mix recorder** (top bar **REC**): records the master output (after the limiter — what
  the audience hears) with a running timer and level; STOP opens a save dialog: **SAVE WAV**
  (24-bit or dithered 16-bit), **TRACKLIST .TXT** and **CUE SHEET** with the time each track
  went on air. Optional *record directly to a file* for long sets (Settings → Recording).
* **Installable app**: in Chrome/Edge the production build shows **INSTALL APP**; the installed
  app opens in its own window and works offline.
* **System**: output-device selection, 44.1/48 kHz, latency, DSP load, status,
  diagnostics drawer with event log, keyboard shortcuts.
* **Formats** (library, decks): MP3, WAV, FLAC, AAC/M4A, OGG via the browser decoder; AIFF/AIFF-C via a built-in parser.

## Quick start

Requirements: Node.js ≥ 22, a Chromium-based browser (Chrome/Edge recommended; Firefox
works without output-device selection).

```bash
cd app
npm install
npm run dev          # http://localhost:5173  → click POWER ON, then load tracks
```

Production build: `npm run build` (output in `app/dist/`, a static site; serve it over
http(s) — AudioWorklets do not run from `file://`). `npm run preview` serves the build
(http://localhost:4173); open it in Chrome/Edge and click **INSTALL APP** in the top bar to
install HYBRID DJ PRO as a desktop app that also works offline.

The compiled engine (`app/public/engine/hdj-engine.wasm`) is committed, so a C++
toolchain is only needed when you change the engine.

## Stem separation service (optional)

Requires Python 3.10+ (CPU is fine; a CUDA GPU is much faster):

```bash
python -m venv stems/.venv
stems/.venv/bin/pip install -r stems/requirements.txt --extra-index-url https://download.pytorch.org/whl/cpu
stems/.venv/bin/python stems/server.py        # http://127.0.0.1:8765 (URL configurable in Settings)
```

On Windows use `stems\.venv\Scripts\python`. The first separation downloads the Demucs model
(~80 MB). Test: `stems/.venv/bin/python stems/test_separation.py`.

## Building the engine

```bash
# WebAssembly (downloads the WASI SDK into ./.toolchain on first run)
./scripts/build-wasm.sh

# Native build + acceptance tests + offline renderer
cmake -S engine -B engine/build -DCMAKE_BUILD_TYPE=Release
cmake --build engine/build -j
./engine/build/hdj_tests engine/build/test-output
```

After editing `engine/include/hdj/Protocol.h`, run `npm run protocol` in `app/` (done
automatically by `dev`/`build`) to regenerate the TypeScript protocol.

## Tests

```bash
./engine/build/hdj_tests engine/build/test-output   # 184 measured checks on rendered audio
cd app && npm test                                  # WASM, analysis (BPM/key/structure) and smart-transition tests
cd app && npm run build && npm run e2e              # real browser end-to-end
cd app && npm run build && npm run acceptance       # the 10 acceptance tests on MP3/FLAC/AAC/AIFF/WAV files
```

## Project structure

```
engine/                 C++ audio engine (host-agnostic)
  include/hdj/          Engine, Deck, Voices, Mixer, Track, Protocol (single source of truth), C ABI
  src/                  implementation
  tests/                offline acceptance tests (render + measure)
  tools/hdj_render.cpp  offline two-deck mix renderer
  third_party/          Signalsmith Stretch + Linear (MIT, vendored)
app/                    React + TypeScript application (Vite)
  public/engine/        compiled hdj-engine.wasm
  src/engine/           EngineClient, AudioWorklet processor, WASM wrapper, generated protocol
  src/analysis/         analysis Web Worker (waveforms; BPM/key in later phases)
  src/audio/            decoding (incl. AIFF) and tag reading
  src/library/           IndexedDB library: tracks, analysis, playlists, history, settings
  src/ai/               transition planner, Camelot, Smart DJ controller, preview worker
  src/ui/, src/state/   interface
  tests/                WASM integration tests, browser e2e
stems/                  stem separation service (Python, Demucs) + separation test
scripts/                WASM build, toolchain fetch, protocol generator
docs/                   architecture, testing, limitations, acceptance report, Persian user guide
```

## Keyboard

`Q`/`P` cue A/B · `W`/`O` play A/B · `1–4`/`7–0` hot cues · `A`/`L` loop in ·
`S`/`;` loop out · `D`/`'` reloop/exit · `Z`/`X`/`C` crossfader A/B/centre ·
shift-click a hot cue to delete it.

## Licences

Application code: see repository owner. Vendored: Signalsmith Stretch and Signalsmith
Linear (MIT) — see `engine/third_party/`.
