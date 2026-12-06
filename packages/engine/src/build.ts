/**
 * buildBook: environment-agnostic orchestration (runs in the worker, and in
 * Node for tests). Inputs are synchronous files + their inspect() results.
 *
 *   inspect verdicts -> rejected (reported before encoding) -> format
 *   (dual-mono probe) -> space check -> ONE continuous encode of
 *   decode/downmix/resample PCM -> M4BWriter -> finalize.
 *
 * Chapter starts are cumulative OUTPUT sample counts per file (exact).
 */
import { chooseOutputFormat, isDualMono, type OutputFormat, type SourceFormat } from './defaults.ts';
import { SyncMp3Decoder, type SyncFile } from './decode.ts';
import { BookPcmSource, type SourceFileInput } from './source.ts';
import type { BookEncoder, EncoderConfig } from './encoder.ts';
import { BinderyError, toBinderyError } from './errors.ts';
import { M4BWriter, type BookMetadata, type Chapter, type M4BLayout, type FinalizeOptions } from './mp4writer.ts';
import type { ByteSink } from './sink.ts';
import { ProgressTracker, type BookProgress } from './progress.ts';
import { REJECT_CODES, type FileRejection, type FileWarning, type InspectResult } from './inspect.ts';
import { createLoudness, resolveWrittenChapters } from './silence.ts';
import { sanitizeChapterList } from './chapters.ts';

/** One chapter per file, in book order. `fileIndex` indexes the `files` array. */
export interface PlanChapter {
  fileIndex: number;
  title: string;
}

export interface BookPlan {
  chapters: PlanChapter[];
  /** Output format. Default: chooseOutputFormat over the accepted files (with a dual-mono probe). */
  format?: OutputFormat;
  /** Published chapter marks to try after encoding. Omitted unless a lookup matched. */
  found?: {
    runtimeLengthMs: number;
    brandIntroDurationMs: number;
    brandOutroDurationMs: number;
    chapters: { title: string; startSeconds: number }[];
  };
}

export interface BuildOptions {
  files: readonly SyncFile[];
  /** inspect results, same indices as `files`. */
  inspections: readonly InspectResult[];
  plan: BookPlan;
  /** Book tags; `cover` already prepared (JPEG/PNG bytes). */
  metadata: BookMetadata;
  decoder: SyncMp3Decoder;
  /** Create the encoder once the format is known. */
  createEncoder(cfg: EncoderConfig): Promise<BookEncoder>;
  sink: ByteSink;
  onProgress?(p: BookProgress): void;
  /** Called once, before encoding starts, with files left out by inspection. */
  onRejected?(rejected: FileRejection[]): void;
  /** Throw (e.g. BinderyError NO_SPACE) if `bytes` won't fit. */
  checkSpace?(bytes: number): Promise<void>;
  /** Throws CANCELLED when set (checked between steps; the worker is terminated for instant cancel). */
  isCancelled?(): boolean;
  writer?: Pick<FinalizeOptions, 'textChapterTrack' | 'neroChapters' | 'forceCo64'>;
  /** Progress events at most this often (ms). Default 200. */
  progressIntervalMs?: number;
}

