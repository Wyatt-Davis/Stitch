# Bindery engine source v2 (71 tests pass). Replace engine/src/* with these files verbatim.

## FILE: engine/src/aac.ts
```ts
/**
 * AAC helpers: AudioSpecificConfig (ASC) construction/parsing and ADTS framing.
 *
 * WebCodecs `AudioEncoder` (codec 'mp4a.40.2', default `aac.format: 'aac'`)
 * emits raw AAC frames and gives the ASC in `decoderConfig.description`, so
 * the browser fast path needs none of this. ADTS parsing is for encoders that
 * emit ADTS (ffmpeg.wasm fallback, the Node test harness).
 */

/** MPEG-4 sampling frequency index table (ISO/IEC 14496-3, 1.6.3.4). */
export const AAC_SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
] as const;

/**
 * Build a 2-byte AudioSpecificConfig.
 * @param objectType 2 = AAC-LC (the only profile Bindery uses).
 * @param channels 1..7 (channelConfiguration).
 */
export function buildAudioSpecificConfig(sampleRate: number, channels: number, objectType = 2): Uint8Array {
  const idx = AAC_SAMPLE_RATES.indexOf(sampleRate as (typeof AAC_SAMPLE_RATES)[number]);
  if (idx < 0) throw new Error(`Unsupported AAC sample rate ${sampleRate}`);
  if (channels < 1 || channels > 7) throw new Error(`Unsupported channel count ${channels}`);
  // 5 bits objectType | 4 bits freqIndex | 4 bits channelConfig | 3 bits (frameLength=1024, no core coder, no ext)
  const v = (objectType << 11) | (idx << 7) | (channels << 3);
  return new Uint8Array([(v >> 8) & 0xff, v & 0xff]);
}

export interface AudioSpecificConfigInfo {
  objectType: number;
  sampleRate: number;
  channels: number;
}

/** Parse the basic fields of an AudioSpecificConfig (no explicit-rate / SBR extensions). */
export function parseAudioSpecificConfig(asc: Uint8Array): AudioSpecificConfigInfo {
  if (asc.length < 2) throw new Error('AudioSpecificConfig too short');
  const objectType = asc[0] >> 3;
  const idx = ((asc[0] & 0x07) << 1) | (asc[1] >> 7);
  const channels = (asc[1] >> 3) & 0x0f;
  if (objectType === 31 || idx === 15) throw new Error('Extended AudioSpecificConfig not supported');
  return { objectType, sampleRate: AAC_SAMPLE_RATES[idx], channels };
}

export interface AdtsFrame {
  /** Raw AAC payload (ADTS header and CRC stripped). A view into the input buffer. */
  data: Uint8Array;
  objectType: number;
  sampleRate: number;
  channels: number;
}

/**
 * Iterate the ADTS frames in `buf`. Yields raw access units (header removed).
 * Stops at the first incomplete frame; returns how many bytes were consumed via
 * the `consumed` field of the optional state object (for streaming use).
 */
export function* parseAdts(buf: Uint8Array, state: { consumed: number } = { consumed: 0 }): Generator<AdtsFrame> {
  let o = 0;
  while (o + 7 <= buf.length) {
    if (buf[o] !== 0xff || (buf[o + 1] & 0xf6) !== 0xf0) throw new Error(`ADTS sync lost at byte ${o}`);
    const protectionAbsent = buf[o + 1] & 0x01;
    const profile = buf[o + 2] >> 6; // objectType - 1
    const idx = (buf[o + 2] >> 2) & 0x0f;
    const channels = ((buf[o + 2] & 0x01) << 2) | (buf[o + 3] >> 6);
    const frameLength = ((buf[o + 3] & 0x03) << 11) | (buf[o + 4] << 3) | (buf[o + 5] >> 5);
    const rawBlocks = buf[o + 6] & 0x03;
    if (rawBlocks !== 0) throw new Error('ADTS frames with multiple raw data blocks are not supported');
    if (o + frameLength > buf.length) break;
    const headerLen = protectionAbsent ? 7 : 9;
    yield {
      data: buf.subarray(o + headerLen, o + frameLength),
      objectType: profile + 1,
      sampleRate: AAC_SAMPLE_RATES[idx],
      channels,
    };
    o += frameLength;
    state.consumed = o;
  }
}
```

## FILE: engine/src/bytes.ts
```ts
/**
 * Tiny big-endian byte builder used to serialise MP4 boxes.
 *
 * Grows by doubling, so building a moov with a multi-million-entry `stsz`
 * table stays O(n). Nested boxes are written with {@link ByteWriter.box},
 * which reserves the 32-bit size field and patches it when the body is done.
 */
export class ByteWriter {
  private buf: Uint8Array;
  private view: DataView;
  /** Number of bytes written so far (also the current write position). */
  length = 0;

  constructor(initialCapacity = 4096) {
    this.buf = new Uint8Array(initialCapacity);
    this.view = new DataView(this.buf.buffer);
  }

  private ensure(extra: number): void {
    const need = this.length + extra;
    if (need <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < need) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  u8(v: number): this {
    this.ensure(1);
    this.view.setUint8(this.length, v);
    this.length += 1;
    return this;
  }
  u16(v: number): this {
    this.ensure(2);
    this.view.setUint16(this.length, v);
    this.length += 2;
    return this;
  }
  u24(v: number): this {
    return this.u8((v >>> 16) & 0xff).u16(v & 0xffff);
  }
  u32(v: number): this {
    this.ensure(4);
    this.view.setUint32(this.length, v >>> 0);
    this.length += 4;
    return this;
  }
  /** 64-bit unsigned from a JS number (exact up to 2^53, far beyond any audiobook). */
  u64(v: number): this {
    if (!Number.isSafeInteger(v) || v < 0) throw new RangeError(`u64 out of range: ${v}`);
    return this.u32(Math.floor(v / 0x100000000)).u32(v % 0x100000000);
  }
  i16(v: number): this {
    this.ensure(2);
    this.view.setInt16(this.length, v);
    this.length += 2;
    return this;
  }
  bytes(b: Uint8Array | ArrayLike<number>): this {
    this.ensure(b.length);
    this.buf.set(b, this.length);
    this.length += b.length;
    return this;
  }
  zeros(n: number): this {
    this.ensure(n);
    this.buf.fill(0, this.length, this.length + n);
    this.length += n;
    return this;
  }
  /** Four-character code, e.g. 'moov'. Accepts '©nam' (© is written as 0xA9). */
  fourcc(code: string): this {
    const b = fourccBytes(code);
    return this.bytes(b);
  }

  /** Write a box: [size u32][type][body]. Size is patched after `body` runs. */
  box(type: string, body: (w: this) => void): this {
    const start = this.length;
    this.u32(0).fourcc(type);
    body(this);
    const size = this.length - start;
    if (size > 0xffffffff) throw new RangeError(`box ${type} too large`);
    this.view.setUint32(start, size);
    return this;
  }
  /** Full box: box + 1-byte version + 3-byte flags. */
  fullBox(type: string, version: number, flags: number, body: (w: this) => void): this {
    return this.box(type, (w) => {
      w.u8(version).u24(flags);
      body(w);
    });
  }

  /** A copy of the written bytes (exactly `length` long). */
  toBytes(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

/** Encode a fourcc. Characters must be Latin-1 (©=0xA9), exactly 4 of them. */
export function fourccBytes(code: string): Uint8Array {
  if (code.length !== 4) throw new Error(`fourcc must be 4 chars: "${code}"`);
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i++) {
    const c = code.charCodeAt(i);
    if (c > 0xff) throw new Error(`fourcc char out of Latin-1: "${code}"`);
    out[i] = c;
  }
  return out;
}

const utf8 = new TextEncoder();
/** UTF-8 encode a string. */
export function utf8Bytes(s: string): Uint8Array {
  return utf8.encode(s);
}

/**
 * UTF-8 encode, truncated to at most `maxBytes` without splitting a code point.
 */
export function utf8Truncated(s: string, maxBytes: number): Uint8Array {
  const b = utf8.encode(s);
  if (b.length <= maxBytes) return b;
  let end = maxBytes;
  // Step back over continuation bytes (10xxxxxx) so we cut on a boundary.
  while (end > 0 && (b[end] & 0xc0) === 0x80) end--;
  return b.slice(0, end);
}

/** Growable typed array of uint32 values (used for the per-frame size table). */
export class U32List {
  data: Uint32Array;
  length = 0;
  constructor(initialCapacity = 1 << 16) {
    this.data = new Uint32Array(initialCapacity);
  }
  push(v: number): void {
    if (this.length === this.data.length) {
      const next = new Uint32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = v;
  }
  get(i: number): number {
    return this.data[i];
  }
}

/** Growable list of float64 (used for chunk offsets, which may exceed 2^32). */
export class F64List {
  data: Float64Array;
  length = 0;
  constructor(initialCapacity = 1 << 12) {
    this.data = new Float64Array(initialCapacity);
  }
  push(v: number): void {
    if (this.length === this.data.length) {
      const next = new Float64Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = v;
  }
  get(i: number): number {
    return this.data[i];
  }
}
```

