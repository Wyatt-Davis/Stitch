/** h:mm:ss when an hour or more, otherwise m:ss. Rounded to the nearest second. */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const ss = String(sec).padStart(2, "0");
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${ss}`;
  return `${m}:${ss}`;
}

/** Floor to hours and minutes, matching "11h 48m" for 11:48:40. */
export function formatSpan(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

/** Hours and minutes, or minutes and seconds when the book is under an hour. */
export function formatStatsDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${sec}s`;
}

/** Audio bytes of an M4B at this bitrate. Overhead and cover are not included. */
export function estimateAudioBytes(seconds: number, bitrate: number): number {
  if (!(seconds > 0) || !(bitrate > 0)) return 0;
  return Math.round((seconds * bitrate) / 8);
}

/** `19 chapters · 11h 48m · 324 MB` */
export function chapterStatsLine(count: number, seconds: number, bytes: number): string {
  const n = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  const label = `${n} ${n === 1 ? "chapter" : "chapters"}`;
  return `${label} · ${formatStatsDuration(seconds)} · ${formatBytes(bytes)}`;
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1000) return `${Math.round(n)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1000;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  const rounded = v >= 10 ? Math.round(v) : Math.round(v * 10) / 10;
  return `${rounded} ${units[i]}`;
}

/** Round up to the minute. Under a minute stays words; an hour and over uses hours. */
export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 60) return "Less than a minute left";
  const totalMin = Math.ceil(seconds / 60);
  if (totalMin >= 60) {
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    if (m === 0) return `About ${h} h left`;
    return `About ${h} h ${m} min left`;
  }
  return `About ${totalMin} min left`;
}

/** Shown chapter number (1-based) never decreases within a run. */
export function advanceChapter(shown: number, chapterIndex: number): number {
  const n = Number.isFinite(chapterIndex) ? chapterIndex + 1 : 1;
  return Math.max(shown, n);
}

/** Title for the chapter number on screen (1-based), not the raw engine index. */
export function chapterTitle(rows: readonly { title?: string }[], n: number): string {
  if (!Number.isFinite(n) || n < 1) return "";
  return rows[Math.floor(n) - 1]?.title ?? "";
}

/** Index of the found chapter playing at a book time, or -1 before the first one. */
export function foundChapterAt(chapters: readonly { startSeconds: number }[], seconds: number): number {
  if (!Number.isFinite(seconds)) return -1;
  let at = -1;
  for (let index = 0; index < chapters.length; index += 1) {
    if ((chapters[index]?.startSeconds ?? Infinity) <= seconds + 0.5) at = index;
    else break;
  }
  return at;
}

/** Two lines under the progress button. No estimate yet keeps the second line on "Estimating". */
export function progressLines(opts: {
  hasProgress: boolean;
  title: string;
  n: number;
  total: number;
  pct: number;
  eta: string | null;
}): { line1: string; line2: string } {
  if (!opts.hasProgress) return { line1: "", line2: "Estimating time…" };
  const line1 = `Working on ${opts.title} (${opts.n} of ${opts.total})`;
  const line2 = opts.eta ? `${opts.pct}% · ${opts.eta}` : `${opts.pct}% · Estimating time…`;
  return { line1, line2 };
}

export interface EtaHold {
  shown: string | null;
  candidate: string | null;
  since: number | null;
}

/** Minutes implied by an estimate string. "Less than a minute" is 0. */
export function etaMinutes(label: string): number {
  if (/less than a minute/i.test(label)) return 0;
  const hours = /(\d+)\s*h\b/.exec(label);
  const mins = /(\d+)\s*min\b/.exec(label);
  if (!hours && !mins) return Number.POSITIVE_INFINITY;
  return (hours ? Number(hours[1]) : 0) * 60 + (mins ? Number(mins[1]) : 0);
}

/**
 * A lower estimate replaces the one on screen after it has held for 5 s.
 * A higher one waits 30 s. The first estimate shows immediately.
 * A different candidate restarts the clock.
 */
export function stableEta(state: EtaHold, next: string, now: number): EtaHold {
  if (state.shown == null) return { shown: next, candidate: next, since: now };
  if (next === state.shown) return { shown: state.shown, candidate: next, since: now };
  if (next !== state.candidate || state.since == null) return { shown: state.shown, candidate: next, since: now };
  const lower = etaMinutes(next) < etaMinutes(state.shown);
  const wait = lower ? 5_000 : 30_000;
  if (now - state.since >= wait) return { shown: next, candidate: next, since: now };
  return state;
}

/** Milliseconds to wait before dispose() so a download started in the last minute can finish. */
export function disposeDelay(now: number, lastDownloadAt: number | null): number {
  if (lastDownloadAt == null || !Number.isFinite(lastDownloadAt) || !Number.isFinite(now)) return 0;
  return Math.max(0, 60_000 - (now - lastDownloadAt));
}

export interface Hold<T> {
  book: T;
  at: number;
}

/** Add a book to the held list, or dispose it now when nothing was just downloaded. Earlier entries stay. */
export function holdBook<T>(
  held: readonly Hold<T>[],
  book: T,
  now: number,
  lastDownloadAt: number | null,
): { held: Hold<T>[]; disposeNow: T | null } {
  const delay = disposeDelay(now, lastDownloadAt);
  if (delay <= 0) return { held: [...held], disposeNow: book };
  return { held: [...held, { book, at: now + delay }], disposeNow: null };
}

/** Drop one book whose time has come. Other held books stay. */
export function releaseHeld<H extends Hold<unknown>>(held: readonly H[], book: H["book"]): H[] {
  const index = held.findIndex((item) => item.book === book);
  if (index < 0) return [...held];
  return held.filter((_, i) => i !== index);
}

/** Every held book, plus the live one if it is not already in the list. */
export function releaseAllHeld<T>(held: readonly Hold<T>[], current: T | null): T[] {
  const books = held.map((item) => item.book);
  if (current != null && !books.includes(current)) books.push(current);
  return books;
}

/** Where a dragged row lands. 1.5 row-pitches rounds to 2 steps; no movement stays put. */
export function dragTarget(from: number, dy: number, count: number, pitch = 48): number {
  if (count <= 0) return 0;
  const step = pitch > 0 ? pitch : 48;
  const steps = Math.sign(dy) * Math.round(Math.abs(dy) / step);
  return Math.max(0, Math.min(count - 1, from + steps));
}

/** Same half-step rule as dragTarget, using each row's real height plus the list gap. */
export function dragTargetByHeights(from: number, dy: number, heights: readonly number[], gap: number): number {
  const count = heights.length;
  if (count === 0) return 0;
  const g = Number.isFinite(gap) && gap > 0 ? gap : 0;
  const dir = Math.sign(dy);
  let index = Math.max(0, Math.min(count - 1, from));
  if (dir === 0) return index;
  let remaining = Math.abs(dy);
  while (true) {
    const next = index + dir;
    if (next < 0 || next >= count) return index;
    const step = (dir > 0 ? heights[index] : heights[next]) + g;
    const size = step > 0 ? step : 1;
    if (remaining + 1e-9 < size / 2) return index;
    remaining -= size;
    index = next;
  }
}

/** Pixel shift for a neighbour while `from` is dragged to `to`. The dragged row's own outer size, not a fixed pitch. */
export function dragShift(index: number, from: number, to: number, heights: readonly number[], gap: number): number {
  if (index === from || from === to) return 0;
  const g = Number.isFinite(gap) ? gap : 0;
  const size = (heights[from] ?? 0) + g;
  if (from < to && index > from && index <= to) return -size;
  if (to < from && index >= to && index < from) return size;
  return 0;
}

/** Pointer movement plus any scrolling that happened during the drag. */
export function dragOffset(pointerDelta: number, scrollNow: number, scrollStart: number): number {
  return pointerDelta + (scrollNow - scrollStart);
}

/**
 * Distance from the top of row `index` to the next row, or that row's height
 * plus the list gap when there is no neighbour.
 */
export function rowPitch(tops: readonly number[], heights: readonly number[], gap: number, index: number): number {
  const neighbor = index + 1 < tops.length ? index + 1 : index > 0 ? index - 1 : -1;
  if (neighbor >= 0) {
    const pitch = Math.abs(tops[neighbor] - tops[index]);
    if (pitch > 0) return pitch;
  }
  const height = heights[index] ?? 0;
  const g = Number.isFinite(gap) ? gap : 0;
  if (height > 0) return height + g;
  return 64;
}

/** Scroll delta for one frame. 0 away from the edges; 8–16 px inside the 40 px band, faster at the edge. */
export function autoScrollStep(pointerY: number, boxTop: number, boxHeight: number): number {
  const edge = 40;
  const fromTop = pointerY - boxTop;
  const fromBottom = boxTop + boxHeight - pointerY;
  const nearTop = fromTop <= edge;
  const nearBottom = fromBottom <= edge;
  if (!nearTop && !nearBottom) return 0;
  const up = nearTop && (!nearBottom || fromTop <= fromBottom);
  const dist = Math.max(0, Math.min(edge, up ? fromTop : fromBottom));
  const px = Math.round(16 - (dist / edge) * 8);
  return up ? -px : px;
}

/** WCAG contrast of two #rrggbb colours. */
export function contrastRatio(fg: string, bg: string): number {
  const lum = (hex: string) => {
    const n = hex.replace("#", "");
    const channels = [0, 2, 4].map((i) => {
      const v = parseInt(n.slice(i, i + 2), 16) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  };
  const a = lum(fg);
  const b = lum(bg);
  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  return (hi + 0.05) / (lo + 0.05);
}