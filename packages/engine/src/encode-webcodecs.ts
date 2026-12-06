/**
 * Fast path: WebCodecs AudioEncoder ('mp4a.40.2', raw AAC with the ASC in
 * decoderConfig.description). Runs in the worker.
 *
 * Priming (encoder delay), which goes into the edit list, differs by
 * platform: Chrome/FFmpeg 1024, Chrome on macOS (AudioToolbox) 2112 with a
 * first timestamp of 0, Windows Media Foundation unknown, Safari 2112 and
 * it also mutes the first 1024 input samples. So:
 *
 *  1. We always prepend LEAD_PAD (1024) samples of silence, so a muted start
 *     never eats real audio.
 *  2. The delay is MEASURED once per format: encode a short test burst with a
 *     throwaway encoder, decode it with AudioDecoder, and cross-correlate to
 *     find where input sample 0 lands. encoderDelay = LEAD_PAD + measured.
 *  3. If measurement is impossible or implausible: a negative first chunk
 *     timestamp gives the delay directly; else a UA default (Apple 2112, others 1024).
 *
 * `primingSource` records which rule was used ('measured' | 'timestamp' |
 * 'default-mac' | 'default'). This path is UNVERIFIED for AAC on real
 * hardware here (no Linux browser encodes AAC); the plumbing and the
 * calibration are tested with Opus in Chromium.
 */
import { buildAudioSpecificConfig } from './aac.ts';
import { BinderyError } from './errors.ts';
import { now, type BookEncoder, type EncodedStreamInfo, type EncoderConfig, type FrameCallback, type PcmPull } from './encoder.ts';

export const LEAD_PAD = 1024;
/** Max chunks waiting in the encoder before we wait for 'dequeue'. */
const MAX_QUEUE = 8;

export interface WebCodecsOptions {
  /** Codec string. Default 'mp4a.40.2'. Tests use 'opus' to exercise the plumbing. */
  codec?: string;
  /** Skip calibration and use this delay (samples, excluding LEAD_PAD). */
  knownDelay?: number;
}

function audioEncoderConfig(cfg: EncoderConfig, codec: string): AudioEncoderConfig {
  const c: AudioEncoderConfig = { codec, sampleRate: cfg.sampleRate, numberOfChannels: cfg.channels, bitrate: cfg.bitrate };
  if (codec.startsWith('mp4a')) (c as AudioEncoderConfig & { aac?: { format: string } }).aac = { format: 'aac' };
  return c;
}

/** True when this browser can encode `cfg` with WebCodecs (the fast path). */
export async function webCodecsSupported(cfg: EncoderConfig, codec = 'mp4a.40.2'): Promise<boolean> {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') return false;
  try {
    const r = await AudioEncoder.isConfigSupported(audioEncoderConfig(cfg, codec));
    return !!r.supported;
  } catch {
    return false;
  }
}

function isApple(): boolean {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  return /Macintosh|Mac OS X|iPhone|iPad/.test(ua);
}

function makeAudioData(planes: readonly Float32Array[], sampleRate: number, timestampSamples: number): AudioData {
  const n = planes[0].length;
  const data = new Float32Array(n * planes.length);
  planes.forEach((p, c) => data.set(p, c * n));
  return new AudioData({
    format: 'f32-planar', sampleRate, numberOfFrames: n, numberOfChannels: planes.length,
    timestamp: Math.round((timestampSamples * 1e6) / sampleRate), data,
  });
}

/** Deterministic test burst: band-limited noise with a sharp onset (good correlation peak). */
function testBurst(n: number, sampleRate: number): Float32Array {
  const out = new Float32Array(n);
  let seed = 12345;
  let lp = 0;
  const a = Math.min(0.9, 4000 / sampleRate);
  for (let i = 0; i < n; i++) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    const w = (seed / 0xffffffff) * 2 - 1;
    lp += a * (w - lp);
    out[i] = 0.5 * lp * Math.min(1, i / 8);
  }
  return out;
}

export interface CalibrationResult {
  /** Samples of delay added by encoder+decoder (excludes LEAD_PAD). */
  delay: number;
  /** Normalised correlation at the peak (0..1); low means unreliable. */
  confidence: number;
  firstTimestampUs: number;
}

