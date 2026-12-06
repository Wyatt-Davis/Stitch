/**
 * Minimal MP3 header reader for ingest: ID3v2.2/2.3/2.4 tags, ID3v1, and the
 * first MPEG audio frame's Xing/Info + LAME header (gapless info).
 *
 * Works on a prefix of the file. Typical use in the browser:
 * ```ts
 * const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
 * const need = id3v2TotalSize(head) + 4096;             // tag + first frames
 * const bytes = new Uint8Array(await file.slice(0, need).arrayBuffer());
 * const tags = parseId3v2(bytes);  const mpeg = parseMpegInfo(bytes, tags?.size ?? 0);
 * ```
 * Durations from Xing headers are estimates only; Bindery derives chapter
 * times from decoded sample counts (see ARCHITECTURE.md).
 */

export interface Id3Picture {
  mime: string;
  /** APIC picture type (3 = front cover). */
  pictureType: number;
  description: string;
  data: Uint8Array;
}

export interface Id3Tags {
  /** e.g. "2.4.0". */
  version: string;
  /** Total tag size in bytes including header (and footer); audio starts here. */
  size: number;
  title?: string; // TIT2
  album?: string; // TALB
  artist?: string; // TPE1
  /** Every TPE1 value. ID3v2.4 is NUL-separated; ID3v2.3 also splits on "/". */
  artistValues?: string[];
  albumArtist?: string; // TPE2
  albumArtistValues?: string[];
  composer?: string; // TCOM
  composerValues?: string[];
  genre?: string; // TCON
  year?: string; // TYER (2.3) or first 4 chars of TDRC (2.4)
  /** Raw TRCK, e.g. "01/17". */
  track?: string;
  /** Raw TPOS (disc), e.g. "1/2". */
  disc?: string;
  comment?: string; // COMM (first)
  pictures: Id3Picture[];
  /** OverDrive / Libby `TXXX:OverDrive MediaMarkers` payload, when present. */
  mediaMarkers?: string;
  /** ID3v2 CHAP markers, times relative to this file, sorted by start. */
  chapters?: Id3Chapter[];
}

export interface Id3Chapter {
  title: string;
  /** Start time in milliseconds, relative to this file. */
  startMs: number;
}

