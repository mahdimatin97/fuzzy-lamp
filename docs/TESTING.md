# Testing

Three layers, all runnable headless (no sound card needed):

| Layer | Command | What it proves |
|---|---|---|
| Native engine acceptance tests (184 checks) | `cmake -S engine -B engine/build && cmake --build engine/build && ./engine/build/hdj_tests engine/build/test-output` | Renders real audio through `hdj::Engine` and **measures** it (Goertzel frequency analysis, click detectors, position tracking). Writes WAVs you can listen to into `engine/build/test-output/`. |
| WASM, analysis, transition and library tests | `cd app && npm test` | The exact `hdj-engine.wasm` shipped to the browser, driven through the same `WasmEngine`/`TrackUpload` code as the AudioWorklet, in 128-frame quanta. |
| Browser end-to-end | `cd app && npm run build && npm run e2e` | Real Chromium + AudioWorklet: power on, import files through the UI, load decks, press PLAY/CUE/hot cue/loop/CUT buttons, move faders; asserts on live engine telemetry; saves screenshots to `app/tests/e2e/out/`. Needs Playwright (`npm i -D playwright` if not installed globally). |

Stem separation (real Demucs): `stems/.venv/bin/python stems/test_separation.py` separates a
synthetic mix of known sources; drums and bass stems must correlate > 0.6 with their source and
the stems must sum back to the mix (> 15 dB SNR). Measured: drums 0.99, bass 1.00, other 0.75,
sum 30 dB SNR, 20 s of audio in 24 s on 4 CPU cores. The browser e2e starts the service when
`stems/.venv` exists and separates a deck from the UI.

Offline mixing of your own files: `./engine/build/hdj_render A.wav B.wav mix.wav --b-start 10
--xfade-start 12 --xfade-len 8 --tempo-b 1.03 --key-b -1` (inputs must share a sample rate).

## Acceptance criteria status (brief §13)

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | Two songs simultaneously | ✅ Phase 1 | native `testTwoDecksSimultaneous`, wasm test 1, e2e "TEST 1" |
| 2 | Deck B BPM change without pitch change | ✅ Phase 1 | native `testTempoWithoutPitch` (0.92/1.08/1.25×: 440 Hz ± 1 Hz, duration exact), wasm test 2, e2e |
| 3 | Deck B key change without tempo change | ✅ Phase 1 | native `testKeyWithoutTempo` (−5…+12 st within 10 cents, position exact), wasm test 2, e2e |
| 4 | Sync BPM + beat phase | ✅ Phase 4 | native `testSyncTempoAndPhase`: B (128) synced to A (124), A measured on master and B on the headphone bus — B's beats land within 3 ms of A's, and stay locked after the leader changes tempo; double-time sync; browser e2e: SYNC button, tempo 124/128, phase error < 2 % of a beat |
| 5 | Crossfader blend in real time | ✅ Phase 1 | native `testCrossfader` (isolation > 60 dB at the ends, constant power ±1 dB, click-free), e2e |
| 6 | Bass swap transition | ✅ engine (Phase 2) · AI-triggered in Phase 5 | native `testBassSwapAutomation`: EQ-low swap scheduled on the automation clock + S-curve crossfade; only A's bass before, only B's after, never both at full level in any 50 ms window |
| 7 | Smart Switch automatic transition | ✅ Phase 5 | `app/tests/transition.test.ts`: all 10 styles executed by the WASM engine on two tracks (124 / 128 BPM) — phrase-aligned start, tempo matched, bars aligned, phase locked during the overlap, only the new track at the end, no doubled bass for EQ styles, limiter < 6 dB; browser e2e: FULL AUTO Bass Swap via SMART SWITCH completes (B on air, A stopped, EQs reset) |
| 8 | Switch Manual/AI without interrupting playback | ✅ Phase 5 | browser e2e: Manual → AI → Manual → AI while deck A plays; position keeps advancing, deck never stops |
| 9 | Analyse BPM and key of several files | ✅ Phase 4 + 6 | `app/tests/beats.test.ts`: 7 tracks (house 124, techno 132 + noise, hip-hop 90, DnB 174, 100 with intro, 122.5, 48 kHz 126): BPM exact, grid < 10 ms, downbeats; noise/pads give low confidence; `app/tests/key.test.ts`: 8 songs in different keys/modes incl. a +35-cent detuned recording and one without drums — all correct, drums alone give low confidence; e2e: 124 / 128 BPM and C major detected in the app |
| 10 | Output is real mixed audio | ✅ Phase 1 | all native tests analyse rendered PCM; `hdj_render` writes the mix to WAV; e2e reads post-limiter master peaks from the engine |

