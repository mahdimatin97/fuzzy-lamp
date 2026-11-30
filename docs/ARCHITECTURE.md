# HYBRID DJ PRO — Software Architecture

This document answers the six design questions from the project brief: the overall
architecture, the audio pipeline, the choice of audio engine, how Manual and AI modes share
one mixer, the roadmap, and the technical risks.

---

## 1. System architecture

```
┌──────────────────────────────── UI thread (React + TypeScript) ───────────────────────────────┐
│  TopBar · Decks · Mixer · Waveforms · Track tray · Diagnostics       Smart DJ panel (Ph. 5–6)  │
│        │ control events                     ▲ telemetry (30 Hz)            │                    │
│        ▼                                    │                              ▼                    │
│  ┌──────────────────── EngineClient (src/engine/EngineClient.ts) ────────────────────────────┐ │
│  │ command API (play, cue, setTempo, setCrossfader …) · file decoding · device / sample-rate │ │
│  │ management · telemetry store · position extrapolation for 60 fps visuals                  │ │
│  └───────┬──────────────────────────────────────────────────────────────────────────▲────────┘ │
└──────────┼──────────────────────────────────────────────────────────────────────────┼──────────┘
           │ postMessage (commands, PCM uploads)                    postMessage (telemetry)
┌──────────▼──────── Audio thread: AudioWorklet (src/engine/worklet/engine-processor.ts) ────────┐
│   WasmEngine wrapper ── C ABI (hdj_api.h) ──►  hdj-engine.wasm  (C++17 engine core, engine/)   │
│                                                                                                │
│   Deck A ─┐   Deck = transport · cue · hot cues · loops · tempo/key                            │
│           ├─► Mixer: channel strip (meter → fader → cut → crossfader gain) → master → limiter  │
│   Deck B ─┘                                                                       │           │
└───────────────────────────────────────────────────────────────────────────────────┼───────────┘
                                                                                     ▼
                                                                AudioContext destination / sink device

┌─────── Analysis Web Worker (src/analysis) ───────┐   ┌──── Offline / native (engine/) ────────┐
│ waveform bands (Ph.1) · BPM · beat grid · key ·   │   │ hdj_tests: acceptance tests on real     │
│ energy · phrases (Ph.4/6)                         │   │ rendered audio · hdj_render: offline mix│
└───────────────────────────────────────────────────┘   └─────────────────────────────────────────┘
┌─────── Stem separation service (stems/, Python) ──┐
│ HTTP on 127.0.0.1:8765 · Demucs htdemucs (CPU/GPU) │
│ PCM in → vocals/drums/bass/other int16 out, cached │
└────────────────────────────────────────────────────┘
```

### Modules and responsibilities

| Layer | Path | Responsibility |
|---|---|---|
| Engine core (C++17) | `engine/include/hdj`, `engine/src` | All real-time DSP: decks, voices, mixer, limiter, metering. No I/O, no allocation in the render path, host-agnostic. |
| Protocol | `engine/include/hdj/Protocol.h` | **Single source of truth** for every command and query. `scripts/gen-protocol.mjs` generates the TypeScript mirror, so UI and engine cannot drift. |
| C ABI | `engine/include/hdj/hdj_api.h`, `engine/src/CApi.cpp` | Stable boundary used by WebAssembly, Node tests and any future native host. |
| WASM build | `scripts/build-wasm.sh` | Compiles the same sources with the WASI SDK (clang + libc++) into `app/public/engine/hdj-engine.wasm` (≈150 KB). |
| Audio host | `app/src/engine/worklet/engine-processor.ts` | Runs the engine on the browser's real-time audio thread; chunked track upload; DSP-load accounting; telemetry. |
| Engine client | `app/src/engine/EngineClient.ts` | The only API the UI (and later the AI) uses. Owns the AudioContext, devices, sample rate, decoding. |
| Analysis | `app/src/analysis` | Non-real-time analysis in a Web Worker. |
| UI | `app/src/ui`, `app/src/state` | React components. Controls are optimistic local state; displays come from telemetry. Canvases (waveforms, meters, jog) draw per animation frame without React re-renders. |

