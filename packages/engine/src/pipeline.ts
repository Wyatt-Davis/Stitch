/**
 * Page-side API. The app wires UI to these; everything heavy runs in the worker.
 *
 *   const bindery = createPipeline({ createWorker, ffmpeg: { coreURL, wasmURL } });
 *   await bindery.capabilities();             // { fastPath, fallback, opfs }
 *   const book = await bindery.createBook({ files, plan, metadata, cover, onProgress, signal });
 *   // book.file is a File (header + OPFS payload); save it, then:
 *   await book.dispose();                      // deletes the OPFS temp file
 *
 * src/vite.ts gives a ready-made `createPipeline` for Vite apps.
 */
import { BinderyError, toBinderyError } from './errors.ts';
import { outputFilename } from './ingest.ts';
import { holdRunLock, newRunId, removePayload, tmpDir } from './opfs.ts';
import { estimateBookBytes, type BookPlan } from './build.ts';
import type { BookMetadata, Chapter } from './mp4writer.ts';
import type { BookProgress } from './progress.ts';
import type { FileRejection, FileWarning, InspectResult } from './inspect.ts';
import type { Id3Chapter, Id3Picture, Id3Tags, MpegInfo } from './id3.ts';
import type { BuildSummary, Capabilities, EncoderChoice, FromWorker, ToWorker } from './protocol.ts';

export type { Capabilities, EncoderChoice } from './protocol.ts';

export interface PipelineOptions {
  /** Returns a new module Worker running src/worker.ts. */
  createWorker(): Worker;
  /** URLs of @ffmpeg/core's ESM ffmpeg-core.js and ffmpeg-core.wasm (fallback encoder; fetched only when needed). */
  ffmpeg?: { coreURL: string; wasmURL: string };
}

export interface CreateBookOptions {
  /** The dropped files (any order; `plan` says which go where). */
  files: File[];
  /** Book order + chapter titles (+ optional output format). */
  plan: BookPlan;
  /** Title, author, narrator, year, genre, description. */
  metadata: Omit<BookMetadata, 'cover'>;
  /** Cover image (JPEG/PNG) or null. Downscaled to <= 2400 px, never cropped. */
  cover?: Blob | Uint8Array | null;
  /** inspectFiles() results from drop time (same indices as files). Re-done in the worker if omitted. */
  inspections?: InspectResult[];
  onProgress?(p: BookProgress): void;
  /** Files left out (EMPTY_FILE / NOT_AUDIO / BAD_FILE), reported before encoding starts. */
  onRejected?(rejected: FileRejection[]): void;
  signal?: AbortSignal;
  /** Default 'auto' (WebCodecs when supported, else ffmpeg). */
  encoder?: EncoderChoice;
  /** Output file name. Default outputFilename(title, author). */
  filename?: string;
  /** Test hook: WebCodecs codec (default 'mp4a.40.2'). */
  codec?: string;
}

export interface BookOutput {
  /** The finished M4B (header + OPFS payload; no audio copied into memory). Valid until dispose(). */
  file: File;
  /** Same bytes as `file`. */
  blob: Blob;
  filename: string;
  chapters: Chapter[];
  /** Per chapter: index into `files`. */
  chapterFileIndex: number[];
  rejected: FileRejection[];
  warnings: FileWarning[];
  encoder: 'webcodecs' | 'ffmpeg';
  primingSource: string;
  encoderDelay: number;
  format: BuildSummary['format'];
  layout: BuildSummary['layout'];
  timings: BuildSummary['timings'];
  /** Present when a chapter-name lookup was sent with the plan. */
  chapterSource?: 'lookup' | 'files';
  /** Deletes the OPFS temp file. Call after the download/save finished. */
  dispose(): Promise<void>;
}

export interface Pipeline {
  capabilities(): Promise<Capabilities>;
  createBook(o: CreateBookOptions): Promise<BookOutput>;
}

/** Space the job needs: duration x bitrate/8 x 1.02 + cover + 1 MB. */
export function estimateOutputBytesForPlan(o: { durationSeconds: number; bitrate: number; coverBytes?: number }): number {
  return estimateBookBytes(o.durationSeconds, o.bitrate, o.coverBytes ?? 0);
}