## FILE: engine/src/defaults.ts
```ts
/**
 * Output format defaults (see ARCHITECTURE.md "Audio defaults").
 *
 * - Channels/bitrate: 64 kbps AAC-LC mono when every source is mono or
 *   dual-mono (stereo with L == R); otherwise 128 kbps stereo. Never above the
 *   best source bitrate (rounded down to a standard step: 16/24/32/48/64/96/128).
 * - Sample rate: never upsample. The book uses the most common source rate
 *   (ties: the lower rate, so nothing is upsampled needlessly); other files are
 *   resampled to it. One sample rate and one channel layout per book.
 */

export interface SourceFormat {
  sampleRate: number;
  channels: number;
  /** Source bitrate in kbps (average for VBR). Unknown = no cap. */
  bitrateKbps?: number;
  /** True if a stereo source was detected as dual-mono (see isDualMono). */
  dualMono?: boolean;
}

export interface OutputFormat {
  sampleRate: number;
  channels: 1 | 2;
  /** bits per second */
  bitrate: number;
}

export const BITRATE_STEPS_KBPS = [16, 24, 32, 48, 64, 96, 128] as const;
/** Rates AAC-LC (and WebCodecs AudioEncoder) handle everywhere we care about. */
const AAC_RATES = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000];

export function chooseOutputFormat(sources: readonly SourceFormat[]): OutputFormat {
  if (sources.length === 0) throw new Error('no sources');
  const mono = sources.every((s) => s.channels === 1 || s.dualMono === true);

  // Most common rate; ties go to the lower rate (never upsample needlessly).
  const counts = new Map<number, number>();
  for (const s of sources) counts.set(s.sampleRate, (counts.get(s.sampleRate) ?? 0) + 1);
  let sampleRate = 0;
  let best = -1;
  for (const [rate, n] of counts) if (n > best || (n === best && rate < sampleRate)) [sampleRate, best] = [rate, n];
  if (!AAC_RATES.includes(sampleRate)) sampleRate = AAC_RATES.filter((r) => r <= sampleRate).pop() ?? 8000;

  let kbps = mono ? 64 : 128;
  const known = sources.map((s) => s.bitrateKbps).filter((b): b is number => typeof b === 'number' && b > 0);
  if (known.length === sources.length) {
    const top = Math.max(...known);
    const cap = [...BITRATE_STEPS_KBPS].reverse().find((s) => s <= top) ?? BITRATE_STEPS_KBPS[0];
    kbps = Math.min(kbps, cap);
  }
  return { sampleRate, channels: mono ? 1 : 2, bitrate: kbps * 1000 };
}

/**
 * Dual-mono detection on decoded PCM: true if left and right are identical
 * within `tolerance` (default -60 dBFS, ~0.001) on every inspected sample.
 * Call it on a few slices of decoded audio (e.g. 3 x 1 s at 10/50/90 % of
 * the file); it is cheap and needs no extra decoding beyond what we do anyway.
 */
export function isDualMono(left: Float32Array, right: Float32Array, tolerance = 0.001): boolean {
  if (left.length !== right.length || left.length === 0) return false;
  for (let i = 0; i < left.length; i++) if (Math.abs(left[i] - right[i]) > tolerance) return false;
  return true;
}

/**
 * Expected output size in bytes (audio + container overhead + cover).
 * Use with `navigator.storage.estimate()` before starting; ask for ~1.1x.
 */
export function estimateOutputBytes(durationSeconds: number, bitrate: number, coverBytes = 0, sampleRate = 44100): number {
  const audio = (durationSeconds * bitrate) / 8;
  const tables = ((durationSeconds * sampleRate) / 1024) * 4; // stsz entries
  return Math.ceil(audio * 1.005 + tables + coverBytes + 64 * 1024);
}
```

## FILE: engine/src/id3.ts
```ts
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
  albumArtist?: string; // TPE2
  composer?: string; // TCOM
  genre?: string; // TCON
  year?: string; // TYER (2.3) or first 4 chars of TDRC (2.4)
  /** Raw TRCK, e.g. "01/17". */
  track?: string;
  /** Raw TPOS (disc), e.g. "1/2". */
  disc?: string;
  comment?: string; // COMM (first)
  pictures: Id3Picture[];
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
  return tags;
}

/** Map ID3v2.2 three-letter frame IDs onto their v2.3/2.4 equivalents. */
function normalizeId(id: string): string {
  const v22: Record<string, string> = {
    TT2: 'TIT2', TAL: 'TALB', TP1: 'TPE1', TP2: 'TPE2', TCM: 'TCOM', TCO: 'TCON',
    TYE: 'TYER', TRK: 'TRCK', TPA: 'TPOS', COM: 'COMM', PIC: 'PIC',
  };
  return id.length === 3 ? (v22[id] ?? id) : id;
}

function handleFrame(tags: Id3Tags, id: string, data: Uint8Array, major: number): void {
  switch (id) {
    case 'TIT2': tags.title ??= text(data); break;
    case 'TALB': tags.album ??= text(data); break;
    case 'TPE1': tags.artist ??= text(data); break;
    case 'TPE2': tags.albumArtist ??= text(data); break;
    case 'TCOM': tags.composer ??= text(data); break;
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
  }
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

interface FrameHeader {
  version: 1 | 2 | 2.5;
  layer: 1 | 2 | 3;
  bitrateKbps: number;
  sampleRate: number;
  channels: 1 | 2;
  frameBytes: number;
  samplesPerFrame: number;
}

function readFrameHeader(b: Uint8Array, o: number): FrameHeader | null {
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
  if (data.length < 1) return undefined;
  const [first] = splitTerminated(data.subarray(1), data[0]);
  const s = decode(first, data[0]).trim();
  return s || undefined;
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
```

## FILE: engine/src/index.ts
```ts
/**
 * Bindery engine: public API.
 *
 * - {@link M4BWriter}: streaming M4B muxer (chapters, tags, cover).
 * - Sinks: {@link MemorySink}, {@link BufferedSink}, {@link OpfsSink}, {@link CountingSink}.
 * - AAC helpers: AudioSpecificConfig and ADTS parsing.
 * - ID3 / Xing / LAME parsing for ingest, and ingest helpers (ordering, name cleanup).
 */
export * from './mp4writer.ts';
export * from './sink.ts';
export * from './aac.ts';
export * from './id3.ts';
export * from './ingest.ts';
export * from './defaults.ts';
```

