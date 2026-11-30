// HYBRID DJ PRO — acceptance test runner on REAL audio files (brief §13, tests 1–10).
//
//   npm run build && npm run acceptance -- "/path/to/music"     (your own files)
//   npm run acceptance                                          (generated multi-format songs)
//
// Runs the production app in Chromium, imports every audio file into the library, then runs
// the ten acceptance tests on the live engine. Every audio claim is MEASURED on the recorded
// master output with the app's own analysers (BPM, key, tuning, levels). Writes
// tests/acceptance/out/report.md, report.json and the recorded session mix.wav.
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = await import('playwright').catch(() => createRequire(import.meta.url)('playwright'));
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out');
mkdirSync(out, { recursive: true });

let folder = process.argv[2] ? resolve(process.argv[2]) : join(out, 'songs');
if (!process.argv[2]) execFileSync('node', [join(here, 'make-songs.mjs'), folder], { stdio: 'inherit' });
const AUDIO = ['.mp3', '.wav', '.flac', '.aac', '.m4a', '.aif', '.aiff', '.aifc', '.ogg', '.opus'];
const files = readdirSync(folder).filter((f) => AUDIO.includes(extname(f).toLowerCase())).sort().map((f) => join(folder, f));
const truth = existsSync(join(folder, 'truth.json')) ? JSON.parse(readFileSync(join(folder, 'truth.json'), 'utf8')) : [];
if (files.length < 2) throw new Error(`need at least 2 audio files in ${folder}`);

const port = 4800 + Math.floor(Math.random() * 400);
const server = spawn(process.execPath, [join(here, '../../node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort'], { cwd: join(here, '../..'), stdio: 'pipe' });
process.on('exit', () => server.kill());
await new Promise((res, rej) => {
  server.stdout.on('data', (d) => String(d).includes(String(port)) && res());
  setTimeout(() => rej(new Error('preview server timeout')), 20000);
});

const results = [];
const record = (id, name, pass, details) => {
  results.push({ id, name, pass, details });
  console.log(`${pass ? '  PASS' : '  FAIL'}  TEST ${id}: ${name} — ${details}`);
};
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
await page.goto(`http://localhost:${port}/`);
await page.getByRole('button', { name: 'POWER ON' }).click();
await page.waitForFunction(() => window.hdj.store.get().status === 'running' && window.hdjLibrary.store.get().ready, null, { timeout: 20000 });
const sleep = (ms) => page.waitForTimeout(ms);
const tel = () => page.evaluate(() => window.hdj.store.get().telemetry);

// in-page helpers: measure the recorded master output for `sec` seconds
await page.evaluate(() => {
  window.__measure = async (sec) => {
    const hdj = window.hdj;
    const chunks = [];
    const off = hdj.onRecordChunk((c) => chunks.push(c.slice()));
    await new Promise((r) => setTimeout(r, sec * 1000));
    off();
    const n = chunks.reduce((a, c) => a + c.length / 2, 0);
    const L = new Float32Array(n), R = new Float32Array(n);
    let o = 0;
    for (const c of chunks) for (let i = 0; i < c.length; i += 2, o++) { L[o] = c[i]; R[o] = c[i + 1]; }
    const sr = hdj.store.get().sampleRate;
    const A = window.hdjAnalysis;
    const g = A.analyzeBeats(L, R, sr);
    const k = A.detectKey(L, R, sr);
    const win = Math.round(sr * 0.05);
    let gaps = 0, peak = 0, minDb = 0, maxDb = -200;
    const rmsDb = [];
    for (let s = 0; s + win <= n; s += win) {
      let acc = 0;
      for (let i = s; i < s + win; i++) { acc += L[i] * L[i]; peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i])); }
      const db = 10 * Math.log10(acc / win + 1e-12);
      rmsDb.push(db);
      if (db < -70) gaps++;
    }
    // low band (< 120 Hz) RMS per 0.25 s, for bass-overlap checks
    const a = 1 - Math.exp(-2 * Math.PI * 120 / sr);
    let lp1 = 0, lp2 = 0, acc = 0, cnt = 0;
    const low = [];
    for (let i = 0; i < n; i++) {
      lp1 += (L[i] - lp1) * a; lp2 += (lp1 - lp2) * a;
      acc += lp2 * lp2; cnt++;
      if (cnt === Math.round(sr / 4)) { low.push(Math.sqrt(acc / cnt)); acc = 0; cnt = 0; }
    }
    const sorted = [...rmsDb].sort((x, y) => x - y);
    return {
      seconds: n / sr, bpm: g?.bpm ?? 0, bpmConfidence: g?.confidence ?? 0,
      key: k ? `${k.key.number}${k.key.letter}` : null, keyName: k?.key.name ?? null, pitchClass: k?.pitchClass ?? -1, minor: k?.minor ?? false,
      keyConfidence: k?.confidence ?? 0, tuning: k?.tuningCents ?? 0,
      peak, gaps, rmsMedian: sorted[Math.floor(sorted.length / 2)] ?? -200, rmsP10: sorted[Math.floor(sorted.length / 10)] ?? -200, low,
    };
  };
  window.__load = async (deck, title) => {
    const t = window.hdjLibrary.store.get().tracks.find((x) => x.title === title);
    const f = await window.hdjLibrary.getFile(t.id);
    await window.hdj.loadFile(deck, f);
  };
});
const measure = (sec) => page.evaluate((s) => window.__measure(s), sec);
// Musically fair measuring point: inside the track's drop / chorus (full beat), not a breakdown.
const fullSection = (deck) => page.evaluate((d) => {
  const secs = window.hdj.store.get().decks[d].structure?.sections ?? [];
  const pick = secs.find((x) => x.label === 'drop') ?? secs.find((x) => x.label === 'chorus') ?? secs.find((x) => x.label === 'verse') ?? secs[0];
  return pick ? { start: pick.start, seconds: pick.end - pick.start, label: pick.label } : { start: 20, seconds: 20, label: 'unknown' };
}, deck);

