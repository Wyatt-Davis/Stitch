/**
 * BookPcmSource: the whole book as one synchronous stream of PCM at the
 * output format. Shared by both encoders (WebCodecs awaits between pulls; the
 * ffmpeg fallback pulls from inside its device read callback).
 *
 * Per file: decode from the first MPEG frame (inspect's `audioOffset`, which
 * skips ID3v2; mpg123's feed mode yields 0 samples behind a 20 MB tag),
 * downmix/upmix to the book layout, resample to the book rate, and count the
 * OUTPUT samples, which become the exact chapter starts.
 *
 * Downmix rule (see defaults.ts): a mono book only happens when every source
 * is mono or dual-mono, so stereo sources become (L+R)/2; a stereo book
 * duplicates mono sources into both channels.
 */
import { chunkBytesFor, type SyncFile, type SyncMp3Decoder } from './decode.ts';
import { Resampler } from './resample.ts';
import { checkDecoded, type FileRejection, type FileWarning, type InspectResult } from './inspect.ts';

function mixMono(planes: Float32Array[]): Float32Array {
  const left = planes[0];
  if (planes.length < 2) return left;
  const right = planes[1];
  const mono = new Float32Array(left.length);
  for (let i = 0; i < left.length; i += 1) mono[i] = 0.5 * (left[i] + right[i]);
  return mono;
}

/** Max MPEG audio frame size (Layer III, 320 kbps at 8 kHz, padded): completes a cut last frame. */
const ZERO_TAIL = new Uint8Array(2881);

export interface SourceFileInput {
  /** Index in the caller's original file list (reported back in rejected/warnings). */
  fileIndex: number;
  file: SyncFile;
  inspect: Pick<InspectResult, 'mpeg' | 'expectedDurationSeconds' | 'code' | 'detail' | 'durationEstimate' | 'audioOffset' | 'audioEnd'>;
}

export interface FileDecodeStats {
  fileIndex: number;
  name: string;
  /** Output samples (book rate) this file contributed. 0 = rejected as BAD_FILE. */
  outputSamples: number;
  sourceSampleRate: number;
  decodedSourceSamples: number;
  decoderErrors: number;
}

export class BookPcmSource {
  readonly stats: FileDecodeStats[] = [];
  readonly rejected: FileRejection[] = [];
  readonly warnings: FileWarning[] = [];
  /** Output samples emitted so far. */
  outputSamples = 0;
  /** Index into `inputs` of the file being decoded (inputs.length when done). */
  current = -1;

  private pos = 0;
  private end = 0;
  private chunk = 0;
  private resampler: Resampler | null = null;
  private srcRate = 0;
  private srcMono = false;
  private st: FileDecodeStats | null = null;
  private lastErrorNearEnd = false;
  private padded = false;

  constructor(
    private readonly inputs: readonly SourceFileInput[],
    private readonly out: { sampleRate: number; channels: 1 | 2 },
    private readonly decoder: SyncMp3Decoder,
    private readonly hooks: { onFileStart?(inputIdx: number): void; onFileEnd?(s: FileDecodeStats): void; onOutput?(mono: Float32Array): void } = {},
  ) {}

  /** Next block of planes at the output format (non-empty), or null at the end of the book. */
  next(): Float32Array[] | null {
    for (;;) {
      if (!this.st) {
        if (this.current + 1 >= this.inputs.length) {
          this.current = this.inputs.length;
          return null;
        }
        this.startFile(++this.current);
      }
      const planes = this.pull();
      if (planes && planes.length && planes[0].length) {
        this.st!.outputSamples += planes[0].length;
        this.outputSamples += planes[0].length;
        this.hooks.onOutput?.(mixMono(planes));
        return planes;
      }
      if (!planes) this.endFile();
    }
  }

  /** Seconds of output emitted, for progress. */
  get outputSeconds(): number {
    return this.outputSamples / this.out.sampleRate;
  }

