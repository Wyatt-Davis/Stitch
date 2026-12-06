/**
 * Synchronous MP3 decoding with mpg123-decoder (pinned 1.0.3).
 *
 * Why synchronous: the ffmpeg fallback runs ONE continuous encode inside
 * `core.exec()`, which pulls PCM through an Emscripten device callback. That
 * callback cannot await, so file reads (FileReaderSync in the worker,
 * fs.readSync in Node) and decoding must be synchronous. MPEGDecoder.decode()
 * already is; its reset() is not (it re-instantiates wasm), so `resetSync()`
 * recreates only the decoder handle inside the same wasm instance. That pokes
 * at MPEGDecoder internals; test/unit/decode.test.ts guards it.
 *
 * Gapless (LAME delay/padding) trimming is done by mpg123 itself
 * (enableGapless); its output length matches ffmpeg's on every fixture.
 */
import { MPEGDecoder } from 'mpg123-decoder';

/** A file that can be read synchronously by byte range. */
export interface SyncFile {
  readonly name: string;
  readonly size: number;
  /** Bytes [start, end). May return fewer bytes only at end of file. */
  readSync(start: number, end: number): Uint8Array;
}

/** Wrap a browser File/Blob with FileReaderSync (dedicated workers only). */
export function fileReaderSyncFile(file: { name?: string; size: number; slice(a: number, b: number): unknown }): SyncFile {
  const FRS = (globalThis as unknown as { FileReaderSync?: new () => { readAsArrayBuffer(b: unknown): ArrayBuffer } }).FileReaderSync;
  if (!FRS) throw new Error('FileReaderSync is not available (must run in a dedicated worker)');
  const reader = new FRS();
  return {
    name: file.name ?? '',
    size: file.size,
    readSync: (start, end) => new Uint8Array(reader.readAsArrayBuffer(file.slice(start, end))),
  };
}

export interface DecodedChunk {
  /** Always two planes (mpg123 output); for mono sources both are identical. */
  left: Float32Array;
  right: Float32Array;
  samples: number;
  sampleRate: number;
  /** Decoder errors (corrupt frames skipped) in this chunk. */
  errors: number;
}

interface Internals {
  _common: { wasm: Record<string, (...a: number[]) => number>; allocateTypedArray(n: number, t: typeof Uint32Array): { ptr: number; buf: Uint32Array } };
  _decoder: number;
  _inputBytes: number;
  _outputSamples: number;
  _frameNumber: number;
  _sampleRate: number;
}

export class SyncMp3Decoder {
  private dec: MPEGDecoder;
  private handlePtr: { ptr: number; buf: Uint32Array } | null = null;
  private constructor(dec: MPEGDecoder) {
    this.dec = dec;
  }

  static async create(): Promise<SyncMp3Decoder> {
    const dec = new MPEGDecoder({ enableGapless: true });
    await dec.ready;
    const d = new SyncMp3Decoder(dec);
    // Silence the library's console.error per corrupt frame; we count them instead.
    return d;
  }

  /** Start a new stream (next file) without leaving the current task. */
  resetSync(): void {
    const i = this.dec as unknown as Internals;
    const wasm = i._common.wasm;
    wasm.mpeg_frame_decoder_destroy(i._decoder);
    this.handlePtr ??= i._common.allocateTypedArray(1, Uint32Array);
    const err = wasm.mpeg_frame_decoder_create(this.handlePtr.ptr, 1);
    if (err) throw new Error(`mpg123 decoder create failed (${err})`);
    i._decoder = this.handlePtr.buf[0];
    i._inputBytes = 0;
    i._outputSamples = 0;
    i._frameNumber = 0;
    i._sampleRate = 0;
  }

  decode(bytes: Uint8Array): DecodedChunk {
    const origErr = console.error;
    console.error = () => {};
    try {
      const r = this.dec.decode(bytes);
      const [left, right] = r.channelData;
      return {
        left: left ?? new Float32Array(0),
        right: right ?? left ?? new Float32Array(0),
        samples: r.samplesDecoded,
        sampleRate: r.sampleRate,
        errors: r.errors.length,
      };
    } finally {
      console.error = origErr;
    }
  }

  free(): void {
    this.dec.free();
  }
}

/** Read size scaled to ~20 s of audio (keeps decoded memory flat), 16 KB..1 MB. */
export function chunkBytesFor(bitrateKbps: number | undefined): number {
  const kbps = bitrateKbps && bitrateKbps > 0 ? bitrateKbps : 128;
  return Math.max(16 << 10, Math.min(1 << 20, Math.round((kbps * 1000 * 20) / 8)));
}