## FILE: engine/src/ingest.ts
```ts
/**
 * Ingest helpers: chapter ordering, cleanup of library-style tags, narrator
 * and cover selection. Pure functions, browser-safe (cover downscaling at the
 * bottom uses OffscreenCanvas and only runs in the browser).
 *
 * Worked example (The Buried Giant test book):
 *   album  "Buried Giant, The"            -> title    "The Buried Giant"
 *   artist "Ishiguro, Kazuo"              -> author   "Kazuo Ishiguro"
 *   album artist "Horovitch, David (narrator)" -> narrator "David Horovitch"
 *   TIT2 "Buried Giant, The (02 of 17)"   -> chapter  "Part 2"
 *   hash filenames + TRCK 01/17..17/17    -> ordered by track
 */

// ------------------------------------------------------------------ order

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
/** Natural, case-insensitive compare: "2" < "10", "Ch 9" < "ch 10". Ties fall back to code-unit order. */
export function naturalCompare(a: string, b: string): number {
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

export interface TrackNumber {
  number: number;
  total?: number;
}

/** Parse "01/17", "3", "3 of 12" -> {number, total}. Undefined if there is no leading number. */
export function parseTrackNumber(raw: string | undefined): TrackNumber | undefined {
  if (!raw) return undefined;
  const m = /^\s*(\d+)\s*(?:(?:\/|of)\s*(\d+))?/i.exec(raw);
  if (!m) return undefined;
  return { number: parseInt(m[1], 10), total: m[2] ? parseInt(m[2], 10) : undefined };
}

export interface OrderableFile {
  /** File name. */
  name: string;
  /** Relative path within the drop (e.g. webkitRelativePath); falls back to `name`. */
  path?: string;
  /** Raw TRCK, e.g. "01/17". */
  track?: string;
  /** Raw TPOS, e.g. "1/2". */
  disc?: string;
}

export type OrderMethod = 'track' | 'path';

/**
 * Chapter order. Rule: sort by (disc, track) ONLY if every file has a track
 * number and no (disc, track) pair repeats (missing disc = 1). Otherwise sort
 * every file by natural order of its path. The two are never mixed.
 * Returns a new array and the method used (so the UI can explain it).
 */
export function orderFiles<T extends OrderableFile>(files: readonly T[]): { files: T[]; method: OrderMethod } {
  const keyed = files.map((f, i) => ({
    f, i,
    track: parseTrackNumber(f.track)?.number,
    disc: parseTrackNumber(f.disc)?.number ?? 1,
  }));
  const allTracked = keyed.length > 0 && keyed.every((k) => k.track !== undefined);
  const unique = new Set(keyed.map((k) => `${k.disc}:${k.track}`)).size === keyed.length;
  if (allTracked && unique) {
    keyed.sort((a, b) => a.disc - b.disc || a.track! - b.track!);
    return { files: keyed.map((k) => k.f), method: 'track' };
  }
  keyed.sort((a, b) => naturalCompare(a.f.path ?? a.f.name, b.f.path ?? b.f.name) || a.i - b.i);
  return { files: keyed.map((k) => k.f), method: 'path' };
}

/**
 * Hint for the UI when track totals or gaps suggest a missing file.
 * Returns the missing track numbers (empty if none detected).
 */
export function missingTracks(files: readonly OrderableFile[]): number[] {
  const nums = files.map((f) => parseTrackNumber(f.track)).filter((t): t is TrackNumber => !!t);
  if (nums.length === 0) return [];
  const total = Math.max(...nums.map((t) => t.total ?? 0), ...nums.map((t) => t.number));
  const have = new Set(nums.map((t) => t.number));
  const out: number[] = [];
  for (let n = 1; n <= total; n++) if (!have.has(n)) out.push(n);
  return out;
}

// ------------------------------------------------------------------ names

/** Role tags we strip from person fields: "(narrator)", "[Reader]", "(author)" ... */
const ROLE_TAG_RE = /\s*[([]\s*(narrator|narrated by|reader|read by|author|translator|editor|introduction)\s*[)\]]/gi;
const NARRATOR_TAG_RE = /[([]\s*(narrator|narrated by|reader|read by)\s*[)\]]/i;
const SUFFIX_RE = /\b(jr|sr|ii|iii|iv|phd|md|esq)\b\.?/i;

/** Remove role tags like "(narrator)" and collapse whitespace. */
export function stripRoleTags(raw: string): string {
  return collapse(raw.replace(ROLE_TAG_RE, ''));
}

/**
 * "Ishiguro, Kazuo" -> "Kazuo Ishiguro". Flips ONLY a single "Last, First"
 * person: exactly one comma, and no ";", "&", " and " or name suffix
 * (Jr., Sr., II, III, ...). Anything else is returned as-is (role tags
 * stripped), e.g. "Smith & Jones", "King, Stephen, Jr.", "Gaiman, Neil; Pratchett, Terry".
 */
export function normalizePersonName(raw: string): string {
  const s = stripRoleTags(raw);
  if (/[;&]|\sand\s/i.test(s) || SUFFIX_RE.test(s)) return s;
  const parts = s.split(',');
  if (parts.length !== 2) return s;
  const last = parts[0].trim();
  const first = parts[1].trim();
  if (!last || !first) return s;
  return `${first} ${last}`;
}

/** Move a trailing ", The" / ", A" / ", An" to the front: "Buried Giant, The" -> "The Buried Giant". */
export function normalizeTitle(raw: string): string {
  const s = collapse(raw);
  const m = /^(.+?),\s*(the|a|an)$/i.exec(s);
  if (!m) return s;
  const article = m[2][0].toUpperCase() + m[2].slice(1).toLowerCase();
  return `${article} ${m[1]}`;
}

export interface NarratorSources {
  artist?: string;
  albumArtist?: string;
  composer?: string;
  comment?: string;
  /** Normalized author, so composer == author is not mistaken for a narrator. */
  author?: string;
}

/**
 * Narrator, in priority order:
 *  1. any person field marked with a role tag, e.g. "Horovitch, David (narrator)";
 *  2. composer, only if it differs from the author;
 *  3. "Narrated by X" / "Read by X" in the comment.
 * Undefined otherwise (UI shows "+ Add narrator").
 */
export function pickNarrator(src: NarratorSources): string | undefined {
  for (const v of [src.albumArtist, src.artist, src.composer]) {
    if (v && NARRATOR_TAG_RE.test(v)) return normalizePersonName(v);
  }
  if (src.composer) {
    const c = normalizePersonName(src.composer);
    if (c && c.toLowerCase() !== (src.author ?? '').toLowerCase()) return c;
  }
  const m = src.comment && /\b(?:narrated|read)\s+by\s*:?\s*([^.;\n]+)/i.exec(src.comment);
  if (m) return normalizePersonName(m[1]);
  return undefined;
}

/**
 * Author: from artist (TPE1). Album artist is used only when artist is empty
 * and it is not marked as narrator.
 */
export function pickAuthor(src: { artist?: string; albumArtist?: string }): string {
  if (src.artist && !NARRATOR_TAG_RE.test(src.artist)) return normalizePersonName(src.artist);
  if (src.albumArtist && !NARRATOR_TAG_RE.test(src.albumArtist)) return normalizePersonName(src.albumArtist);
  return '';
}

// ------------------------------------------------------------------ chapter titles

export interface ChapterTitleContext {
  /** Book title variants to remove (raw and normalized). */
  bookTitles?: string[];
  /** Author variants to remove (raw and normalized). */
  authors?: string[];
  /** Fallback label; default "Part" (retail MP3 splits are often arbitrary). */
  fallbackLabel?: string;
}

/**
 * Clean one title: remove book title, author, "(02 of 17)"-style counters and
 * a leading 1-3 digit track number, plus leftover separators. 4-digit numbers
 * (e.g. "1984") are never stripped. Returns '' if nothing useful is left.
 */
export function cleanChapterTitle(raw: string | undefined, ctx: ChapterTitleContext = {}): string {
  if (!raw) return '';
  let s = ` ${collapse(raw)} `;
  const remove = [...(ctx.bookTitles ?? []), ...(ctx.authors ?? [])]
    .map(collapse).filter(Boolean).sort((a, b) => b.length - a.length); // longest first
  for (const t of remove) s = s.replace(new RegExp(escapeRe(t), 'gi'), ' ');
  s = s
    .replace(/[([]\s*\d{1,3}\s*(?:of|\/)\s*\d{1,3}\s*[)\]]/gi, ' ') // (02 of 17), [2/17]
    .replace(/(^|\s)\d{1,3}\s*(?:of|\/)\s*\d{1,3}(?=\s|$)/gi, ' '); // 02 of 17, 02/17
  const trimSeparators = (x: string) => collapse(x.replace(/^[\s\-–—_.:,;|()[\]]+|[\s\-–—_.:,;|([]+$/g, ''));
  s = trimSeparators(s);
  // Leading track number ("02 - Title", "02. Title", "02 Title"), never 4+ digits.
  // The number must be followed by a separator, a space, or a '.' that is not
  // a decimal point, so "0.5s chapter" and "1984" survive.
  s = trimSeparators(s.replace(/^\d{1,3}(?:\s*[-–—_:)]|\.(?!\d)|\s)\s*/, ''));
  if (s === '' || /^\d{1,3}$/.test(s) || looksLikeHash(s)) return '';
  return s;
}

/**
 * Suggest titles for a whole book. Each title is cleaned; if a cleaned title
 * is empty, or ALL cleaned titles are identical (and there is more than one
 * file), the chapter becomes "Part N" (N = position in book). No number
 * prefixes are ever added to real titles.
 *
 * `raws[i]` should be TIT2, else the filename (see titleFromFilename).
 */
export function suggestChapterTitles(raws: ReadonlyArray<string | undefined>, ctx: ChapterTitleContext = {}): string[] {
  const label = ctx.fallbackLabel ?? 'Part';
  const cleaned = raws.map((r) => cleanChapterTitle(r, ctx));
  const allSame = cleaned.length > 1 && cleaned.every((c) => c.toLowerCase() === cleaned[0].toLowerCase());
  return cleaned.map((c, i) => (c === '' || allSame ? `${label} ${i + 1}` : c));
}

/** Filename without extension, for files with no TIT2. Hash-like names return undefined. */
export function titleFromFilename(name: string): string | undefined {
  const base = name.replace(/^.*[\\/]/, '').replace(/\.[a-z0-9]{2,4}$/i, '').trim();
  if (!base || looksLikeHash(base)) return undefined;
  return base;
}

/** True for strings like sha256/md5/uuid hashes. */
export function looksLikeHash(s: string): boolean {
  return /^[0-9a-f]{16,}$/i.test(s.replace(/[-_\s]/g, ''));
}

/** Output filename `{Title} - {Author}.m4b`, sanitized for all OSes, Unicode kept. */
export function outputFilename(title: string, author?: string): string {
  const clean = (s: string) => collapse(s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')).replace(/[. ]+$/, '');
  const t = clean(title) || 'Audiobook';
  const a = author ? clean(author) : '';
  const base = (a ? `${t} - ${a}` : t).slice(0, 200);
  return `${base}.m4b`;
}

// ------------------------------------------------------------------ cover

export type ImageMime = 'image/jpeg' | 'image/png';

export interface ImageInfo {
  mime: ImageMime;
  width: number;
  height: number;
}

/** Read JPEG/PNG dimensions from the file header. Null if unrecognised. */
export function readImageInfo(b: Uint8Array): ImageInfo | null {
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    const dv = new DataView(b.buffer, b.byteOffset, b.length);
    return { mime: 'image/png', width: dv.getUint32(16), height: dv.getUint32(20) };
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let p = 2;
    while (p + 9 < b.length) {
      if (b[p] !== 0xff) { p++; continue; }
      const marker = b[p + 1];
      if (marker === 0xff) { p++; continue; }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { p += 2; continue; }
      const len = (b[p + 2] << 8) | b[p + 3];
      // SOF0..SOF15 except DHT(C4), JPG(C8), DAC(CC)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { mime: 'image/jpeg', height: (b[p + 5] << 8) | b[p + 6], width: (b[p + 7] << 8) | b[p + 8] };
      }
      p += 2 + len;
    }
  }
  return null;
}

export interface CoverCandidate {
  bytes: Uint8Array;
  /** 'dropped' = an image file the user dropped; 'embedded' = an ID3 APIC. */
  source: 'dropped' | 'embedded';
  /** File name for dropped images. */
  name?: string;
  /** APIC picture type for embedded art (3 = front cover). */
  pictureType?: number;
}

export interface ChosenCover {
  candidate: CoverCandidate;
  info: ImageInfo;
  reason: 'named' | 'embedded-front' | 'largest-square' | 'only-image';
}

/** Max long-side / short-side ratio that still counts as a cover (agreed with Design, Research, QA). */
export const COVER_MAX_ASPECT = 1.25;

/** Roughly square: max(w,h) / min(w,h) <= 1.25 (e.g. 1400x1200 and 600x525 pass; 2:1 banners do not). */
export function isRoughlySquare(w: number, h: number): boolean {
  if (w <= 0 || h <= 0) return false;
  return Math.max(w, h) / Math.min(w, h) <= COVER_MAX_ASPECT;
}

const COVER_NAME_RE = /^(cover|folder|front)([ _.-].*)?\.(jpe?g|png)$/i;

/**
 * Cover rule:
 *  1. a dropped image named cover/folder/front (roughly square);
 *  2. the embedded APIC front cover (type 3), else the first embedded image (roughly square);
 *  3. the largest roughly square image among all candidates;
 *  4. a non-square image ONLY if it is the only image (byte copies count once) and there is no embedded art.
 * Use planCover() when the UI also needs the "Other images" row.
 * Never crops; see prepareCover / coverTargetSize for the JPEG <= 2400 px output.
 */
export function chooseCover(candidates: readonly CoverCandidate[]): ChosenCover | null {
  const withInfo = candidates
    .map((c) => ({ c, info: readImageInfo(c.bytes) }))
    .filter((x): x is { c: CoverCandidate; info: ImageInfo } => x.info !== null);
  if (withInfo.length === 0) return null;
  const square = withInfo.filter((x) => isRoughlySquare(x.info.width, x.info.height));

  const named = square.find((x) => x.c.source === 'dropped' && x.c.name && COVER_NAME_RE.test(baseName(x.c.name)));
  if (named) return { candidate: named.c, info: named.info, reason: 'named' };

  const embedded = square.filter((x) => x.c.source === 'embedded');
  const front = embedded.find((x) => x.c.pictureType === 3) ?? embedded[0];
  if (front) return { candidate: front.c, info: front.info, reason: 'embedded-front' };

  if (square.length) {
    const largest = square.reduce((a, b) => (b.info.width * b.info.height > a.info.width * a.info.height ? b : a));
    return { candidate: largest.c, info: largest.info, reason: 'largest-square' };
  }
  const anyEmbedded = withInfo.some((x) => x.c.source === 'embedded');
  // Byte-identical copies (the same file dropped twice) count as one image.
  const onlyOne = withInfo.every((x) => bytesEqual(x.c.bytes, withInfo[0].c.bytes));
  if (onlyOne && !anyEmbedded) return { candidate: withInfo[0].c, info: withInfo[0].info, reason: 'only-image' };
  return null;
}

/** An image the UI offers as a one-click swap in the "Other images" row. */
export interface OtherImage {
  candidate: CoverCandidate;
  info: ImageInfo;
  /** Lowercase hex SHA-256 of the bytes. */
  sha256: string;
  /** Byte-identical extras folded into this entry (same picture dropped under other names). */
  duplicates: CoverCandidate[];
  /** Why it was not auto-picked; 'not-square' feeds "Didn't use X as the cover because it isn't square". */
  skipped: 'not-square' | 'not-chosen';
}

export interface CoverPlan {
  /** The auto-picked cover (chooseCover rule), or null. */
  cover: ChosenCover | null;
  /** SHA-256 of the chosen cover's bytes, or null. */
  coverSha256: string | null;
  /**
   * Dropped images to offer as alternatives, in drop order, deduplicated by
   * SHA-256. Never contains the chosen cover, a byte copy of it, or a byte copy
   * of any embedded APIC picture. Embedded pictures themselves are not listed:
   * the row shows what the user dropped. Unreadable files are left out.
   */
  otherImages: OtherImage[];
  /** Dropped candidates treated as the cover (or as the embedded art) because their bytes are identical. */
  sameAsCover: CoverCandidate[];
}

/** Lowercase hex SHA-256 via Web Crypto (browsers, workers, Node 20+). */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
  let out = '';
  for (const b of d) out += b.toString(16).padStart(2, '0');
  return out;
}

/**
 * chooseCover() plus the "Other images" list for the UI.
 *
 * Any candidate whose bytes are identical (SHA-256) to the chosen cover or to
 * embedded APIC art is treated as that cover and left out of otherImages; e.g.
 * a hash-named loose JPG that is a byte copy of the embedded cover (The Buried
 * Giant) gives `otherImages: []`. Byte-identical extras are listed once.
 */
export async function planCover(candidates: readonly CoverCandidate[]): Promise<CoverPlan> {
  const cover = chooseCover(candidates);
  const hashes = await Promise.all(candidates.map((c) => sha256Hex(c.bytes)));
  const hashOf = new Map<CoverCandidate, string>(candidates.map((c, i) => [c, hashes[i]]));
  const coverSha256 = cover ? hashOf.get(cover.candidate) ?? (await sha256Hex(cover.candidate.bytes)) : null;

  const coverLike = new Set<string>();
  if (coverSha256) coverLike.add(coverSha256);
  candidates.forEach((c, i) => { if (c.source === 'embedded') coverLike.add(hashes[i]); });

  const otherImages: OtherImage[] = [];
  const sameAsCover: CoverCandidate[] = [];
  const byHash = new Map<string, OtherImage>();
  candidates.forEach((c, i) => {
    if (c.source !== 'dropped' || (cover && c === cover.candidate)) return;
    const h = hashes[i];
    if (coverLike.has(h)) { sameAsCover.push(c); return; }
    const seen = byHash.get(h);
    if (seen) { seen.duplicates.push(c); return; }
    const info = readImageInfo(c.bytes);
    if (!info) return;
    const entry: OtherImage = {
      candidate: c, info, sha256: h, duplicates: [],
      skipped: isRoughlySquare(info.width, info.height) ? 'not-chosen' : 'not-square',
    };
    byHash.set(h, entry);
    otherImages.push(entry);
  });
  return { cover, coverSha256, otherImages, sameAsCover };
}

export const COVER_MAX_SIDE = 2400;

/** Target size so the long side is at most `maxSide`, aspect preserved, never cropped or upscaled. */
export function coverTargetSize(width: number, height: number, maxSide = COVER_MAX_SIDE): { width: number; height: number; resize: boolean } {
  const long = Math.max(width, height);
  if (long <= maxSide) return { width, height, resize: false };
  const k = maxSide / long;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)), resize: true };
}

/**
 * Browser only: produce the cover we embed. Always JPEG (PNG is re-encoded on
 * a white background), long side <= 2400 px, aspect preserved, never cropped
 * or upscaled. A JPEG that is already small enough is returned unchanged.
 */
export async function prepareCover(bytes: Uint8Array, quality = 0.9): Promise<{ bytes: Uint8Array; mime: 'image/jpeg' }> {
  const info = readImageInfo(bytes);
  if (!info) throw new Error('unsupported image');
  const t = coverTargetSize(info.width, info.height);
  if (!t.resize && info.mime === 'image/jpeg') return { bytes, mime: 'image/jpeg' };
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: info.mime }));
  const canvas = new OffscreenCanvas(t.width, t.height);
  const g = canvas.getContext('2d');
  if (!g) throw new Error('2d canvas unavailable');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, t.width, t.height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(bitmap, 0, 0, t.width, t.height);
  bitmap.close();
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/jpeg' };
}

// ------------------------------------------------------------------ util

function baseName(p: string): string {
  return p.replace(/^.*[\\/]/, '');
}
function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
function collapse(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}
function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
```

