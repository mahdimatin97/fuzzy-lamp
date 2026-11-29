// Minimal tag reading for the deck display: ID3v2 (MP3/AIFF), FLAC Vorbis comments,
// falling back to "Artist - Title" parsed from the file name. The full library with
// persistent metadata is Phase 8.

export interface TrackMeta {
  title: string;
  artist: string;
  fileName: string;
  tagBpm?: number;
  tagKey?: string;
}

export function readMetadata(fileName: string, data: ArrayBuffer): TrackMeta {
  const base = fileName.replace(/\.[^.]+$/, '');
  const dash = base.split(' - ');
  const meta: TrackMeta = {
    fileName,
    artist: dash.length > 1 ? dash[0].trim() : '',
    title: (dash.length > 1 ? dash.slice(1).join(' - ') : base).trim(),
  };
  try {
    const tags = readId3v2(data) ?? readFlacComments(data);
    if (tags) {
      if (tags.title) meta.title = tags.title;
      if (tags.artist) meta.artist = tags.artist;
      if (tags.bpm && Number.isFinite(tags.bpm) && tags.bpm > 20) meta.tagBpm = tags.bpm;
      if (tags.key) meta.tagKey = tags.key;
    }
  } catch {
    /* tags are optional */
  }
  return meta;
}

interface Tags {
  title?: string;
  artist?: string;
  bpm?: number;
  key?: string;
}

function decodeText(bytes: Uint8Array): string {
  if (!bytes.length) return '';
  const enc = bytes[0];
  const body = bytes.subarray(1);
  let s: string;
  if (enc === 1 || enc === 2) s = new TextDecoder(enc === 2 ? 'utf-16be' : 'utf-16').decode(body);
  else if (enc === 3) s = new TextDecoder('utf-8').decode(body);
  else s = new TextDecoder('latin1').decode(body);
  return s.replace(/\0+$/g, '').split('\0')[0].trim();
}

function readId3v2(data: ArrayBuffer): Tags | null {
  const b = new Uint8Array(data);
  if (b.length < 10 || b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return null; // 'ID3'
  const major = b[3];
  const size = ((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f);
  const tags: Tags = {};
  let p = 10;
  const end = Math.min(b.length, 10 + size);
  while (p + 10 <= end) {
    const id = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const fsize =
      major >= 4
        ? ((b[p + 4] & 0x7f) << 21) | ((b[p + 5] & 0x7f) << 14) | ((b[p + 6] & 0x7f) << 7) | (b[p + 7] & 0x7f)
        : (b[p + 4] << 24) | (b[p + 5] << 16) | (b[p + 6] << 8) | b[p + 7];
    const body = b.subarray(p + 10, p + 10 + fsize);
    if (id === 'TIT2') tags.title = decodeText(body);
    else if (id === 'TPE1') tags.artist = decodeText(body);
    else if (id === 'TBPM') tags.bpm = parseFloat(decodeText(body));
    else if (id === 'TKEY') tags.key = decodeText(body);
    p += 10 + fsize;
  }
  return tags;
}

function readFlacComments(data: ArrayBuffer): Tags | null {
  const b = new Uint8Array(data);
  if (b.length < 8 || b[0] !== 0x66 || b[1] !== 0x4c || b[2] !== 0x61 || b[3] !== 0x43) return null; // 'fLaC'
  const v = new DataView(data);
  let p = 4;
  while (p + 4 <= b.length) {
    const header = b[p];
    const last = header & 0x80;
    const type = header & 0x7f;
    const len = (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3];
    if (type === 4) {
      const tags: Tags = {};
      let q = p + 4;
      const vendorLen = v.getUint32(q, true);
      q += 4 + vendorLen;
      const count = v.getUint32(q, true);
      q += 4;
      const dec = new TextDecoder('utf-8');
      for (let i = 0; i < count && q + 4 <= b.length; i++) {
        const l = v.getUint32(q, true);
        const s = dec.decode(b.subarray(q + 4, q + 4 + l));
        q += 4 + l;
        const eq = s.indexOf('=');
        const k = s.slice(0, eq).toUpperCase();
        const val = s.slice(eq + 1);
        if (k === 'TITLE') tags.title = val;
        else if (k === 'ARTIST') tags.artist = val;
        else if (k === 'BPM') tags.bpm = parseFloat(val);
        else if (k === 'INITIALKEY' || k === 'KEY') tags.key = val;
      }
      return tags;
    }
    if (last) break;
    p += 4 + len;
  }
  return null;
}