function plainString(value: unknown): string | undefined {
  if (typeof value === 'string') return value === '' ? undefined : value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (Array.isArray(value)) {
    const joined = value.map((item) => (item == null ? '' : String(item))).filter((item) => item !== '').join(', ');
    return joined || undefined;
  }
  return undefined;
}

function plainBytes(value: unknown): Uint8Array | undefined {
  if (value instanceof Uint8Array) return value.byteOffset === 0 && value.byteLength === value.buffer.byteLength ? value.slice() : value.slice();
  return undefined;
}

function plainTags(tags: Id3Tags | null | undefined): Id3Tags | null {
  if (!tags) return null;
  const pictures: Id3Picture[] = [];
  for (const picture of tags.pictures ?? []) {
    const data = plainBytes(picture?.data);
    if (!data) continue;
    pictures.push({
      mime: typeof picture.mime === 'string' ? picture.mime : 'image/jpeg',
      pictureType: Number.isFinite(picture.pictureType) ? picture.pictureType : 0,
      description: typeof picture.description === 'string' ? picture.description : '',
      data,
    });
  }
  const chapters: Id3Chapter[] = [];
  for (const chapter of tags.chapters ?? []) {
    if (!Number.isFinite(chapter?.startMs)) continue;
    chapters.push({ title: typeof chapter.title === 'string' ? chapter.title : '', startMs: chapter.startMs });
  }
  const out: Id3Tags = {
    version: typeof tags.version === 'string' ? tags.version : '',
    size: Number.isFinite(tags.size) ? tags.size : 0,
    pictures,
  };
  const text = (key: 'title' | 'album' | 'artist' | 'albumArtist' | 'composer' | 'genre' | 'year' | 'track' | 'disc' | 'comment') => {
    const value = plainString(tags[key]);
    if (value) out[key] = value;
  };
  text('title'); text('album'); text('artist'); text('albumArtist'); text('composer');
  text('genre'); text('year'); text('track'); text('disc'); text('comment');
  if (typeof tags.mediaMarkers === 'string' && tags.mediaMarkers) out.mediaMarkers = tags.mediaMarkers;
  if (chapters.length) out.chapters = chapters;
  return out;
}

function plainMpeg(mpeg: MpegInfo | null | undefined): MpegInfo | null {
  if (!mpeg || !Number.isFinite(mpeg.sampleRate) || !Number.isFinite(mpeg.channels)) return null;
  const out: MpegInfo = {
    offset: Number.isFinite(mpeg.offset) ? mpeg.offset : 0,
    version: mpeg.version,
    layer: mpeg.layer,
    sampleRate: mpeg.sampleRate,
    channels: mpeg.channels === 1 ? 1 : 2,
    bitrateKbps: Number.isFinite(mpeg.bitrateKbps) ? mpeg.bitrateKbps : 0,
    samplesPerFrame: Number.isFinite(mpeg.samplesPerFrame) ? mpeg.samplesPerFrame : 1152,
    vbrHeader: mpeg.vbrHeader ?? null,
  };
  if (Number.isFinite(mpeg.frames)) out.frames = mpeg.frames;
  if (Number.isFinite(mpeg.bytes)) out.bytes = mpeg.bytes;
  if (typeof mpeg.encoder === 'string') out.encoder = mpeg.encoder;
  if (Number.isFinite(mpeg.encoderDelay)) out.encoderDelay = mpeg.encoderDelay;
  if (Number.isFinite(mpeg.encoderPadding)) out.encoderPadding = mpeg.encoderPadding;
  if (Number.isFinite(mpeg.totalSamples)) out.totalSamples = mpeg.totalSamples;
  if (Number.isFinite(mpeg.durationSeconds)) out.durationSeconds = mpeg.durationSeconds;
  if (Number.isFinite(mpeg.averageBitrateKbps)) out.averageBitrateKbps = mpeg.averageBitrateKbps;
  return out;
}