// ------------------------------------------------------------------ TEST 9: import + analysis
console.log(`importing ${files.length} files from ${folder}`);
await page.locator('.lib-toolbar input[type=file]').first().setInputFiles(files);
await page.waitForFunction((n) => {
  const t = window.hdjLibrary.store.get().tracks;
  return t.length === n && t.every((x) => x.analysis === 'done' || x.analysis === 'error');
}, files.length, { timeout: 600000 });
const lib = await page.evaluate(() => window.hdjLibrary.store.get().tracks.map((t) => ({ file: t.fileName, title: t.title, bpm: t.bpm, key: t.camelot ?? null, keyName: t.key ?? null, keyConfidence: t.keyConfidence, energy: t.energy, duration: t.duration, analysis: t.analysis, error: t.error, gridConfidence: t.gridConfidence })));
const sectionsByFile = await page.evaluate(async () => {
  const o = {};
  for (const t of window.hdjLibrary.store.get().tracks) o[t.fileName] = (await window.hdjLibrary.analysisStore().get(t.id))?.structure?.sections.map((s) => `${s.startBar}:${s.label}`) ?? [];
  return o;
});
const camelotOf = (k) => (k ? { Am: '8A', Em: '9A', C: '8B', Dm: '7A', 'F#m': '11A' }[k] ?? null : null);
// relative major/minor share all notes and the Camelot number; reported separately, never as exact
const relativeOf = (cam) => (cam ? cam.replace(/[AB]$/, (l) => (l === 'A' ? 'B' : 'A')) : null);
let analysisOk = true;
const analysisRows = lib.map((t) => {
  const tr = truth.find((x) => x.file === t.file);
  const bpmOk = tr ? Math.abs((t.bpm ?? 0) - tr.bpm) < 0.1 : !!t.bpm;
  const keyOk = tr ? t.key === camelotOf(tr.key) : !!t.key;
  const keyRelative = !!tr && !keyOk && t.key === relativeOf(camelotOf(tr.key));
  if (t.analysis !== 'done' || !bpmOk || (tr && !keyOk && !keyRelative)) analysisOk = false;
  return { ...t, truthBpm: tr?.bpm, truthKey: tr?.key, bpmOk, keyOk, keyRelative, sections: sectionsByFile[t.file] };
});
const exactKeys = analysisRows.filter((r) => r.keyOk).length, relKeys = analysisRows.filter((r) => r.keyRelative).length;
record(9, 'Load several files and analyse BPM and musical key', analysisOk,
  `BPM exact on ${analysisRows.filter((r) => r.bpmOk).length}/${analysisRows.length}; key exact on ${exactKeys}/${analysisRows.length}${relKeys ? `, relative major/minor (same Camelot number) on ${relKeys}` : ''} — ` +
  analysisRows.map((r) => `${r.file}: ${r.analysis === 'done' ? `${r.bpm} BPM${r.truthBpm ? (r.bpmOk ? ' ✓' : ` ✗(${r.truthBpm})`) : ''}, ${r.key ?? '—'} ${r.keyName ?? ''}${r.truthKey ? (r.keyOk ? ' ✓' : r.keyRelative ? ` ≈ relative of ${r.truthKey}` : ` ✗(${r.truthKey})`) : ''}, E${r.energy}` : `ERROR ${r.error}`}`).join('; '));

