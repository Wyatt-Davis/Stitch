/**
 * Fallback AAC encoder: ffmpeg's native AAC encoder compiled to wasm
 * (@ffmpeg/core 0.12, single-thread build: no SharedArrayBuffer, no COOP/COEP).
 *
 * The whole book is ONE `ffmpeg -f f32le -i /dev/bindery-pcm ... -f adts
 * /dev/bindery-aac` run. Both paths are Emscripten character devices:
 * ffmpeg's reads call `pull()` synchronously (decode + resample happen inside
 * the read callback) and its 256 KB output writes are parsed as ADTS and
 * handed to `onFrame` (which writes to the OPFS sync handle). Nothing large
 * is ever held in wasm memory, and the encode is truly continuous, so it is
 * gapless and identical to a single-pass file encode (byte-for-byte, tested).
 *
 * Why not segments: separate ffmpeg runs restart rate control and block
 * switching; measured seams had local error bursts up to 87x the single-pass
 * level 5-8 frames after the cut, and no overlap size fixed it reliably.
 *
 * This needs a synchronous file reader (FileReaderSync in the worker).
 * Output: raw AAC frames (ADTS stripped), encoderDelay 1024.
 */
import { parseAdts, buildAudioSpecificConfig } from './aac.ts';
import { BinderyError } from './errors.ts';
import { now, type BookEncoder, type EncodedStreamInfo, type EncoderConfig, type FrameCallback, type PcmPull } from './encoder.ts';

interface FsStream { [k: string]: unknown }
interface DeviceOps {
  open(s: FsStream): void;
  close(s: FsStream): void;
  read(s: FsStream, buf: Int8Array | Uint8Array, off: number, len: number, pos: number): number;
  write(s: FsStream, buf: Int8Array | Uint8Array, off: number, len: number, pos: number): number;
}

/** The subset of the @ffmpeg/core module we use. */
export interface FfmpegCore {
  FS: {
    writeFile(path: string, data: Uint8Array): void;
    readFile(path: string): Uint8Array;
    unlink(path: string): void;
    makedev(major: number, minor: number): number;
    registerDevice(dev: number, ops: DeviceOps): void;
    mkdev(path: string, dev: number): void;
    analyzePath?(path: string): { exists: boolean };
  };
  exec(...args: string[]): number;
  ret: number;
  reset(): void;
  setLogger(fn: (e: { type: string; message: string }) => void): void;
}

/** ffmpeg's AAC encoder always primes with exactly one frame. */
export const FFMPEG_AAC_PRIMING = 1024;
const PCM_DEV = '/dev/bindery-pcm';
const AAC_DEV = '/dev/bindery-aac';

export class FfmpegBookEncoder implements BookEncoder {
  readonly kind = 'ffmpeg' as const;
  readonly primingSource = 'ffmpeg-fixed';
  encodeMs = 0;
  private log: string[] = [];
  private static devicesReady = new WeakSet<object>();
  private pull: PcmPull | null = null;
  private onFrame: FrameCallback | null = null;
  private pending: Uint8Array = new Uint8Array(0);
  private pendingOff = 0;
  private adtsBuf = new Uint8Array(0);
  private error: unknown = null;
  private readonly info: EncodedStreamInfo;
  private closed = false;

  constructor(private readonly core: FfmpegCore, private readonly cfg: EncoderConfig) {
    this.info = { asc: buildAudioSpecificConfig(cfg.sampleRate, cfg.channels), encoderDelay: FFMPEG_AAC_PRIMING };
    core.setLogger((e) => {
      this.log.push(e.message);
      if (this.log.length > 50) this.log.shift();
    });
    this.installDevices();
  }

  private installDevices(): void {
    if (FfmpegBookEncoder.devicesReady.has(this.core)) {
      (this.core as unknown as { __binderyEncoder: FfmpegBookEncoder }).__binderyEncoder = this;
      return;
    }
    const FS = this.core.FS;
    const holder = this.core as unknown as { __binderyEncoder: FfmpegBookEncoder };
    holder.__binderyEncoder = this;
    const ops: DeviceOps = {
      open: (s) => { s.seekable = false; },
      close: () => {},
      read: (_s, buf, off, len) => holder.__binderyEncoder.devRead(buf, off, len),
      write: (_s, buf, off, len) => holder.__binderyEncoder.devWrite(buf, off, len),
    };
    const dev = FS.makedev(97, 0);
    FS.registerDevice(dev, ops);
    FS.mkdev(PCM_DEV, dev);
    FS.mkdev(AAC_DEV, dev);
    FfmpegBookEncoder.devicesReady.add(this.core);
  }