Additional Phase 1 checks: bit-exact playback at 1.0×, vinyl mode, tempo+key independence,
latency-compensated position, click-free hot-cue jumps / voice switches / loop wraps,
CDJ cue semantics, loops in both voices, emergency cut (silent within 4 ms, click-free),
limiter ceiling (−0.3 dBFS, never exceeded), end-of-track stop, block-size independence.

Phase 2 checks: flat EQ level-transparent (±0.1 dB at 60 Hz…10 kHz), kills (LOW < −40 dB,
MID < −25 dB, HIGH < −35 dB with other bands within ±1 dB), +6 dB boost, trim, LPF/HPF
(> 40 dB rejection), filter centre = exact bypass, click-free full filter sweep, crossfader
curve gains, THRU assign, headphone PFL (A in phones only while master carries only B),
cue/master blend, automation timing (≤ 32 frames), manual takeover per parameter/channel.
Browser e2e adds: kill/EQ/filter/CUE/curve/routing through the UI and an automated crossfade
whose end value is adopted by the on-screen control.

Phase 3 checks: platter touch holds the record, backwards scratch rewinds at the hand's speed
(and still sounds at the right pitch), 2× scratch doubles pitch like vinyl, release resumes at
tempo, scratching a stopped deck and releasing leaves it parked, no scratching before 0 s,
key lock → scratch → key lock round trip, High→Eco quality switch with no lost time and no
click, ±50 % tempo with pitch held. Browser e2e adds tap tempo (taps at 120 BPM), typing a
target BPM, a real mouse scratch on the jog wheel and switching quality in settings.

Investigation notes: Signalsmith's `presetCheaper` (2.5× overlap), and any block size that is
not exactly 4× the interval, produced small discontinuities after `outputSeek`; the Eco preset
therefore uses 80 ms blocks with exactly 4× overlap (measured −27 % CPU vs High).

Phase 4 checks: sync tempo/phase/leader change/unsync, sync-on-play with 87↔174 double time,
quantized hot cue snapping and phase-preserving jumps, beat loops (exact length, start on a
beat, ½ beat), beat jump, quantized loop in/out.

Phase 5 checks: sample-accurate scheduled play (first sample on the requested frame), echo
tail continuing after the fader closes with ½-beat repeats, preview clip routed to the
headphones only, tempo automation; Camelot parsing/compatibility/key-fix; recommendation
rules; browser preview rendered by the offline engine and played in the headphones.

Phase 6 checks: key detection (Am, Am harmonic, C, F♯m, E♭, Dm, Gm +35 cents, E without
drums; tuning measured), structure (EDM: intro/main/breakdown/build-up/drop/outro with every
boundary on the exact bar; song: intro/verse/chorus/verse/chorus/outro), energy levels (quiet
≤ 3, loud ≥ 7), planner phrase matching (incoming drop lands exactly at the end of the
transition; Build Up & Drop enters on the drop; outro start and echo cut on the outro
downbeat), energy-aware recommendations, keys compared with key shift applied.

Phase 7 checks: echo/delay repeat ½ beat after the source; reverb tail and trails after OFF;
flanger/phaser notch sweeps (> 6 dB swing); roll/beat repeat loop the captured slice with an
exact period (correlation > 0.98), beat repeat decays, release is click-free; noise on a
silent deck; FX low-pass > 20 dB cut; distortion harmonics; transient shaper soft/punch;
stems: vocal mute, acapella, click-free mix→stems switch; planner vocal swap on the middle
downbeat; browser: reverb/roll through the UI, real separation, stem mute and solo.

Phase 8 checks (`app/tests/library.test.ts`, IndexedDB via fake-indexeddb): import + background
analysis, duplicate import skipped, persistence across a new library instance with no
re-analysis, stored audio file retrievable, playlists (create, add, reorder, rename, export
M3U), history + play counts + CSV, removing a track updates playlists, search syntax, sorting,
compatibility scores. Browser e2e: import into the library with background analysis, search,
loading from the library reuses the cached analysis, history recorded, then a full page reload
keeps tracks, analysis, playlist, history and settings, and a stored file loads onto a deck
again with its saved (tap-edited) grid.