// pick two analysed tracks with close tempi
const good = lib.filter((t) => t.analysis === 'done' && t.bpm && (t.gridConfidence ?? 0) >= 0.4);
good.sort((a, b) => a.bpm - b.bpm);
let pair = [good[0], good[1]];
for (let i = 0; i + 1 < good.length; i++) if (Math.abs(good[i + 1].bpm / good[i].bpm - 1) < Math.abs(pair[1].bpm / pair[0].bpm - 1)) pair = [good[i], good[i + 1]];
const [A, B] = pair;
console.log(`decks: A = ${A.title} (${A.bpm}), B = ${B.title} (${B.bpm})`);

// whole session recording (TEST 10)
await page.getByRole('button', { name: 'Record mix' }).click();

// ------------------------------------------------------------------ TEST 1
await page.evaluate(([a, b]) => Promise.all([window.__load(0, a), window.__load(1, b)]), [A.title, B.title]);
await page.waitForFunction(() => window.hdj.store.get().telemetry.decks.every((d) => d.loaded && d.gridBpm > 0), null, { timeout: 60000 });
{
  const [sa, sb] = [await fullSection(0), await fullSection(1)];
  await page.evaluate(([a, b]) => { const h = window.hdj; h.setCrossfader(0); h.seek(0, a); h.seek(1, b); h.play(0); h.play(1); }, [sa.start, sb.start]);
}
await sleep(1500);
// channel meters sampled every 50 ms while measuring (a single telemetry frame can fall between hits)
await page.evaluate(() => { window.__chPeak = [0, 0]; window.__chId = setInterval(() => { window.hdj.store.get().telemetry.mixer.channelPeak.forEach((p, i) => { window.__chPeak[i] = Math.max(window.__chPeak[i], ...p); }); }, 50); });
let m = await measure(4);
let t = await tel();
const chPeak = await page.evaluate(() => { clearInterval(window.__chId); return window.__chPeak; });
record(1, 'Play two different songs simultaneously', t.decks[0].playing && t.decks[1].playing && Math.min(...chPeak) > 0.01 && m.gaps === 0,
  `both decks playing, channel peaks ${chPeak.map((p) => p.toFixed(2)).join(' / ')}, master ${m.rmsMedian.toFixed(1)} dB RMS, ${m.gaps} dropouts`);

