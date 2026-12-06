/**
 * Output format defaults (see ARCHITECTURE.md "Audio defaults").
 *
 * - Channels/bitrate: 64 kbps AAC-LC mono when every source is mono or
 *   dual-mono (stereo with L == R); otherwise 128 kbps stereo. Never above the
 *   best source bitrate (rounded down to a standard step: 16/24/32/48/64/96/128).
 * - Sample rate: never above the highest source rate. The book uses the rate
 *   with the most total decoded duration; if two rates are within 5% of each
 *   other's duration, the higher one wins. Other files are resampled to it,
 *   snapped down to a supported AAC rate. One sample rate and one channel
 *   layout per book.
 */

export interface SourceFormat {
  sampleRate: number;
  channels: number;
  /** Source bitrate in kbps (average for VBR). Unknown = no cap. */
  bitrateKbps?: number;
  /** True if a stereo source was detected as dual-mono (see isDualMono). */
  dualMono?: boolean;
  /** Decoded duration in seconds. Sample-rate choice is weighted by this. */
  durationSeconds?: number;
}

export interface OutputFormat {
  sampleRate: number;
  channels: 1 | 2;
  /** bits per second */
  bitrate: number;
}

export const BITRATE_STEPS_KBPS = [16, 24, 32, 48, 64, 96, 128] as const;
/** Rates AAC-LC (and WebCodecs AudioEncoder) handle everywhere we care about. */
const AAC_RATES = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000];

export function chooseOutputFormat(sources: readonly SourceFormat[]): OutputFormat {
  if (sources.length === 0) throw new Error('no sources');
  const mono = sources.every((s) => s.channels === 1 || s.dualMono === true);

  // Most total duration; rates within 5% of that total take the higher rate.
  const totals = new Map<number, number>();
  for (const s of sources) totals.set(s.sampleRate, (totals.get(s.sampleRate) ?? 0) + (s.durationSeconds ?? 0));
  let best = 0;
  for (const d of totals.values()) if (d > best) best = d;
  const floor = best * 0.95;
  let sampleRate = 0;
  for (const [rate, d] of totals) if (d >= floor && rate > sampleRate) sampleRate = rate;
  if (!AAC_RATES.includes(sampleRate)) sampleRate = AAC_RATES.filter((r) => r <= sampleRate).pop() ?? 8000;

  let kbps = mono ? 64 : 128;
  const known = sources.map((s) => s.bitrateKbps).filter((b): b is number => typeof b === 'number' && b > 0);
  if (known.length === sources.length) {
    const top = Math.max(...known);
    const cap = [...BITRATE_STEPS_KBPS].reverse().find((s) => s <= top) ?? BITRATE_STEPS_KBPS[0];
    kbps = Math.min(kbps, cap);
  }
  return { sampleRate, channels: mono ? 1 : 2, bitrate: kbps * 1000 };
}

/**
 * Dual-mono detection on decoded PCM: true if left and right are identical
 * within `tolerance` (default -60 dBFS, ~0.001) on every inspected sample.
 * Call it on a few slices of decoded audio (e.g. 3 x 1 s at 10/50/90 % of
 * the file); it is cheap and needs no extra decoding beyond what we do anyway.
 */
export function isDualMono(left: Float32Array, right: Float32Array, tolerance = 0.001): boolean {
  if (left.length !== right.length || left.length === 0) return false;
  for (let i = 0; i < left.length; i++) if (Math.abs(left[i] - right[i]) > tolerance) return false;
  return true;
}

/**
 * Expected output size in bytes (audio + container overhead + cover).
 * Use with `navigator.storage.estimate()` before starting; ask for ~1.1x.
 */
export function estimateOutputBytes(durationSeconds: number, bitrate: number, coverBytes = 0, sampleRate = 44100): number {
  const audio = (durationSeconds * bitrate) / 8;
  const tables = ((durationSeconds * sampleRate) / 1024) * 4; // stsz entries
  return Math.ceil(audio * 1.005 + tables + coverBytes + 64 * 1024);
}
