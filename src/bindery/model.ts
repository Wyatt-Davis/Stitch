import type { RowProblem } from "./copy.ts";
import { problemFromCode } from "./copy.ts";

export interface InspectLike {
  code?: string;
  rejected: boolean;
  durationEstimate: number;
  tags?: { track?: string } | null;
}

export interface ChapterRow<T extends InspectLike = InspectLike> {
  id: string;
  file: File;
  /** Relative path from the drop, used as the name suggestBook sorts on. */
  path: string;
  name: string;
  title: string;
  /** False for empty, non-MP3, and unreadable files. Those stay listed but are left out of the book. */
  included: boolean;
  problem?: RowProblem;
  duration: number;
  inspection: T;
}

export interface PoolImage {
  id: string;
  bytes: Uint8Array;
  name?: string;
  width: number;
  height: number;
  mime: "image/jpeg" | "image/png";
  source?: "dropped" | "embedded" | "audible";
  skipped?: "not-chosen";
}

export interface CoverPlanLike {
  cover: {
    candidate: { bytes: Uint8Array; source: "dropped" | "embedded"; name?: string };
    info: { mime: "image/jpeg" | "image/png"; width: number; height: number };
  } | null;
  coverSha256: string | null;
  otherImages: {
    candidate: { bytes: Uint8Array; source: "dropped" | "embedded"; name?: string };
    info: { mime: "image/jpeg" | "image/png"; width: number; height: number };
    sha256: string;
    skipped: "not-chosen";
  }[];
}

export interface PlanLike {
  plan: { chapters: { fileIndex: number; title: string }[] };
  missingTracks: number[];
  method: "track" | "path";
}

/**
 * Accepted files fill the non-rejected slots in suggestBook order.
 * Rejected files come after those chapters, sorted by name.
 */
export function layoutDrop<T extends InspectLike>(
  items: { id: string; file: File; path: string }[],
  inspections: readonly T[],
  sug: PlanLike,
): ChapterRow<T>[] {
  const accepted = sug.plan.chapters;
  let cursor = 0;
  const included: ChapterRow<T>[] = [];
  const rejectedRows: ChapterRow<T>[] = [];
  for (let i = 0; i < items.length; i++) {
    const insp = inspections[i];
    const rejected = !insp || insp.rejected;
    if (rejected) {
      const item = items[i];
      const fallback = { rejected: true, durationEstimate: 0, code: "BAD_FILE" } as T;
      rejectedRows.push({
        id: item.id,
        file: item.file,
        path: item.path,
        name: item.file.name,
        title: item.file.name,
        included: false,
        problem: problemFromCode(insp?.code, true) ?? "bad-file",
        duration: 0,
        inspection: insp ?? fallback,
      });
      continue;
    }
    const chapter = accepted[cursor++];
    const idx = chapter?.fileIndex ?? i;
    const src = items[idx] ?? items[i];
    const srcInsp = inspections[idx] ?? insp;
    included.push({
      id: src.id,
      file: src.file,
      path: src.path,
      name: src.file.name,
      title: chapter?.title || src.file.name,
      included: true,
      problem: problemFromCode(srcInsp.code, false),
      duration: srcInsp.durationEstimate > 0 ? srcInsp.durationEstimate : 0,
      inspection: srcInsp,
    });
  }
  rejectedRows.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" }) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return [...included, ...rejectedRows];
}

/** Valid chapters keep their order. Rejected rows follow them, sorted by name. */
export function groupRows<T extends { included: boolean; name: string }>(rows: readonly T[]): T[] {
  const included = rows.filter((row) => row.included);
  const rejected = rows.filter((row) => !row.included);
  rejected.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" }) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return [...included, ...rejected];
}

export function imagesFromCover(plan: CoverPlanLike): { images: PoolImage[]; coverId: string | null } {
  const images: PoolImage[] = [];
  let coverId: string | null = null;
  if (plan.cover) {
    const id = plan.coverSha256 ?? "cover";
    coverId = id;
    images.push({
      id,
      bytes: plan.cover.candidate.bytes,
      name: plan.cover.candidate.name,
      width: plan.cover.info.width,
      height: plan.cover.info.height,
      mime: plan.cover.info.mime,
      source: plan.cover.candidate.source,
    });
  }
  for (const other of plan.otherImages) {
    images.push({
      id: other.sha256,
      bytes: other.candidate.bytes,
      name: other.candidate.name,
      width: other.info.width,
      height: other.info.height,
      mime: other.info.mime,
      source: "dropped",
      skipped: other.skipped,
    });
  }
  return { images, coverId };
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function otherImages<T extends { id: string; bytes: Uint8Array }>(images: T[], coverId: string | null): T[] {
  const chosen = coverId ? images.find((img) => img.id === coverId) : undefined;
  const kept: T[] = [];
  for (const img of images) {
    if (chosen && (img.id === chosen.id || sameBytes(img.bytes, chosen.bytes))) continue;
    if (kept.some((k) => sameBytes(k.bytes, img.bytes))) continue;
    kept.push(img);
  }
  return kept;
}

function parseTrack(raw: string | undefined): { number: number; total?: number } | undefined {
  if (!raw) return undefined;
  const m = /^\s*(\d+)\s*(?:(?:\/|of)\s*(\d+))?/i.exec(raw);
  if (!m) return undefined;
  return { number: parseInt(m[1], 10), total: m[2] ? parseInt(m[2], 10) : undefined };
}

/** "Track 7 of 17" pairs from a track-ordered suggestBook result. */
export function gapPairs(
  trackLines: (string | undefined)[],
  missing: number[],
  method: string,
): { track: number; total: number }[] {
  if (method !== "track" || missing.length === 0) return [];
  let total = 0;
  for (const raw of trackLines) {
    const t = parseTrack(raw);
    if (!t) continue;
    total = Math.max(total, t.total ?? 0, t.number);
  }
  for (const n of missing) total = Math.max(total, n);
  if (!total) return [];
  return missing.map((track) => ({ track, total }));
}

/** Drop screen when nothing will be in the book. Rejected files can still be listed. */
export function nextPhase(rows: readonly { included: boolean }[]): "empty" | "ready" {
  return rows.some((row) => row.included) ? "ready" : "empty";
}