function plainInspection(inspection: InspectResult): InspectResult {
  const out: InspectResult = {
    rejected: !!inspection.rejected,
    durationEstimate: Number.isFinite(inspection.durationEstimate) ? inspection.durationEstimate : 0,
    expectedDurationSeconds: Number.isFinite(inspection.expectedDurationSeconds) ? inspection.expectedDurationSeconds : 0,
    tags: plainTags(inspection.tags),
    mpeg: plainMpeg(inspection.mpeg),
    size: Number.isFinite(inspection.size) ? inspection.size : 0,
    ms: Number.isFinite(inspection.ms) ? inspection.ms : 0,
  };
  if (typeof inspection.code === 'string') out.code = inspection.code;
  if (typeof inspection.detail === 'string') out.detail = inspection.detail;
  if (typeof inspection.sniffed === 'string') out.sniffed = inspection.sniffed;
  if (Number.isFinite(inspection.audioOffset)) out.audioOffset = inspection.audioOffset;
  if (Number.isFinite(inspection.audioEnd)) out.audioEnd = inspection.audioEnd;
  return out;
}

function plainMetadata(metadata: Omit<BookMetadata, 'cover'>): Omit<BookMetadata, 'cover'> {
  const out: Omit<BookMetadata, 'cover'> = {
    title: plainString(metadata.title) ?? 'Untitled',
    author: plainString(metadata.author) ?? '',
  };
  const narrator = plainString(metadata.narrator);
  const year = plainString(metadata.year);
  const genre = plainString(metadata.genre);
  const description = plainString(metadata.description);
  if (narrator) out.narrator = narrator;
  if (year) out.year = year;
  if (genre) out.genre = genre;
  if (description) out.description = description;
  return out;
}

export interface WorkerPayloadInput {
  runId: string;
  files: File[];
  inspections?: readonly InspectResult[];
  plan: BookPlan;
  metadata: Omit<BookMetadata, 'cover'>;
  cover?: Blob | Uint8Array | null;
  encoder: EncoderChoice;
  ffmpeg?: { coreURL: string; wasmURL: string };
  codec?: string;
}

/** The worker message, built from primitives so postMessage can clone it. */
export function workerPayload(input: WorkerPayloadInput): ToWorker {
  const plan: BookPlan = {
    chapters: (input.plan?.chapters ?? []).map((chapter) => ({
      fileIndex: Number(chapter.fileIndex),
      title: typeof chapter.title === 'string' ? chapter.title : String(chapter.title ?? ''),
    })),
  };
  if (input.plan?.format) {
    plan.format = {
      sampleRate: input.plan.format.sampleRate,
      channels: input.plan.format.channels,
      bitrate: input.plan.format.bitrate,
    };
  }
  if (input.plan?.found) {
    plan.found = {
      runtimeLengthMs: Number(input.plan.found.runtimeLengthMs) || 0,
      brandIntroDurationMs: Number(input.plan.found.brandIntroDurationMs) || 0,
      brandOutroDurationMs: Number(input.plan.found.brandOutroDurationMs) || 0,
      chapters: (input.plan.found.chapters ?? []).map((chapter) => ({
        title: typeof chapter.title === 'string' ? chapter.title : String(chapter.title ?? ''),
        startSeconds: Number(chapter.startSeconds),
      })),
    };
  }
  const cover = input.cover instanceof Uint8Array ? input.cover.slice() : input.cover || undefined;
  const req: ToWorker = {
    type: 'build',
    runId: input.runId,
    files: input.files,
    plan,
    metadata: plainMetadata(input.metadata),
    encoder: input.encoder,
    ...(input.inspections ? { inspections: input.inspections.map(plainInspection) } : {}),
    ...(cover ? { cover } : {}),
    ...(input.ffmpeg ? { ffmpeg: { coreURL: String(input.ffmpeg.coreURL), wasmURL: String(input.ffmpeg.wasmURL) } } : {}),
    ...(input.codec ? { codec: input.codec } : {}),
  };
  return req;
}

