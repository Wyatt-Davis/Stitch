/** Pause finding for editions that are not in the Audible catalog. */

import { SyncMp3Decoder } from "../../packages/engine/src/decode.ts";

export interface PausePoint {
  /** Book time, seconds. End of the silence minus 0.25 s. */
  t: number;
  d: number;
}

export interface PauseWindow {
  start: number;
  end: number;
}

const FRAME_SECONDS = 0.05;
const MIN_PAUSE = 0.7;

/** 5th-percentile floor, then silent below min(max(floor, −70) + 10, −35). */
export function silenceThreshold(db: ArrayLike<number>): number {
  if (db.length === 0) return -35;
  const sorted = Array.from(db).sort((a, b) => a - b);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * 0.05)));
  const floor = Math.max(sorted[rank], -70);
  return Math.min(floor + 10, -35);
}

/** Pauses of at least 0.7 s. `t` is the end of the silence minus 0.25 s. */
export function pausesFromDb(db: ArrayLike<number>, hopSeconds: number, timeOffset = 0): PausePoint[] {
  if (db.length === 0 || !(hopSeconds > 0)) return [];
  const threshold = silenceThreshold(db);
  const pauses: PausePoint[] = [];
  let index = 0;
  while (index < db.length) {
    if (!(db[index] < threshold)) {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < db.length && db[end] < threshold) end += 1;
    const duration = (end - index) * hopSeconds;
    if (duration >= MIN_PAUSE - 1e-6) {
      const endTime = timeOffset + end * hopSeconds;
      pauses.push({ t: endTime - 0.25, d: duration });
    }
    index = end;
  }
  return pauses;
}

export function rmsDb(samples: Float32Array, sampleRate: number, frameSeconds = FRAME_SECONDS): { db: Float32Array; hop: number } {
  const hopSamples = Math.max(1, Math.round(sampleRate * frameSeconds));
  const frames = Math.floor(samples.length / hopSamples);
  const db = new Float32Array(frames);
  for (let frame = 0; frame < frames; frame += 1) {
    let sum = 0;
    const offset = frame * hopSamples;
    for (let i = 0; i < hopSamples; i += 1) {
      const sample = samples[offset + i];
      sum += sample * sample;
    }
    const rms = Math.sqrt(sum / hopSamples);
    db[frame] = rms > 0 ? 20 * Math.log10(rms) : -120;
  }
  return { db, hop: hopSamples / sampleRate };
}

/** Boxcar downsample to 8 kHz, mono already. */
export function downsampleMono(samples: Float32Array, sampleRate: number, outRate = 8000): Float32Array {
  if (!(sampleRate > 0) || samples.length === 0) return new Float32Array(0);
  if (sampleRate === outRate) return samples;
  const outLength = Math.max(0, Math.floor(samples.length * outRate / sampleRate));
  const out = new Float32Array(outLength);
  const ratio = sampleRate / outRate;
  for (let i = 0; i < outLength; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j += 1) sum += samples[j];
    out[i] = sum / (end - start);
  }
  return out;
}

export function monoMix(left: Float32Array, right: Float32Array | undefined): Float32Array {
  if (!right || right === left || right.length === 0) return left;
  const length = Math.min(left.length, right.length);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 1) out[i] = (left[i] + right[i]) / 2;
  return out;
}

/** ±max(60 s, `spanRatio` of the book), overlapping windows merged. Default span is 1.5%. */
export function pauseWindows(starts: readonly number[], totalSeconds: number, spanRatio = 0.015): PauseWindow[] {
  const half = Math.max(60, totalSeconds * spanRatio);
  const raw = starts
    .filter((start) => Number.isFinite(start))
    .map((start) => ({ start: Math.max(0, start - half), end: Math.min(totalSeconds, start + half) }))
    .filter((window) => window.end > window.start)
    .sort((a, b) => a.start - b.start);
  const merged: PauseWindow[] = [];
  for (const window of raw) {
    const last = merged[merged.length - 1];
    if (last && window.start <= last.end + 1e-6) last.end = Math.max(last.end, window.end);
    else merged.push({ start: window.start, end: window.end });
  }
  return merged;
}

