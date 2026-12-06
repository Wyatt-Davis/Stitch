/** 10 ms loudness windows and the post-encode chapter snap. */

export interface LoudnessMeter {
  hopSeconds: number;
  push(mono: Float32Array): void;
  finish(): Float32Array;
}

export function createLoudness(sampleRate: number, hopSeconds = 0.01): LoudnessMeter {
  const hop = Math.max(1, Math.round(sampleRate * hopSeconds));
  const db: number[] = [];
  let carry = new Float32Array(0);
  const push = (mono: Float32Array): void => {
    if (!mono.length && !carry.length) return;
    const joined = new Float32Array(carry.length + mono.length);
    joined.set(carry, 0);
    joined.set(mono, carry.length);
    let at = 0;
    while (at + hop <= joined.length) {
      let sum = 0;
      for (let i = 0; i < hop; i += 1) {
        const s = joined[at + i];
        sum += s * s;
      }
      const rms = Math.sqrt(sum / hop);
      db.push(rms > 0 ? 20 * Math.log10(rms) : -120);
      at += hop;
    }
    carry = joined.subarray(at);
  };
  return {
    hopSeconds: hop / sampleRate,
    push,
    finish: () => Float32Array.from(db),
  };
}

export function medianDb(db: Float32Array): number {
  if (!db.length) return -120;
  const sorted = Array.from(db).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export interface SnapResult {
  starts: number[];
  snapped: boolean[];
}

/**
 * Each expected marker looks ±10 s for a file boundary (that wins) or the
 * longest pause ≥ 1.5 s and ≥ 20 dB under the median whose middle is within
 * 2 s, or whose span (±2 s) contains the marker. The page places a chapter at
 * the end of its pause, so on a long pause (> ~4.5 s) the middle alone is too
 * far away. Markers stay in order.
 */
export function snapMarkers(opts: {
  expected: readonly number[];
  fileBoundaries: readonly number[];
  db: Float32Array;
  hopSeconds: number;
  median?: number;
}): SnapResult {
  const hop = opts.hopSeconds > 0 ? opts.hopSeconds : 0.01;
  const median = opts.median ?? medianDb(opts.db);
  const floor = median - 20;
  const pauses: { mid: number; len: number; start: number; end: number }[] = [];
  let i = 0;
  while (i < opts.db.length) {
    if (opts.db[i] > floor) {
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < opts.db.length && opts.db[j] <= floor) j += 1;
    const len = (j - i) * hop;
    if (len >= 1.5) pauses.push({ mid: ((i + j) / 2) * hop, len, start: i * hop, end: j * hop });
    i = j;
  }
  const starts: number[] = [];
  const snapped: boolean[] = [];
  let prev = -hop;
  opts.expected.forEach((time, index) => {
    let pos = time;
    let hit = index === 0 && Math.abs(time) <= 2;
    const boundary = opts.fileBoundaries
      .filter((mark) => Math.abs(mark - time) <= 10)
      .sort((a, b) => Math.abs(a - time) - Math.abs(b - time))[0];
    if (boundary !== undefined && !(index === 0 && Math.abs(time) <= 2 && Math.abs(boundary) > 2)) {
      pos = boundary;
      hit = true;
    } else {
      const pause = pauses
        .filter((item) => Math.abs(item.mid - time) <= 2 || (time >= item.start - 2 && time <= item.end + 2))
        .sort((a, b) => b.len - a.len)[0];
      if (pause) {
        pos = pause.mid;
        hit = true;
      }
    }
    if (pos <= prev) {
      hit = false;
      pos = Math.max(time, prev + hop);
      if (pos <= prev) pos = prev + hop;
    }
    prev = pos;
    starts.push(pos);
    snapped.push(hit);
  });
  return { starts, snapped };
}

export function lengthOk(decodedSeconds: number, runtimeLengthMs: number, introMs: number, outroMs: number): boolean {
  const runtime = runtimeLengthMs / 1000;
  const intro = introMs / 1000;
  const outro = outroMs / 1000;
  const tol = Math.max(3, Math.max(decodedSeconds, runtime) * 0.001);
  if (Math.abs(decodedSeconds - runtime) <= tol) return true;
  return intro + outro > 0 && Math.abs(decodedSeconds - (runtime - intro - outro)) <= tol;
}

export interface WrittenChapters {
  source: "lookup" | "files";
  titles: string[];
  startSeconds: number[];
}

/** Pass only when the length still fits and at least 85% of the markers snapped. */
export function resolveWrittenChapters(opts: {
  found: { title: string; startSeconds: number }[];
  fileTitles: readonly string[];
  fileDurations: readonly number[];
  decodedSeconds: number;
  runtimeLengthMs: number;
  introMs: number;
  outroMs: number;
  db: Float32Array;
  hopSeconds: number;
}): WrittenChapters {
  const boundaries: number[] = [];
  let at = 0;
  for (const duration of opts.fileDurations) {
    boundaries.push(at);
    at += duration;
  }
  const snap = snapMarkers({
    expected: opts.found.map((chapter) => chapter.startSeconds),
    fileBoundaries: boundaries,
    db: opts.db,
    hopSeconds: opts.hopSeconds,
  });
  const ratio = snap.snapped.length ? snap.snapped.filter(Boolean).length / snap.snapped.length : 0;
  const pass = lengthOk(opts.decodedSeconds, opts.runtimeLengthMs, opts.introMs, opts.outroMs) && ratio >= 0.85;
  if (!pass) {
    const starts: number[] = [];
    let cursor = 0;
    for (const duration of opts.fileDurations) {
      starts.push(cursor);
      cursor += duration;
    }
    return { source: "files", titles: opts.fileTitles.slice(), startSeconds: starts };
  }
  return { source: "lookup", titles: opts.found.map((chapter) => chapter.title), startSeconds: snap.starts };
}
