/**
 * Fast per-file check at drop time (before createBook). Reads the head
 * (ID3v2 tag, capped, plus 64 KB of audio) and the last 16 KB of each file.
 * A Xing/Info or VBRI header with a frame count supplies the duration.
 * Otherwise every frame between the audio start and the trailer is counted
 * (CBR and VBR). A bytes/average-size estimate is only the fallback when
 * that count fails. Trailer sizes come from the ID3v1, Lyrics3v2, and APEv2
 * footers, even when the tag is larger than the 16 KB tail.
 *
 * Codes (stable; the UI copy maps onto them):
 *   EMPTY_FILE  - 0 bytes.                                     (rejected)
 *   NOT_AUDIO   - not MP3: WAV/FLAC/Ogg/MP4/image/PDF/zip/text, sniffed by magic bytes. (rejected)
 *   BAD_FILE    - claims to be MP3 but no valid MPEG frame sync in the first 64 KB after ID3. (rejected)
 *   TRUNCATED   - plays but seems cut off: the Xing/Info byte count is more than 10 % larger
 *                 than the audio actually present, or the file does not end on an MPEG frame
 *                 boundary (last frame incomplete).                 (kept, warning)
 *
 * What only createBook can catch (it decodes everything): corrupt frames in
 * the middle of a file (skipped and counted), a file whose frames all fail to
 * decode (BAD_FILE), and a cut-off file that happens to end exactly on a frame
 * boundary with no Xing byte count (TRUNCATED when the decoded length is under
 * 90 % of the header/size estimate).
 */
import { id3v2TotalSize, parseId3v2, parseId3v1, parseMpegInfo, readFrameHeader, type Id3Tags, type MpegInfo, type FrameHeader } from './id3.ts';

export type FileProblemCode = 'EMPTY_FILE' | 'NOT_AUDIO' | 'BAD_FILE' | 'TRUNCATED';
/** Codes that mean "leave this file out of the book". TRUNCATED files stay in. */
export const REJECT_CODES: readonly FileProblemCode[] = ['EMPTY_FILE', 'NOT_AUDIO', 'BAD_FILE'];

export interface InspectResult {
  /** Set when there is a problem; undefined for a healthy MP3. */
  code?: FileProblemCode;
  /** True for EMPTY_FILE / NOT_AUDIO / BAD_FILE (leave out of the book). */
  rejected: boolean;
  /** Developer-facing explanation, e.g. "header says 160913 audio bytes, file has 64345". */
  detail?: string;
  /** What the bytes look like when NOT_AUDIO: 'wav' | 'flac' | 'ogg' | 'mp4' | 'text' | 'jpeg' | ... */
  sniffed?: string;
  /** Best estimate of the playable duration in seconds (0 when rejected). Exact length comes from decoding. */
  durationEstimate: number;
  /**
   * What the file should hold if complete: the Xing/Info length when its frame
   * count is plausible, else the size-based estimate. createBook compares the
   * decoded length against this (TRUNCATED below 90 %).
   */
  expectedDurationSeconds: number;
  /** ID3v2 tags (ID3v1 fills gaps), or null. Pictures are included (cover candidates). */
  tags: Id3Tags | null;
  /** First-frame / Xing / LAME info, or null when rejected. NOTE: `mpeg.offset` is relative to the audio start; use `audioOffset`. */
  mpeg: MpegInfo | null;
  /** Absolute byte offset of the first MPEG frame (after ID3v2 and junk). Set when not rejected. */
  audioOffset?: number;
  /** Absolute end of the audio (before ID3v1 / APEv2 / Lyrics3 trailers). Set when not rejected. */
  audioEnd?: number;
  size: number;
  /** Milliseconds spent (diagnostics). */
  ms: number;
}

/** Bytes of ID3v2 tag read for tags; larger tags are parsed from this prefix only. */
export const TAG_READ_CAP = 8 << 20;
export const HEAD_AUDIO_BYTES = 64 << 10;
export const TAIL_BYTES = 16 << 10;
/** TRUNCATED when the audio present is below this fraction of the Xing/Info byte count. */
export const TRUNCATION_RATIO = 0.9;

function sameStream(h: FrameHeader, ref: FrameHeader): boolean {
  return h.version === ref.version && h.layer === ref.layer && h.sampleRate === ref.sampleRate;
}

