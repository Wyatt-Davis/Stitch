/**
 * Dedicated module worker: create it with
 *   new Worker(new URL('@bindery/engine/worker', import.meta.url), { type: 'module' })
 * (src/vite.ts does this). All heavy work happens here: inspection,
 * decoding (mpg123), resampling, AAC encoding, writing to OPFS.
 */
import { buildBook, runWithEncoderFallback } from './build.ts';
import { fileReaderSyncFile, SyncMp3Decoder } from './decode.ts';
import { FfmpegBookEncoder, loadFfmpegCore } from './encode-ffmpeg.ts';
import { WebCodecsBookEncoder, webCodecsSupported } from './encode-webcodecs.ts';
import { BinderyError, toBinderyError } from './errors.ts';
import { inspectFiles } from './inspect.ts';
import { prepareCover } from './ingest.ts';
import { availableBytes, cancelName, cleanupOrphans, payloadName, tmpDir } from './opfs.ts';
import { BufferedSink, MemorySink, OpfsSink, type SyncAccessHandleLike } from './sink.ts';
import type { BookEncoder, EncoderConfig } from './encoder.ts';
import type { BuildRequest, Capabilities, FromWorker, ToWorker } from './protocol.ts';
import type { CoverArt } from './mp4writer.ts';

const post = (m: FromWorker, transfer: Transferable[] = []): void => (self as unknown as Worker).postMessage(m, transfer);

async function capabilities(codec = 'mp4a.40.2'): Promise<Capabilities> {
  const g = globalThis as unknown as Record<string, unknown>;
  const webCodecs = typeof g.AudioEncoder === 'function';
  const fastPath = webCodecs && (await webCodecsSupported({ sampleRate: 44100, channels: 1, bitrate: 64000 }, codec));
  const opus = webCodecs && (await webCodecsSupported({ sampleRate: 48000, channels: 1, bitrate: 64000 }, 'opus'));
  let aacDecode = false;
  try {
    aacDecode = typeof g.AudioDecoder === 'function' && !!(await AudioDecoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 44100, numberOfChannels: 1 })).supported;
  } catch { /* no */ }
  let opfs = false;
  try {
    const d = await tmpDir();
    const fh = await d.getFileHandle('.probe', { create: true });
    const h = await (fh as FileSystemFileHandle & { createSyncAccessHandle(): Promise<{ close(): void }> }).createSyncAccessHandle();
    h.close();
    await d.removeEntry('.probe');
    opfs = true;
  } catch { /* no */ }
  const fallback = typeof WebAssembly === 'object' && typeof g.FileReaderSync === 'function';
  return { fastPath, fallback, opfs, detail: { webCodecs, opus, aacDecode, locks: !!(navigator as Navigator & { locks?: unknown }).locks, userAgent: navigator.userAgent } };
}

async function coverArt(c: BuildRequest['cover']): Promise<CoverArt | undefined> {
  if (!c) return undefined;
  const bytes = c instanceof Uint8Array ? c : new Uint8Array(await c.arrayBuffer());
  try {
    return await prepareCover(bytes);
  } catch (e) {
    throw new BinderyError({ code: 'BAD_INPUT', message: 'The cover image could not be read', detail: String((e as Error)?.message ?? e) });
  }
}

let cancelRequested = false;

type CancelHandle = {
  read(buffer: Uint8Array, options?: { at?: number }): number;
  close(): void;
};