  private startFile(i: number): void {
    const { file, inspect, fileIndex } = this.inputs[i];
    this.decoder.resetSync();
    // Decode only the audio region: skipping ID3v2 matters (mpg123 feed mode yields
    // nothing behind a 20 MB tag) and dropping trailers avoids spurious errors.
    this.pos = Math.min(inspect.audioOffset ?? 0, file.size);
    this.end = Math.max(this.pos, Math.min(inspect.audioEnd ?? file.size, file.size));
    this.chunk = chunkBytesFor(inspect.mpeg?.averageBitrateKbps ?? inspect.mpeg?.bitrateKbps);
    this.srcRate = 0;
    this.srcMono = inspect.mpeg?.channels === 1;
    this.resampler = null;
    this.lastErrorNearEnd = false;
    this.padded = false;
    this.st = { fileIndex, name: file.name, outputSamples: 0, sourceSampleRate: 0, decodedSourceSamples: 0, decoderErrors: 0 };
    this.hooks.onFileStart?.(i);
  }

  /** One read+decode step. Returns planes (possibly empty) or null when the file is exhausted. */
  private pull(): Float32Array[] | null {
    const st = this.st!;
    if (this.pos >= this.end) {
      if (!this.padded) {
        // A file cut mid-frame: feed zeros so mpg123 decodes the partial last
        // frame like ffmpeg does (keeps chapter starts identical to ffmpeg's
        // durations). Complete files decode nothing extra (tested).
        this.padded = true;
        const d = this.decoder.decode(ZERO_TAIL);
        if (d.samples && this.srcRate) {
          st.decodedSourceSamples += d.samples;
          const planes = this.layout(d.left.subarray(0, d.samples), d.right.subarray(0, d.samples));
          return this.resampler ? this.resampler.process(planes) : planes;
        }
      }
      if (this.resampler) {
        const tail = this.resampler.flush();
        this.resampler = null;
        if (tail[0].length) return tail;
      }
      return null;
    }
    const next = Math.min(this.end, this.pos + this.chunk);
    let bytes: Uint8Array;
    try {
      bytes = this.inputs[this.current].file.readSync(this.pos, next);
    } catch {
      // Unreadable mid-way (file moved/changed): stop this file here.
      st.decoderErrors++;
      this.lastErrorNearEnd = true;
      this.pos = this.end;
      return [];
    }
    if (bytes.length === 0) {
      this.pos = this.end;
      return [];
    }
    this.pos += bytes.length;
    const d = this.decoder.decode(bytes);
    st.decoderErrors += d.errors;
    if (d.errors && this.pos >= this.end) this.lastErrorNearEnd = true;
    if (!d.samples) return [];
    if (!this.srcRate) {
      this.srcRate = d.sampleRate;
      st.sourceSampleRate = d.sampleRate;
      if (d.sampleRate !== this.out.sampleRate) this.resampler = new Resampler(d.sampleRate, this.out.sampleRate, this.out.channels);
    }
    st.decodedSourceSamples += d.samples;
    const planes = this.layout(d.left.subarray(0, d.samples), d.right.subarray(0, d.samples));
    return this.resampler ? this.resampler.process(planes) : planes;
  }

  private layout(l: Float32Array, r: Float32Array): Float32Array[] {
    if (this.out.channels === 2) return this.srcMono ? [l, l.slice()] : [l, r];
    if (this.srcMono) return [l];
    const m = new Float32Array(l.length);
    for (let i = 0; i < l.length; i++) m[i] = 0.5 * (l[i] + r[i]);
    return [m];
  }

  private endFile(): void {
    const st = this.st!;
    const inp = this.inputs[this.current];
    this.st = null;
    this.stats.push(st);
    if (st.outputSamples === 0) {
      this.rejected.push({
        fileIndex: st.fileIndex, name: st.name, code: 'BAD_FILE',
        detail: st.decoderErrors ? `no audio could be decoded (${st.decoderErrors} decoder errors)` : 'no audio could be decoded',
      });
    } else {
      const secs = st.decodedSourceSamples / (st.sourceSampleRate || this.out.sampleRate);
      for (const w of checkDecoded(inp.inspect, secs, { decoderErrors: st.decoderErrors, errorNearEnd: this.lastErrorNearEnd }))
        this.warnings.push({ fileIndex: st.fileIndex, name: st.name, ...w });
    }
    this.hooks.onFileEnd?.(st);
  }
}
