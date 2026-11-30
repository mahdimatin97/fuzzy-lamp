// End-to-end smoke test in a real browser (Chromium via Playwright):
// power on, import two generated tracks through the UI, load them to decks A/B, play both
// with UI buttons, move the crossfader and deck B tempo, and assert on live engine telemetry.
// Usage: npm run build && npm run e2e   (writes tests/e2e/out/*.png)
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Playwright: a local devDependency if installed, otherwise a globally installed copy.
const { chromium } = await import('playwright').catch(() => createRequire(import.meta.url)('playwright'));

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out');
mkdirSync(out, { recursive: true });

// --- generate two test tracks: a 124 BPM kick + bass pattern, and a 128 BPM chord pulse
function wav(path, seconds, fn, sr = 48000) {
  const n = Math.round(seconds * sr);
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    const [l, r] = fn(i / sr);
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, l)) * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, r)) * 32767), 46 + i * 4);
  }
  writeFileSync(path, buf);
}
const beat = (t, bpm) => (t * bpm) / 60 % 1;
const kick = (t, bpm) => { const p = beat(t, bpm) * 60 / bpm; return Math.exp(-p * 18) * Math.sin(2 * Math.PI * (50 + 120 * Math.exp(-p * 40)) * p); };
const fileA = join(out, 'Test Artist - Kick Bass 124.wav');
const fileB = join(out, 'Other Artist - Chord Pulse 128.wav');
wav(fileA, 60, (t) => { const s = 0.7 * kick(t, 124) + 0.25 * Math.sin(2 * Math.PI * 55 * t) * (beat(t * 2, 124) > 0.5 ? 1 : 0.2); return [s, s]; });
wav(fileB, 60, (t) => {
  const env = Math.exp(-beat(t, 128) * 4);
  const s = 0.18 * env * (Math.sin(2 * Math.PI * 261.6 * t) + Math.sin(2 * Math.PI * 329.6 * t) + Math.sin(2 * Math.PI * 392 * t)) + 0.5 * kick(t, 128);
  return [s, s * 0.9];
});

// --- optional: the real stem separation service (needs stems/.venv with Demucs)
const venvPython = join(here, '../../../stems/.venv/bin/python');
let stemServer = null;
if (existsSync(venvPython)) {
  stemServer = spawn(venvPython, [join(here, '../../../stems/server.py'), '--port', '8765'], { stdio: 'pipe' });
  process.on('exit', () => stemServer?.kill());
  await new Promise((resolve) => {
    stemServer.stdout.on('data', (d) => String(d).includes('stem service on') && resolve());
    setTimeout(resolve, 60000);
  });
}