/**
 * Measure the encoder delay: encode [LEAD_PAD zeros, burst], decode, and
 * find the burst's position in the decoded output by cross-correlation.
 */
export async function calibrateDelay(cfg: EncoderConfig, codec = 'mp4a.40.2'): Promise<CalibrationResult> {
  const sr = cfg.sampleRate;
  const burstLen = 8192;
  const burst = testBurst(burstLen, sr);
  const chunks: EncodedAudioChunk[] = [];
  let description: BufferSource | undefined;
  let firstTs = NaN;
  let err: unknown = null;
  const enc = new AudioEncoder({
    output: (c, meta) => {
      if (Number.isNaN(firstTs)) firstTs = c.timestamp;
      if (meta?.decoderConfig?.description && !description) description = meta.decoderConfig.description as BufferSource;
      chunks.push(c);
    },
    error: (e) => (err = e),
  });
  enc.configure(audioEncoderConfig(cfg, codec));
  const total = LEAD_PAD + burstLen + 4096;
  const planes = Array.from({ length: cfg.channels }, () => {
    const p = new Float32Array(total);
    p.set(burst, LEAD_PAD);
    return p;
  });
  const ad = makeAudioData(planes, sr, 0);
  enc.encode(ad);
  ad.close();
  await enc.flush();
  enc.close();
  if (err) throw err;

  const decoded: Float32Array[] = [];
  let derr: unknown = null;
  const dec = new AudioDecoder({
    output: (d) => {
      const f = new Float32Array(d.numberOfFrames);
      d.copyTo(f, { planeIndex: 0, format: 'f32-planar' });
      decoded.push(f);
      d.close();
    },
    error: (e) => (derr = e),
  });
  const dcfg: AudioDecoderConfig = { codec, sampleRate: sr, numberOfChannels: cfg.channels };
  if (description) dcfg.description = description;
  dec.configure(dcfg);
  for (const c of chunks) dec.decode(c);
  await dec.flush();
  dec.close();
  if (derr) throw derr;
  const y = new Float32Array(decoded.reduce((s, d) => s + d.length, 0));
  let o = 0;
  for (const d of decoded) { y.set(d, o); o += d.length; }

  // Cross-correlate the burst against y over lags 0..maxLag (direct; small sizes).
  const maxLag = Math.min(y.length - burstLen, LEAD_PAD + 6000);
  let best = -Infinity, bestLag = -1;
  let eb = 0;
  for (let i = 0; i < burstLen; i++) eb += burst[i] * burst[i];
  let bestNorm = 0;
  for (let lag = 0; lag <= maxLag; lag++) {
    let s = 0, ey = 0;
    for (let i = 0; i < burstLen; i += 2) { s += burst[i] * y[lag + i]; ey += y[lag + i] * y[lag + i]; }
    if (s > best) { best = s; bestLag = lag; bestNorm = ey > 0 ? s / Math.sqrt((eb / 2) * ey) : 0; }
  }
  return { delay: bestLag - LEAD_PAD, confidence: bestNorm, firstTimestampUs: firstTs };
}

export class WebCodecsBookEncoder implements BookEncoder {
  readonly kind = 'webcodecs' as const;
  primingSource = 'default';
  encodeMs = 0;
  private enc: AudioEncoder | null = null;
  private closed = false;
  private readonly codec: string;
  private delay: number | null;

  private constructor(private readonly cfg: EncoderConfig, opts: WebCodecsOptions) {
    this.codec = opts.codec ?? 'mp4a.40.2';
    this.delay = opts.knownDelay ?? null;
    if (opts.knownDelay !== undefined) this.primingSource = 'known';
  }

  /** Create, calibrating the delay unless `knownDelay` is given. */
  static async create(cfg: EncoderConfig, opts: WebCodecsOptions = {}): Promise<WebCodecsBookEncoder> {
    const e = new WebCodecsBookEncoder(cfg, opts);
    if (e.delay === null) {
      try {
        const c = await calibrateDelay(cfg, e.codec);
        if (c.confidence > 0.5 && c.delay >= 0 && c.delay <= 4096) {
          e.delay = c.delay;
          e.primingSource = 'measured';
        } else if (c.firstTimestampUs < 0) {
          e.delay = Math.round((-c.firstTimestampUs * cfg.sampleRate) / 1e6);
          e.primingSource = 'timestamp';
        }
      } catch {
        /* fall through to defaults */
      }
      if (e.delay === null) {
        e.delay = isApple() ? 2112 : 1024;
        e.primingSource = isApple() ? 'default-mac' : 'default';
      }
    }
    return e;
  }