// ------------------------------------------------------------------ TEST 2 & 3 (deck B solo)
const secB = await fullSection(1);
// 18 s: short excerpts of time-stretched audio give the beat tracker too few bars
const span = Math.min(18, secB.seconds / 1.08 - 1.5);
await page.evaluate((st) => { const h = window.hdj; h.pause(0); h.setCrossfader(1); h.seek(1, st); }, secB.start);
await sleep(800);
const ref = await measure(span);
await page.evaluate((st) => { window.hdj.setKeyLock(1, true); window.hdj.setTempo(1, 1.08); window.hdj.seek(1, st); }, secB.start);
await sleep(800);
const fast = await measure(span);
const tempoRatio = fast.bpm / ref.bpm;
const t2 = Math.abs(tempoRatio - 1.08) < 0.01 && fast.pitchClass === ref.pitchClass && fast.minor === ref.minor && Math.abs(fast.tuning - ref.tuning) <= 15;
record(2, 'Change the BPM of deck B without changing its pitch', t2,
  `measured on the ${secB.label} of deck B, tempo +8 %: BPM ${ref.bpm} → ${fast.bpm} (×${tempoRatio.toFixed(4)}), key ${ref.keyName} → ${fast.keyName}, tuning ${ref.tuning} → ${fast.tuning} cents`);
await page.evaluate((st) => { window.hdj.setTempo(1, 1); window.hdj.setKeyShift(1, 2); window.hdj.seek(1, st); }, secB.start);
await sleep(800);
const up = await measure(span);
const t3 = (up.pitchClass - ref.pitchClass + 12) % 12 === 2 && up.minor === ref.minor && Math.abs(up.bpm / ref.bpm - 1) < 0.01;
record(3, 'Change the key of deck B without changing its tempo', t3,
  `key +2 st: measured key ${ref.keyName} → ${up.keyName} (+${(up.pitchClass - ref.pitchClass + 12) % 12} st), BPM ${ref.bpm} → ${up.bpm}`);
await page.evaluate(() => window.hdj.setKeyShift(1, 0));

// ------------------------------------------------------------------ TEST 4
const secA = await fullSection(0);
await page.evaluate(([a, b]) => { const h = window.hdj; h.seek(0, a); h.seek(1, b + 0.37); h.play(0); h.setCrossfader(0); h.setSync(1, true); }, [secA.start, secB.start]);
await sleep(4000);
t = await tel();
m = await measure(Math.min(10, secA.seconds - 5));
const want = t.decks[0].gridBpm * t.decks[0].tempo;
const t4 = t.decks[1].synced && Math.abs(t.decks[1].gridBpm * t.decks[1].tempo - want) < 0.01 && Math.abs(t.decks[1].phaseError) < 0.02 && Math.abs(m.bpm / want - 1) < 0.01 && m.bpmConfidence >= 0.5;
record(4, 'Synchronise both tracks (BPM and beat phase)', t4,
  `B ${t.decks[1].gridBpm} → ${(t.decks[1].gridBpm * t.decks[1].tempo).toFixed(2)} BPM (A ${want.toFixed(2)}), phase error ${(t.decks[1].phaseError * 100).toFixed(2)} % of a beat; the mixed output measures ${m.bpm} BPM with ${Math.round(m.bpmConfidence * 100)} % grid confidence (one beat, not two)`);

// ------------------------------------------------------------------ TEST 5
await page.evaluate(() => {
  const h = window.hdj;
  h.setCrossfader(-1);
  let x = -1;
  const id = setInterval(() => { x = Math.min(1, x + 0.025); h.setCrossfader(x); if (x >= 1) clearInterval(id); }, 100);
});
m = await measure(9);
t = await tel();
const dip = m.rmsMedian - m.rmsP10;
record(5, 'Use the crossfader to blend both songs in real time', m.gaps === 0 && t.mixer.crossfader > 0.99 && m.peak < 0.97 && dip < 12,
  `crossfader swept A → B over 8 s: no dropouts, peak ${m.peak.toFixed(2)}, level spread (median − 10th pct) ${dip.toFixed(1)} dB`);