export function windowSeconds(windows: readonly PauseWindow[]): number {
  return windows.reduce((sum, window) => sum + Math.max(0, window.end - window.start), 0);
}

const GENERIC_CORE = /^(?:\(?\d+\s+of\s+\d+\)?|track\s*\d+|disc\s*\d+\s+track\s*\d+|part\s*\d+|cd\s*\d+\s+track\s*\d+|\d{1,3})$/i;

function commonPrefix(values: readonly string[]): string {
  if (values.length === 0) return "";
  const first = values[0];
  let end = 0;
  while (end < first.length && values.every((value) => value[end] === first[end])) end += 1;
  while (end > 0 && !/[\s(\[{\-–—,:/]/.test(first[end - 1])) end -= 1;
  return first.slice(0, end);
}

function commonSuffix(values: readonly string[]): string {
  if (values.length === 0) return "";
  const first = values[0];
  let end = 0;
  while (end < first.length && values.every((value) => value[value.length - 1 - end] === first[first.length - 1 - end])) end += 1;
  let start = first.length - end;
  while (start < first.length && !/[\s)\]}\-–—,:/]/.test(first[start])) start += 1;
  return first.slice(start);
}

/** ID3 titles with a shared album wrapper and generic track numbers become Chapter N. */
export function readableFileTitles(titles: readonly string[]): string[] {
  const clean = titles.map((title) => title.trim());
  if (clean.length === 0) return [];
  const prefix = commonPrefix(clean);
  const suffix = commonSuffix(clean.map((title) => title.slice(prefix.length)));
  return clean.map((title, index) => {
    const chapter = `Chapter ${index + 1}`;
    let core = title.slice(prefix.length, Math.max(prefix.length, title.length - suffix.length)).trim();
    core = core.replace(/^[\s,.:;\-–—]+|[\s,.:;\-–—()]+$/g, "");
    if (!core || GENERIC_CORE.test(core) || GENERIC_CORE.test(title.trim())) return chapter;
    if (prefix || suffix) return core;
    return title;
  });
}

/** Longest pauses of at least 2.5 s, kept at least 8 minutes apart. Chapter 1 starts at 0. */
export function chaptersAtLongPauses(pauses: readonly PausePoint[], totalSeconds: number): { title: string; startSeconds: number }[] {
  const gap = 8 * 60;
  const chosen: number[] = [];
  const ranked = pauses.filter((pause) => pause.d >= 2.5 - 1e-6 && pause.t >= gap - 1e-6 && pause.t <= totalSeconds - 1).sort((a, b) => b.d - a.d || a.t - b.t);
  for (const pause of ranked) {
    if (chosen.every((time) => Math.abs(time - pause.t) >= gap - 1e-6)) chosen.push(pause.t);
  }
  chosen.sort((a, b) => a - b);
  const starts = [0, ...chosen.filter((time) => time > 0.5)];
  return starts.map((startSeconds, index) => ({ title: `Chapter ${index + 1}`, startSeconds }));
}

export interface PauseFile {
  file: Blob;
  duration: number;
  audioOffset?: number;
  audioEnd?: number;
  frameBytes?: number;
}

function byteSpan(file: PauseFile, startSec: number, endSec: number): [number, number] {
  const size = file.file.size;
  const audioOffset = Math.max(0, Math.min(size, file.audioOffset ?? 0));
  const audioEnd = Math.max(audioOffset, Math.min(size, file.audioEnd ?? size));
  const span = Math.max(1, audioEnd - audioOffset);
  const duration = Math.max(0.001, file.duration);
  const frame = Math.max(4, file.frameBytes ?? 418);
  let start = audioOffset + Math.floor((Math.max(0, startSec) / duration) * span) - frame;
  let end = audioOffset + Math.ceil((Math.min(duration, endSec) / duration) * span) + frame;
  start = Math.max(0, Math.min(size, start));
  end = Math.max(start, Math.min(size, end));
  return [start, end];
}