  get measuredDelay(): number | null {
    return this.delay;
  }

  async run(pull: PcmPull, onFrame: FrameCallback): Promise<EncodedStreamInfo> {
    const sr = this.cfg.sampleRate;
    const info: EncodedStreamInfo = { asc: buildAudioSpecificConfig(sr, this.cfg.channels), encoderDelay: LEAD_PAD + (this.delay ?? 0) };
    let ascFromEncoder = false;
    let failure: unknown = null;
    let wake: (() => void) | null = null;
    let produced = 0;
    const enc = new AudioEncoder({
      output: (chunk, meta) => {
        try {
          const desc = meta?.decoderConfig?.description;
          if (desc && !ascFromEncoder) {
            const u = desc instanceof ArrayBuffer ? new Uint8Array(desc) : new Uint8Array((desc as ArrayBufferView).buffer, (desc as ArrayBufferView).byteOffset, (desc as ArrayBufferView).byteLength);
            if (u.length) { info.asc = u.slice(); ascFromEncoder = true; }
          }
          if (this.codec === 'mp4a.40.2' && chunk.timestamp < 0 && this.primingSource === 'default') {
            info.encoderDelay = LEAD_PAD + Math.round((-chunk.timestamp * sr) / 1e6);
            this.primingSource = 'timestamp';
          }
          const samples = chunk.duration != null && chunk.duration > 0 ? Math.max(1, Math.round((chunk.duration * sr) / 1e6)) : 1024;
          produced += samples;
          const b = new Uint8Array(chunk.byteLength);
          chunk.copyTo(b);
          onFrame(b, info);
        } catch (e) {
          failure ??= e;
        }
      },
      error: (e) => {
        failure ??= new BinderyError({ code: 'ENCODER_FAILED', message: 'AudioEncoder error', detail: String((e as Error)?.message ?? e) });
        wake?.();
      },
    });
    this.enc = enc;
    enc.addEventListener('dequeue', () => wake?.());
    enc.configure(audioEncoderConfig(this.cfg, this.codec));
    const t0 = now();
    let ts = 0;
    const lead = Array.from({ length: this.cfg.channels }, () => new Float32Array(LEAD_PAD));
    const push = (planes: readonly Float32Array[]): void => {
      const ad = makeAudioData(planes, sr, ts);
      ts += planes[0].length;
      enc.encode(ad);
      ad.close();
    };
    push(lead);
    for (;;) {
      if (failure) break;
      if (this.closed) throw new BinderyError({ code: 'CANCELLED', message: 'Cancelled' });
      const planes = pull();
      if (!planes) break;
      push(planes);
      while (enc.encodeQueueSize > MAX_QUEUE && !failure) {
        await new Promise<void>((res) => {
          wake = res;
          setTimeout(res, 50); // safety net if 'dequeue' is not supported
        });
        wake = null;
      }
    }
    if (!failure) await enc.flush().catch((e) => (failure ??= e));
    // A short encoder (Safari) may still be holding the tail. One silent frame
    // plus another flush emits it. A gap under one frame plus the encoder delay
    // is left for the muxer to clamp.
    const frame = 1024;
    let pads = 0;
    while (!failure && !this.closed && pads < 64) {
      const short = ts - LEAD_PAD - (produced - info.encoderDelay);
      if (short <= frame + info.encoderDelay) break;
      const before = produced;
      push(Array.from({ length: this.cfg.channels }, () => new Float32Array(frame)));
      await enc.flush().catch((e) => (failure ??= e));
      pads++;
      if (produced === before) break;
    }
    this.encodeMs += now() - t0;
    if (failure) throw failure instanceof BinderyError ? failure : new BinderyError({ code: 'ENCODER_FAILED', message: 'Encoding failed', detail: String((failure as Error)?.message ?? failure) });
    return info;
  }

  close(): void {
    this.closed = true;
    try { if (this.enc && this.enc.state !== 'closed') this.enc.close(); } catch { /* ignore */ }
  }
}