The audio engine is completely separate from the UI (rule 14.6): the UI can only send
protocol commands and read telemetry; it never touches audio buffers.

---

## 2. Audio processing pipeline

### Per render quantum (128 frames in the browser; any size natively)

```
for each deck:
   Deck::process
     ├─ rate smoothing (pitch fader + bend, τ = 20 ms)
     ├─ voice selection:  Direct  (bit-exact at 1.0×, windowed-sinc resampling = vinyl mode)
     │                    Stretch (Signalsmith Stretch: tempo and key independent)
     ├─ discontinuities (hot cue jump, loop-out, voice switch) → crossfade between two voice slots
     ├─ loop wraps → 128-frame raised-cosine splice inside the track reader
     └─ start/stop → 4 ms de-click envelope
Automation::evaluate (every 32 frames while lanes exist) → writes mixer parameters
Mixer::process
   ├─ channel strip: TRIM → 3-band isolator EQ (LR4 crossovers, kills) → DJ FILTER (TPT SVF)
   │                 → pre-fader meter ─┬─ CUE on → headphone bus
   │                                    └─ fader (audio taper) → CUT ramp (3 ms) → crossfader gain
   │                                       (curve smooth/linear/sharp, assign A/THRU/B)
   ├─ sum → master gain (smoothed) → over-detection
   ├─ look-ahead brick-wall limiter (1.5 ms, ceiling −0.3 dBFS) → master peak meter
   └─ headphones = cue bus ↔ master blend → level → own limiter → phones meter
outputs: ch 0/1 master, ch 2/3 headphones; the worklet routes them: off / split cue
         (master mono L, phones mono R) / outputs 3-4 of a multichannel interface
```

### Tempo, pitch and key are three different things

| Control | Implementation | Effect |
|---|---|---|
| Tempo (pitch fader, key lock ON) | Stretch voice, input/output ratio = tempo | Duration changes, pitch unchanged |
| Key shift / transpose (−12…+12 st) | Stretch voice transposition | Pitch changes, duration unchanged |
| Tempo with key lock OFF ("vinyl") | Direct voice, sinc resampling | Speed and pitch move together like a turntable |
| Pitch bend / jog nudge | Temporary rate offset on whichever voice is active | Temporary phase correction |
| Scratch (jog in VINYL mode) | Direct voice with a signed rate that follows the hand (−4…+4×, 6 ms smoothing) | Record-like: pitch follows speed, plays backwards |

`playbackRate` is never used: the browser's `AudioBufferSourceNode` is not involved in
playback at all; every sample is produced by the engine.

### Latency-compensated position

A phase-vocoder stretcher has ~120 ms of internal latency. The deck hides it:

* **Start / cue / hot cue** use Signalsmith's `outputSeek` pre-roll, so audio starts
  instantly at the requested sample.
* **Position reporting**: every input frame fed to the stretcher gets a stream index mapped
  to its source frame (`feedMap`), and every output sample records which stream position it
  was processed at (`history`). The heard position is therefore exact even across loops,
  jumps and tempo changes. The test `heard position is latency-compensated` verifies that
  clicks in the output occur within 4 ms of the reported position. This is what beat sync
  (Phase 4) and the transition engine (Phase 5) depend on.

### Beat grid and Sync

* Analysis (`app/src/analysis/beats.ts`, Web Worker): onset envelope (log spectral flux at
  200 frames/s) → autocorrelation tempo candidates with a log-normal prior → comb-filter
  refinement to ~0.002 BPM over the whole track → phase → downbeat from low-band energy →
  confidence (phase contrast × segment consistency × candidate separation). Constant-tempo
  grid, as rekordbox/Serato use by default.
* The grid lives in the engine deck (`SetBeatGrid`). Quantize snaps cue/hot-cue/loop points
  and keeps the beat phase on hot-cue jumps; auto loops start on the current beat.