/**
 * Decode only the requested book-time windows (8 kHz mono, 50 ms RMS).
 * Whole-recording scans decode at most 120 s at a time. The silence threshold
 * still comes from each 600 s of RMS, so a shorter decode matches a 600 s scan.
 * A file join inside a window is a pause of at least 1 s.
 */
export const DECODE_CHUNK_SECONDS = 120;
export const THRESHOLD_WINDOW_SECONDS = 600;

interface PauseScanCache {
  key: string;
  spans: PauseWindow[];
  pauses: PausePoint[];
}

let pauseScanCache: PauseScanCache | null = null;
let pauseDecoder: Promise<SyncMp3Decoder> | null = null;
let pauseDecoderUsers = 0;
let pauseDecoderTimer: ReturnType<typeof setTimeout> | null = null;

export function clearDetectedPauseCache(): void {
  pauseScanCache = null;
}

function fileSetKey(files: readonly PauseFile[]): string {
  return files.map((file) => {
    const blob = file.file as Blob & { name?: string; lastModified?: number };
    return [
      blob.name ?? "",
      blob.size,
      blob.lastModified ?? 0,
      file.duration,
      file.audioOffset ?? 0,
      file.audioEnd ?? blob.size,
    ].join(":");
  }).join("|");
}

function mergeSpans(spans: readonly PauseWindow[]): PauseWindow[] {
  const sorted = spans
    .filter((span) => span.end > span.start)
    .map((span) => ({ start: span.start, end: span.end }))
    .sort((a, b) => a.start - b.start);
  const merged: PauseWindow[] = [];
  for (const span of sorted) {
    const last = merged[merged.length - 1];
    if (last && span.start <= last.end + 0.05) last.end = Math.max(last.end, span.end);
    else merged.push(span);
  }
  return merged;
}

function regionCovered(spans: readonly PauseWindow[], window: PauseWindow, slack = 1): boolean {
  if (!(window.end > window.start)) return true;
  let cursor = window.start;
  for (const span of mergeSpans(spans)) {
    if (span.end <= cursor + 1e-6) continue;
    if (span.start > cursor + slack) return false;
    cursor = Math.max(cursor, span.end);
    if (cursor >= window.end - 1e-6) return true;
  }
  return cursor >= window.end - slack;
}

function groupRegions(windows: readonly PauseWindow[]): PauseWindow[] {
  return mergeSpans(windows);
}

function mergePauseList(left: readonly PausePoint[], right: readonly PausePoint[]): PausePoint[] {
  const all = [...left, ...right].filter((pause) => Number.isFinite(pause.t) && Number.isFinite(pause.d));
  all.sort((a, b) => a.t - b.t || b.d - a.d);
  const merged: PausePoint[] = [];
  for (const pause of all) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(last.t - pause.t) <= 0.05) {
      if (pause.d > last.d) last.d = pause.d;
      continue;
    }
    merged.push({ t: pause.t, d: pause.d });
  }
  return merged;
}

function pausesOverlapping(pauses: readonly PausePoint[], windows: readonly PauseWindow[]): PausePoint[] {
  return pauses.filter((pause) => windows.some((window) => {
    const start = pause.t + 0.25 - pause.d;
    const end = pause.t + 0.25;
    return end > window.start - 0.05 && start < window.end + 0.05;
  }));
}