async function build(req: BuildRequest): Promise<void> {
  let handle: (SyncAccessHandleLike & { close(): void }) | null = null;
  let cancelHandle: CancelHandle | null = null;
  const closeHandles = (): void => {
    try { handle?.close(); } catch { /* ignore */ }
    handle = null;
    try { cancelHandle?.close(); } catch { /* ignore */ }
    cancelHandle = null;
  };
  const cancelledNow = (): boolean => {
    if (cancelRequested) {
      closeHandles();
      return true;
    }
    const flag = cancelHandle;
    if (!flag) return false;
    const buf = new Uint8Array(1);
    try {
      const n = flag.read(buf, { at: 0 });
      if (n > 0 && buf[0] === 1) cancelRequested = true;
    } catch {
      return cancelRequested;
    }
    if (!cancelRequested) return false;
    closeHandles();
    return true;
  };
  const cancelled = (): void => {
    if (cancelledNow()) throw new BinderyError({ code: 'CANCELLED', message: 'Cancelled' });
  };
  try {
    const dir = await tmpDir();
    const cf = await dir.getFileHandle(cancelName(req.runId), { create: true });
    const open = cf as FileSystemFileHandle & { createSyncAccessHandle(options?: { mode?: string }): Promise<CancelHandle> };
    try {
      cancelHandle = await open.createSyncAccessHandle({ mode: 'readwrite-unsafe' });
    } catch {
      cancelHandle = await open.createSyncAccessHandle().catch(() => null);
    }
  } catch { /* no OPFS: cancel falls back to the message */ }
  cancelled();
  await cleanupOrphans(req.runId).catch(() => []);
  cancelled();
  if (typeof (globalThis as unknown as { FileReaderSync?: unknown }).FileReaderSync !== 'function')
    throw new BinderyError({ code: 'UNSUPPORTED_BROWSER', message: 'FileReaderSync is unavailable' });

  const inspections = req.inspections ?? (await inspectFiles(req.files));
  cancelled();
  const files = req.files.map(fileReaderSyncFile);
  const cover = await coverArt(req.cover);
  cancelled();
  const metadata = { ...req.metadata, ...(cover ? { cover } : {}) };

  let memory: MemorySink | null = null;
  let finished = false;
  const once = async (memoryOnly: boolean): Promise<void> => {
    memory = null;
    if (!memoryOnly) {
      try {
        const dir = await tmpDir();
        const fh = await dir.getFileHandle(payloadName(req.runId), { create: true });
        handle = await (fh as FileSystemFileHandle & { createSyncAccessHandle(): Promise<SyncAccessHandleLike & { close(): void }> }).createSyncAccessHandle();
      } catch {
        // file:// pages cannot use OPFS. The page reads `payload` instead of the temp file.
        memory = new MemorySink();
      }
    } else {
      memory = new MemorySink();
    }
    cancelled();
    let sink = new BufferedSink(memory ?? new OpfsSink(handle!), 1 << 20);
    let decoder = await SyncMp3Decoder.create();
    cancelled();
    let fastUsed = false;

    const createEncoder = (which: 'webcodecs' | 'ffmpeg') => async (cfg: EncoderConfig): Promise<BookEncoder> => {
      if (which === 'webcodecs' && (await webCodecsSupported(cfg, req.codec))) {
        fastUsed = true;
        return WebCodecsBookEncoder.create(cfg, req.codec ? { codec: req.codec } : {});
      }
      if (which === 'webcodecs' && req.encoder === 'webcodecs')
        throw new BinderyError({ code: 'UNSUPPORTED_BROWSER', message: 'WebCodecs AAC encoding is not supported here' });
      if (!req.ffmpeg) throw new BinderyError({ code: 'ENCODER_LOAD_FAILED', message: 'No ffmpeg core URLs were given for the fallback encoder' });
      const core = await loadFfmpegCore(req.ffmpeg.coreURL, req.ffmpeg.wasmURL);
      return new FfmpegBookEncoder(core, cfg);
    };

    const result = await runWithEncoderFallback({
      allowFallback: req.encoder !== 'ffmpeg' && !!req.ffmpeg,
      usedFast: () => fastUsed,
      discard: async () => {
        try { decoder.free(); } catch { /* ignore */ }
        decoder = await SyncMp3Decoder.create();
        fastUsed = false;
        if (memory) {
          memory = new MemorySink();
          sink = new BufferedSink(memory, 1 << 20);
        } else if (handle) {
          sink = new BufferedSink(new OpfsSink(handle), 1 << 20);
        }
      },
      run: (which) => buildBook({
        files, inspections, plan: req.plan, metadata, decoder, sink,
        onProgress: (progress) => post({ type: 'progress', progress }),
        onRejected: (rejected) => post({ type: 'rejected', rejected }),
        checkSpace: memoryOnly ? undefined : async (bytes) => {
          const free = await availableBytes();
          if (free !== null && free < bytes)
            throw new BinderyError({ code: 'NO_SPACE', message: 'Not enough storage space', detail: `need ${bytes} bytes, ${free} available` });
        },
        createEncoder: createEncoder(which),
        isCancelled: () => cancelledNow(),
      }),
    });
    cancelled();
    sink.flush();
    handle?.close();
    handle = null;
    decoder.free();
    const { header, ...summary } = result;
    const payload = memory?.toBytes();
    const transfer: Transferable[] = [header.buffer];
    if (payload) transfer.push(payload.buffer);
    post({ type: 'done', header, summary, payloadName: payloadName(req.runId), ...(payload ? { payload } : {}) }, transfer);
    finished = true;
  };
  try {
    try {
      await once(false);
    } catch (e) {
      const err = toBinderyError(e);
      closeHandles();
      // A bogus OPFS write count (or a short write) must not fail a book that
      // fits in memory. A real space check still reports NO_SPACE as-is.
      const writePath = err.code === 'WRITE_FAILED' || (err.code === 'NO_SPACE' && (err.detail ?? '').startsWith('write returned'));
      if (cancelRequested || !writePath) throw err;
      await once(true);
    }
  } finally {
    const drop = cancelRequested && !finished;
    closeHandles();
    if (drop) {
      try { await (await tmpDir()).removeEntry(payloadName(req.runId)); } catch { /* already gone or no OPFS */ }
    }
  }
}

self.onmessage = async (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  if (m.type === 'cancel') {
    cancelRequested = true;
    return;
  }
  try {
    if (m.type === 'caps') post({ type: 'caps', caps: await capabilities(m.codec) });
    else if (m.type === 'build') await build(m);
  } catch (e) {
    post({ type: 'error', error: toBinderyError(e).toJSON() });
  }
};
