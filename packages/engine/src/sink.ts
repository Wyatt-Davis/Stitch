/**
 * Byte sinks: where the M4BWriter streams encoded audio payload.
 *
 * The writer never holds audio in memory. It hands each encoded frame to a
 * sink, and at the end appends the (tiny) chapter text samples. The final
 * file is `[header returned by finalize()] + [everything written to the sink]`.
 */
import { BinderyError } from './errors.ts';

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
    // Chrome's sync access handle mishandles views (a subarray of a larger
    // buffer) and, at the quota boundary, returns 0xfffffff8 instead of
    // throwing. Pack the bytes and treat an impossible count as no space.
    const packed = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
    let off = 0;
    while (off < packed.length) {
      const chunk = off === 0 ? packed : packed.subarray(off).slice();
      const n = this.handle.write(chunk, { at: this.position });
      if (!Number.isFinite(n) || n <= 0 || n > chunk.length) {
        throw new BinderyError({
          code: 'NO_SPACE',
          message: 'Not enough storage space',
          detail: `write returned ${n} for ${chunk.length} bytes at ${this.position}`,
        });
      }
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