* Sync (`Engine::updateSync`, every ≤128 frames in the audio thread): the follower's tempo is
  set to the leader's BPM (×2/×½ allowed); on engage or play it jumps onto the leader's beat
  phase (crossfaded), then a proportional rate correction (≤ 2 %, τ = 0.75 s) holds the lock.
  Phase is measured from the latency-compensated heard positions.

### Smart transitions

```
snapshot (telemetry frame + deck states) ─► recommend() ─► plan()
   plan = prepare commands  (sync incoming, cue to a bar-aligned entry, kills, assign)
        + events            (play incoming / pause outgoing / sync off at exact engine frames)
        + lanes             (crossfader, EQ, filter, echo, tempo automation on the engine clock)
executePlan(target, plan)   target = live EngineClient | offline preview engine | tests
```

The live engine, the offline preview (a second WASM engine in a Worker that renders the same
plan) and the acceptance tests all execute plans through the same `executePlan`, so the
preview is exactly what will happen. Manual moves take over individual parameters; ABORT
cancels all pending lanes and events and leaves the mix where it is.

### Effects and stems

```
channel strip … fader → CUT → crossfader → FX unit (post-fader) → transition echo → master
deck reader: original mix  ──or──  Σ stem[i] × gain[i]  (vocals, drums, bass, other)
```

Effects run in the engine on the real channel audio; delay/LFO/repeat lengths follow the
deck tempo every block. Echo, delay and reverb are send-style (their tails continue after OFF);
the others are inserts with a smoothed wet mix; beat repeat / roll capture from the moment they
are engaged and loop seamlessly with an exact musical period. Stems are produced offline by
the local service (≈1.2× real time on a 4-core CPU) — the brief's allowed "offline analysis and
preparation" path — and are then mixed per sample by the deck, so muting, soloing and the AI's
vocal swaps act on live audio. Switching between mix and stems restarts the voice with a
crossfade so the change is immediate and click-free.

### Library and persistence

```
IndexedDB "hdj-library":  tracks · files (Blob or FileSystemFileHandle) · analysis · playlists · history · settings
import ─► record (tags) ─► background queue: decode (OfflineAudioContext) ─► analysis worker ─► analysis store
deck load ─► EngineClient.recall(id): memory ─► IndexedDB ─► (only if missing) analyse
```

The engine knows nothing about the library: `EngineClient.setAnalysisStore()` plugs the
persistent store into its analysis cache, and grid edits made on a deck are written back.

### Track loading

File → `decodeAudioData` (or the built-in AIFF parser) at the engine sample rate → PCM is
transferred (zero-copy) to the worklet → copied into WASM memory in 96 000-frame chunks per
quantum so the other deck never glitches → `hdj_deck_load`. In parallel the analysis worker
computes the waveform.

---

## 3. Audio engine selection

**Decision: a portable C++17 DSP core + Signalsmith Stretch, compiled to WebAssembly and
hosted in an AudioWorklet for the React application; the same core links natively for tests
and for a JUCE desktop host.**

| Option | Verdict |
|---|---|
| JUCE + C++ native app | Best device access (ASIO/CoreAudio, multi-output), but the UI must then be JUCE or an embedded web view, and it cannot be developed/tested headlessly here. **Kept as a host target**: the core has no browser dependencies, so `JUCE AudioIODeviceCallback → hdj::Engine::process` is a thin adapter (roadmap Phase 9b). |
| Web Audio graph (AudioBufferSourceNode + playbackRate, BiquadFilterNode …) | Rejected: playbackRate couples tempo and pitch, scheduling is not sample-accurate for our needs, and DSP would be split between C++ and browser nodes. |
| **C++ core in WASM inside one AudioWorklet** | **Chosen.** One deterministic, sample-accurate render callback owns every deck and the mixer — exactly like a native engine. The identical code runs natively for offline acceptance tests. |
| Rubber Band Library | Excellent quality but GPL (commercial licence otherwise) and heavier CPU. Signalsmith Stretch is MIT, designed for real-time, and has proven WASM performance. Rubber Band can be added behind the same `StretchVoice` interface if needed. |
| Signalsmith Stretch | **Chosen** for time-stretching and pitch-shifting (MIT, vendored in `engine/third_party`). |