/** Chrome can refuse getFile until a worker's sync handle is actually gone. */
async function openPayloadFile(name: string): Promise<File> {
  const dir = await tmpDir();
  const started = Date.now();
  let wait = 30;
  let last: unknown;
  for (;;) {
    try {
      return await (await dir.getFileHandle(name)).getFile();
    } catch (e) {
      const transient = (e as { name?: string })?.name === 'InvalidStateError' || (e as { name?: string })?.name === 'NoModificationAllowedError';
      if (!transient || Date.now() - started > 10_000) throw e;
      await new Promise((resolve) => setTimeout(resolve, wait));
      wait = Math.min(400, Math.floor(wait * 1.7));
    }
  }
}

/**
 * A second worker shares bindery-tmp/<runId>.cancel (readwrite-unsafe) so the
 * encode worker can see a cancel during synchronous ffmpeg and close its
 * payload handle. Terminating first leaves that handle locked for seconds.
 */
function openCancelFlag(runId: string): { signal(): void; close(): void } {
  const source = `
    let handle = null;
    let pending = false;
    const write = () => {
      if (!handle) { pending = true; return; }
      try { handle.write(new Uint8Array([1]), { at: 0 }); handle.flush(); } catch (e) {}
      try { handle.close(); } catch (e) {}
      handle = null;
    };
    self.onmessage = async (ev) => {
      if (ev.data && ev.data !== 'signal') {
        try {
          const root = await navigator.storage.getDirectory();
          const dir = await root.getDirectoryHandle('bindery-tmp', { create: true });
          const fh = await dir.getFileHandle(ev.data + '.cancel', { create: true });
          handle = await fh.createSyncAccessHandle({ mode: 'readwrite-unsafe' });
          if (pending) write();
        } catch (e) {}
        return;
      }
      write();
    };
  `;
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  let worker: Worker | null = null;
  try {
    worker = new Worker(url);
    worker.postMessage(runId);
  } catch {
    worker = null;
  }
  return {
    signal() {
      try { worker?.postMessage('signal'); } catch { /* ignore */ }
    },
    close() {
      try { worker?.terminate(); } catch { /* ignore */ }
      worker = null;
      URL.revokeObjectURL(url);
    },
  };
}