export interface BuildResult {
  header: Uint8Array;
  layout: M4BLayout;
  chapters: Chapter[];
  /** Per chapter: which file it came from. */
  chapterFileIndex: number[];
  rejected: FileRejection[];
  warnings: FileWarning[];
  format: OutputFormat;
  encoder: 'webcodecs' | 'ffmpeg';
  primingSource: string;
  encoderDelay: number;
  totalSamples: number;
  timings: { totalMs: number; prepareMs: number; encodeMs: number; finalizeMs: number; audioSeconds: number; speed: number };
  /** Set only when a lookup was attempted: found names, or the per-file fallback. */
  chapterSource?: 'lookup' | 'files';
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Expected output bytes: duration x bitrate/8 x 1.02 + cover + 1 MB (the space check). */
export function estimateBookBytes(durationSeconds: number, bitrate: number, coverBytes = 0): number {
  return Math.ceil(((durationSeconds * bitrate) / 8) * 1.02 + coverBytes + (1 << 20));
}

/**
 * Run the fast encoder once. Anything except cancel or out-of-space discards
 * that attempt and retries the same book on the ffmpeg encoder.
 */
export async function runWithEncoderFallback<T>(opts: {
  /** False when the caller already asked for ffmpeg only. */
  allowFallback: boolean;
  /** True once this attempt actually constructed the WebCodecs encoder. */
  usedFast(): boolean;
  run(which: 'webcodecs' | 'ffmpeg'): Promise<T>;
  discard(): Promise<void> | void;
}): Promise<T> {
  if (!opts.allowFallback) return opts.run('ffmpeg');
  try {
    return await opts.run('webcodecs');
  } catch (e) {
    const err = toBinderyError(e);
    if (err.code === 'CANCELLED' || err.code === 'NO_SPACE' || !opts.usedFast()) throw err;
    await opts.discard();
    return opts.run('ffmpeg');
  }
}

/**
 * Probe a stereo file for dual-mono (L == R) on three short slices (10/50/90 %).
 * Cheap: ~3 x 64 KB decoded.
 */
export function probeDualMono(file: SyncFile, inspect: InspectResult, decoder: SyncMp3Decoder): boolean {
  const start = inspect.audioOffset ?? 0;
  const span = (inspect.audioEnd ?? file.size) - start;
  if (span <= 0) return false;
  let checked = 0;
  for (const at of [0.1, 0.5, 0.9]) {
    decoder.resetSync();
    const s = start + Math.floor(span * at);
    const bytes = file.readSync(s, Math.min(file.size, s + (64 << 10)));
    const d = decoder.decode(bytes);
    // Skip the first ~2 frames after a mid-file resync (bit reservoir warm-up).
    const skip = Math.min(d.samples, 2304);
    const l = d.left.subarray(skip, d.samples), r = d.right.subarray(skip, d.samples);
    if (l.length < 1024) continue;
    if (!isDualMono(l, r)) return false;
    checked++;
  }
  return checked > 0;
}

export async function buildBook(o: BuildOptions): Promise<BuildResult> {
  const t0 = now();
  const cancelled = (): void => {
    if (o.isCancelled?.()) throw new BinderyError({ code: 'CANCELLED', message: 'Cancelled' });
  };
  if (!o.plan?.chapters?.length) throw new BinderyError({ code: 'BAD_INPUT', message: 'plan.chapters is empty' });
  for (const c of o.plan.chapters)
    if (!(c.fileIndex >= 0 && c.fileIndex < o.files.length) || !o.inspections[c.fileIndex])
      throw new BinderyError({ code: 'BAD_INPUT', message: `plan refers to file ${c.fileIndex}, which has no file or inspection` });

  // 1. Rejections from inspection, reported before any encoding.
  // Every dropped file counts, whether or not the plan lists it (suggestBook leaves rejected files out of the plan).
  const isRejected = (r: InspectResult | undefined): boolean => !!r && (r.rejected || (!!r.code && REJECT_CODES.includes(r.code)));
  const rejected: FileRejection[] = [];
  o.files.forEach((f, i) => {
    const r = o.inspections[i];
    if (isRejected(r)) rejected.push({ fileIndex: i, name: f.name, code: r.code as FileRejection['code'], ...(r.detail ? { detail: r.detail } : {}) });
  });
  const accepted = o.plan.chapters.filter((c) => !isRejected(o.inspections[c.fileIndex]));
  o.onRejected?.(rejected.slice());
  if (!accepted.length) throw new BinderyError({ code: 'NO_VALID_FILES', message: 'None of the files can be used', detail: rejected.map((r) => `${r.name}: ${r.code}`).join('\n') });

  const totalEstimate = accepted.reduce((s, c) => s + o.inspections[c.fileIndex].durationEstimate, 0);
  const tracker = new ProgressTracker(totalEstimate, accepted.length, now);
  o.onProgress?.(tracker.preparing('analyzing'));

  // 2. Output format.
  let format = o.plan.format;
  if (!format) {
    const sources: SourceFormat[] = accepted.map((c) => {
      const r = o.inspections[c.fileIndex];
      const m = r.mpeg!;
      const src: SourceFormat = { sampleRate: m.sampleRate, channels: m.channels, durationSeconds: r.durationEstimate };
      const kbps = m.averageBitrateKbps ?? m.bitrateKbps;
      if (kbps) src.bitrateKbps = kbps;
      return src;
    });
    // Dual-mono probing is only needed while the book could still be mono.
    for (let i = 0; i < sources.length; i++) {
      if (sources[i].channels !== 2) continue;
      const c = accepted[i];
      sources[i].dualMono = probeDualMono(o.files[c.fileIndex], o.inspections[c.fileIndex], o.decoder);
      if (!sources[i].dualMono) break;
    }
    format = chooseOutputFormat(sources);
  }
  cancelled();

  // 3. Space.
  const coverBytes = o.metadata.cover?.bytes.length ?? 0;
  o.onProgress?.(tracker.preparing('checking-space'));
  await o.checkSpace?.(estimateBookBytes(totalEstimate, format.bitrate, coverBytes));
  cancelled();

  // 4. Encoder.
  o.onProgress?.(tracker.preparing('loading-encoder'));
  const encoder = await o.createEncoder({ sampleRate: format.sampleRate, channels: format.channels, bitrate: format.bitrate });
  cancelled();
  const prepareMs = now() - t0;

  // 5. Encode everything as one stream.
  const inputs: SourceFileInput[] = accepted.map((c) => ({ fileIndex: c.fileIndex, file: o.files[c.fileIndex], inspect: o.inspections[c.fileIndex] }));
  let known = 0; // seconds of finished files, decoded length
  let pendingEstimate = totalEstimate;
  const loudness = o.plan.found ? createLoudness(format.sampleRate) : null;
  const source = new BookPcmSource(inputs, { sampleRate: format.sampleRate, channels: format.channels }, o.decoder, {
    onFileEnd: (st) => {
      known += st.outputSamples / format!.sampleRate;
      pendingEstimate -= o.inspections[st.fileIndex].durationEstimate;
      tracker.setTotalSeconds(known + Math.max(0, pendingEstimate));
    },
    onOutput: loudness ? (mono) => loudness.push(mono) : undefined,
  });
  const interval = o.progressIntervalMs ?? 200;
  let lastEmit = 0;
  let lastChapter = -1;
  const emit = (force = false): void => {
    if (!o.onProgress) return;
    const t = now();
    const ch = Math.max(0, Math.min(source.current, inputs.length - 1));
    if (!force && t - lastEmit < interval && ch === lastChapter) return;
    lastEmit = t;
    lastChapter = ch;
    o.onProgress(tracker.encoding(ch, source.outputSeconds, encoder.kind));
  };
  emit(true);

  let writer: M4BWriter | null = null;
  const tEnc = now();
  const info = await encoder.run(
    () => {
      if (o.isCancelled?.()) throw new BinderyError({ code: 'CANCELLED', message: 'Cancelled' });
      const p = source.next();
      emit();
      return p;
    },
    (frame, inf) => {
      writer ??= new M4BWriter(
        { sampleRate: format!.sampleRate, channels: format!.channels, audioSpecificConfig: inf.asc, encoderDelay: inf.encoderDelay, bitrate: format!.bitrate },
        o.sink,
      );
      writer.addFrame(frame, 1024);
    },
  ).finally(() => encoder.close());
  const encodeMs = now() - tEnc;
  const finalWriter = writer as M4BWriter | null;
  if (!finalWriter) throw new BinderyError({ code: 'NO_VALID_FILES', message: 'No audio could be decoded from any file', detail: source.rejected.map((r) => `${r.name}: ${r.detail}`).join('\n') });

  // 6. Chapters from exact counts (files that decoded to nothing drop out).
  o.onProgress?.(tracker.finalizing(encoder.kind));
  const tFin = now();
  const chapters: Chapter[] = [];
  const chapterFileIndex: number[] = [];
  let chapterSource: 'lookup' | 'files' | undefined;
  const fileTitles: string[] = [];
  const fileDurations: number[] = [];
  const fileFallback: { title: string; startSeconds: number; fileIndex: number }[] = [];
  let at = 0;
  for (const st of source.stats) {
    if (st.outputSamples === 0) continue;
    const pc = accepted.find((c) => c.fileIndex === st.fileIndex)!;
    fileTitles.push(pc.title);
    fileDurations.push(st.outputSamples / format.sampleRate);
    fileFallback.push({ title: pc.title, startSeconds: at / format.sampleRate, fileIndex: st.fileIndex });
    chapters.push({ title: pc.title, startSample: at });
    chapterFileIndex.push(st.fileIndex);
    at += st.outputSamples;
  }
  if (o.plan.found && loudness) {
    const written = resolveWrittenChapters({
      found: o.plan.found.chapters,
      fileTitles,
      fileDurations,
      decodedSeconds: at / format.sampleRate,
      runtimeLengthMs: o.plan.found.runtimeLengthMs,
      introMs: o.plan.found.brandIntroDurationMs,
      outroMs: o.plan.found.brandOutroDurationMs,
      db: loudness.finish(),
      hopSeconds: loudness.hopSeconds,
    });
    chapterSource = written.source;
    chapters.length = 0;
    chapterFileIndex.length = 0;
    for (let i = 0; i < written.titles.length; i += 1) {
      chapters.push({ title: written.titles[i], startSample: Math.round(written.startSeconds[i] * format.sampleRate) });
      chapterFileIndex.push(written.source === 'files' ? (source.stats.filter((st) => st.outputSamples > 0)[i]?.fileIndex ?? -1) : -1);
    }
  }
  // One gate for every chapter source, immediately before the muxer.
  const clean = sanitizeChapterList(
    chapters.map((chapter, index) => ({
      title: chapter.title,
      startSeconds: chapter.startSample / format.sampleRate,
      fileIndex: chapterFileIndex[index] ?? -1,
    })),
    at / format.sampleRate,
    fileFallback,
  );
  chapters.length = 0;
  chapterFileIndex.length = 0;
  let prevSample = -1;
  for (let i = 0; i < clean.length; i += 1) {
    const sample = i === 0 ? 0 : Math.round(clean[i].startSeconds * format.sampleRate);
    if (!Number.isInteger(sample) || sample <= prevSample || sample >= at) continue;
    chapters.push({ title: clean[i].title, startSample: sample });
    chapterFileIndex.push(clean[i].fileIndex);
    prevSample = sample;
  }
  if (!chapters.length && at > 0) {
    chapters.push({ title: 'Chapter 1', startSample: 0 });
    chapterFileIndex.push(fileFallback[0]?.fileIndex ?? 0);
  }
  // A blank author is left out of the file. The filename already omits it.
  const metadata = { ...o.metadata, title: o.metadata.title?.trim() || 'Untitled', author: o.metadata.author?.trim() || '' };
  const header = finalWriter.finalize({ chapters, metadata, totalSamples: at, ...o.writer });
  const finalizeMs = now() - tFin;
  const totalMs = now() - t0;
  const audioSeconds = at / format.sampleRate;
  return {
    header,
    layout: finalWriter.layout!,
    chapters,
    chapterFileIndex,
    rejected: [...rejected, ...source.rejected],
    warnings: source.warnings,
    format,
    encoder: encoder.kind,
    primingSource: encoder.primingSource,
    encoderDelay: info.encoderDelay,
    totalSamples: at,
    ...(chapterSource ? { chapterSource } : {}),
    timings: { totalMs, prepareMs, encodeMs, finalizeMs, audioSeconds, speed: audioSeconds / (totalMs / 1000) },
  };
}