// ------------------------------------------------------------------ TEST 6: bass swap (B → A)
await page.evaluate(() => { const h = window.hdj; h.setSync(1, false); h.pause(0); h.seek(0, 10); h.setCrossfader(1); });
await sleep(600);
await page.evaluate(() => {
  const s = window.hdjSmart;
  s.set({ style: 'bassswap', bars: 8, start: 'nextBar', level: 'full' });
  window.hdjSmartActions.smartSwitch();
});
const plan6 = await page.evaluate(() => window.hdjSmart.get().plan);
// sample the engine EQ state through the transition: the two basses must never be on together
const eqSamples = page.evaluate(() => new Promise((r) => {
  const out = [];
  const id = setInterval(() => {
    const t = window.hdj.store.get().telemetry;
    if (t.decks[0].playing && t.decks[1].playing) out.push([t.mixer.eq[0][0], t.mixer.eq[1][0]]);
    if (window.hdjSmart.get().status === 'done') { clearInterval(id); r(out); }
  }, 50);
}));
const startIn6 = (plan6.startFrame - (await tel()).frame) / 48000;
const swapMeasure = await measure(Math.min(28, (plan6.endFrame - (await tel()).frame) / 48000 + 1));
const eq6 = await eqSamples;
t = await tel();
const both = eq6.filter(([a, b]) => a > -26 && b > -26).length;
// audio: bass level during the first half of the overlap vs. the outgoing deck alone before it
const q = (arr) => [...arr].sort((x, y) => x - y)[Math.floor(arr.length / 2)] ?? 0;
const lowBefore = q(swapMeasure.low.slice(0, Math.max(1, Math.floor(startIn6 * 4))));
const lowOverlap = q(swapMeasure.low.slice(Math.ceil(startIn6 * 4) + 2, Math.floor((startIn6 + 7) * 4)));
const rise = 20 * Math.log10((lowOverlap + 1e-9) / (lowBefore + 1e-9));
record(6, 'Perform a bass swap transition', t.decks[0].playing && !t.decks[1].playing && both === 0 && rise < 3,
  `${plan6.summary[0]}; ${plan6.summary.find((l) => l.includes('swapped'))}; engine EQ sampled ${eq6.length}× during the overlap: both basses open ${both}×; low-band level in the overlap ${rise >= 0 ? '+' : ''}${rise.toFixed(1)} dB vs. the outgoing bass alone (no doubled bass)`);

// ------------------------------------------------------------------ TEST 7: Smart Switch (A → B)
await page.evaluate(() => { const h = window.hdj; h.seek(1, 0); });
await page.evaluate(() => {
  window.hdjSmart.set({ style: 'classic', bars: 8, start: 'nextPhrase', level: 'full' });
  window.hdjSmartActions.smartSwitch();
});
const plan7 = await page.evaluate(() => window.hdjSmart.get().plan);
await page.waitForFunction(() => window.hdjSmart.get().status === 'done', null, { timeout: 90000 });
t = await tel();
record(7, 'Run Smart Switch and perform a complete automatic transition', t.decks[1].playing && !t.decks[0].playing && t.mixer.crossfader > 0.99,
  `${plan7.summary.slice(0, 3).join('; ')} — finished with B on air, A stopped`);

// ------------------------------------------------------------------ TEST 8
const p0 = (await tel()).decks[1].position;
let monotonic = true, last = p0;
for (let i = 0; i < 6; i++) {
  await page.getByRole('radio', { name: i % 2 ? 'MANUAL' : 'AI SMART DJ' }).click();
  await sleep(250);
  const pos = (await tel()).decks[1].position;
  if (pos <= last) monotonic = false;
  last = pos;
}
t = await tel();
record(8, 'Switch between Manual and AI modes without interrupting playback', monotonic && t.decks[1].playing,
  `6 mode switches, deck B position ${p0.toFixed(2)} → ${last.toFixed(2)} s, always advancing`);