export function createPipeline(opts: PipelineOptions): Pipeline {
  let caps: Promise<Capabilities> | null = null;

  const capabilities = (): Promise<Capabilities> =>
    (caps ??= new Promise<Capabilities>((resolve, reject) => {
      let w: Worker;
      try {
        w = opts.createWorker();
      } catch (e) {
        reject(new BinderyError({ code: 'UNSUPPORTED_BROWSER', message: 'Could not start a module worker', detail: String(e) }));
        return;
      }
      w.onmessage = (ev: MessageEvent<FromWorker>) => {
        if (ev.data.type === 'caps') { resolve(ev.data.caps); w.terminate(); }
        else if (ev.data.type === 'error') { reject(new BinderyError(ev.data.error)); w.terminate(); }
      };
      w.onerror = (ev) => { reject(new BinderyError({ code: 'UNSUPPORTED_BROWSER', message: 'Worker failed to start', detail: ev.message })); w.terminate(); };
      w.postMessage({ type: 'caps' } satisfies ToWorker);
    }).catch((e) => { caps = null; throw e; }));

  const runCreate = async (o: CreateBookOptions): Promise<BookOutput> => {
    if (!o.files?.length) throw new BinderyError({ code: 'BAD_INPUT', message: 'No files' });
    if (o.signal?.aborted) throw new BinderyError({ code: 'CANCELLED', message: 'Cancelled' });
    const runId = newRunId();
    const release = await holdRunLock(runId);
    if (o.signal?.aborted) {
      release();
      throw new BinderyError({ code: 'CANCELLED', message: 'Cancelled' });
    }
    const flag = openCancelFlag(runId);
    if (o.signal?.aborted) {
      flag.close();
      release();
      throw new BinderyError({ code: 'CANCELLED', message: 'Cancelled' });
    }
    let worker: Worker;
    try {
      worker = opts.createWorker();
    } catch (e) {
      flag.close();
      release();
      throw new BinderyError({ code: 'UNSUPPORTED_BROWSER', message: 'Could not start a module worker', detail: String(e) });
    }

    return new Promise<BookOutput>((resolve, reject) => {
      let settled = false;
      let abortTimer: ReturnType<typeof setTimeout> | undefined;
      function onAbort(): void {
        if (settled) return;
        try { worker.postMessage({ type: 'cancel' } satisfies ToWorker); } catch { /* ignore */ }
        flag.signal();
        if (abortTimer !== undefined) return;
        // The flag stops the chunk. Terminate only if the worker never comes back.
        abortTimer = setTimeout(() => fail(new BinderyError({ code: 'CANCELLED', message: 'Cancelled' })), 800);
      }
      function fail(err: BinderyError): void {
        if (settled) return;
        settled = true;
        if (abortTimer !== undefined) clearTimeout(abortTimer);
        o.signal?.removeEventListener('abort', onAbort);
        flag.close();
        try { worker.terminate(); } catch { /* ignore */ }
        const pending = removePayload(runId).finally(release);
        if (err.code === 'CANCELLED') void pending.then(() => reject(err), () => reject(err));
        else {
          void pending;
          reject(err);
        }
      }

      worker.onerror = (ev) => fail(new BinderyError({ code: 'INTERNAL', message: 'Worker crashed', detail: ev.message }));
      worker.onmessage = async (ev: MessageEvent<FromWorker>) => {
        const m = ev.data;
        if (settled) return;
        if (m.type === 'progress') o.onProgress?.(m.progress);
        else if (m.type === 'rejected') o.onRejected?.(m.rejected);
        else if (m.type === 'error') fail(new BinderyError(m.error));
        else if (m.type === 'done') {
          if (abortTimer !== undefined) clearTimeout(abortTimer);
          o.signal?.removeEventListener('abort', onAbort);
          flag.close();
          worker.terminate();
          try {
            const payload = m.payload ?? await openPayloadFile(m.payloadName);
            if (settled) return;
            const filename = o.filename ?? outputFilename(o.metadata.title, o.metadata.author);
            const parts: BlobPart[] = [m.header as BlobPart, payload as BlobPart];
            const file = new File(parts, filename, { type: 'audio/mp4' });
            settled = true;
            let disposed = false;
            const s = m.summary;
            resolve({
              file, blob: file, filename,
              chapters: s.chapters, chapterFileIndex: s.chapterFileIndex, rejected: s.rejected, warnings: s.warnings,
              encoder: s.encoder, primingSource: s.primingSource, encoderDelay: s.encoderDelay, format: s.format, layout: s.layout, timings: s.timings,
              ...(s.chapterSource ? { chapterSource: s.chapterSource } : {}),
              dispose: async () => {
                if (disposed) return;
                disposed = true;
                if (!m.payload) await removePayload(runId);
                release();
              },
            });
          } catch (e) {
            fail(new BinderyError({ code: 'WRITE_FAILED', message: 'Could not open the finished temp file', detail: String(e) }));
          }
        }
      };
      if (o.signal?.aborted) onAbort();
      else o.signal?.addEventListener('abort', onAbort, { once: true });
      const req = workerPayload({
        runId, files: o.files, inspections: o.inspections, plan: o.plan, metadata: o.metadata,
        cover: o.cover, encoder: o.encoder ?? 'auto', ffmpeg: opts.ffmpeg, codec: o.codec,
      });
      try {
        worker.postMessage(req);
      } catch (e) {
        fail(toBinderyError(e));
      }
    });
  };

  const createBook = async (o: CreateBookOptions): Promise<BookOutput> => {
    try {
      return await runCreate(o);
    } catch (e) {
      const err = e instanceof BinderyError ? e : toBinderyError(e);
      // A WebCodecs crash kills the worker before the in-worker ffmpeg retry.
      if (err.message !== 'Worker crashed' || (o.encoder && o.encoder !== 'auto')) throw err;
      return runCreate({ ...o, encoder: 'ffmpeg' });
    }
  };

  return { capabilities, createBook };
}
