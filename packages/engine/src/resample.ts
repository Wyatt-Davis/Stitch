/**
 * Streaming windowed-sinc resampler (Kaiser window, ~-90 dB stopband).
 *
 * Bandlimited interpolation evaluated at exact rational positions
 * t_k = k * inRate / outRate (integer math, so no drift over 20+ hours). The
 * kernel is tabulated at 512 phases per input sample with linear interpolation
 * between phases. Cutoff = 0.47 x the lower of the two rates (transition band
 * ends at that rate's Nyquist), 24 zero crossings each side.
 *
 * Output length is exactly round(inputLength * outRate / inRate) after flush().
 */

const PHASES = 512;
const ZERO_CROSSINGS = 24;
const KAISER_BETA = 8.6;
const ROLLOFF = 0.94;

function besselI0(x: number): number {
  let sum = 1, term = 1;
  const q = (x * x) / 4;
  for (let k = 1; k < 64; k++) {
    term *= q / (k * k);
    sum += term;
    if (term < 1e-12 * sum) break;
  }
  return sum;
}

export class Resampler {
  readonly inRate: number;
  readonly outRate: number;
  readonly channels: number;
  /** Half kernel length in input samples. */
  private readonly half: number;
  private readonly table: Float32Array;
  /** Input history per channel; buf[0] is absolute input index `base`. */
  private bufs: Float32Array[];
  private len = 0;
  private base: number;
  /** Absolute input samples received. */
  private received = 0;
  /** Output samples produced so far. */
  private produced = 0;
  private flushed = false;

  constructor(inRate: number, outRate: number, channels: number) {
    if (!(inRate > 0 && outRate > 0 && Number.isInteger(inRate) && Number.isInteger(outRate))) throw new RangeError('rates must be positive integers');
    this.inRate = inRate;
    this.outRate = outRate;
    this.channels = channels;
    // cutoff in cycles per input sample
    const fc = 0.5 * Math.min(1, outRate / inRate) * ROLLOFF;
    this.half = Math.ceil(ZERO_CROSSINGS / (2 * fc));
    const n = this.half * PHASES + 2;
    this.table = new Float32Array(n);
    const i0b = besselI0(KAISER_BETA);
    for (let i = 0; i < n; i++) {
      const t = i / PHASES;
      const x = 2 * fc * t;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const r = t / this.half;
      const w = r >= 1 ? 0 : besselI0(KAISER_BETA * Math.sqrt(1 - r * r)) / i0b;
      this.table[i] = 2 * fc * sinc * w;
    }
    // History starts with `half` zeros before input sample 0.
    this.bufs = Array.from({ length: channels }, () => new Float32Array(Math.max(4096, this.half * 4)));
    this.len = this.half;
    this.base = -this.half;
  }

  /** Total output samples that flush() will have produced for `inputSamples` input samples. */
  static outputLength(inputSamples: number, inRate: number, outRate: number): number {
    return Math.round((inputSamples * outRate) / inRate);
  }

  /** Feed planar input (one Float32Array per channel, equal lengths). Returns the output available so far. */
  process(input: readonly Float32Array[]): Float32Array[] {
    if (this.flushed) throw new Error('Resampler already flushed');
    const n = input[0]?.length ?? 0;
    this.append(input, n);
    this.received += n;
    return this.produce(false);
  }

  /** Signal end of input; returns the remaining output (zero-padded tail). */
  flush(): Float32Array[] {
    if (this.flushed) return this.bufs.map(() => new Float32Array(0));
    this.flushed = true;
    const pad = Array.from({ length: this.channels }, () => new Float32Array(this.half + 2));
    this.append(pad, this.half + 2);
    return this.produce(true);
  }

  private append(input: readonly Float32Array[], n: number): void {
    if (this.len + n > this.bufs[0].length) {
      const size = Math.max(this.bufs[0].length * 2, this.len + n);
      this.bufs = this.bufs.map((b) => { const nb = new Float32Array(size); nb.set(b.subarray(0, this.len)); return nb; });
    }
    for (let c = 0; c < this.channels; c++) this.bufs[c].set(input[c].subarray(0, n), this.len);
    this.len += n;
  }

  private produce(final: boolean): Float32Array[] {
    const { inRate, outRate, half, table } = this;
    const target = final ? Resampler.outputLength(this.received, inRate, outRate) : Infinity;
    // Last absolute input index available (exclusive) for a full kernel.
    const avail = this.base + this.len;
    // Largest k with t_k + half < avail  ->  k*inRate/outRate < avail - half
    let kEnd = Math.floor(((avail - half - 1) * outRate) / inRate) + 1;
    if (final) kEnd = target;
    kEnd = Math.min(kEnd, target);
    const count = Math.max(0, kEnd - this.produced);
    const out = Array.from({ length: this.channels }, () => new Float32Array(count));
    for (let j = 0; j < count; j++) {
      const k = this.produced + j;
      // t = k * inRate / outRate as integer part + fraction (exact)
      const num = k * inRate;
      const ti = Math.floor(num / outRate);
      const frac = (num - ti * outRate) / outRate;
      const first = ti - half + 1; // absolute index of first tap
      for (let c = 0; c < this.channels; c++) {
        const b = this.bufs[c];
        let acc = 0;
        let idx = first - this.base;
        for (let tap = first; tap <= ti + half; tap++, idx++) {
          if (idx < 0 || idx >= this.len) continue;
          const d = Math.abs(tap - ti - frac) * PHASES;
          const di = d | 0;
          if (di >= table.length - 1) continue;
          const h = table[di] + (table[di + 1] - table[di]) * (d - di);
          acc += b[idx] * h;
        }
        out[c][j] = acc;
      }
    }
    this.produced += count;
    // Drop history no longer needed by the next output.
    const nextT = Math.floor((this.produced * inRate) / outRate);
    const keepFrom = nextT - half - 1;
    const drop = keepFrom - this.base;
    if (drop > 65536) {
      for (let c = 0; c < this.channels; c++) this.bufs[c].copyWithin(0, drop, this.len);
      this.len -= drop;
      this.base += drop;
    }
    return out;
  }
}