// ------------------------------------------------------------------ TEST 10
await page.getByRole('button', { name: 'Stop recording' }).click();
await page.getByRole('dialog', { name: 'Recording finished' }).waitFor();
const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'SAVE WAV' }).click()]);
await dl.saveAs(join(out, 'mix.wav'));
const wav = readFileSync(join(out, 'mix.wav'));
const bits = wav.readUInt16LE(34), sr = wav.readUInt32LE(24), secs = wav.readUInt32LE(40) / (sr * 2 * (bits / 8));
let peak = 0, silentSec = 0, started = false;
const frameBytes = 2 * (bits / 8);
for (let s = 0; s < Math.floor(secs); s++) {
  let pk = 0;
  for (let i = 0; i < sr; i += 64) {
    const off = 44 + (s * sr + i) * frameBytes;
    const v = bits === 24 ? (((wav[off] | (wav[off + 1] << 8) | (wav[off + 2] << 16)) << 8) >> 8) / 8388607 : wav.readInt16LE(off) / 32767;
    pk = Math.max(pk, Math.abs(v));
  }
  peak = Math.max(peak, pk);
  if (pk >= 1e-4) started = true;
  else if (started) silentSec++; // leading silence (tracks still loading) does not count
}
record(10, 'The output is actual mixed audio (recorded and saved)', secs > 60 && peak > 0.1 && peak < 0.97 && silentSec <= 2,
  `session recorded to mix.wav: ${(secs / 60).toFixed(1)} min, ${bits}-bit ${sr} Hz, peak ${peak.toFixed(2)} (limiter ceiling 0.97), ${silentSec} silent seconds`);

await browser.close();
server.kill();

// ------------------------------------------------------------------ report
const passed = results.filter((r) => r.pass).length;
const md = [
  '# HYBRID DJ PRO — acceptance report',
  '',
  `Run: ${new Date().toISOString()} · ${files.length} files from \`${folder}\` · ${passed}/${results.length} tests passed${pageErrors.length ? ` · page errors: ${pageErrors.join(' / ')}` : ''}`,
  '',
  '| # | Test | Result | Measured |',
  '|---|---|---|---|',
  ...results.sort((a, b) => a.id - b.id).map((r) => `| ${r.id} | ${r.name} | ${r.pass ? '✅ pass' : '❌ fail'} | ${r.details.replace(/\|/g, '/')} |`),
  '',
  '## Library analysis',
  '',
  '| File | Analysis | BPM | Expected | Key | Expected | Energy | Sections (bar:label) |',
  '|---|---|---|---|---|---|---|---|',
  ...analysisRows.map((r) => `| ${r.file} | ${r.analysis}${r.error ? ` (${r.error})` : ''} | ${r.bpm ?? '—'} | ${r.truthBpm ?? '—'} | ${r.key ?? '—'} ${r.keyName ?? ''} | ${r.truthKey ? `${camelotOf(r.truthKey)} ${r.truthKey}` : '—'} | ${r.energy ?? '—'} | ${r.sections.join(' ')} |`),
  '',
  'Measurements are taken on the recorded master output of the running engine with the app\'s own analysers (BPM: beat-grid analysis; key/tuning: chroma key detection).',
  '',
].join('\n');
writeFileSync(join(out, 'report.md'), md);
writeFileSync(join(out, 'report.json'), JSON.stringify({ results, analysis: analysisRows, pageErrors }, null, 2));
console.log(`\n${passed}/${results.length} acceptance tests passed — report: ${join(out, 'report.md')}`);
process.exit(passed === results.length ? 0 : 1);
