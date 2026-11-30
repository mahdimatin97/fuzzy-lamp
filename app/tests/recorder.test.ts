import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cueSheet, memorySink, toPcm, tracklistText, wavHeader } from '../src/engine/recorder.ts';

test('WAV header and PCM encoding', async () => {
  const h = new DataView(wavHeader(48000, 48000, 24));
  assert.equal(String.fromCharCode(h.getUint8(0), h.getUint8(1), h.getUint8(2), h.getUint8(3)), 'RIFF');
  assert.equal(h.getUint32(24, true), 48000);
  assert.equal(h.getUint16(34, true), 24);
  assert.equal(h.getUint32(40, true), 48000 * 2 * 3);
  const pcm24 = toPcm(new Float32Array([1, -1, 0.5, 0]), 24);
  const s24 = (i: number) => ((pcm24[3 * i] | (pcm24[3 * i + 1] << 8) | (pcm24[3 * i + 2] << 16)) << 8) >> 8;
  assert.deepEqual([0, 1, 2, 3].map(s24), [8388607, -8388607, 4194304, 0]);
  const pcm16 = new Int16Array(toPcm(new Float32Array([0.5, -0.25]), 16).buffer);
  assert.ok(Math.abs(pcm16[0] - 16384) <= 1 && Math.abs(pcm16[1] + 8192) <= 1, 'dither is at most 1 LSB');
  const sink = memorySink(44100, 16);
  sink.write(toPcm(new Float32Array(200), 16));
  const blob = (await sink.finish(100))!;
  assert.equal(blob.size, 44 + 400);
});

test('tracklist and CUE sheet', () => {
  const entries = [
    { offset: 0, artist: 'A', title: 'One', bpm: 124, key: '8A' },
    { offset: 185.4, artist: 'B', title: 'Two "Mix"', bpm: 126 },
  ];
  assert.equal(tracklistText(entries), '01. [00:00] A - One (124 BPM, 8A)\n02. [03:05] B - Two "Mix" (126 BPM)\n');
  const cue = cueSheet(entries, 'mix.wav', 'Set');
  assert.ok(cue.includes('FILE "mix.wav" WAVE') && cue.includes('INDEX 01 03:05:30') && cue.includes(`TITLE "Two 'Mix'"`), cue);
});