/** Size in bytes of the ID3v2 tag at the start of `head` (0 if none). Needs >= 10 bytes. */
export function id3v2TotalSize(head: Uint8Array): number {
  if (head.length < 10 || head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return 0;
  const footer = head[3] === 4 && (head[5] & 0x10) !== 0 ? 10 : 0;
  return 10 + syncsafe(head, 6) + footer;
}

/** Parse an ID3v2 tag at offset 0. Returns null if there is none or it is unreadable. */
export function parseId3v2(bytes: Uint8Array): Id3Tags | null {
  const size = id3v2TotalSize(bytes);
  if (size === 0) return null;
  const major = bytes[3];
  const flags = bytes[5];
  if (major < 2 || major > 4) return null;
  let body = bytes.subarray(10, Math.min(bytes.length, 10 + syncsafe(bytes, 6)));
  // v2.2/v2.3: unsynchronisation applies to the whole tag.
  if (major < 4 && flags & 0x80) body = unsync(body);
  let pos = 0;
  if (flags & 0x40 && major >= 3) {
    // Extended header: v2.3 size excludes its own 4 bytes, v2.4 is syncsafe and includes them.
    pos = major === 3 ? 4 + u32(body, 0) : syncsafe(body, 0);
  }
  const tags: Id3Tags = { version: `2.${major}.${bytes[4]}`, size, pictures: [] };
  const idLen = major === 2 ? 3 : 4;
  const hdrLen = major === 2 ? 6 : 10;

  while (pos + hdrLen <= body.length) {
    if (body[pos] === 0) break; // padding
    const id = String.fromCharCode(...body.subarray(pos, pos + idLen));
    if (!/^[A-Z0-9]+$/.test(id)) break;
    let frameSize: number;
    let fflags = 0;
    if (major === 2) frameSize = (body[pos + 3] << 16) | (body[pos + 4] << 8) | body[pos + 5];
    else if (major === 3) frameSize = u32(body, pos + 4);
    else {
      frameSize = syncsafe(body, pos + 4);
      // Some writers (old iTunes) store plain 32-bit sizes in v2.4. If the
      // syncsafe reading does not land on a plausible next frame, try plain.
      const plain = u32(body, pos + 4);
      if (plain !== frameSize && !plausibleFrameAt(body, pos + 10 + frameSize) && plausibleFrameAt(body, pos + 10 + plain))
        frameSize = plain;
    }
    if (major >= 3) fflags = (body[pos + 8] << 8) | body[pos + 9];
    const start = pos + hdrLen;
    const end = start + frameSize;
    if (frameSize <= 0 || end > body.length) break;
    let data = body.subarray(start, end);
    pos = end;

    if (major === 4) {
      if (fflags & 0x0001) data = data.subarray(4); // data length indicator
      if (fflags & 0x0002) data = unsync(data); // per-frame unsynchronisation
      if (fflags & 0x000c) continue; // compressed/encrypted: skip
    } else if (major === 3 && fflags & 0x00c0) continue; // compressed/encrypted
    handleFrame(tags, normalizeId(id), data, major);
  }
  if (tags.chapters && tags.chapters.length > 1) tags.chapters.sort((a, b) => a.startMs - b.startMs || 0);
  return tags;
}

/** Map ID3v2.2 three-letter frame IDs onto their v2.3/2.4 equivalents. */
function normalizeId(id: string): string {
  const v22: Record<string, string> = {
    TT2: 'TIT2', TAL: 'TALB', TP1: 'TPE1', TP2: 'TPE2', TCM: 'TCOM', TCO: 'TCON',
    TYE: 'TYER', TRK: 'TRCK', TPA: 'TPOS', COM: 'COMM', PIC: 'PIC', TXX: 'TXXX',
  };
  return id.length === 3 ? (v22[id] ?? id) : id;
}

function handleFrame(tags: Id3Tags, id: string, data: Uint8Array, major: number): void {
  switch (id) {
    case 'TIT2': tags.title ??= text(data); break;
    case 'TALB': tags.album ??= text(data); break;
    case 'TPE1': rememberText(tags, 'artist', data, major); break;
    case 'TPE2': rememberText(tags, 'albumArtist', data, major); break;
    case 'TCOM': rememberText(tags, 'composer', data, major); break;
    case 'TCON': tags.genre ??= cleanGenre(text(data)); break;
    case 'TRCK': tags.track ??= text(data); break;
    case 'TPOS': tags.disc ??= text(data); break;
    case 'TYER': tags.year ??= text(data); break;
    case 'TDRC': { const t = text(data); if (t) tags.year ??= t.slice(0, 4); break; }
    case 'COMM': {
      // encoding, 3-byte language, description \0 text
      if (data.length < 4) break;
      const enc = data[0];
      const rest = data.subarray(4);
      const [, after] = splitTerminated(rest, enc);
      tags.comment ??= decode(after, enc).trim() || undefined;
      break;
    }
    case 'APIC':
    case 'PIC': {
      const pic = parsePicture(data, major === 2);
      if (pic) tags.pictures.push(pic);
      break;
    }
    case 'TXXX': {
      if (tags.mediaMarkers || data.length < 2) break;
      const enc = data[0];
      const [desc, value] = splitTerminated(data.subarray(1), enc);
      if (decode(desc, enc).trim().toLowerCase() !== 'overdrive mediamarkers') break;
      const xml = decode(value, enc).replace(/\0/g, '').trim();
      if (xml) tags.mediaMarkers = xml;
      break;
    }
    case 'CHAP': {
      const chapter = parseChap(data, major);
      if (chapter) (tags.chapters ??= []).push(chapter);
      break;
    }
    default:
      break;
  }
}

function parseChap(data: Uint8Array, major: number): Id3Chapter | null {
  let p = 0;
  while (p < data.length && data[p] !== 0) p++;
  if (p >= data.length) return null;
  p += 1;
  if (p + 16 > data.length) return null;
  const startMs = u32(data, p);
  p += 16;
  let title = '';
  let sawTitle = false;
  const idLen = major === 2 ? 3 : 4;
  const hdrLen = major === 2 ? 6 : 10;
  while (p + hdrLen <= data.length) {
    if (data[p] === 0) break;
    const id = String.fromCharCode(...data.subarray(p, p + idLen));
    if (!/^[A-Z0-9]+$/.test(id)) break;
    let frameSize: number;
    if (major === 2) frameSize = (data[p + 3] << 16) | (data[p + 4] << 8) | data[p + 5];
    else if (major === 3) frameSize = u32(data, p + 4);
    else frameSize = syncsafe(data, p + 4);
    const start = p + hdrLen;
    const end = start + frameSize;
    if (frameSize < 0 || end > data.length) break;
    if (!sawTitle && normalizeId(id) === 'TIT2') {
      title = text(data.subarray(start, end)) ?? '';
      sawTitle = true;
    }
    p = end;
  }
  return { title, startMs };
}

function parsePicture(data: Uint8Array, v22: boolean): Id3Picture | null {
  if (data.length < 4) return null;
  const enc = data[0];
  let p = 1;
  let mime: string;
  if (v22) {
    const fmt = String.fromCharCode(...data.subarray(1, 4)).toUpperCase();
    mime = fmt === 'PNG' ? 'image/png' : 'image/jpeg';
    p = 4;
  } else {
    let e = p;
    while (e < data.length && data[e] !== 0) e++;
    mime = String.fromCharCode(...data.subarray(p, e)).toLowerCase() || 'image/jpeg';
    if (mime === 'jpg' || mime === 'image/jpg') mime = 'image/jpeg';
    if (mime === 'png') mime = 'image/png';
    p = e + 1;
  }
  const pictureType = data[p++];
  const [desc, img] = splitTerminated(data.subarray(p), enc);
  // Trust magic bytes over the declared MIME type.
  if (img[0] === 0x89 && img[1] === 0x50) mime = 'image/png';
  else if (img[0] === 0xff && img[1] === 0xd8) mime = 'image/jpeg';
  return { mime, pictureType, description: decode(desc, enc), data: img };
}

/** Pick the best cover: front cover (type 3) first, else the first picture. */
export function pickCover(tags: Id3Tags | null): Id3Picture | undefined {
  if (!tags || tags.pictures.length === 0) return undefined;
  return tags.pictures.find((p) => p.pictureType === 3) ?? tags.pictures[0];
}

/** Parse a 128-byte ID3v1 tag (the last 128 bytes of a file). */
export function parseId3v1(tail: Uint8Array): Pick<Id3Tags, 'title' | 'artist' | 'album' | 'year' | 'track'> | null {
  if (tail.length < 128) return null;
  const t = tail.subarray(tail.length - 128);
  if (t[0] !== 0x54 || t[1] !== 0x41 || t[2] !== 0x47) return null; // "TAG"
  const field = (a: number, b: number) => {
    const s = t.subarray(a, b);
    let e = s.indexOf(0);
    if (e < 0) e = s.length;
    return decode(s.subarray(0, e), 0).trim() || undefined;
  };
  const out: Pick<Id3Tags, 'title' | 'artist' | 'album' | 'year' | 'track'> = {
    title: field(3, 33), artist: field(33, 63), album: field(63, 93), year: field(93, 97),
  };
  if (t[125] === 0 && t[126] !== 0) out.track = String(t[126]); // ID3v1.1
  return out;
}

// --------------------------------------------------------- MPEG / Xing / LAME

export interface MpegInfo {
  /** Byte offset of the first audio frame. */
  offset: number;
  version: 1 | 2 | 2.5;
  layer: 1 | 2 | 3;
  sampleRate: number;
  channels: 1 | 2;
  /** Bitrate of the first frame (kbps); for VBR see `averageBitrateKbps`. */
  bitrateKbps: number;
  samplesPerFrame: number;
  /** 'Xing' (VBR), 'Info' (CBR, LAME), 'VBRI' (Fraunhofer) or null. */
  vbrHeader: 'Xing' | 'Info' | 'VBRI' | null;
  /** Audio frame count from the VBR header (excludes the header frame). */
  frames?: number;
  /** Audio byte count from the VBR header. */
  bytes?: number;
  /** Encoder string from the LAME tag, e.g. "LAME3.100" or "Lavc61.19". */
  encoder?: string;
  /** LAME encoder delay (samples), excluding the decoder's fixed 529. */
  encoderDelay?: number;
  /** LAME end padding (samples). */
  encoderPadding?: number;
  /** Exact gapless sample count when frames + delay/padding are known. */
  totalSamples?: number;
  /** Estimated duration in seconds (from VBR header, else unknown). */
  durationSeconds?: number;
  averageBitrateKbps?: number;
}

const BITRATES: Record<string, number[]> = {
  // [version-layer]: kbps by index 1..14
  '1-1': [32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  '1-2': [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  '1-3': [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  '2-1': [32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  '2-2': [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const RATES: Record<string, number[]> = { '1': [44100, 48000, 32000], '2': [22050, 24000, 16000], '2.5': [11025, 12000, 8000] };

/** One MPEG audio frame header. */
export interface FrameHeader {
  version: 1 | 2 | 2.5;
  layer: 1 | 2 | 3;
  bitrateKbps: number;
  sampleRate: number;
  channels: 1 | 2;
  frameBytes: number;
  samplesPerFrame: number;
}

/** Parse the 4-byte MPEG audio frame header at `o`, or null if it is not a valid one. */
export function readFrameHeader(b: Uint8Array, o: number): FrameHeader | null {
  if (o + 4 > b.length || b[o] !== 0xff || (b[o + 1] & 0xe0) !== 0xe0) return null;
  const vBits = (b[o + 1] >> 3) & 3;
  const lBits = (b[o + 1] >> 1) & 3;
  const brIdx = b[o + 2] >> 4;
  const srIdx = (b[o + 2] >> 2) & 3;
  if (vBits === 1 || lBits === 0 || brIdx === 0 || brIdx === 15 || srIdx === 3) return null;
  const version = vBits === 3 ? 1 : vBits === 2 ? 2 : 2.5;
  const layer = (4 - lBits) as 1 | 2 | 3;
  const padding = (b[o + 2] >> 1) & 1;
  const channels = (b[o + 3] >> 6) === 3 ? 1 : 2;
  const key = version === 1 ? `1-${layer}` : `2-${layer === 1 ? 1 : 2}`;
  const bitrateKbps = BITRATES[key][brIdx - 1];
  const sampleRate = RATES[String(version)][srIdx];
  const samplesPerFrame = layer === 1 ? 384 : layer === 3 && version !== 1 ? 576 : 1152;
  const frameBytes =
    layer === 1
      ? Math.floor((12 * bitrateKbps * 1000) / sampleRate + padding) * 4
      : Math.floor(((samplesPerFrame / 8) * bitrateKbps * 1000) / sampleRate) + padding;
  return { version, layer, bitrateKbps, sampleRate, channels, frameBytes, samplesPerFrame };
}

/**
 * Find the first MPEG audio frame at/after `start` (normally the ID3v2 size)
 * and read its Xing/Info/VBRI and LAME headers. A candidate frame must be
 * followed by another valid frame with the same version/layer/rate, which
 * rules out false syncs inside leftover tag data.
 */
export function parseMpegInfo(bytes: Uint8Array, start = 0): MpegInfo | null {
  for (let o = start; o + 4 <= bytes.length; o++) {
    if (bytes[o] !== 0xff) continue;
    const h = readFrameHeader(bytes, o);
    if (!h) continue;
    const next = readFrameHeader(bytes, o + h.frameBytes);
    const nextInRange = o + h.frameBytes + 4 <= bytes.length;
    if (nextInRange && (!next || next.version !== h.version || next.layer !== h.layer || next.sampleRate !== h.sampleRate))
      continue;
    return describe(bytes, o, h);
  }
  return null;
}

function describe(b: Uint8Array, o: number, h: FrameHeader): MpegInfo {
  const info: MpegInfo = {
    offset: o, version: h.version, layer: h.layer, sampleRate: h.sampleRate, channels: h.channels,
    bitrateKbps: h.bitrateKbps, samplesPerFrame: h.samplesPerFrame, vbrHeader: null,
  };
  const sideInfo = h.version === 1 ? (h.channels === 1 ? 17 : 32) : h.channels === 1 ? 9 : 17;
  const x = o + 4 + sideInfo;
  const tag = x + 4 <= b.length ? String.fromCharCode(...b.subarray(x, x + 4)) : '';
  if (tag === 'Xing' || tag === 'Info') {
    info.vbrHeader = tag;
    const flags = u32(b, x + 4);
    let p = x + 8;
    if (flags & 1) { info.frames = u32(b, p); p += 4; }
    if (flags & 2) { info.bytes = u32(b, p); p += 4; }
    if (flags & 4) p += 100;
    if (flags & 8) p += 4;
    // LAME/Lavc extension: 9-char encoder string, then delay/padding at +21.
    if (p + 24 <= b.length) {
      const enc = String.fromCharCode(...b.subarray(p, p + 9));
      if (/^[\x20-\x7e]{4}/.test(enc)) {
        info.encoder = enc.replace(/[^\x20-\x7e]/g, '').trim();
        const delay = (b[p + 21] << 4) | (b[p + 22] >> 4);
        const padding = ((b[p + 22] & 0x0f) << 8) | b[p + 23];
        // Old Lavf muxers write an Info tag with both fields zeroed: that means
        // "not recorded", not "exactly zero" (real LAME files always have a delay).
        if (delay !== 0 || padding !== 0) {
          info.encoderDelay = delay;
          info.encoderPadding = padding;
        }
      }
    }
  } else {
    const v = o + 4 + 32;
    if (v + 18 <= b.length && String.fromCharCode(...b.subarray(v, v + 4)) === 'VBRI') {
      info.vbrHeader = 'VBRI';
      info.bytes = u32(b, v + 10);
      info.frames = u32(b, v + 14);
    }
  }
  if (info.frames !== undefined) {
    const raw = info.frames * h.samplesPerFrame;
    if (info.encoderDelay !== undefined && info.encoderPadding !== undefined)
      info.totalSamples = Math.max(0, raw - info.encoderDelay - info.encoderPadding);
    info.durationSeconds = (info.totalSamples ?? raw) / h.sampleRate;
    if (info.bytes) info.averageBitrateKbps = Math.round((info.bytes * 8) / (raw / h.sampleRate) / 1000);
  }
  return info;
}

// ------------------------------------------------------------------ helpers

function syncsafe(b: Uint8Array, o: number): number {
  return ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);
}
function u32(b: Uint8Array, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}
/** Does a v2.4 frame header (or padding / end of tag) plausibly start at `o`? */
function plausibleFrameAt(b: Uint8Array, o: number): boolean {
  if (o === b.length) return true;
  if (o > b.length) return false;
  if (b[o] === 0) return true; // padding
  if (o + 10 > b.length) return false;
  if (!/^[A-Z][A-Z0-9]{3}$/.test(String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]))) return false;
  const remaining = b.length - o - 10;
  return syncsafe(b, o + 4) <= remaining || u32(b, o + 4) <= remaining;
}
/** Remove unsynchronisation: every 0xFF 0x00 becomes 0xFF. */
function unsync(b: Uint8Array): Uint8Array {
  const out = new Uint8Array(b.length);
  let n = 0;
  for (let i = 0; i < b.length; i++) {
    out[n++] = b[i];
    if (b[i] === 0xff && b[i + 1] === 0x00) i++;
  }
  return out.subarray(0, n);
}

const decoders: Record<string, TextDecoder> = {};
function decoder(label: string): TextDecoder {
  return (decoders[label] ??= new TextDecoder(label));
}
/** Decode by ID3 text encoding byte: 0 Latin-1, 1 UTF-16 w/ BOM, 2 UTF-16BE, 3 UTF-8. */
function decode(b: Uint8Array, enc: number): string {
  let s: string;
  if (enc === 1) {
    if (b[0] === 0xfe && b[1] === 0xff) s = decoder('utf-16be').decode(b.subarray(2));
    else if (b[0] === 0xff && b[1] === 0xfe) s = decoder('utf-16le').decode(b.subarray(2));
    else s = decoder('utf-16le').decode(b);
  } else if (enc === 2) s = decoder('utf-16be').decode(b);
  else if (enc === 3) s = decoder('utf-8').decode(b);
  else s = decoder('latin1').decode(b);
  return s.replace(/\uFEFF/g, '');
}
/** Text frame: encoding byte + text; multiple values are \0-separated, we take the first. */
function text(data: Uint8Array): string | undefined {
  return textValues(data, 4, false)[0];
}

/**
 * Every value in a text frame.
 * ID3v2.4 separates people with NUL. ID3v2.3 TPE1/TPE2/TCOM also split on "/".
 */
function textValues(data: Uint8Array, major: number, slash: boolean): string[] {
  if (data.length < 1) return [];
  const enc = data[0];
  let rest = data.subarray(1);
  const parts: string[] = [];
  while (rest.length > 0) {
    const [chunk, after] = splitTerminated(rest, enc);
    const value = decode(chunk, enc).replace(/\0/g, '').trim();
    if (value) parts.push(value);
    if (after.length === 0 || after.length >= rest.length) break;
    rest = after;
  }
  if (!slash || major >= 4) return parts;
  return parts.flatMap((value) => value.split(/\s*\/\s*/).map((item) => item.trim()).filter(Boolean));
}

function rememberText(tags: Id3Tags, field: 'artist' | 'albumArtist' | 'composer', data: Uint8Array, major: number): void {
  if (tags[field]) return;
  const values = textValues(data, major, true);
  if (values.length === 0) return;
  tags[field] = values[0];
  const list = field === 'artist' ? 'artistValues' : field === 'albumArtist' ? 'albumArtistValues' : 'composerValues';
  tags[list] = values;
}
/** Split at the first string terminator for the encoding (1 byte, or 2 aligned bytes for UTF-16). */
function splitTerminated(b: Uint8Array, enc: number): [Uint8Array, Uint8Array] {
  if (enc === 1 || enc === 2) {
    for (let i = 0; i + 1 < b.length; i += 2) if (b[i] === 0 && b[i + 1] === 0) return [b.subarray(0, i), b.subarray(i + 2)];
  } else {
    const i = b.indexOf(0);
    if (i >= 0) return [b.subarray(0, i), b.subarray(i + 1)];
  }
  return [b, b.subarray(b.length)];
}
/** "(101)" or "(101)Speech" ID3v1-style genre references -> text where we can. */
function cleanGenre(g: string | undefined): string | undefined {
  if (!g) return g;
  const m = /^\((\d+)\)(.*)$/.exec(g);
  if (!m) return g;
  if (m[2]) return m[2];
  return m[1] === '101' ? 'Speech' : g;
}