The browser host gives ~10–40 ms output latency depending on OS/driver (Chrome reports it in
the top bar). That is fine for mixing; sub-5 ms latency for scratching needs the native host.

---

## 4. How Manual and AI modes share one mixer

There is exactly **one** engine, **one** mixer and **one** command protocol.

* Manual mode: UI controls → `EngineClient` → protocol commands → engine parameters.
* The automation scheduler exists since Phase 2 (`engine/include/hdj/Automation.h`,
  `EngineClient.automate()`), verified by an automated bass-swap test and a browser test.
* AI mode (Phase 5): the Smart Transition engine plans a transition as a **timeline of
  parameter automation** (beat-aligned sample times: crossfader curve, channel faders, EQ
  bass swap, filter sweep, FX sends, tempo ramps). The plan is sent to the engine and
  executed **inside the audio thread** by an automation scheduler that writes the same
  parameters a human moves. Execution is sample-accurate and immune to UI-thread jitter.
* Shared rules: (1) every parameter is smoothed in the engine, so automated moves are as
  click-free as manual ones; (2) **manual takeover** — touching a control that is under
  automation cancels the automation of that parameter only (the DJ always wins); (3) the
  engine reports which parameters are automated so the UI can animate the controls.
* Switching between Manual and AI therefore never touches the audio path: it only changes
  who sends commands. Playback is never interrupted (acceptance test 8).
* Assisted / Semi-automatic / Fully automatic are just different policies over the same
  plan: show it; prepare decks and wait for the trigger; or prepare and execute.

---

## 5. Development roadmap