## FILE: engine/src/mp4writer.ts
```ts
/**
 * M4BWriter: a streaming, dependency-free MP4/M4B muxer for one AAC-LC track,
 * with QuickTime + Nero chapters and iTunes audiobook metadata.
 *
 * ## How it is used
 * ```ts
 * const writer = new M4BWriter({ sampleRate: 44100, channels: 1,
 *   audioSpecificConfig: asc, encoderDelay: 1024 }, sink);
 * for (const frame of encodedFrames) writer.addFrame(frame);      // streams to sink
 * const header = writer.finalize({ chapters, metadata, totalSamples });
 * // Final file = header ++ (all bytes written to the sink, unchanged).
 * const blob = new Blob([header, opfsFile], { type: 'audio/mp4' });
 * ```
 *
 * ## File layout ("fast start": index before audio)
 * ```
 * ftyp                       'M4B ' (compatible M4B , M4A , mp42, isom)
 * moov
 *   mvhd                     timescale = sampleRate
 *   trak (id 1, audio)       tkhd(enabled) edts/elst(skip priming) tref/chap->2
 *     mdia/minf/stbl         stsd(mp4a+esds) stts stsc stsz stco|co64
 *   trak (id 2, chapters)    QuickTime 'text' track, tkhd NOT enabled
 *     mdia/minf              gmhd(gmin,text) stbl: one sample per chapter
 *   udta
 *     meta(hdlr mdir/appl)/ilst   ©nam ©ART aART ©alb ©wrt ©day ©gen desc stik covr ©too ----:iTunSMPB
 *     chpl                   Nero chapter list (v1, 100 ns units; omitted if > 255 chapters)
 * mdat (8- or 16-byte header) [audio frames ...][chapter text samples]
 * ```
 * Everything after the mdat header is exactly what was written to the sink.
 * The chapter text track's samples live in their own chunk after the audio,
 * appended to the sink by finalize(). Box layout of the chapter track mirrors
 * what ffmpeg's mov muxer writes for `-f ipod`/`.m4b` with chapters (verified
 * field-by-field in test/integration/reference.test.ts).
 *
 * Memory: 4 bytes per frame for the size table (~14 MB for a 20 h book at
 * 44.1 kHz) plus 8 bytes per ~1 s chunk. No audio is retained.
 */

import { ByteWriter, F64List, U32List, utf8Bytes, utf8Truncated } from './bytes.ts';
import type { ByteSink } from './sink.ts';

export interface M4BWriterOptions {
  /** Audio sample rate in Hz (also used as the movie and media timescale). */
  sampleRate: number;
  /** Channel count (1 or 2 for Bindery). */
  channels: number;
  /** AudioSpecificConfig from the encoder (WebCodecs `decoderConfig.description`). */
  audioSpecificConfig: Uint8Array;
  /**
   * AAC priming samples at the start of the stream (typically 1024 for
   * ffmpeg/WebCodecs-on-Chrome, 2112 for Apple's encoder). Written as the edit
   * list media_time so playback starts on real audio. Default 0.
   */
  encoderDelay?: number;
  /** Target bitrate (bits/s). Only used for esds if no frames are written. */
  bitrate?: number;
  /** Seconds of audio per chunk (stsc grouping). Default 1. */
  chunkSeconds?: number;
}

export interface Chapter {
  title: string;
  /**
   * Start, in samples at `sampleRate`, on the presentation timeline (i.e.
   * after priming is skipped; 0 = first real audio sample). Must be strictly
   * increasing and the first chapter must start at 0.
   */
  startSample: number;
}

export interface CoverArt {
  bytes: Uint8Array;
  mime: 'image/jpeg' | 'image/png';
}

export interface BookMetadata {
  title: string;
  author: string;
  narrator?: string;
  year?: string | number;
  /** Default 'Audiobook'. */
  genre?: string;
  description?: string;
  cover?: CoverArt;
}

export interface FinalizeOptions {
  chapters: Chapter[];
  metadata: BookMetadata;
  /**
   * Real PCM sample count fed to the encoder (excludes priming and padding).
   * Default: sum of frame durations minus encoderDelay. Determines the
   * playback duration and the last chapter's length.
   */
  totalSamples?: number;
  /** Write the QuickTime chapter text track (Apple). Default true. */
  textChapterTrack?: boolean;
  /** Write the Nero `chpl` chapter list. Default true. Always omitted above 255 chapters. */
  neroChapters?: boolean;
  /** Write the `----:com.apple.iTunes:iTunSMPB` gapless tag. Default true. */
  iTunSMPB?: boolean;
  /** Always use 64-bit chunk offsets (co64). For testing; normally automatic. */
  forceCo64?: boolean;
  /** Creation/modification time stored in mvhd/tkhd/mdhd. Default: epoch 0 (as ffmpeg). */
  creationTime?: Date;
}

/** Facts about the finished file (available as `writer.layout` after finalize). */
export interface M4BLayout {
  headerBytes: number;
  payloadBytes: number;
  fileBytes: number;
  frames: number;
  durationSamples: number;
  co64: boolean;
  largeMdat: boolean;
  /** Whether 64-bit (version 1) header boxes were used. */
  v1Boxes: boolean;
  chapters: number;
  neroChapters: number;
}

const MAX_U32 = 0xffffffff;
/**
 * Durations above this switch mvhd/tkhd/mdhd/elst to version 1 (64-bit).
 * Some readers treat 32-bit durations as signed, so we switch at 2^31-1
 * (about 13.5 h at 44.1 kHz), not at 2^32.
 */
export const V1_DURATION_LIMIT = 0x7fffffff;
/** Nero chpl stores the count in one byte; above this we omit chpl entirely. */
export const MAX_NERO_CHAPTERS = 255;
const MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000];
/** 'und' packed as ISO-639-2/T (three 5-bit letters, each minus 0x60). */
const LANG_UND = 0x55c4;
/** Seconds between 1904-01-01 (QuickTime epoch) and 1970-01-01. */
const MAC_EPOCH_OFFSET = 2082844800;

/**
 * `gmhd` box for the chapter text track, byte-for-byte as ffmpeg writes it
 * (movenc.c mov_write_gmhd_tag): gmin (graphicsMode 0x40 dither copy,
 * opcolor 0x8000 x3) + QuickTime 'text' media info atom with identity matrix.
 */
const GMHD_BOX = hex(
  '0000004c676d686400000018676d696e000000000040800080008000000000000000002c7465787400010000' +
    '0000000000000000000000000001000000000000000000000000000040000000',
);

/**
 * Body of the QuickTime 'text' sample description after the 6 reserved bytes
 * and data_reference_index: display flags, justification, colors, default
 * text box, font info and an `ftab` font table. Identical to ffmpeg's
 * `chapter_properties` (movenc.c), which Apple players accept.
 */
const TEXT_SAMPLE_ENTRY_BODY = hex(
  '0000000100000000000000000000000000000000000000010000000000000000000d667461620001000100',
);

/** 'encd' atom appended to each chapter sample: text encoding = UTF-8 (0x100). */
const ENCD_ATOM = hex('0000000c656e636400000100');

function hex(s: string): Uint8Array {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
  return out;
}

export class M4BWriter {
  private readonly sampleRate: number;
  private readonly channels: number;
  private readonly asc: Uint8Array;
  private readonly encoderDelay: number;
  private readonly targetBitrate: number;
  private readonly framesPerChunk: number;

  private readonly sizes = new U32List();
  /** stts runs: parallel arrays of [count, duration]. */
  private readonly sttsCounts: number[] = [];
  private readonly sttsDeltas: number[] = [];
  /** Byte offset (relative to payload start) of each audio chunk. */
  private readonly chunkOffsets = new F64List();
  /** Total bytes written to the sink (audio, then chapter text samples). */
  private payloadBytes = 0;
  /** Audio-only bytes written to the sink. */
  private audioBytes = 0;
  private mediaSamples = 0;
  private maxFrameBytes = 0;
  private finalized = false;
  /** Set after finalize(). */
  layout: M4BLayout | null = null;

  constructor(options: M4BWriterOptions, private readonly sink: ByteSink) {
    const { sampleRate, channels, audioSpecificConfig } = options;
    if (!Number.isInteger(sampleRate) || sampleRate <= 0 || sampleRate > 65535)
      throw new RangeError(`sampleRate must be an integer 1..65535, got ${sampleRate}`);
    if (!Number.isInteger(channels) || channels < 1 || channels > 8)
      throw new RangeError(`channels must be 1..8, got ${channels}`);
    if (!(audioSpecificConfig instanceof Uint8Array) || audioSpecificConfig.length < 2)
      throw new TypeError('audioSpecificConfig must be a Uint8Array of at least 2 bytes');
    this.sampleRate = sampleRate;
    this.channels = channels;
    this.asc = audioSpecificConfig.slice();
    this.encoderDelay = options.encoderDelay ?? 0;
    if (!Number.isInteger(this.encoderDelay) || this.encoderDelay < 0)
      throw new RangeError('encoderDelay must be a non-negative integer');
    this.targetBitrate = options.bitrate ?? 0;
    const chunkSeconds = options.chunkSeconds ?? 1;
    this.framesPerChunk = Math.max(1, Math.round((sampleRate * chunkSeconds) / 1024));
  }

  /** Frames added so far. */
  get frameCount(): number {
    return this.sizes.length;
  }
  /** Audio payload bytes written to the sink so far. */
  get bytesWritten(): number {
    return this.audioBytes;
  }
  /** Sum of frame durations so far (includes priming). */
  get samplesWritten(): number {
    return this.mediaSamples;
  }

  /**
   * Append one raw AAC access unit (no ADTS header). The bytes are written to
   * the sink immediately; only the size is remembered.
   */
  addFrame(data: Uint8Array, durationInSamples = 1024): void {
    if (this.finalized) throw new Error('addFrame() after finalize()');
    if (data.length === 0) throw new RangeError('empty AAC frame');
    if (!Number.isInteger(durationInSamples) || durationInSamples <= 0)
      throw new RangeError('durationInSamples must be a positive integer');
    if (this.sizes.length % this.framesPerChunk === 0) this.chunkOffsets.push(this.payloadBytes);
    this.sink.write(data);
    this.sizes.push(data.length);
    this.payloadBytes += data.length;
    this.audioBytes += data.length;
    this.mediaSamples += durationInSamples;
    if (data.length > this.maxFrameBytes) this.maxFrameBytes = data.length;
    const n = this.sttsDeltas.length;
    if (n > 0 && this.sttsDeltas[n - 1] === durationInSamples) this.sttsCounts[n - 1]++;
    else {
      this.sttsDeltas.push(durationInSamples);
      this.sttsCounts.push(1);
    }
  }

  /**
   * Finish the file. Appends the chapter text samples to the sink, flushes it,
   * and returns the header (ftyp + moov + mdat box header). The complete M4B
   * is `header` followed by the sink's bytes.
   */
  finalize(opts: FinalizeOptions): Uint8Array {
    if (this.finalized) throw new Error('finalize() called twice');
    if (this.sizes.length === 0) throw new Error('no audio frames were added');
    this.finalized = true;

    const maxPresentation = this.mediaSamples - this.encoderDelay;
    if (maxPresentation <= 0) throw new Error('encoderDelay is longer than the audio');
    const duration = opts.totalSamples ?? maxPresentation;
    if (!Number.isInteger(duration) || duration <= 0 || duration > maxPresentation)
      throw new RangeError(`totalSamples must be 1..${maxPresentation}, got ${opts.totalSamples}`);

    const chapters = validateChapters(opts.chapters, duration);
    const useText = (opts.textChapterTrack ?? true) && chapters.length > 0;
    // chpl's count is one byte. Rather than write a truncated list that
    // disagrees with the text track, omit chpl above 255 chapters.
    const useNero = (opts.neroChapters ?? true) && chapters.length > 0 && chapters.length <= MAX_NERO_CHAPTERS;

    // --- chapter text samples go into the payload, after the audio, as one chunk
    const audioBytes = this.audioBytes;
    const textSampleSizes: number[] = [];
    if (useText) {
      for (const ch of chapters) {
        const title = utf8Truncated(ch.title, 0xffff);
        const s = new ByteWriter(title.length + 14);
        s.u16(title.length).bytes(title).bytes(ENCD_ATOM);
        const bytes = s.toBytes();
        this.sink.write(bytes);
        textSampleSizes.push(bytes.length);
        this.payloadBytes += bytes.length;
      }
    }
    this.sink.flush?.();
    const payload = this.payloadBytes;

    const largeMdat = 8 + payload > MAX_U32;
    const mdatHeader = new ByteWriter(16);
    if (largeMdat) mdatHeader.u32(1).fourcc('mdat').u64(16 + payload);
    else mdatHeader.u32(8 + payload).fourcc('mdat');
    const ftyp = buildFtyp();

    const ctx: MoovContext = {
      duration,
      chapters,
      useText,
      useNero,
      textSampleSizes,
      textOffsetInPayload: audioBytes,
      metadata: opts.metadata,
      iTunSMPB: opts.iTunSMPB ?? true,
      macTime: opts.creationTime ? Math.floor(opts.creationTime.getTime() / 1000) + MAC_EPOCH_OFFSET : 0,
      base: 0,
      // Decide co64 up front when the payload alone passes 4 GiB (so the
      // sizing pass never computes 32-bit offsets that cannot fit); the
      // check after sizing catches the case where moov pushes it over.
      co64: (opts.forceCo64 ?? false) || ftyp.length + mdatHeader.length + payload > MAX_U32,
      // One decision for every header box: the longest value is the audio
      // media duration (includes priming), all in the same timescale.
      v1: this.mediaSamples > V1_DURATION_LIMIT,
      textTimescale: this.sampleRate,
    };
    // A single chapter longer than 2^31-1 samples would not fit a safe 32-bit
    // stts delta; fall back to a millisecond timescale for the chapter track.
    for (let i = 0; i < chapters.length; i++) {
      const end = i + 1 < chapters.length ? chapters[i + 1].startSample : duration;
      if (end - chapters[i].startSample > V1_DURATION_LIMIT) ctx.textTimescale = 1000;
    }
    // moov size does not depend on offset values, only on stco vs co64.
    let moovSize = this.buildMoov(ctx).length;
    let headerBytes = ftyp.length + moovSize + mdatHeader.length;
    if (!ctx.co64 && headerBytes + payload > MAX_U32) {
      ctx.co64 = true;
      moovSize = this.buildMoov(ctx).length;
      headerBytes = ftyp.length + moovSize + mdatHeader.length;
    }
    ctx.base = headerBytes;
    const moov = this.buildMoov(ctx);
    if (moov.length !== moovSize) throw new Error('internal: moov size changed between passes');

    const header = new Uint8Array(headerBytes);
    header.set(ftyp, 0);
    header.set(moov, ftyp.length);
    header.set(mdatHeader.toBytes(), ftyp.length + moov.length);

    this.layout = {
      headerBytes,
      payloadBytes: payload,
      fileBytes: headerBytes + payload,
      frames: this.sizes.length,
      durationSamples: duration,
      co64: ctx.co64,
      largeMdat,
      v1Boxes: ctx.v1,
      chapters: chapters.length,
      neroChapters: useNero ? chapters.length : 0,
    };
    return header;
  }

  // ---------------------------------------------------------------- moov

  private buildMoov(ctx: MoovContext): Uint8Array {
    const w = new ByteWriter(64 * 1024 + this.sizes.length * 4);
    const nextTrackId = ctx.useText ? 3 : 2;
    w.box('moov', (w) => {
      writeMvhd(w, ctx.v1, this.sampleRate, ctx.duration, nextTrackId, ctx.macTime);
      this.writeAudioTrak(w, ctx);
      if (ctx.useText) this.writeChapterTrak(w, ctx);
      this.writeUdta(w, ctx);
    });
    return w.toBytes();
  }

  private writeAudioTrak(w: ByteWriter, ctx: MoovContext): void {
    const sr = this.sampleRate;
    w.box('trak', (w) => {
      writeTkhd(w, ctx.v1, { trackId: 1, duration: ctx.duration, enabled: true, audio: true, macTime: ctx.macTime });
      writeElst(w, ctx.v1, ctx.duration, this.encoderDelay);
      if (ctx.useText) w.box('tref', (w) => w.box('chap', (w) => w.u32(2)));
      w.box('mdia', (w) => {
        writeMdhd(w, ctx.v1, sr, this.mediaSamples, LANG_UND, ctx.macTime);
        writeHdlr(w, 'soun', 'SoundHandler');
        w.box('minf', (w) => {
          w.fullBox('smhd', 0, 0, (w) => w.u16(0).u16(0));
          writeDinf(w);
          w.box('stbl', (w) => {
            w.fullBox('stsd', 0, 0, (w) => {
              w.u32(1);
              this.writeMp4a(w);
            });
            w.fullBox('stts', 0, 0, (w) => {
              w.u32(this.sttsDeltas.length);
              for (let i = 0; i < this.sttsDeltas.length; i++) w.u32(this.sttsCounts[i]).u32(this.sttsDeltas[i]);
            });
            // stsc: all chunks hold framesPerChunk frames except possibly the last.
            const nFrames = this.sizes.length;
            const nChunks = this.chunkOffsets.length;
            const lastCount = nFrames - (nChunks - 1) * this.framesPerChunk;
            w.fullBox('stsc', 0, 0, (w) => {
              if (nChunks === 1 || lastCount === this.framesPerChunk) {
                w.u32(1).u32(1).u32(nChunks === 1 ? lastCount : this.framesPerChunk).u32(1);
              } else {
                w.u32(2).u32(1).u32(this.framesPerChunk).u32(1);
                w.u32(nChunks).u32(lastCount).u32(1);
              }
            });
            this.writeStsz(w);
            writeChunkOffsets(w, ctx.co64, nChunks, (i) => ctx.base + this.chunkOffsets.get(i));
          });
        });
      });
    });
  }

  private writeStsz(w: ByteWriter): void {
    const n = this.sizes.length;
    const d = this.sizes.data;
    let constant = true;
    for (let i = 1; i < n; i++) {
      if (d[i] !== d[0]) {
        constant = false;
        break;
      }
    }
    w.fullBox('stsz', 0, 0, (w) => {
      if (constant) {
        w.u32(d[0]).u32(n);
      } else {
        w.u32(0).u32(n);
        // Bulk big-endian copy of the size table.
        const bytes = new Uint8Array(n * 4);
        const view = new DataView(bytes.buffer);
        for (let i = 0; i < n; i++) view.setUint32(i * 4, d[i]);
        w.bytes(bytes);
      }
    });
  }

  private writeMp4a(w: ByteWriter): void {
    const sr = this.sampleRate;
    const seconds = this.mediaSamples / sr;
    const avg = seconds > 0 ? Math.round((this.audioBytes * 8) / seconds) : this.targetBitrate;
    // Peak bitrate over ~1 s chunks.
    let max = avg;
    const nChunks = this.chunkOffsets.length;
    for (let i = 0; i < nChunks; i++) {
      const start = this.chunkOffsets.get(i);
      const end = i + 1 < nChunks ? this.chunkOffsets.get(i + 1) : this.audioBytes;
      const frames = i + 1 < nChunks ? this.framesPerChunk : this.sizes.length - i * this.framesPerChunk;
      const bps = Math.round(((end - start) * 8 * sr) / (frames * 1024));
      if (bps > max) max = bps;
    }
    w.box('mp4a', (w) => {
      w.zeros(6).u16(1); // reserved, data_reference_index
      w.u16(0).u16(0).u32(0); // version, revision, vendor
      w.u16(this.channels).u16(16); // channelcount, samplesize
      w.u16(0).u16(0); // compression_id, packet_size
      w.u32(sr * 0x10000); // samplerate 16.16
      w.fullBox('esds', 0, 0, (w) => {
        const dsi = descriptor(0x05, this.asc);
        const dcd = new ByteWriter();
        dcd.u8(0x40); // objectTypeIndication: MPEG-4 Audio
        dcd.u8((0x05 << 2) | 1); // streamType audio, upStream 0, reserved 1
        dcd.u24(this.maxFrameBytes); // bufferSizeDB
        dcd.u32(max).u32(avg);
        dcd.bytes(dsi);
        const es = new ByteWriter();
        es.u16(1).u8(0); // ES_ID (track id, as ffmpeg), flags
        es.bytes(descriptor(0x04, dcd.toBytes()));
        es.bytes(descriptor(0x06, new Uint8Array([0x02]))); // SLConfig: predefined MP4
        w.bytes(descriptor(0x03, es.toBytes()));
      });
    });
  }

  private writeChapterTrak(w: ByteWriter, ctx: MoovContext): void {
    const sr = this.sampleRate;
    const chapters = ctx.chapters;
    w.box('trak', (w) => {
      writeTkhd(w, ctx.v1, { trackId: 2, duration: ctx.duration, enabled: false, audio: false, macTime: ctx.macTime });
      writeElst(w, ctx.v1, ctx.duration, 0);
      w.box('mdia', (w) => {
        // Language 0 = Macintosh "English", as ffmpeg writes for chapter tracks.
        const ts = ctx.textTimescale;
        const toTs = (samples: number) => (ts === sr ? samples : Math.round((samples * ts) / sr));
        writeMdhd(w, ctx.v1, ts, toTs(ctx.duration), 0, ctx.macTime);
        writeHdlr(w, 'text', 'SubtitleHandler');
        w.box('minf', (w) => {
          w.bytes(GMHD_BOX);
          writeDinf(w);
          w.box('stbl', (w) => {
            w.fullBox('stsd', 0, 0, (w) => {
              w.u32(1);
              w.box('text', (w) => {
                w.zeros(6).u16(1);
                w.bytes(TEXT_SAMPLE_ENTRY_BODY);
              });
            });
            // stts: one entry per chapter duration (run-length merged).
            const deltas: number[] = [];
            const counts: number[] = [];
            for (let i = 0; i < chapters.length; i++) {
              const end = i + 1 < chapters.length ? chapters[i + 1].startSample : ctx.duration;
              const d = toTs(end) - toTs(chapters[i].startSample);
              if (deltas.length && deltas[deltas.length - 1] === d) counts[counts.length - 1]++;
              else {
                deltas.push(d);
                counts.push(1);
              }
            }
            w.fullBox('stts', 0, 0, (w) => {
              w.u32(deltas.length);
              for (let i = 0; i < deltas.length; i++) w.u32(counts[i]).u32(deltas[i]);
            });
            w.fullBox('stsc', 0, 0, (w) => w.u32(1).u32(1).u32(chapters.length).u32(1));
            w.fullBox('stsz', 0, 0, (w) => {
              w.u32(0).u32(ctx.textSampleSizes.length);
              for (const s of ctx.textSampleSizes) w.u32(s);
            });
            writeChunkOffsets(w, ctx.co64, 1, () => ctx.base + ctx.textOffsetInPayload);
          });
        });
      });
    });
  }

  private writeUdta(w: ByteWriter, ctx: MoovContext): void {
    const m = ctx.metadata;
    const sr = this.sampleRate;
    w.box('udta', (w) => {
      w.fullBox('meta', 0, 0, (w) => {
        w.fullBox('hdlr', 0, 0, (w) => {
          w.u32(0).fourcc('mdir').fourcc('appl').u32(0).u32(0).u8(0);
        });
        w.box('ilst', (w) => {
          const text = (key: string, value: string | undefined) => {
            if (value === undefined || value === '') return;
            dataItem(w, key, 1, utf8Bytes(value));
          };
          text('©nam', m.title);
          text('©ART', m.author);
          text('aART', m.author);
          text('©alb', m.title);
          text('©wrt', m.narrator);
          text('©day', m.year === undefined ? undefined : String(m.year));
          text('©gen', m.genre ?? 'Audiobook');
          text('desc', m.description);
          dataItem(w, 'stik', 21, new Uint8Array([2])); // media kind 2 = Audiobook
          text('©too', 'Bindery');
          if (m.cover) {
            const type = m.cover.mime === 'image/png' ? 14 : 13;
            dataItem(w, 'covr', type, m.cover.bytes);
          }
          if (ctx.iTunSMPB) {
            const padding = this.mediaSamples - this.encoderDelay - ctx.duration;
            const h = (v: number, n: number) => v.toString(16).toUpperCase().padStart(n, '0');
            const value =
              ` 00000000 ${h(this.encoderDelay, 8)} ${h(padding, 8)} ${h(ctx.duration, 16)}` +
              ' 00000000'.repeat(8);
            w.box('----', (w) => {
              w.fullBox('mean', 0, 0, (w) => w.bytes(utf8Bytes('com.apple.iTunes')));
              w.fullBox('name', 0, 0, (w) => w.bytes(utf8Bytes('iTunSMPB')));
              w.box('data', (w) => w.u32(1).u32(0).bytes(utf8Bytes(value)));
            });
          }
        });
      });
      if (ctx.useNero) {
        // Nero chapters (only written when there are <= 255 chapters).
        const list = ctx.chapters;
        w.fullBox('chpl', 1, 0, (w) => {
          w.u32(0); // reserved
          w.u8(list.length);
          for (const ch of list) {
            w.u64(Math.round((ch.startSample * 10_000_000) / sr));
            const t = utf8Truncated(ch.title, 255);
            w.u8(t.length).bytes(t);
          }
        });
      }
    });
  }
}

// ------------------------------------------------------------------ helpers

interface MoovContext {
  duration: number;
  chapters: Chapter[];
  useText: boolean;
  useNero: boolean;
  textSampleSizes: number[];
  textOffsetInPayload: number;
  metadata: BookMetadata;
  iTunSMPB: boolean;
  macTime: number;
  /** Absolute file offset of the first payload byte. */
  base: number;
  co64: boolean;
  /** Use version-1 (64-bit) mvhd/tkhd/mdhd/elst. */
  v1: boolean;
  /** Timescale of the chapter text track (normally the sample rate). */
  textTimescale: number;
}

function validateChapters(chapters: Chapter[], duration: number): Chapter[] {
  const out: Chapter[] = [];
  for (let i = 0; i < chapters.length; i++) {
    const c = chapters[i];
    if (!Number.isInteger(c.startSample) || c.startSample < 0)
      throw new RangeError(`chapter ${i} startSample must be a non-negative integer`);
    if (i === 0 && c.startSample !== 0) throw new RangeError('first chapter must start at sample 0');
    if (i > 0 && c.startSample <= chapters[i - 1].startSample)
      throw new RangeError(`chapter ${i} does not start after chapter ${i - 1}`);
    if (c.startSample >= duration) throw new RangeError(`chapter ${i} starts at or after the end of the audio`);
    out.push({ title: String(c.title ?? ''), startSample: c.startSample });
  }
  return out;
}

/**
 * ftyp: major 'M4B ' (audiobook), minor 0x200, compatible brands are the
 * audio/generic ones Apple uses for .m4b/.m4a. No video brands ('M4V ',
 * 'qt  ', 'avc1'): a video brand can make iOS open a video player window.
 */
function buildFtyp(): Uint8Array {
  const w = new ByteWriter(32);
  w.box('ftyp', (w) => {
    w.fourcc('M4B ').u32(0x200);
    for (const b of ['M4B ', 'M4A ', 'mp42', 'isom']) w.fourcc(b);
  });
  return w.toBytes();
}

/** Write a time value as 32 or 64 bit depending on the box version. */
function time(w: ByteWriter, v1: boolean, v: number): void {
  if (v1) w.u64(v);
  else w.u32(v);
}

function writeMvhd(w: ByteWriter, v1: boolean, timescale: number, duration: number, nextTrackId: number, macTime: number): void {
  w.fullBox('mvhd', v1 ? 1 : 0, 0, (w) => {
    time(w, v1, macTime);
    time(w, v1, macTime);
    w.u32(timescale);
    time(w, v1, duration);
    w.u32(0x00010000).u16(0x0100).zeros(10); // rate 1.0, volume 1.0, reserved
    for (const m of MATRIX) w.u32(m);
    w.zeros(24); // pre_defined
    w.u32(nextTrackId);
  });
}

function writeTkhd(
  w: ByteWriter,
  v1: boolean,
  o: { trackId: number; duration: number; enabled: boolean; audio: boolean; macTime: number },
): void {
  // flags: 0x1 enabled, 0x2 in movie. The chapter track is in-movie but NOT
  // enabled (flags = 2), exactly as ffmpeg writes it, so players never play
  // or display it as a subtitle stream.
  const flags = o.enabled ? 0x3 : 0x2;
  w.fullBox('tkhd', v1 ? 1 : 0, flags, (w) => {
    time(w, v1, o.macTime);
    time(w, v1, o.macTime);
    w.u32(o.trackId).u32(0);
    time(w, v1, o.duration);
    w.zeros(8); // reserved
    w.u16(0); // layer
    w.u16(o.audio ? 1 : 0); // alternate_group
    w.u16(o.audio ? 0x0100 : 0); // volume
    w.u16(0);
    for (const m of MATRIX) w.u32(m);
    w.u32(0).u32(0); // width, height
  });
}

function writeElst(w: ByteWriter, v1: boolean, segmentDuration: number, mediaTime: number): void {
  w.box('edts', (w) =>
    w.fullBox('elst', v1 ? 1 : 0, 0, (w) => {
      w.u32(1);
      time(w, v1, segmentDuration);
      time(w, v1, mediaTime);
      w.u32(0x00010000); // media_rate 1.0
    }),
  );
}

function writeMdhd(w: ByteWriter, v1: boolean, timescale: number, duration: number, language: number, macTime: number): void {
  w.fullBox('mdhd', v1 ? 1 : 0, 0, (w) => {
    time(w, v1, macTime);
    time(w, v1, macTime);
    w.u32(timescale);
    time(w, v1, duration);
    w.u16(language).u16(0);
  });
}

function writeHdlr(w: ByteWriter, type: string, name: string): void {
  w.fullBox('hdlr', 0, 0, (w) => {
    w.u32(0).fourcc(type).zeros(12);
    w.bytes(utf8Bytes(name)).u8(0);
  });
}

function writeDinf(w: ByteWriter): void {
  w.box('dinf', (w) =>
    w.fullBox('dref', 0, 0, (w) => {
      w.u32(1);
      w.fullBox('url ', 0, 1, () => {}); // flag 1: media data is in this file
    }),
  );
}

function writeChunkOffsets(w: ByteWriter, co64: boolean, n: number, at: (i: number) => number): void {
  if (co64) {
    w.fullBox('co64', 0, 0, (w) => {
      w.u32(n);
      for (let i = 0; i < n; i++) w.u64(at(i));
    });
  } else {
    w.fullBox('stco', 0, 0, (w) => {
      w.u32(n);
      for (let i = 0; i < n; i++) {
        const v = at(i);
        if (v > MAX_U32) throw new Error('internal: stco offset overflow');
        w.u32(v);
      }
    });
  }
}

/** iTunes ilst item: [key][data: type(u32, version 0 + 24-bit type), locale 0, value]. */
function dataItem(w: ByteWriter, key: string, type: number, value: Uint8Array): void {
  w.box(key, (w) => w.box('data', (w) => w.u32(type).u32(0).bytes(value)));
}

/** MPEG-4 descriptor with the 4-byte length form ffmpeg and Apple use. */
function descriptor(tag: number, body: Uint8Array): Uint8Array {
  const len = body.length;
  const out = new Uint8Array(5 + len);
  out[0] = tag;
  out[1] = 0x80 | ((len >> 21) & 0x7f);
  out[2] = 0x80 | ((len >> 14) & 0x7f);
  out[3] = 0x80 | ((len >> 7) & 0x7f);
  out[4] = len & 0x7f;
  out.set(body, 5);
  return out;
}
```

