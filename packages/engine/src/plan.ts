/**
 * suggestBook: turn a drop (file names + inspectFiles results + dropped
 * images) into the default plan, metadata and cover choice, using the
 * engine's ingest rules. The UI shows this for editing, then passes
 * `plan`, `metadata` and the chosen cover to createBook.
 */
import { orderFiles, normalizeTitle, assignCredits, suggestChapterTitles, titleFromFilename, titleAuthorFromFolder, sharedFolderName, planCover, missingTracks, type OrderMethod, type CoverPlan, type CoverCandidate, type AssignedCredits } from './ingest.ts';
import type { BookMetadata } from './mp4writer.ts';
import type { BookPlan } from './build.ts';
import type { InspectResult } from './inspect.ts';

export interface SuggestedBook {
  /** Chapters for accepted (non-rejected) files, in book order. */
  plan: BookPlan;
  metadata: Omit<BookMetadata, 'cover'>;
  /** Cover rule result (chosen cover + other dropped images for the picker). */
  cover: CoverPlan;
  /** How files were ordered ('track' tags, or natural 'path' order). */
  method: OrderMethod;
  /** Track numbers missing from a track-ordered set (gap warning). */
  missingTracks: number[];
  /** Tag-derived author and narrator, before a folder name fills a blank author. */
  credits: AssignedCredits;
  /** Indexes of dropped files the plan left out. */
  rejected: number[];
}

export async function suggestBook(
  names: readonly string[],
  inspections: readonly InspectResult[],
  images: readonly { name: string; bytes: Uint8Array }[] = [],
): Promise<SuggestedBook> {
  const rejected = inspections.map((r, i) => (r.rejected ? i : -1)).filter((i) => i >= 0);
  const items = names.map((name, i) => ({ name, path: name, i, track: inspections[i].tags?.track, disc: inspections[i].tags?.disc })).filter((x) => !inspections[x.i].rejected);
  const { files: ordered, method } = orderFiles(items);
  const first = ordered.length ? inspections[ordered[0].i].tags : null;
  const credits = assignCredits({
    artist: first?.artist,
    artistValues: first?.artistValues,
    albumArtist: first?.albumArtist,
    albumArtistValues: first?.albumArtistValues,
    composer: first?.composer,
    composerValues: first?.composerValues,
    comment: first?.comment,
  });
  const album = first?.album?.trim() ?? '';
  let author = credits.author;
  let title = album ? normalizeTitle(album) : '';
  let rawShared = '';
  if (!title) {
    const tagged = ordered.map((x) => inspections[x.i].tags?.title?.trim() || '');
    const present = tagged.filter(Boolean);
    if (present.length === 0) {
      const folder = sharedFolderName(ordered.map((x) => x.path || x.name));
      const parsed = folder ? titleAuthorFromFolder(folder) : null;
      if (parsed?.title) {
        title = parsed.title;
        if (!author && parsed.author) author = parsed.author;
      }
    } else if (present.length === ordered.length) {
      const normalized = normalizeTitle(present[0]);
      const same = present.every((item) => normalizeTitle(item).toLowerCase() === normalized.toLowerCase());
      const placeholder = /^\d+$/.test(normalized) || /^(?:chapter|track|part|disc)\s+\d+$/i.test(normalized);
      if (same && normalized && !placeholder) {
        title = normalized;
        rawShared = present[0];
      }
    }
  }
  const narrator = credits.narrator;
  const titles = suggestChapterTitles(ordered.map((x) => inspections[x.i].tags?.title ?? titleFromFilename(x.name)), {
    bookTitles: [first?.album, rawShared, title].filter((t): t is string => !!t),
    authors: [...(first?.artistValues ?? []), first?.artist, author].filter((t): t is string => !!t),
  });
  // Embedded art: the first chapter that has any (covers/different-per-chapter policy).
  const embedded: CoverCandidate[] = ordered.flatMap((x) => (inspections[x.i].tags?.pictures ?? []).map((p) => ({ source: 'embedded' as const, pictureType: p.pictureType, bytes: p.data }))).slice(0, 1);
  const cover = await planCover([...images.map((im) => ({ source: 'dropped' as const, name: im.name, bytes: im.bytes })), ...embedded]);
  const metadata: Omit<BookMetadata, 'cover'> = { title, author, genre: first?.genre ?? 'Audiobook' };
  if (narrator) metadata.narrator = narrator;
  if (first?.year) metadata.year = first.year;
  return {
    plan: { chapters: ordered.map((x, k) => ({ fileIndex: x.i, title: titles[k] })) },
    metadata, cover, method, missingTracks: method === 'track' ? missingTracks(ordered) : [], rejected, credits,
  };
}