/** One silence threshold per 600 s block. Decode chunk size does not change this. */
export function pausesInBlocks(frames: ArrayLike<number>, hop: number, timeOffset = 0, thresholdSeconds = THRESHOLD_WINDOW_SECONDS): PausePoint[] {
  if (frames.length === 0 || !(hop > 0)) return [];
  const block = Math.max(1, Math.round(thresholdSeconds / hop));
  const pauses: PausePoint[] = [];
  for (let start = 0; start < frames.length; start += block) {
    const end = Math.min(frames.length, start + block);
    const slice = frames instanceof Float32Array ? frames.subarray(start, end) : Float32Array.from(frames).subarray(start, end);
    pauses.push(...pausesFromDb(slice, hop, timeOffset + start * hop));
  }
  return pauses;
}

function edgeFrom(frames: Float32Array, hop: number, leading: boolean): number {
  if (frames.length === 0) return 0;
  const block = Math.max(1, Math.round(THRESHOLD_WINDOW_SECONDS / hop));
  const slice = leading ? frames.subarray(0, Math.min(frames.length, block)) : frames.subarray(Math.max(0, frames.length - block));
  return edgeSilence(slice, hop, leading);
}

async function acquirePauseDecoder(): Promise<SyncMp3Decoder> {
  if (pauseDecoderTimer) {
    clearTimeout(pauseDecoderTimer);
    pauseDecoderTimer = null;
  }
  pauseDecoderUsers += 1;
  try {
    if (!pauseDecoder) pauseDecoder = SyncMp3Decoder.create();
    return await pauseDecoder;
  } catch (error) {
    pauseDecoderUsers -= 1;
    pauseDecoder = null;
    throw error;
  }
}

function releasePauseDecoder(): void {
  pauseDecoderUsers = Math.max(0, pauseDecoderUsers - 1);
  if (pauseDecoderUsers > 0) return;
  if (pauseDecoderTimer) clearTimeout(pauseDecoderTimer);
  pauseDecoderTimer = setTimeout(() => {
    pauseDecoderTimer = null;
    if (pauseDecoderUsers > 0) return;
    const pending = pauseDecoder;
    pauseDecoder = null;
    void pending?.then((decoder) => decoder.free());
  }, 1000);
  const timer = pauseDecoderTimer as { unref?: () => void } | null;
  timer?.unref?.();
}

function concatSamples(left: Float32Array, right: Float32Array): Float32Array {
  if (left.length === 0) return right;
  if (right.length === 0) return left;
  const out = new Float32Array(left.length + right.length);
  out.set(left, 0);
  out.set(right, left.length);
  return out;
}

/** Stream 8 kHz RMS with the same frame grid as one decode of the whole slice. */
function createLevelStream() {
  let sourceRate = 0;
  let sourceSeen = 0;
  let nextOut = 0;
  let sourceCarry = new Float32Array(0);
  let rmsCarry = new Float32Array(0);
  const parts: Float32Array[] = [];
  let total = 0;
  const hop = Math.max(1, Math.round(8000 * FRAME_SECONDS));

  const pushRms = (mono: Float32Array) => {
    const all = concatSamples(rmsCarry, mono);
    const frames = Math.floor(all.length / hop);
    if (frames > 0) {
      const db = new Float32Array(frames);
      for (let frame = 0; frame < frames; frame += 1) {
        let sum = 0;
        const offset = frame * hop;
        for (let i = 0; i < hop; i += 1) {
          const sample = all[offset + i];
          sum += sample * sample;
        }
        const rms = Math.sqrt(sum / hop);
        db[frame] = rms > 0 ? 20 * Math.log10(rms) : -120;
      }
      parts.push(db);
      total += frames;
    }
    const used = frames * hop;
    rmsCarry = new Float32Array(all.length - used);
    if (rmsCarry.length > 0) rmsCarry.set(all.subarray(used));
  };

  return {
    push(mono: Float32Array, sampleRate: number) {
      if (mono.length === 0) return;
      const rate = sampleRate > 0 ? sampleRate : 44100;
      if (!sourceRate) sourceRate = rate;
      const all = concatSamples(sourceCarry, mono);
      const base = sourceSeen - sourceCarry.length;
      const totalSrc = base + all.length;
      const ratio = sourceRate / 8000;
      const produced: number[] = [];
      while (nextOut < Math.floor(totalSrc * 8000 / sourceRate)) {
        const start = Math.floor(nextOut * ratio);
        const end = Math.min(totalSrc, Math.max(start + 1, Math.floor((nextOut + 1) * ratio)));
        if (end > totalSrc) break;
        let sum = 0;
        for (let index = start; index < end; index += 1) sum += all[index - base];
        produced.push(sum / (end - start));
        nextOut += 1;
      }
      const keepFrom = Math.floor(nextOut * ratio);
      const local = Math.max(0, keepFrom - base);
      sourceCarry = new Float32Array(Math.max(0, all.length - local));
      if (sourceCarry.length > 0) sourceCarry.set(all.subarray(local));
      sourceSeen = totalSrc;
      if (produced.length > 0) pushRms(Float32Array.from(produced));
    },
    finish(): Float32Array {
      const frames = new Float32Array(total);
      let offset = 0;
      for (const part of parts) {
        frames.set(part, offset);
        offset += part.length;
      }
      return frames;
    },
  };
}