/** Count MPEG frames from `start` to `end` by header size only. */
async function countAudioFrames(file: BlobLike, start: number, end: number, ref: FrameHeader): Promise<number> {
  const CHUNK = 1 << 20;
  let pos = start;
  let frames = 0;
  while (pos + 4 <= end) {
    const buf = await read(file, pos, Math.min(end, pos + CHUNK));
    if (buf.length < 4) break;
    let p = 0;
    while (p + 4 <= buf.length) {
      const h = readFrameHeader(buf, p);
      if (!h || !sameStream(h, ref) || h.frameBytes <= 4) {
        p += 1;
        continue;
      }
      if (p + h.frameBytes > buf.length) break;
      if (pos + p + h.frameBytes > end) return frames;
      frames += 1;
      p += h.frameBytes;
    }
    if (p === 0) break;
    pos += p;
  }
  return frames;
}

/** Anything with Blob's slice/size (File, Blob). */
export interface BlobLike {
  readonly size: number;
  slice(start?: number, end?: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

async function read(file: BlobLike, start: number, end: number): Promise<Uint8Array> {
  if (end <= start) return new Uint8Array(0);
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

/** Inspect one file (see module docs). Never throws for bad content. */
export async function inspectFile(file: BlobLike): Promise<InspectResult> {
  const t0 = now();
  try {
    return await inspectFileUnsafe(file, t0);
  } catch (e) {
    // e.g. NotReadableError: the file was moved/deleted after the drop, or a folder entry.
    return done({ code: 'BAD_FILE', rejected: true, durationEstimate: 0, expectedDurationSeconds: 0, tags: null, mpeg: null, size: file.size, detail: `could not be read: ${(e as Error)?.message ?? e}` }, t0);
  }
}

async function inspectFileUnsafe(file: BlobLike, t0: number): Promise<InspectResult> {
  const size = file.size;
  if (size === 0) return done({ code: 'EMPTY_FILE', rejected: true, durationEstimate: 0, expectedDurationSeconds: 0, tags: null, mpeg: null, size, detail: '0 bytes' }, t0);
  const first = await read(file, 0, Math.min(size, 10));
  const tagSize = first.length >= 10 ? id3v2TotalSize(first) : 0;
  const tagBytes = tagSize > 0 ? await read(file, 0, Math.min(tagSize, TAG_READ_CAP, size)) : new Uint8Array(0);
  const audioStart = Math.min(tagSize, size);
  const head = await read(file, audioStart, Math.min(size, audioStart + HEAD_AUDIO_BYTES));
  const tailStart = Math.max(audioStart, size - TAIL_BYTES);
  const tail = await read(file, tailStart, size);
  const parsed = inspectBytes({ size, tagBytes, audioStart, head, tailStart, tail });
  if (
    !parsed.rejected &&
    parsed.mpeg &&
    !headerDurationTrusted(parsed) &&
    parsed.audioOffset != null &&
    parsed.audioEnd != null &&
    parsed.audioEnd - parsed.audioOffset > 4
  ) {
    const h = readFrameHeader(head, parsed.mpeg.offset);
    if (h) {
      const frames = await countAudioFrames(file, parsed.audioOffset, parsed.audioEnd, h);
      if (frames > 0) {
        const complete = parsed.code === undefined;
        const trim = (parsed.mpeg.encoderDelay ?? 0) + (complete ? parsed.mpeg.encoderPadding ?? 0 : 0) + 529;
        const samples = frames * h.samplesPerFrame;
        parsed.durationEstimate = Math.max(0, (samples - trim) / h.sampleRate);
        parsed.expectedDurationSeconds = samples / h.sampleRate;
      }
    }
  }
  return done(parsed, t0);
}

/** Inspect many files (4 at a time). Results are in input order. */
export async function inspectFiles(files: readonly BlobLike[]): Promise<InspectResult[]> {
  const out: InspectResult[] = new Array(files.length);
  let next = 0;
  const worker = async () => { while (next < files.length) { const i = next++; out[i] = await inspectFile(files[i]); } };
  await Promise.all(Array.from({ length: Math.min(4, files.length) }, worker));
  return out;
}

export interface InspectInput {
  size: number;
  /** The ID3v2 tag bytes from offset 0 (possibly capped), or empty. */
  tagBytes: Uint8Array;
  /** Absolute offset where audio starts (= ID3v2 tag size). */
  audioStart: number;
  /** Up to 64 KB from audioStart. */
  head: Uint8Array;
  /** Absolute offset of `tail`. */
  tailStart: number;
  /** The last bytes of the file (up to 16 KB). */
  tail: Uint8Array;
}

/** Pure core of inspectFile (testable without Blobs). */
export function inspectBytes(x: InspectInput): Omit<InspectResult, 'ms'> {
  const { size } = x;
  let tags: Id3Tags | null = null;
  if (x.tagBytes.length) { try { tags = parseId3v2(x.tagBytes); } catch { tags = null; } }
  const v1 = parseId3v1(x.tail);
  if (v1) tags = mergeV1(tags, v1);
  const base = { tags, size };
  if (size === 0) return { ...base, code: 'EMPTY_FILE', rejected: true, durationEstimate: 0, expectedDurationSeconds: 0, mpeg: null, detail: '0 bytes' };
  if (x.audioStart >= size) return { ...base, code: 'BAD_FILE', rejected: true, durationEstimate: 0, expectedDurationSeconds: 0, mpeg: null, detail: 'ID3 tag runs to the end of the file; no audio' };

  const sniffed = sniffMagic(x.head) ?? (x.audioStart === 0 ? null : null);
  if (sniffed) return { ...base, code: 'NOT_AUDIO', rejected: true, sniffed, durationEstimate: 0, expectedDurationSeconds: 0, mpeg: null, detail: `looks like ${sniffed}, not MP3` };
  const mpeg = parseMpegInfo(x.head, 0);
  if (!mpeg) {
    if (looksLikeText(x.head)) return { ...base, code: 'NOT_AUDIO', rejected: true, sniffed: 'text', durationEstimate: 0, expectedDurationSeconds: 0, mpeg: null, detail: 'looks like text, not MP3' };
    return { ...base, code: 'BAD_FILE', rejected: true, durationEstimate: 0, expectedDurationSeconds: 0, mpeg: null, detail: `no MPEG frame sync in the first ${x.head.length} bytes after the ID3 tag` };
  }

  // Audio region: after ID3v2 + junk before the first frame, before ID3v1 / APEv2 trailers.
  const firstFrame = x.audioStart + mpeg.offset;
  const audioEnd = trailerStart(x.tail, x.tailStart, size, x.audioStart);
  const audioBytes = Math.max(0, audioEnd - firstFrame);
  const h = readFrameHeader(x.head, mpeg.offset)!;

  // Xing/Info: trust frames only if the implied average frame size is plausible.
  const xingFrameBytes = mpeg.frames && mpeg.bytes ? mpeg.bytes / mpeg.frames : undefined;
  const framesPlausible = xingFrameBytes !== undefined && xingFrameBytes >= 24 && xingFrameBytes <= 2881;
  const avgFrameBytes = framesPlausible ? xingFrameBytes! : averageFrameBytes(h);

  let code: FileProblemCode | undefined;
  let detail: string | undefined;
  if (mpeg.bytes && audioBytes < TRUNCATION_RATIO * mpeg.bytes) {
    code = 'TRUNCATED';
    detail = `header says ${mpeg.bytes} audio bytes, file has ${audioBytes} (${Math.round((100 * audioBytes) / mpeg.bytes)} %)`;
  } else if (endsMidFrame(x.tail, x.tailStart, audioEnd, h)) {
    code = 'TRUNCATED';
    detail = 'the last MPEG frame is incomplete (file cut off mid-frame)';
  }

  // Duration estimate.
  let durationEstimate: number;
  const complete = code === undefined;
  if (complete && framesPlausible && mpeg.durationSeconds) durationEstimate = mpeg.durationSeconds;
  else {
    const frames = audioBytes / avgFrameBytes;
    const trim = (mpeg.encoderDelay ?? 0) + (complete ? mpeg.encoderPadding ?? 0 : 0) + 529;
    durationEstimate = Math.max(0, (frames * h.samplesPerFrame - trim) / h.sampleRate);
  }
  const sizeBased = Math.max(0, ((audioBytes / avgFrameBytes) * h.samplesPerFrame) / h.sampleRate);
  const expectedDurationSeconds = framesPlausible && mpeg.durationSeconds ? mpeg.durationSeconds : sizeBased;
  const r: Omit<InspectResult, 'ms'> = { ...base, rejected: false, durationEstimate, expectedDurationSeconds, mpeg, audioOffset: firstFrame, audioEnd };
  if (code) { r.code = code; r.detail = detail; }
  return r;
}

/** Mean MPEG frame size for this bitrate, ignoring the padding bit. */
function averageFrameBytes(h: FrameHeader): number {
  return (h.samplesPerFrame / 8) * h.bitrateKbps * 1000 / h.sampleRate;
}

/** A Xing/Info/VBRI frame count is the duration only when the file is complete and the average size is plausible. */
function headerDurationTrusted(parsed: Omit<InspectResult, 'ms'>): boolean {
  const mpeg = parsed.mpeg;
  if (!mpeg || mpeg.vbrHeader == null || mpeg.frames == null || mpeg.durationSeconds == null || parsed.code !== undefined) return false;
  if (!mpeg.bytes) return false;
  const avg = mpeg.bytes / mpeg.frames;
  return avg >= 24 && avg <= 2881;
}

function done(r: Omit<InspectResult, 'ms'>, t0: number): InspectResult {
  return { ...r, ms: now() - t0 };
}
function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function mergeV1(tags: Id3Tags | null, v1: NonNullable<ReturnType<typeof parseId3v1>>): Id3Tags {
  const t: Id3Tags = tags ?? ({ pictures: [] } as unknown as Id3Tags);
  for (const k of ['title', 'artist', 'album', 'year', 'track'] as const) if (!t[k] && v1[k]) (t as unknown as Record<string, unknown>)[k] = v1[k];
  return t;
}

/** Magic-byte sniff for common non-MP3 files. Null = no known non-MP3 signature. */
export function sniffMagic(b: Uint8Array): string | null {
  const s = (o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));
  if (b.length < 4) return null;
  if (s(0, 4) === 'RIFF' && s(8, 4) === 'WAVE') return 'wav';
  if (s(0, 4) === 'RIFF') return 'riff';
  if (s(0, 4) === 'FORM' && (s(8, 4) === 'AIFF' || s(8, 4) === 'AIFC')) return 'aiff';
  if (s(0, 4) === 'fLaC') return 'flac';
  if (s(0, 4) === 'OggS') return 'ogg';
  if (s(4, 4) === 'ftyp') return 'mp4';
  if (s(0, 4) === '\x1aE\xdf\xa3') return 'webm';
  if (s(0, 6) === '#!AMR\n') return 'amr';
  if (s(0, 4) === 'MThd') return 'midi';
  if (s(0, 4) === '%PDF') return 'pdf';
  if (s(0, 4) === 'PK\x03\x04') return 'zip';
  if (s(0, 4) === '\x89PNG') return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (s(0, 4) === 'GIF8') return 'gif';
  if (s(0, 4) === 'RIFF' && s(8, 4) === 'WEBP') return 'webp';
  // ADTS AAC (0xFFF1 / 0xFFF9) shares the 0xFFE sync with MPEG audio but has layer bits 00.
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'aac';
  return null;
}

/** Valid UTF-8 (ASCII included) in the first 512 bytes, almost all printable. */
function looksLikeText(b: Uint8Array): boolean {
  const n = Math.min(512, b.length);
  if (n === 0) return false;
  let str: string | null = null;
  // Allow a multi-byte character cut by the 512-byte window.
  for (let cut = 0; cut <= 3 && str === null; cut++) {
    try { str = new TextDecoder('utf-8', { fatal: true }).decode(b.subarray(0, n - cut)); } catch { str = null; }
  }
  if (str === null || str.length === 0) return false;
  let printable = 0;
  for (const ch of str) {
    const c = ch.codePointAt(0)!;
    if (c === 9 || c === 10 || c === 13 || (c >= 0x20 && c !== 0x7f && !(c >= 0x80 && c < 0xa0))) printable++;
  }
  return printable / [...str].length > 0.95;
}

/** Absolute offset where trailing tags (ID3v1 "TAG", APEv2 "APETAGEX", Lyrics3) begin, else size. */
function trailerStart(tail: Uint8Array, tailStart: number, size: number, audioStart: number): number {
  let end = size;
  const rel = (abs: number) => abs - tailStart;
  const at = (abs: number, str: string) => {
    const o = rel(abs);
    if (o < 0 || o + str.length > tail.length) return false;
    for (let i = 0; i < str.length; i++) if (tail[o + i] !== str.charCodeAt(i)) return false;
    return true;
  };
  if (at(end - 128, 'TAG')) end -= 128;
  if (at(end - 9, 'LYRICS200')) {
    const o = rel(end - 15);
    const len = o >= 0 ? parseInt(String.fromCharCode(...tail.subarray(o, o + 6)), 10) : NaN;
    if (Number.isFinite(len)) end -= len + 15;
  }
  if (at(end - 32, 'APETAGEX')) {
    const o = rel(end - 32);
    const dv = new DataView(tail.buffer, tail.byteOffset + o, 32);
    const tagSize = dv.getUint32(12, true);
    const hasHeader = (dv.getUint32(20, true) & 0x80000000) !== 0;
    end -= tagSize + (hasHeader ? 32 : 0);
  }
  return Math.max(audioStart, Math.min(size, end));
}

/**
 * Follow frame chains inside the tail. If some chain of >= 2 frames lands
 * exactly on `audioEnd`, the file ends cleanly. If none does but a chain of
 * >= 3 frames runs past the end (last frame incomplete), it was cut mid-frame.
 * Otherwise (junk at the end, free-format, tail too short) we don't flag.
 */
function endsMidFrame(tail: Uint8Array, tailStart: number, audioEnd: number, ref: FrameHeader): boolean {
  const end = audioEnd - tailStart;
  if (end < 8) return false;
  const visited = new Uint8Array(end + 1);
  let overshoot = false;
  for (let o = 0; o + 4 <= end; o++) {
    if (visited[o] || tail[o] !== 0xff) continue;
    let p = o, count = 0;
    for (;;) {
      if (p >= end) break;
      const h = p + 4 <= end ? readFrameHeader(tail, p) : null;
      if (!h || h.version !== ref.version || h.layer !== ref.layer || h.sampleRate !== ref.sampleRate || h.frameBytes <= 4) break;
      visited[p] = 1;
      p += h.frameBytes;
      count++;
    }
    if (count >= 2 && p === end) return false;
    if (count >= 3 && p > end) overshoot = true;
  }
  return overshoot;
}

/** A per-file warning returned with the finished book. */
export interface FileWarning {
  fileIndex: number;
  name: string;
  /** 'TRUNCATED' (show in the UI) or 'SKIPPED_FRAMES' (informational: corrupt frames skipped mid-file). */
  code: 'TRUNCATED' | 'SKIPPED_FRAMES';
  detail: string;
}

/** A file left out of the book. */
export interface FileRejection {
  fileIndex: number;
  name: string;
  code: 'EMPTY_FILE' | 'NOT_AUDIO' | 'BAD_FILE';
  detail?: string;
}

/**
 * Decode-time backstop (used by createBook after decoding a file): TRUNCATED
 * when the decoded length is under 90 % of what the header/size promised, or
 * when the decoder reported errors in the last frames (unexpected end).
 */
export function checkDecoded(
  r: Pick<InspectResult, 'expectedDurationSeconds' | 'code' | 'detail'>,
  decodedSeconds: number,
  opts: { decoderErrors?: number; errorNearEnd?: boolean } = {},
): { code: 'TRUNCATED' | 'SKIPPED_FRAMES'; detail: string }[] {
  const out: { code: 'TRUNCATED' | 'SKIPPED_FRAMES'; detail: string }[] = [];
  const exp = r.expectedDurationSeconds;
  if (r.code === 'TRUNCATED') out.push({ code: 'TRUNCATED', detail: r.detail ?? 'file seems cut off' });
  else if (exp > 0 && decodedSeconds < TRUNCATION_RATIO * exp)
    out.push({ code: 'TRUNCATED', detail: `decoded ${decodedSeconds.toFixed(2)} s of an expected ${exp.toFixed(2)} s (${Math.round((100 * decodedSeconds) / exp)} %)` });
  else if (opts.errorNearEnd) out.push({ code: 'TRUNCATED', detail: 'the decoder hit an unexpected end of data' });
  if (opts.decoderErrors) out.push({ code: 'SKIPPED_FRAMES', detail: `${opts.decoderErrors} corrupt frame(s) skipped` });
  return out;
}
