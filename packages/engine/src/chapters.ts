/**
 * Last step before the muxer. Every chapter list (one per file, markers,
 * a lookup, a pasted link, silence breaks) passes through here so a bad
 * start can't throw inside the chapter writer.
 */
export interface SanitizedChapter {
  title: string;
  startSeconds: number;
  fileIndex: number;
}

interface LooseChapter {
  title?: string;
  startSeconds?: number;
  fileIndex?: number;
}

function finite(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function titled(title: string | undefined, index: number): string {
  const text = title?.trim() ?? "";
  return text || `Chapter ${index + 1}`;
}

/** Drop a later start that sits on, or less than half a second after, the previous one. */
function thin(rows: SanitizedChapter[]): SanitizedChapter[] {
  const out: SanitizedChapter[] = [];
  for (const row of rows) {
    const prev = out[out.length - 1];
    if (prev && row.startSeconds - prev.startSeconds < 0.5) continue;
    out.push(row);
  }
  return out;
}

function normalize(chapters: readonly LooseChapter[], totalSeconds: number): SanitizedChapter[] {
  const total = finite(totalSeconds);
  const ceiling = total ?? 0;
  const maxStart = Math.max(0, ceiling - 0.5);
  const parsed: { row: SanitizedChapter; order: number }[] = [];
  chapters.forEach((chapter, order) => {
    const start = finite(chapter.startSeconds);
    if (start === undefined) return;
    if (start >= ceiling) return;
    const clamped = Math.min(Math.max(0, start), maxStart);
    parsed.push({
      order,
      row: { title: chapter.title ?? "", startSeconds: clamped, fileIndex: chapter.fileIndex ?? -1 },
    });
  });
  parsed.sort((a, b) => a.row.startSeconds - b.row.startSeconds || a.order - b.order);
  const ordered = parsed.map((item) => item.row);
  if (ordered.length) ordered[0] = { ...ordered[0], startSeconds: 0 };
  return thin(ordered).map((row, index) => ({ ...row, title: titled(row.title, index) }));
}

/**
 * Coerce, drop, clamp, and sort chapter starts.
 * `fileChapters` is the one-chapter-per-file list used when nothing legal remains.
 */
export function sanitizeChapterList(
  chapters: readonly LooseChapter[],
  totalSeconds: number,
  fileChapters: readonly LooseChapter[] = [],
): SanitizedChapter[] {
  const clean = normalize(chapters, totalSeconds);
  if (clean.length) return clean;
  const fallback = normalize(fileChapters, totalSeconds);
  if (fallback.length) return fallback;
  if (fileChapters.length) {
    return fileChapters.map((chapter, index) => ({
      title: titled(chapter.title, index),
      startSeconds: index === 0 ? 0 : Math.max(0, finite(chapter.startSeconds) ?? 0),
      fileIndex: chapter.fileIndex ?? -1,
    }));
  }
  return [{ title: "Chapter 1", startSeconds: 0, fileIndex: -1 }];
}
