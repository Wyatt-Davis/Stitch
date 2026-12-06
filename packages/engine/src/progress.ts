/** Progress reporting for createBook (see README "Progress events"). */

export type BookPhase = 'preparing' | 'encoding' | 'finalizing';

export interface BookProgress {
  phase: BookPhase;
  /** Index of the chapter (file) being decoded, 0-based. */
  chapterIndex: number;
  chapterCount: number;
  /** Seconds of source audio decoded so far (all chapters). */
  decodedSeconds: number;
  /** Total seconds of source audio (from headers; refined as files finish). */
  totalSeconds: number;
  /** 0..1 over the whole job. */
  fraction: number;
  /** Seconds remaining, or null until the rate is stable (~10 s into encoding). */
  etaSeconds: number | null;
  /** Seconds since createBook started. */
  elapsedSeconds: number;
  /** Which encoder is in use, once known. */
  encoder?: 'webcodecs' | 'ffmpeg';
  /** Optional sub-step, e.g. 'loading-encoder', 'checking-space'. */
  detail?: string;
}

/** Shares of the bar per phase: preparing 0-2 %, encoding 2-99 %, finalizing 99-100 %. */
const PREP = 0.02;
const FINAL = 0.01;
/** ETA stays null until this many seconds of encoding and this much progress. */
export const ETA_WARMUP_SECONDS = 10;

export class ProgressTracker {
  private readonly t0: number;
  private encodeStart: number | null = null;
  private rate: number | null = null; // decoded seconds per wall second (smoothed)
  private lastSample: { t: number; d: number } | null = null;

  constructor(
    private totalSeconds: number,
    private readonly chapterCount: number,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.t0 = now();
  }

  /** Update the total (e.g. when a file's decoded length differs from its header). */
  setTotalSeconds(s: number): void {
    if (s > 0) this.totalSeconds = s;
  }

  preparing(detail?: string, encoder?: BookProgress['encoder']): BookProgress {
    return this.make('preparing', 0, 0, 0, null, detail, encoder);
  }

  encoding(chapterIndex: number, decodedSeconds: number, encoder?: BookProgress['encoder']): BookProgress {
    const t = this.now();
    if (this.encodeStart === null) this.encodeStart = t;
    const frac = this.totalSeconds > 0 ? Math.min(1, decodedSeconds / this.totalSeconds) : 0;
    const elapsedEnc = (t - this.encodeStart) / 1000;
    if (this.lastSample && t - this.lastSample.t >= 500) {
      const inst = (decodedSeconds - this.lastSample.d) / ((t - this.lastSample.t) / 1000);
      if (inst > 0) this.rate = this.rate === null ? inst : this.rate * 0.85 + inst * 0.15;
      this.lastSample = { t, d: decodedSeconds };
    } else if (!this.lastSample) this.lastSample = { t, d: decodedSeconds };
    let eta: number | null = null;
    if (elapsedEnc >= ETA_WARMUP_SECONDS && decodedSeconds > 0) {
      const avg = decodedSeconds / elapsedEnc;
      const r = this.rate ? (this.rate + avg) / 2 : avg;
      eta = Math.max(0, (this.totalSeconds - decodedSeconds) / r);
    }
    return this.make('encoding', chapterIndex, decodedSeconds, PREP + (1 - PREP - FINAL) * Math.min(frac, 0.999), eta, undefined, encoder);
  }

  finalizing(encoder?: BookProgress['encoder']): BookProgress {
    return this.make('finalizing', this.chapterCount - 1, this.totalSeconds, 1 - FINAL, 0, undefined, encoder);
  }

  private make(phase: BookPhase, chapterIndex: number, decodedSeconds: number, fraction: number, etaSeconds: number | null, detail?: string, encoder?: BookProgress['encoder']): BookProgress {
    const p: BookProgress = {
      phase, chapterIndex, chapterCount: this.chapterCount, decodedSeconds, totalSeconds: this.totalSeconds,
      fraction, etaSeconds, elapsedSeconds: (this.now() - this.t0) / 1000,
    };
    if (encoder) p.encoder = encoder;
    if (detail) p.detail = detail;
    return p;
  }
}
