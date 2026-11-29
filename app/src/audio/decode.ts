// Audio file decoding to planar PCM at the engine sample rate.
// MP3 / WAV / FLAC / AAC(M4A) / OGG use the browser decoder (decodeAudioData, which also
// resamples to the context rate). AIFF / AIFF-C are parsed here because Chromium cannot
// decode them, then resampled with an OfflineAudioContext.

export interface DecodedAudio {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  sourceSampleRate: number;
  sourceChannels: number;
  duration: number;
}

export const SUPPORTED_EXTENSIONS = ['mp3', 'wav', 'flac', 'aac', 'm4a', 'aif', 'aiff', 'aifc', 'ogg', 'opus'];

export function isSupportedFile(name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return SUPPORTED_EXTENSIONS.includes(ext);
}

export async function decodeAudioFile(ctx: BaseAudioContext, data: ArrayBuffer): Promise<DecodedAudio> {
  let buffer: AudioBuffer;
  let sourceSampleRate: number;
  let sourceChannels: number;
  const aiff = parseAiff(data);
  if (aiff) {
    sourceSampleRate = aiff.sampleRate;
    sourceChannels = aiff.channels.length;
    buffer = await resampleTo(ctx.sampleRate, aiff.channels, aiff.sampleRate);
  } else {
    sourceSampleRate = sniffWavRate(data) ?? ctx.sampleRate;
    buffer = await ctx.decodeAudioData(data.slice(0));
    sourceChannels = buffer.numberOfChannels;
  }
  const left = new Float32Array(buffer.getChannelData(0));
  const right = buffer.numberOfChannels > 1 ? new Float32Array(buffer.getChannelData(1)) : new Float32Array(left);
  return { left, right, sampleRate: buffer.sampleRate, sourceSampleRate, sourceChannels, duration: buffer.duration };
}

async function resampleTo(rate: number, channels: Float32Array[], srcRate: number): Promise<AudioBuffer> {
  const frames = channels[0].length;
  const src = new AudioBuffer({ numberOfChannels: channels.length, length: frames, sampleRate: srcRate });
  channels.forEach((c, i) => src.copyToChannel(c, i));
  if (srcRate === rate) return src;
  const outFrames = Math.ceil((frames * rate) / srcRate);
  const off = new OfflineAudioContext({ numberOfChannels: channels.length, length: outFrames, sampleRate: rate });
  const node = new AudioBufferSourceNode(off, { buffer: src });
  node.connect(off.destination);
  node.start();
  return off.startRendering();
}

function sniffWavRate(data: ArrayBuffer): number | null {
  const v = new DataView(data);
  if (data.byteLength < 28) return null;
  if (v.getUint32(0, false) !== 0x52494646 || v.getUint32(8, false) !== 0x57415645) return null;
  return v.getUint32(24, true);
}

// ---------------------------------------------------------------- AIFF / AIFF-C

interface AiffData {
  sampleRate: number;
  channels: Float32Array[];
}

function readExtended80(v: DataView, o: number): number {
  const expon = v.getUint16(o, false);
  const hi = v.getUint32(o + 2, false);
  const lo = v.getUint32(o + 6, false);
  const sign = expon & 0x8000 ? -1 : 1;
  const e = (expon & 0x7fff) - 16383;
  return sign * (hi * Math.pow(2, e - 31) + lo * Math.pow(2, e - 63));
}

export function parseAiff(data: ArrayBuffer): AiffData | null {
  const v = new DataView(data);
  if (data.byteLength < 12 || v.getUint32(0, false) !== 0x464f524d) return null; // 'FORM'
  const form = v.getUint32(8, false);
  const isAifc = form === 0x41494643; // 'AIFC'
  if (form !== 0x41494646 && !isAifc) return null; // 'AIFF'
  let numChannels = 0, numFrames = 0, bits = 0, rate = 0;
  let compression = 'NONE';
  let soundOffset = -1;
  let p = 12;
  while (p + 8 <= data.byteLength) {
    const id = String.fromCharCode(v.getUint8(p), v.getUint8(p + 1), v.getUint8(p + 2), v.getUint8(p + 3));
    const size = v.getUint32(p + 4, false);
    const body = p + 8;
    if (id === 'COMM') {
      numChannels = v.getUint16(body, false);
      numFrames = v.getUint32(body + 2, false);
      bits = v.getUint16(body + 6, false);
      rate = readExtended80(v, body + 8);
      if (isAifc && size >= 22)
        compression = String.fromCharCode(v.getUint8(body + 18), v.getUint8(body + 19), v.getUint8(body + 20), v.getUint8(body + 21));
    } else if (id === 'SSND') {
      soundOffset = body + 8 + v.getUint32(body, false);
    }
    p = body + size + (size & 1);
  }
  if (!numChannels || !rate || soundOffset < 0) return null;
  const little = compression === 'sowt';
  const float = compression === 'fl32' || compression === 'FL32';
  if (!['NONE', 'sowt', 'fl32', 'FL32', 'twos'].includes(compression)) {
    throw new Error(`unsupported AIFF-C compression '${compression}'`);
  }
  const bytes = float ? 4 : Math.ceil(bits / 8);
  const available = Math.floor((data.byteLength - soundOffset) / (bytes * numChannels));
  const frames = Math.min(numFrames, available);
  const channels = Array.from({ length: numChannels }, () => new Float32Array(frames));
  let o = soundOffset;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < numChannels; c++) {
      let s: number;
      if (float) s = v.getFloat32(o, little);
      else if (bytes === 1) s = v.getInt8(o) / 128;
      else if (bytes === 2) s = v.getInt16(o, little) / 32768;
      else if (bytes === 3) {
        const b0 = v.getUint8(o), b1 = v.getUint8(o + 1), b2 = v.getUint8(o + 2);
        const x = little ? (b2 << 16) | (b1 << 8) | b0 : (b0 << 16) | (b1 << 8) | b2;
        s = ((x << 8) >> 8) / 8388608;
      } else s = v.getInt32(o, little) / 2147483648;
      channels[c][i] = s;
      o += bytes;
    }
  }
  return { sampleRate: rate, channels };
}