## FILE: engine/src/sink.ts
```ts
/**
 * Byte sinks: where the M4BWriter streams encoded audio payload.
 *
 * The writer never holds audio in memory. It hands each encoded frame to a
 * sink, and at the end appends the (tiny) chapter text samples. The final
 * file is `[header returned by finalize()] + [everything written to the sink]`.
 */
export interface ByteSink {
  /** Append bytes. Must copy or consume `bytes` before returning (the caller may reuse the buffer). */
  write(bytes: Uint8Array): void;
  /** Optional: flush buffered data (called once by M4BWriter.finalize). */
  flush?(): void;
}

/** Collects everything in memory. For tests and small books only. */
export class MemorySink implements ByteSink {
  private parts: Uint8Array[] = [];
  byteLength = 0;
  write(bytes: Uint8Array): void {
    this.parts.push(bytes.slice());
    this.byteLength += bytes.length;
  }
  /** Concatenate all written bytes. */
  toBytes(): Uint8Array {
    const out = new Uint8Array(this.byteLength);
    let o = 0;
    for (const p of this.parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }
}

/** Discards bytes but counts them. Useful to dry-run sizes or test huge layouts. */
export class CountingSink implements ByteSink {
  byteLength = 0;
  write(bytes: Uint8Array): void {
    this.byteLength += bytes.length;
  }
}

/**
 * Minimal structural type of `FileSystemSyncAccessHandle` (OPFS, Web Worker only).
 * Declared here so the library does not depend on the `webworker` lib typings.
 */
export interface SyncAccessHandleLike {
  write(buffer: Uint8Array, options?: { at?: number }): number;
  flush(): void;
  truncate?(size: number): void;
}

/**
 * Writes to an OPFS file through a sync access handle (inside a dedicated worker):
 *
 * ```ts
 * const dir = await navigator.storage.getDirectory();
 * const file = await dir.getFileHandle('bindery-payload.bin', { create: true });
 * const handle = await file.createSyncAccessHandle();
 * const sink = new BufferedSink(new OpfsSink(handle));
 * ```
 * After finalize(): `new Blob([header, await file.getFile()])` is the M4B
 * (close the handle first). No audio is copied into memory.
 */
export class OpfsSink implements ByteSink {
  position = 0;
  constructor(private readonly handle: SyncAccessHandleLike) {
    handle.truncate?.(0);
  }
  write(bytes: Uint8Array): void {
    let off = 0;
    while (off < bytes.length) {
      const n = this.handle.write(bytes.subarray(off), { at: this.position });
      if (n <= 0) throw new Error('OPFS write failed (disk full?)');
      off += n;
      this.position += n;
    }
  }
  flush(): void {
    this.handle.flush();
  }
}

/**
 * Coalesces many small writes (AAC frames are ~200-800 bytes) into large ones.
 * Strongly recommended in front of file-backed sinks.
 */
export class BufferedSink implements ByteSink {
  private buf: Uint8Array;
  private used = 0;
  constructor(private readonly inner: ByteSink, bufferSize = 1 << 20) {
    this.buf = new Uint8Array(bufferSize);
  }
  write(bytes: Uint8Array): void {
    if (bytes.length >= this.buf.length) {
      this.drain();
      this.inner.write(bytes);
      return;
    }
    if (this.used + bytes.length > this.buf.length) this.drain();
    this.buf.set(bytes, this.used);
    this.used += bytes.length;
  }
  private drain(): void {
    if (this.used === 0) return;
    // subarray is safe: inner sinks must consume/copy before returning.
    this.inner.write(this.buf.subarray(0, this.used));
    this.used = 0;
  }
  flush(): void {
    this.drain();
    this.inner.flush?.();
  }
}
```