| Phase | Scope | Status |
|---|---|---|
| 1 | Architecture, C++ engine core, WASM/AudioWorklet host, two independent decks (transport, CDJ cue, 8 hot cues, loops, tempo + key via Signalsmith, key lock, pitch bend, jog), minimal mixer (channel faders, emergency cut, constant-power crossfader, master, safety limiter, meters), waveform overview/detail, track tray, device/sample-rate selection, diagnostics, tests | **Done** |
| 2 | Mixer: trim/gain, 3-band isolator EQ (LR4, 250 Hz / 2.5 kHz) with kills, one-knob LPF/HPF filter, crossfader curves (smooth/linear/sharp) + A/THRU/B assign, headphone cue bus (PFL, cue/master blend, level, split-cue or outputs 3-4), sample-accurate automation scheduler with manual takeover | **Done** |
| 3 | Tempo/pitch refinement: jog VINYL (scratch: signed-rate direct voice, forwards/backwards, hold-to-stop) and NUDGE modes, key-lock quality High/Eco with click-free switch, tap tempo, target-BPM entry, adjustable 60–200 BPM limits, progressive pitch-bend buttons, ±8/16/50 % ranges | **Done** |
| 4 | BPM detection + beat grid + downbeat (analysis worker, cached per session), grid editing (shift, ½×/2×, downbeat), quantize, auto beat loops ½–16, beat jump ±4/16, SYNC (tempo + continuous phase lock, double/half time), bar.beat counter, master BPM | **Done** |
| 5 | Smart Transition engine: planner (`app/src/ai/planner.ts`) with 10 styles, 4/8/16/32 bars or custom seconds, start on next bar / 8-bar phrase / outro, bar-aligned entry (cue, hot cue A for drops, bar 1), tempo sync (×2/½), Camelot key logic (tag keys), rule-based recommendation + confidence; engine support: sample-accurate scheduled deck events, tempo automation, tempo-synced echo; offline preview rendered by a second engine instance and played in the headphones; Smart Switch (Assisted / Semi / Full), GO, Manual Switch, Abort; Manual/AI mode switch | **Done** |
| 6 | Key detection (`analysis/key.ts`: tuned chroma, KK + Temperley profiles, relative-key tie-break, confidence), energy level 1–10 + per-bar curve and song structure (`analysis/structure.ts`: bar-level novelty on 4/8-bar phrases, intro / verse / chorus / breakdown / build-up / drop / outro), planner phrase matching (incoming main section lands as the transition ends, Build Up & Drop enters on the detected drop, outro start on the detected outro), energy- and key-aware recommendation; UI: section strip, AUTO key in Camelot, energy and current section | **Done** |
| 7 | Effects in the C++ core: one beat-synced FX unit per channel (echo, reverb, delay, flanger, phaser, beat repeat, roll, noise, filter, distortion, transient shaper) with ON / WET / PARAM / BEATS, trails for time-based effects; stem separation: local Python service (`stems/`, Demucs htdemucs, cached), stems loaded into the deck (16-bit) and rebuilt in real time with per-stem gains; vocal swap in AI blends when both decks have stems | **Done** |
| 8 | Library (`app/src/library`): IndexedDB persistence of tracks (files stored in the browser, or folders referenced via the File System Access API), analysis results (waveform, grid, key, energy, structure — every track analysed once, in the background on import), playlists (reorder, M3U export), play history (CSV export), settings; search syntax (`bpm:120-128 key:8A energy:6+`), sorting, harmonic colouring and a *compatible with A/B* view, 30-s headphone pre-listen | **Done** |
| 9 | Mix recorder (master post-limiter, captured in the audio thread independent of the output routing; WAV 24-bit or dithered 16-bit, in memory or streamed straight to a file; tracklist .txt and .cue from the play history); acceptance runner on real encoded files (MP3, FLAC, AAC, AIFF, WAV) measuring the 10 brief tests on the recorded master output (`npm run acceptance`, report in [ACCEPTANCE_REPORT.md](ACCEPTANCE_REPORT.md)); SuperFlux onset detection and metrical tie-break for the beat tracker; installable offline desktop app (PWA: manifest, icons, service worker); Persian user guide | **Done** |
| 9b (optional) | Native JUCE host (ASIO/CoreAudio, MIDI controllers) around the same C++ core | |

---

## 6. Technical risks and mitigations

| Risk | Mitigation |
|---|---|
| Audio dropouts from the browser audio thread (GC, long work) | Engine in WASM with no allocation in the render path; chunked uploads; Signalsmith `splitComputation` spreads FFT work evenly; DSP load + overload counter in diagnostics. |
| Stretcher latency breaks cueing and sync | `outputSeek` pre-roll for instant starts; exact heard-position tracking (tested ≤ 4 ms). |
| Clicks on jumps, loops, voice switches, cuts | Two-slot voice crossfades, raised-cosine loop splice, de-click envelopes, smoothed gains — all verified by second-difference click detectors in tests. |
| Clipping when both decks are loud | Constant-power crossfader, look-ahead limiter (ceiling −0.3 dBFS, verified), OVER/LIM indicators. |
| Memory for long tracks in WASM (32-bit, 4 GB) | Float32 storage ≈ 23 MB per stereo minute at 48 kHz; allocation failures are reported, not fatal. Future: 16-bit storage option, streaming decode for very long files. |
| Browser limitations: no ASIO, headphone cue needs a second output | Multi-channel devices or a second sink in Phase 2; native JUCE host path keeps the core portable. |
| Time-stretch artefacts at extreme ratios | Signalsmith is best within 0.75–1.5×; UI ranges ±8/16/50 %; Rubber Band can be plugged into `StretchVoice` if needed. |
| BPM/key detection errors (Phases 4/6) | Confidence values exposed to the user; manual beat-grid/key editing; tag values as priors. |
| Stem separation cost (Phase 7) | Offline preparation with caching instead of real-time separation. |
| UI/engine protocol drift | Generated protocol + protocol version check at engine start. |
