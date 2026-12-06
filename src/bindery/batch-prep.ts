/** Batch mode: find a queued book's chapter names and people before it is opened or made. */
import { layoutDrop, type ChapterRow, type InspectLike, type PlanLike } from "./model.ts";
import {
  lookupCacheKey,
  narratorFromTags,
  reconcileAuthor,
  shouldLookup,
  titleAfterMatch,
  type LookupBookOptions,
  type LookupMatch,
} from "./lookup.ts";
import { embeddedChapters } from "./markers.ts";
import { seriesPosition, titleFromLabel } from "./batch.ts";

export interface PrepInspection extends InspectLike {
  audioOffset?: number;
  audioEnd?: number;
}

export interface PrepSuggestion extends PlanLike {
  metadata: { title: string; author: string; narrator?: string };
  credits: { author: string; narrator?: string; values: string[] };
}

export interface PrepDeps<I extends PrepInspection, S extends PrepSuggestion> {
  inspect(files: File[]): Promise<I[]>;
  suggest(paths: string[], inspections: I[]): Promise<S>;
  lookup(options: LookupBookOptions): Promise<{ match: LookupMatch | null }>;
  /** Pause scan over this book's files, for lookups that place names at pauses. */
  detectPauses(rows: ChapterRow<I>[]): LookupBookOptions["detectPauses"];
  cached(key: string): LookupMatch | null;
  remember(key: string, match: LookupMatch): void;
  /** The matched listing's place in its series, if the catalog has one. */
  seriesPosition?(match: LookupMatch, signal?: AbortSignal): Promise<number | null>;
}

export interface BatchPrep {
  title: string;
  author: string;
  narrator: string;
  /** Chapter names were found online or in the files' own markers. */
  found: boolean;
  /** A search ran and found no chapter names. */
  missed: boolean;
  /** Place in the series: from the listing, else from the tags or folder name. */
  position: number | null;
}

const IMAGE_NAME = /\.(?:jpe?g|png|webp|heic|heif)$/i;

/**
 * The same first steps a dropped book takes: read the files, plan the book,
 * and look up its chapter names. A found match is cached under the key the
 * open book uses, so opening or making it later reuses the result.
 */
export async function prepareBatchBook<I extends PrepInspection, S extends PrepSuggestion>(
  files: readonly { file: File; path: string }[],
  label: string,
  deps: PrepDeps<I, S>,
  signal?: AbortSignal,
): Promise<BatchPrep> {
  const audio = files.filter((item) => !IMAGE_NAME.test(item.file.name));
  const inspections = await deps.inspect(audio.map((item) => item.file));
  const sug = await deps.suggest(audio.map((item) => item.path || item.file.name), inspections);
  const items = audio.map((item, i) => ({ id: `prep-${i}`, file: item.file, path: item.path || item.file.name }));
  const rows = layoutDrop(items, inspections, sug).filter((row) => row.included);
  const tagTitle = sug.metadata.title.trim();
  const title = tagTitle || titleFromLabel(label);
  const tagAuthor = sug.credits.author.trim();
  const author = sug.metadata.author.trim();
  const tagged = narratorFromTags(sug.metadata.narrator);
  const album = (inspections.find((insp) => !insp.rejected)?.tags as { album?: string } | null | undefined)?.album ?? "";
  const textPosition = seriesPosition([label, album, tagTitle]);
  const plain: BatchPrep = { title, author, narrator: tagged.narrator, found: false, missed: false, position: textPosition };
  if (rows.length === 0) return plain;
  const durations = rows.map((row) => row.duration);
  const embedded = embeddedChapters(rows.map((row) => ({ tags: (row.inspection as PrepInspection).tags as never, duration: row.duration })));
  if (embedded) return { ...plain, found: true };
  const canSearch = shouldLookup({ phase: "ready", edited: false, suppressed: false, title, author, titles: rows.map((row) => row.title) });
  if (!canSearch || signal?.aborted) return plain;
  const missed: BatchPrep = { ...plain, missed: true };
  const key = lookupCacheKey(title, author, durations);
  let match = deps.cached(key);
  if (!match) {
    const outcome = await deps.lookup({
      title,
      author,
      narrator: tagged.narrator || undefined,
      totalSeconds: durations.reduce((sum, n) => sum + n, 0),
      fileDurations: durations,
      fileTitles: rows.map((row) => row.title),
      signal,
      sources: true,
      detectPauses: deps.detectPauses(rows),
    });
    match = outcome.match;
    if (match && !match.breaksOnly) deps.remember(key, match);
  }
  if (!match || match.breaksOnly) return missed;
  const listed = deps.seriesPosition && match.asin ? await deps.seriesPosition(match, signal).catch(() => null) : null;
  const people = reconcileAuthor({
    author,
    source: author ? "tags" : "none",
    tagAuthor,
    audibleAuthor: "",
    tagValues: sug.credits.values,
    matchAuthors: match.authors ?? [],
    matchNarrators: match.narrators ?? [],
    tagNarrator: (sug.credits.narrator ?? "").trim(),
  });
  return {
    title: titleAfterMatch(tagTitle ? "tags" : "none", title, match).title,
    author: people.author,
    narrator: match.narrator?.trim() || tagged.narrator,
    found: true,
    missed: false,
    position: listed ?? textPosition,
  };
}