async function decodeSliceFrames(
  decoder: SyncMp3Decoder,
  file: PauseFile,
  localStart: number,
  localEnd: number,
  chunkSeconds: number,
  signal: AbortSignal | undefined,
  deadline: number | undefined,
): Promise<{ frames: Float32Array; complete: boolean }> {
  const [from, to] = byteSpan(file, localStart, localEnd);
  decoder.resetSync();
  const seconds = Math.max(0.001, localEnd - localStart);
  const chunkBytes = Math.max(4096, Math.floor(((to - from) * Math.max(1, chunkSeconds)) / seconds));
  const levels = createLevelStream();
  let pos = from;
  let complete = true;
  while (pos < to) {
    if (signal?.aborted || (deadline !== undefined && Date.now() > deadline)) {
      complete = false;
      break;
    }
    const next = Math.min(to, pos + chunkBytes);
    const bytes = new Uint8Array(await file.file.slice(pos, next).arrayBuffer());
    if (bytes.length === 0) break;
    pos += bytes.length;
    let left: Float32Array | null = null;
    let right: Float32Array | null = null;
    let rate = 44100;
    let count = 0;
    {
      const decoded = decoder.decode(bytes);
      left = decoded.left;
      right = decoded.right;
      rate = decoded.sampleRate || rate;
      count = decoded.samples;
    }
    let mixed: Float32Array | null = count > 0
      ? monoMix(left!.subarray(0, count), right && right.length > 0 ? right.subarray(0, count) : undefined)
      : null;
    left = null;
    right = null;
    if (mixed) {
      const owned = mixed.slice();
      mixed = null;
      levels.push(owned, rate);
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return { frames: levels.finish(), complete };
}

async function scanRegion(
  decoder: SyncMp3Decoder,
  files: readonly PauseFile[],
  region: PauseWindow,
  chunkSeconds: number,
  signal: AbortSignal | undefined,
  deadline: number | undefined,
): Promise<{ pauses: PausePoint[]; decodedSeconds: number; complete: boolean }> {
  const pauses: PausePoint[] = [];
  let decodedSeconds = 0;
  let complete = true;
  let at = 0;
  let carryTrail: number | null = null;
  let carryAt = -1;
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    const fileStart = at;
    const fileEnd = at + Math.max(0, file.duration);
    at = fileEnd;
    const sliceStart = Math.max(region.start, fileStart);
    const sliceEnd = Math.min(region.end, fileEnd);
    if (!(sliceEnd > sliceStart + 0.01)) {
      carryTrail = null;
      continue;
    }
    if (signal?.aborted || (deadline !== undefined && Date.now() > deadline)) {
      complete = false;
      break;
    }
    const decoded = await decodeSliceFrames(decoder, file, sliceStart - fileStart, sliceEnd - fileStart, chunkSeconds, signal, deadline);
    const hop = FRAME_SECONDS;
    pauses.push(...pausesInBlocks(decoded.frames, hop, sliceStart));
    const touchesStart = Math.abs(sliceStart - fileStart) < 0.05;
    const touchesEnd = Math.abs(sliceEnd - fileEnd) < 0.05;
    if (carryTrail !== null && touchesStart && Math.abs(fileStart - carryAt) < 0.05) {
      const lead = edgeFrom(decoded.frames, hop, true);
      pauses.push({ t: fileStart, d: Math.max(1, carryTrail + lead) });
    }
    carryTrail = null;
    if (touchesEnd && index + 1 < files.length && fileEnd > region.start + 0.05 && fileEnd < region.end - 0.05) {
      carryTrail = edgeFrom(decoded.frames, hop, false);
      carryAt = fileEnd;
    }
    decodedSeconds += sliceEnd - sliceStart;
    if (!decoded.complete) {
      complete = false;
      break;
    }
  }
  return { pauses, decodedSeconds, complete };
}

export async function detectPausesInFiles(options: {
  files: readonly PauseFile[];
  windows: readonly PauseWindow[];
  signal?: AbortSignal;
  deadline?: number;
  onProgress?: (percent: number) => void;
  /** Decode size. Detection still thresholds 600 s of RMS. Default 120. */
  chunkSeconds?: number;
}): Promise<{ pauses: PausePoint[]; decodedSeconds: number }> {
  const chunkSeconds = options.chunkSeconds ?? DECODE_CHUNK_SECONDS;
  if (options.files.length === 0 || options.windows.length === 0) return { pauses: [], decodedSeconds: 0 };
  const key = fileSetKey(options.files);
  if (!pauseScanCache || pauseScanCache.key !== key) pauseScanCache = { key, spans: [], pauses: [] };
  const cache = pauseScanCache;
  const pending = options.windows.filter((window) => !regionCovered(cache.spans, window));
  if (pending.length === 0) {
    options.onProgress?.(100);
    return { pauses: pausesOverlapping(cache.pauses, options.windows), decodedSeconds: 0 };
  }
  const decoder = await acquirePauseDecoder();
  let decodedSeconds = 0;
  let partial: PausePoint[] = [];
  try {
    const regions = groupRegions(pending);
    const budget = windowSeconds(pending) || 1;
    let done = 0;
    for (const region of regions) {
      if (options.signal?.aborted) break;
      if (options.deadline !== undefined && Date.now() > options.deadline) break;
      const found = await scanRegion(decoder, options.files, region, chunkSeconds, options.signal, options.deadline);
      if (found.complete) {
        cache.spans.push({ start: region.start, end: region.end });
        cache.pauses = mergePauseList(cache.pauses, found.pauses);
      } else {
        partial = mergePauseList(partial, found.pauses);
      }
      decodedSeconds += found.decodedSeconds;
      done += found.decodedSeconds;
      options.onProgress?.(Math.max(0, Math.min(100, Math.round(100 * done / budget))));
      if (!found.complete) break;
    }
  } finally {
    releasePauseDecoder();
  }
  return {
    pauses: mergePauseList(pausesOverlapping(cache.pauses, options.windows), partial),
    decodedSeconds,
  };
}

function edgeSilence(db: ArrayLike<number>, hop: number, leading: boolean): number {
  if (db.length === 0) return 0;
  const threshold = silenceThreshold(db);
  let frames = 0;
  if (leading) {
    for (let i = 0; i < db.length && db[i] < threshold; i += 1) frames += 1;
  } else {
    for (let i = db.length - 1; i >= 0 && db[i] < threshold; i -= 1) frames += 1;
  }
  return frames * hop;
}