// --- serve the production build
const port = 4300 + Math.floor(Math.random() * 500);
const server = spawn(process.execPath, [join(here, '../../node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort'], { cwd: join(here, '../..'), stdio: 'pipe' });
process.on('exit', () => server.kill());
await new Promise((resolve, reject) => {
  server.stdout.on('data', (d) => String(d).includes(String(port)) && resolve());
  server.on('exit', (c) => reject(new Error(`preview exited ${c}`)));
  setTimeout(() => reject(new Error('preview timeout')), 20000);
});

let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? '  ok  ' : '  FAIL'} ${msg}`); if (!ok) failures++; };

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`http://localhost:${port}/`);
  await page.screenshot({ path: join(out, '0-power.png') });
  await page.getByRole('button', { name: 'POWER ON' }).click();
  await page.waitForFunction(() => window.hdj.store.get().status === 'running', null, { timeout: 15000 });
  const tel = () => page.evaluate(() => window.hdj.store.get().telemetry);
  check(true, 'engine powered on (AudioWorklet + WASM running)');

  // import into the library (background analysis), then load with the row buttons
  await page.locator('.lib-toolbar input[type=file]').first().setInputFiles([fileA, fileB]);
  await page.waitForFunction(() => {
    const t = window.hdjLibrary.store.get().tracks;
    return t.length === 2 && t.every((x) => x.analysis === 'done');
  }, null, { timeout: 60000 });
  const libTracks = await page.evaluate(() => window.hdjLibrary.store.get().tracks.map((x) => `${x.title}:${x.bpm}:${x.camelot ?? '-'}`).sort());
  check(libTracks.length === 2 && libTracks.every((x) => /:(124|128):/.test(x)), `library analysed in the background: ${libTracks.join(', ')}`);
  await page.locator('.library').getByRole('textbox', { name: 'Search library' }).fill('bpm:120-125');
  check((await page.locator('.lib-row:not(.lib-head)').count()) === 1, 'search "bpm:120-125" finds 1 track');
  await page.locator('.library').getByRole('textbox', { name: 'Search library' }).fill('');
  const rowA = page.locator('.lib-row', { hasText: 'Kick Bass' });
  const rowB = page.locator('.lib-row', { hasText: 'Chord Pulse' });
  await rowA.getByRole('button', { name: /to A$/ }).click();
  await rowB.getByRole('button', { name: /to B$/ }).click();
  await page.waitForFunction(() => window.hdj.store.get().telemetry.decks.every((d) => d.loaded), null, { timeout: 20000 });
  await page.waitForFunction(() => window.hdj.store.get().decks.every((d) => d.waveform), null, { timeout: 20000 });
  check(true, 'both decks loaded and waveforms analysed');
  const titles = await page.locator('.deck-title').allTextContents();
  check(titles[0] === 'Kick Bass 124' && titles[1] === 'Chord Pulse 128', `titles parsed from file names: ${titles.join(' | ')}`);

  // TEST 1: play both decks with the PLAY buttons
  const playButtons = page.locator('.btn-play');
  await playButtons.nth(0).click();
  await playButtons.nth(1).click();
  await page.waitForTimeout(1500);
  let t = await tel();
  check(t.decks[0].playing && t.decks[1].playing, 'TEST 1: both decks playing simultaneously');
  check(t.decks[0].position > 1.0 && t.decks[1].position > 1.0, `positions advancing (${t.decks[0].position.toFixed(2)} s, ${t.decks[1].position.toFixed(2)} s)`);
  check(Math.max(...t.mixer.channelPeak[0]) > 0.1 && Math.max(...t.mixer.channelPeak[1]) > 0.1, 'both channels carry signal');
  check(Math.max(...t.mixer.masterPeak) > 0.1, `master output carries the mix (peak ${Math.max(...t.mixer.masterPeak).toFixed(2)})`);

  // ---- Phase 4: automatic BPM / beat grid, SYNC, quantize, beat loop
  await page.waitForFunction(() => window.hdj.store.get().telemetry.decks.every((d) => d.gridBpm > 0), null, { timeout: 30000 });
  t = await tel();
  check(Math.abs(t.decks[0].gridBpm - 124) < 0.05 && Math.abs(t.decks[1].gridBpm - 128) < 0.05, `auto BPM: A ${t.decks[0].gridBpm}, B ${t.decks[1].gridBpm}`);
  const gridText = await page.locator('section.deck[data-deck=A] .grid-info').textContent();
  check(/124\.00 BPM · AUTO/.test(gridText), `grid shown: "${gridText.trim()}"`);
  // ---- Phase 6: key + energy + structure analysis
  await page.waitForFunction(() => window.hdj.store.get().decks.every((d) => d.key && d.structure), null, { timeout: 30000 });
  const tonal = await page.evaluate(() => window.hdj.store.get().decks.map((d) => ({ key: d.key.key.name, cam: `${d.key.key.number}${d.key.key.letter}`, conf: d.key.confidence, energy: d.structure.energyLevel, sections: d.structure.sections.length })));
  check(tonal[1].cam === '8B', `key detected on deck B: ${tonal[1].key} (${tonal[1].cam}, ${Math.round(tonal[1].conf * 100)} %)`);
  check(tonal.every((x) => x.energy >= 1 && x.energy <= 10 && x.sections >= 1), `energy levels ${tonal.map((x) => x.energy).join(' / ')}, sections ${tonal.map((x) => x.sections).join(' / ')}`);
  const keyText = await page.locator('section.deck[data-deck=B] .readout', { hasText: 'KEY' }).textContent();
  check(/8B C/.test(keyText ?? ''), `deck B key readout "${keyText}"`);

  await page.locator('section.deck[data-deck=B] .btn-sync').click();
  await page.waitForTimeout(2500);
  t = await tel();
  check(t.decks[1].synced && t.decks[0].syncLeader, 'B synced to leader A');
  check(Math.abs(t.decks[1].tempo - 124 / 128) < 1e-4, `TEST 4: B tempo matched (${(100 * (t.decks[1].tempo - 1)).toFixed(3)}%)`);
  const fa = t.decks[0].beats - Math.floor(t.decks[0].beats), fb = t.decks[1].beats - Math.floor(t.decks[1].beats);
  let dphase = Math.abs(fa - fb); dphase = Math.min(dphase, 1 - dphase);
  check(Math.abs(t.decks[1].phaseError) < 0.02 && dphase < 0.05, `TEST 4: beat phase aligned (error ${(t.decks[1].phaseError * 100).toFixed(2)} % of a beat)`);
  const masterBpm = await page.locator('.master-bpm b').textContent();
  check(masterBpm === '124.0', `master BPM ${masterBpm}`);
  await page.locator('section.deck[data-deck=B] .btn-sync').click();
  await page.locator('section.deck[data-deck=B]').getByRole('button', { name: 'TEMPO 0' }).click();
  await page.locator('section.deck[data-deck=A] .btn-q').click();
  await page.locator('section.deck[data-deck=A] .beatloop', { hasText: /^4$/ }).click();
  await page.waitForTimeout(300);
  t = await tel();
  const loopBeats = ((t.decks[0].loopEnd - t.decks[0].loopStart) * 124) / 60;
  check(t.decks[0].quantize && t.decks[0].loopActive && Math.abs(loopBeats - 4) < 0.001, `quantize on, 4-beat auto loop (${loopBeats.toFixed(3)} beats)`);
  await page.locator('section.deck[data-deck=A] .beatloop', { hasText: /^4$/ }).click(); // exit
  await page.locator('section.deck[data-deck=A] .btn-q').click();
  await page.screenshot({ path: join(out, '3-sync.png') });

  // TEST 2: tempo fader on deck B (+3.2% via keyboard on the fader)
  const tempoB = page.getByRole('slider', { name: 'Deck B tempo' });
  await tempoB.focus();
  for (let i = 0; i < 160; i++) await page.keyboard.press('ArrowDown'); // inverted fader: down = faster
  await page.waitForTimeout(400);
  t = await tel();
  check(Math.abs(t.decks[1].tempo - 1.032) < 0.002, `deck B tempo ${(100 * (t.decks[1].tempo - 1)).toFixed(2)}%`);
  check(t.decks[1].voice === 'stretch' && t.decks[1].keyLock, 'deck B switched to key-locked time-stretch voice');

  // key shift +2 on deck B
  const deckB = page.locator('section.deck[data-deck=B]');
  await deckB.getByRole('button', { name: 'key up' }).click();
  await deckB.getByRole('button', { name: 'key up' }).click();
  await page.waitForTimeout(200);
  t = await tel();
  check(t.decks[1].keyShift === 2, 'deck B key shift +2');

  // TEST 5: crossfader to A then B
  const xf = page.getByRole('slider', { name: 'Crossfader' });
  await xf.focus();
  await page.keyboard.press('Home');
  for (let i = 0; i < 100; i++) await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(400);
  t = await tel();
  check(t.mixer.crossfader <= -0.99, `crossfader full A (${t.mixer.crossfader.toFixed(2)})`);

  // hot cue + loop on deck A
  const deckA = page.locator('section.deck[data-deck=A]');
  await deckA.locator('.hotcue').first().click();
  await page.waitForTimeout(100);
  await deckA.getByRole('button', { name: 'IN', exact: true }).click();
  await page.waitForTimeout(968); // ~2 beats at 124 BPM
  await deckA.getByRole('button', { name: 'OUT', exact: true }).click();
  await page.waitForTimeout(1500);
  t = await tel();
  check(t.decks[0].hotCues[0] > 0, `hot cue A set at ${t.decks[0].hotCues[0].toFixed(2)} s`);
  check(t.decks[0].loopActive && t.decks[0].position >= t.decks[0].loopStart && t.decks[0].position <= t.decks[0].loopEnd,
    `deck A looping ${t.decks[0].loopStart.toFixed(2)}–${t.decks[0].loopEnd.toFixed(2)} s`);

  // ---- Phase 2: mixer
  const chA = page.locator('.channel[data-channel=A]');
  await chA.getByRole('button', { name: 'Kill LOW A' }).click();
  const hiA = chA.getByRole('slider', { name: 'HI' });
  await hiA.focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
  const filterB = page.locator('.channel[data-channel=B]').getByRole('slider', { name: 'FILTER' });
  await filterB.focus();
  for (let i = 0; i < 15; i++) await page.keyboard.press('ArrowLeft');
  await page.locator('.channel[data-channel=B]').getByRole('button', { name: /CUE/ }).click();
  await page.getByRole('radio', { name: 'SHARP' }).click();
  await page.getByRole('combobox', { name: 'Headphone output routing' }).selectOption('split');
  await page.waitForTimeout(400);
  t = await tel();
  check(t.mixer.eq[0][0] <= -26, `deck A LOW killed (${t.mixer.eq[0][0]} dB)`);
  check(t.mixer.eq[0][2] < -2, `deck A HI cut to ${t.mixer.eq[0][2].toFixed(1)} dB`);
  check(t.mixer.filter[1] < -0.5, `deck B low-pass filter at ${t.mixer.filter[1].toFixed(2)}`);
  check(t.mixer.cue[1] && Math.max(...t.mixer.phonesPeak) > 0.01, `deck B in headphones (phones peak ${Math.max(...t.mixer.phonesPeak).toFixed(2)})`);
  check(t.mixer.crossfaderCurve === 2, 'crossfader curve SHARP');
  check((await page.evaluate(() => window.hdj.store.get().headphones)) === 'split', 'headphone routing: split cue');

  // automation (the Phase 5 transition engine's interface): crossfader A -> B over 2 s
  const res = await page.evaluate(() => window.hdj.automate([{ param: 3, channel: 0, start: 0.1, end: 2.1, from: -1, to: 1, curve: 1 }]));
  check(res.accepted === 1, 'automation lane accepted');
  await page.waitForTimeout(1100);
  t = await tel();
  const mid = t.mixer.crossfader;
  check(mid > -0.6 && mid < 0.6 && (t.mixer.automated[0] & (1 << 3)) !== 0, `crossfader under automation mid-way (${mid.toFixed(2)})`);
  await page.screenshot({ path: join(out, '1-console-playing.png') });
  await page.waitForTimeout(1400);
  t = await tel();
  check(t.mixer.crossfader > 0.99 && (t.mixer.automated[0] & (1 << 3)) === 0, `automation finished at B (${t.mixer.crossfader.toFixed(2)})`);
  const uiXf = await page.getByRole('slider', { name: 'Crossfader' }).getAttribute('aria-valuenow');
  check(Number(uiXf) > 0.99, `crossfader control adopted the automated end value (${uiXf})`);

  // ---- Phase 3: tap tempo, target BPM, scratch, key-lock quality
  // six taps exactly 500 ms apart (120 BPM), dispatched inside the page for precise timing
  await page.evaluate(() => new Promise((done) => {
    const btn = document.querySelector('[aria-label="Tap tempo deck A"]');
    let n = 0;
    const id = setInterval(() => {
      btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      if (++n === 6) { clearInterval(id); done(); }
    }, 500);
  }));
  const tapped = await page.evaluate(() => window.hdjUi.get().trackBpm[0]);
  check(Math.abs(tapped - 120) < 1.5, `tap tempo: deck A track BPM ${tapped} (taps at 120)`);
  await page.getByRole('button', { name: 'Deck A BPM' }).click();
  await page.getByRole('textbox', { name: 'Target BPM deck A' }).fill('128');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  t = await tel();
  check(Math.abs(t.decks[0].tempo * tapped - 128) < 0.2, `target BPM 128 -> tempo ${(100 * (t.decks[0].tempo - 1)).toFixed(2)}%`);

  const jog = page.locator('section.deck[data-deck=A] canvas.jog');
  const box = await jog.boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2, r = box.width * 0.42;
  const before = (await tel()).decks[0].position;
  await page.mouse.move(cx + r, cy);
  await page.mouse.down();
  await page.waitForTimeout(150);
  let sc = await tel();
  check(sc.decks[0].scratching && sc.decks[0].voice === 'direct', 'touching the platter (vinyl mode) starts scratching on the direct voice');
  // drag counter-clockwise half a turn = pull the record back
  for (let i = 1; i <= 24; i++) {
    const a = -(i / 24) * Math.PI;
    await page.mouse.move(cx + r * Math.cos(a), cy + r * Math.sin(a));
    await page.waitForTimeout(16);
  }
  sc = await tel();
  check(sc.decks[0].position < before, `scratching backwards rewinds (${before.toFixed(2)} -> ${sc.decks[0].position.toFixed(2)} s)`);
  await page.mouse.up();
  await page.waitForTimeout(300);
  sc = await tel();
  check(!sc.decks[0].scratching && sc.decks[0].playing, 'release resumes playback');

  await page.getByRole('button', { name: 'Settings and diagnostics' }).click();
  await page.getByRole('combobox', { name: 'Key-lock quality' }).selectOption('1');
  await page.waitForTimeout(400);
  sc = await tel();
  check(sc.decks.every((d) => d.stretchQuality === 1) && sc.decks[1].voice === 'stretch', 'key-lock quality switched to Eco while deck B stretches');
  await page.getByRole('button', { name: 'Close' }).click();

  // ---- Phase 5: AI Smart DJ
  await page.evaluate(() => { window.hdj.loopExit(0); window.hdj.pause(1); window.hdj.setSync(1, false); });
  await page.getByRole('slider', { name: 'Crossfader' }).focus();
  for (let i = 0; i < 100; i++) await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(500);
  // TEST 8: switch Manual -> AI -> Manual -> AI without interrupting playback
  const p0 = (await tel()).decks[0].position;
  await page.getByRole('radio', { name: 'AI SMART DJ' }).click();
  await page.waitForTimeout(300);
  await page.getByRole('radio', { name: 'MANUAL' }).click();
  await page.getByRole('radio', { name: 'AI SMART DJ' }).click();
  await page.waitForTimeout(700);
  t = await tel();
  check(t.decks[0].playing && t.decks[0].position > p0 + 0.8, `TEST 8: mode switches keep deck A playing (${p0.toFixed(2)} -> ${t.decks[0].position.toFixed(2)} s)`);
  check(await page.locator('.smart').isVisible(), 'AI Smart DJ panel shown');
  const suggested = await page.locator('.sd-summary li').first().textContent();
  check(/starting in/.test(suggested ?? ''), `suggestion: ${suggested}`);

  // preview in the headphones (split routing from the Phase 2 section)
  await page.getByRole('button', { name: /PREVIEW/ }).click();
  await page.waitForFunction(() => window.hdj.store.get().telemetry.mixer.previewPlaying, null, { timeout: 30000 });
  t = await tel();
  check(t.mixer.previewPlaying && t.mixer.previewLength > 5, `preview rendered by the engine and playing in the headphones (${t.mixer.previewLength.toFixed(1)} s)`);
  await page.getByRole('button', { name: /STOP PREVIEW/ }).click();

  // TEST 7: full automatic Smart Switch, Bass Swap, 4 bars, next bar
  await page.getByRole('combobox', { name: 'Transition style' }).selectOption('bassswap');
  await page.getByRole('combobox', { name: 'Transition length' }).selectOption('4');
  await page.getByRole('combobox', { name: 'Start point' }).selectOption('nextBar');
  await page.getByRole('radio', { name: 'FULL AUTO' }).click();
  await page.getByRole('button', { name: 'SMART SWITCH' }).click();
  await page.waitForFunction(() => window.hdj.store.get().telemetry.decks[1].playing, null, { timeout: 15000 });
  await page.waitForTimeout(2500);
  t = await tel();
  check(t.decks[1].synced && Math.abs(t.decks[1].phaseError) < 0.03, `incoming synced during the transition (phase error ${(t.decks[1].phaseError * 100).toFixed(1)} %)`);
  await page.screenshot({ path: join(out, '4-smart-running.png') });
  await page.waitForFunction(() => document.querySelector('.sd-msg')?.textContent?.includes('complete'), null, { timeout: 30000 });
  t = await tel();
  check(!t.decks[0].playing && t.decks[1].playing && t.mixer.crossfader > 0.99, 'TEST 7: Smart Switch finished — B on air, A stopped, crossfader on B');
  check(t.mixer.eq[0][0] === 0 && t.mixer.eq[1][0] === 0, `EQs reset after the bass swap (low A ${t.mixer.eq[0][0]}, low B ${t.mixer.eq[1][0]})`);
  console.log('    plan:', await page.evaluate(() => JSON.stringify(window.hdjSmart?.get().plan?.summary)), await page.locator('.sd-msg').allTextContents());

  // ---- Phase 7: effects and stems (on deck B, which is now on air)
  await page.getByRole('tab', { name: 'FX & STEMS' }).click();
  await page.getByRole('combobox', { name: 'FX type B' }).selectOption(String(1)); // REVERB
  await page.getByRole('button', { name: 'FX on B' }).click();
  await page.waitForTimeout(400);
  t = await tel();
  check(t.mixer.fx[1].type === 1 && t.mixer.fx[1].on, 'reverb engaged on deck B through the FX unit');
  await page.getByRole('combobox', { name: 'FX type B' }).selectOption(String(6)); // ROLL
  await page.waitForTimeout(600);
  t = await tel();
  check(t.mixer.fx[1].type === 6 && t.decks[1].playing, 'switched to ROLL while playing');
  await page.getByRole('button', { name: 'FX on B' }).click();
  if (stemServer) {
    // the 60 s test track would end during the ~70 s separation: keep deck B looping
    await page.evaluate(() => window.hdj.loopBeats(1, 8));
    await page.getByRole('button', { name: 'SEPARATE STEMS' }).last().click();
    await page.waitForFunction(() => window.hdj.store.get().telemetry.decks[1].stemsReady, null, { timeout: 300000 });
    check(true, 'deck B separated by the Demucs service and stems loaded into the engine');
    await page.getByRole('button', { name: 'DRUMS B' }).click(); // enables stems + mutes drums
    await page.waitForTimeout(500);
    t = await tel();
    check(t.decks[1].stemsEnabled && t.decks[1].stemGains[1] === 0 && t.decks[1].stemGains[0] === 1, `stems on, drums muted (gains ${t.decks[1].stemGains.join(' ')})`);
    await page.keyboard.down('Shift');
    await page.getByRole('button', { name: 'BASS B' }).click();
    await page.keyboard.up('Shift');
    await page.waitForTimeout(600);
    t = await tel();
    check(t.decks[1].stemGains.join(',') === '0,0,1,0' && t.decks[1].playing, 'shift-click solos the bass stem while the deck keeps playing');
    await page.screenshot({ path: join(out, '5-fx-stems.png') });
  } else {
    check(true, 'stem service not available here: stem UI only (run stems/server.py to include separation)');
  }

  // ---- Phase 9: record the mix and save it as a WAV file
  await page.evaluate(() => window.hdj.setStemsEnabled(1, false)); // full mix on deck B again
  await page.getByRole('button', { name: 'Record mix' }).click();
  await page.waitForTimeout(3000);
  await page.getByRole('button', { name: 'Stop recording' }).click();
  await page.getByRole('dialog', { name: 'Recording finished' }).waitFor();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'SAVE WAV' }).click()]);
  const wavPath = join(out, 'recorded-mix.wav');
  await download.saveAs(wavPath);
  const wav = readFileSync(wavPath);
  const wsr = wav.readUInt32LE(24), wbits = wav.readUInt16LE(34), wbytes = wav.readUInt32LE(40);
  const wsecs = wbytes / (wsr * 2 * (wbits / 8));
  let wpeak = 0;
  for (let i = 44; i + 3 <= wav.length; i += 3 * 50) wpeak = Math.max(wpeak, Math.abs(((wav[i] | (wav[i + 1] << 8) | (wav[i + 2] << 16)) << 8) >> 8) / 8388607);
  check(wav.toString('ascii', 0, 4) === 'RIFF' && wbits === 24 && wsr === 48000 && wsecs > 2.5 && wsecs < 4.5, `recorded mix saved: ${download.suggestedFilename()} (${wsecs.toFixed(2)} s, ${wbits}-bit, ${wsr} Hz)`);
  check(wpeak > 0.05, `TEST 10: the recording contains the real mixed audio (peak ${wpeak.toFixed(2)})`);
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'CLOSE' }).click();

  // emergency cut on B
  await page.locator('.btn-cut').nth(1).click();
  await page.waitForTimeout(300);
  t = await tel();
  check(t.mixer.channelMute[1] && t.decks[1].playing, 'emergency CUT mutes channel B while it keeps playing');

  // settings drawer
  await page.getByRole('button', { name: 'Settings and diagnostics' }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, '2-diagnostics.png') });
  t = await tel();
  check(t.dsp.load > 0 && t.dsp.load < 0.8, `DSP load reported ${(t.dsp.load * 100).toFixed(1)}%`);
  // ---- Phase 8: history, playlist, persistence across a reload
  const usedCache = await page.evaluate(() => window.hdj.store.get().log.filter((l) => l.message.includes('library cache')).length);
  check(usedCache >= 2, `decks reused the library analysis (no re-analysis): ${usedCache} loads`);
  const hist = await page.evaluate(() => window.hdjLibrary.store.get().history.map((h) => h.title));
  check(hist.includes('Kick Bass 124') && hist.includes('Chord Pulse 128'), `play history recorded: ${hist.join(', ')}`);
  await page.evaluate(async () => {
    const lib = window.hdjLibrary;
    await lib.createPlaylist('Warm-up', lib.store.get().tracks.map((x) => x.id));
  });
  await page.waitForTimeout(1500); // settings autosave
  await page.reload();
  await page.getByRole('button', { name: 'POWER ON' }).click();
  await page.waitForFunction(() => window.hdj.store.get().status === 'running' && window.hdjLibrary.store.get().ready, null, { timeout: 15000 });
  const after = await page.evaluate(() => {
    const l = window.hdjLibrary.store.get();
    return { tracks: l.tracks.length, analysed: l.tracks.every((x) => x.analysis === 'done'), playlists: l.playlists.map((p) => `${p.name}:${p.trackIds.length}`), history: l.history.length, ui: window.hdjUi.get() };
  });
  check(after.tracks === 2 && after.analysed, 'after reload: library tracks and analysis persisted');
  check(after.playlists.includes('Warm-up:2') && after.history >= 2, `after reload: playlist ${after.playlists.join(',')} and ${after.history} history entries`);
  check(after.ui.crossfaderCurve === 2 && after.ui.stretchQuality === 1 && after.ui.bpmMin === 60, 'after reload: settings restored (SHARP curve, Eco key lock)');
  await page.locator('.lib-row', { hasText: 'Kick Bass' }).getByRole('button', { name: /to A$/ }).click();
  await page.waitForFunction(() => window.hdj.store.get().telemetry.decks[0].gridBpm > 0, null, { timeout: 20000 });
  t = await tel();
  const stored = await page.evaluate(async () => {
    const id = window.hdjLibrary.store.get().tracks.find((x) => x.title === 'Kick Bass 124').id;
    return (await window.hdjLibrary.analysisStore().get(id)).grid;
  });
  check(Math.abs(t.decks[0].gridBpm - stored.bpm) < 1e-6 && stored.bpm > 100,
    `stored file reloads onto a deck after the page reload with its saved (tap-edited) grid: ${stored.bpm} BPM`);
  await page.getByRole('button', { name: 'Expand library' }).click();
  await page.locator('.lib-side').getByRole('button', { name: /Warm-up/ }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, '6-library.png') });
  // --- Phase 9: installable app — manifest, service worker, offline start
  {
    const man = await page.evaluate(async () => {
      const href = document.querySelector('link[rel=manifest]')?.getAttribute('href');
      return href ? (await fetch(href)).json() : null;
    });
    check(!!man && man.display === 'standalone' && man.icons.some((i) => i.sizes === '512x512'), `web app manifest: "${man?.name}", ${man?.display}, ${man?.icons.length} icons`);
    const ready = await page.evaluate(() => navigator.serviceWorker.ready.then((r) => !!r.active));
    await page.reload();
    await page.waitForFunction(() => window.hdj?.store.get().status === 'running' || window.hdj?.store.get().status === 'suspended', null, { timeout: 30000 }).catch(() => undefined);
    const ctx = page.context();
    await ctx.setOffline(true);
    await page.reload();
    const offlineOk = await page.waitForFunction(() => !!document.querySelector('.topbar') && !!window.hdj, null, { timeout: 30000 }).then(() => true, () => false);
    const wasmOffline = await page.evaluate(() => fetch('./engine/hdj-engine.wasm').then((r) => r.ok, () => false));
    await ctx.setOffline(false);
    check(ready && offlineOk && wasmOffline, `service worker active; the app shell and audio engine load with the network OFF (installable, offline)`);
  }
  check(errors.length === 0, `no page errors${errors.length ? ': ' + errors.join(' / ') : ''}`);
} finally {
  await browser.close();
  server.kill();
  stemServer?.kill();
}
console.log(failures ? `\n${failures} e2e failure(s)` : '\nall e2e checks passed');
process.exit(failures ? 1 : 0);