  /** Called by ffmpeg (inside exec) for input bytes. Returns 0 at end of book. */
  private devRead(buf: Int8Array | Uint8Array, off: number, len: number): number {
    if (this.error || this.closed) return 0;
    try {
      while (this.pendingOff >= this.pending.length) {
        const planes = this.pull!();
        if (!planes) return 0;
        this.pending = interleave(planes, this.cfg.channels);
        this.pendingOff = 0;
      }
      const n = Math.min(len, this.pending.length - this.pendingOff);
      new Uint8Array(buf.buffer, buf.byteOffset + off, n).set(this.pending.subarray(this.pendingOff, this.pendingOff + n));
      this.pendingOff += n;
      return n;
    } catch (e) {
      // Errors from decoding/reading surface after exec returns.
      this.error = e;
      return 0;
    }
  }

  /** Called by ffmpeg (inside exec) with ADTS output. */
  private devWrite(buf: Int8Array | Uint8Array, off: number, len: number): number {
    if (this.error) return len;
    try {
      // Emscripten hands us HEAP8 (signed); view the same bytes unsigned.
      const chunk = new Uint8Array(buf.buffer, buf.byteOffset + off, len);
      let data: Uint8Array;
      if (this.adtsBuf.length) {
        data = new Uint8Array(this.adtsBuf.length + len);
        data.set(this.adtsBuf);
        data.set(chunk, this.adtsBuf.length);
      } else data = chunk;
      const state = { consumed: 0 };
      for (const f of parseAdts(data, state)) {
        if (f.sampleRate !== this.cfg.sampleRate || f.channels !== this.cfg.channels) throw new Error('unexpected ADTS stream format');
        this.onFrame!(f.data, this.info);
      }
      this.adtsBuf = data.slice(state.consumed);
    } catch (e) {
      this.error = e;
    }
    return len;
  }

  async run(pull: PcmPull, onFrame: FrameCallback): Promise<EncodedStreamInfo> {
    this.pull = pull;
    this.onFrame = onFrame;
    const t0 = now();
    let threw: unknown = null;
    try {
      this.core.exec(
        '-hide_banner', '-loglevel', 'error',
        '-f', 'f32le', '-ar', String(this.cfg.sampleRate), '-ac', String(this.cfg.channels), '-i', PCM_DEV,
        '-c:a', 'aac', '-b:a', String(this.cfg.bitrate), '-f', 'adts', '-y', AAC_DEV,
      );
    } catch (e) {
      threw = e;
    }
    const ret = this.core.ret;
    this.core.reset();
    this.encodeMs += now() - t0;
    if (this.error) throw this.error;
    if (this.closed) throw new BinderyError({ code: 'CANCELLED', message: 'Cancelled' });
    if (threw || ret !== 0)
      throw new BinderyError({ code: 'ENCODER_FAILED', message: `ffmpeg failed (${ret})`, detail: `${threw ? String((threw as Error)?.message ?? threw) + '\n' : ''}${this.log.join('\n')}` });
    if (this.adtsBuf.length) throw new BinderyError({ code: 'ENCODER_FAILED', message: `${this.adtsBuf.length} trailing bytes of incomplete ADTS` });
    return this.info;
  }

  close(): void {
    this.closed = true;
  }
}

function interleave(planes: readonly Float32Array[], channels: number): Uint8Array {
  if (channels === 1) {
    const p = planes[0];
    return new Uint8Array(p.buffer, p.byteOffset, p.byteLength);
  }
  const l = planes[0], r = planes[1] ?? planes[0];
  const out = new Float32Array(l.length * 2);
  for (let i = 0; i < l.length; i++) {
    out[2 * i] = l[i];
    out[2 * i + 1] = r[i];
  }
  return new Uint8Array(out.buffer);
}

/**
 * Load @ffmpeg/core inside a worker. `coreURL` is the ESM ffmpeg-core.js,
 * `wasmURL` the 32 MB ffmpeg-core.wasm (both served by the app; see README).
 */
export async function loadFfmpegCore(coreURL: string, wasmURL: string): Promise<FfmpegCore> {
  try {
    const mod = (await import(/* @vite-ignore */ coreURL)) as { default: (opts: object) => Promise<FfmpegCore> };
    return await mod.default({
      // @ffmpeg/core resolves its wasm through this hash-encoded URL (same trick as @ffmpeg/ffmpeg).
      mainScriptUrlOrBlob: `${coreURL}#${btoa(JSON.stringify({ wasmURL, workerURL: '' }))}`,
    });
  } catch (e) {
    throw new BinderyError({ code: 'ENCODER_LOAD_FAILED', message: 'Could not load the fallback AAC encoder', detail: String((e as Error)?.message ?? e) });
  }
}
