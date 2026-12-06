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
    let duration = opts.totalSamples ?? maxPresentation;
    if (!Number.isInteger(duration))
      throw new RangeError(`totalSamples must be 1..${Math.max(0, maxPresentation)}, got ${opts.totalSamples}`);
    // The encoder can finish a few milliseconds short (Safari WebCodecs). Clamp
    // instead of failing; a non-positive result is still a broken file.
    if (duration > maxPresentation) duration = maxPresentation;
    if (duration <= 0)
      throw new RangeError(`totalSamples must be 1..${Math.max(0, maxPresentation)}, got ${opts.totalSamples ?? duration}`);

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
          text('©too', 'Stitch');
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
