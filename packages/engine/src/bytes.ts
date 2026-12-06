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
