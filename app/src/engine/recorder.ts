// Mix recorder: receives the engine's master output (post-limiter, exactly what the audience
// hears) in chunks and writes a WAV file — in memory (download at the end) or streamed straight
// to a file chosen by the user (File System Access API: unlimited length, no memory growth).

export type BitDepth = 16 | 24;

export function wavHeader(frames: number, sampleRate: number, bits: BitDepth, channels = 2): ArrayBuffer {
  const bytes = bits / 8;
  const dataBytes = frames * channels * bytes;
  const h = new DataView(new ArrayBuffer(44));
  const str = (o: number, s: string) => [...s].forEach((c, i) => h.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  h.setUint32(4, 36 + dataBytes, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  h.setUint32(16, 16, true);
  h.setUint16(20, 1, true); // PCM
  h.setUint16(22, channels, true);
  h.setUint32(24, sampleRate, true);
  h.setUint32(28, sampleRate * channels * bytes, true);
  h.setUint16(32, channels * bytes, true);
  h.setUint16(34, bits, true);
  str(36, 'data');
  h.setUint32(40, dataBytes, true);
  return h.buffer;
}

/** Float32 interleaved -> PCM bytes (TPDF-dithered for 16-bit). */
export function toPcm(data: Float32Array, bits: BitDepth): Uint8Array {
  if (bits === 16) {
    const out = new Int16Array(data.length);
    for (let i = 0; i < data.length; i++) {
      const dither = (Math.random() - Math.random()) / 32768;
      out[i] = Math.max(-32768, Math.min(32767, Math.round((data[i] + dither) * 32767)));
    }
    return new Uint8Array(out.buffer);
  }
  const out = new Uint8Array(data.length * 3);
  for (let i = 0; i < data.length; i++) {
    const v = Math.max(-8388608, Math.min(8388607, Math.round(data[i] * 8388607)));
    out[3 * i] = v & 0xff;
    out[3 * i + 1] = (v >> 8) & 0xff;
    out[3 * i + 2] = (v >> 16) & 0xff;
  }
  return out;
}

export interface RecordingSink {
  write(pcm: Uint8Array): Promise<void> | void;
  finish(frames: number): Promise<Blob | null>; // Blob for in-memory recordings, null when streamed to a file
}

export function memorySink(sampleRate: number, bits: BitDepth): RecordingSink {
  const parts: BlobPart[] = [];
  return {
    write: (pcm) => {
      parts.push(new Blob([pcm])); // Blob parts let the browser keep long recordings off the JS heap
    },
    finish: async (frames) => new Blob([wavHeader(frames, sampleRate, bits), ...parts], { type: 'audio/wav' }),
  };
}

export async function fileSink(sampleRate: number, bits: BitDepth, handle: FileSystemFileHandle): Promise<RecordingSink> {
  const w = await (handle as unknown as { createWritable(): Promise<FileSystemWritableFileStream> }).createWritable();
  await w.write(new Uint8Array(44)); // placeholder header, rewritten at the end
  let chain = Promise.resolve();
  return {
    write: (pcm) => {
      chain = chain.then(() => w.write(pcm as unknown as BufferSource));
      return chain;
    },
    finish: async (frames) => {
      await chain;
      await w.seek(0);
      await w.write(wavHeader(frames, sampleRate, bits));
      await w.close();
      return null;
    },
  };
}

export interface TracklistEntry {
  offset: number; // seconds from the start of the recording
  artist: string;
  title: string;
  bpm?: number;
  key?: string;
}

const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function tracklistText(entries: TracklistEntry[]): string {
  return entries.map((e, i) => `${String(i + 1).padStart(2, '0')}. [${mmss(e.offset)}] ${e.artist ? e.artist + ' - ' : ''}${e.title}${e.bpm ? ` (${e.bpm.toFixed(0)} BPM${e.key ? `, ${e.key}` : ''})` : ''}`).join('\n') + '\n';
}

/** CUE sheet so players and editors can jump between the tracks of the mix. */
export function cueSheet(entries: TracklistEntry[], wavName: string, title: string): string {
  const lines = [`TITLE "${title}"`, `PERFORMER "HYBRID DJ PRO"`, `FILE "${wavName}" WAVE`];
  entries.forEach((e, i) => {
    const frames = Math.round(e.offset * 75); // CUE frames are 1/75 s
    const mm = Math.floor(frames / 75 / 60), ss = Math.floor(frames / 75) % 60, ff = frames % 75;
    lines.push(`  TRACK ${String(i + 1).padStart(2, '0')} AUDIO`, `    TITLE "${e.title.replace(/"/g, "'")}"`, `    PERFORMER "${e.artist.replace(/"/g, "'")}"`, `    INDEX 01 ${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}:${String(ff).padStart(2, '0')}`);
  });
  return lines.join('\n') + '\n';
}
