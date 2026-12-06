import { formatStatsDuration } from "./format.ts";
import {
  pauseWindows,
  readableFileTitles,
  type PausePoint,
  type PauseWindow,
} from "./pauses.ts";

export type { PausePoint };

export const RELAY_URL = "https://stitch-relay.stitch-m4b.workers.dev";
export const AUDNEX_URL = "https://api.audnex.us";
export const ALT_TIMEOUT_MS = 9000;
export const PAUSE_BUDGET_MS = 45_000;
export const COUNT_MATCH_BUDGET_MS = 60_000;
export const DONE_ADDED = "Chapter names added from the published audiobook.";
export const DONE_FAILED = "Chapter names didn't line up with your recording, so chapters are numbered Chapter 1, Chapter 2…";
export const LISTING_ERROR = "Couldn't find that book at that link.";
export const LINK_PLACEHOLDER = "Paste a new link";
export const USE_NUMBERED = "Convert to Numbered Chapters";
export const USE_DIFFERENT = "Use Different Link";
export const NO_CHAPTERS = "No chapter names found";

const LOOKING_LINE = "Looking up chapter names…";
const SOURCED_LINE = "Chapter names found online";
const LENGTH_LINE = "Length doesn't match this listing, so chapters may be off.";
const EDITION_ERROR = "That edition's chapters didn't line up with your files.";

export type AudibleRegion = "us" | "uk" | "ca" | "au" | "de" | "fr";
export type LookupFailure = "none" | "offline" | "misaligned" | "no-chapters";
export type ListingFailure = "invalid" | "offline" | "no-chapters" | "edition" | "different-book";
export type FieldSource = "none" | "tags" | "user" | "audible";
export type LookupStatus = "idle" | "looking" | "found" | "miss" | "reverted";

export interface RemoteChapter {
  title: string;
  startOffsetMs: number;
  lengthMs: number;
}

export interface RemoteChapters {
  runtimeLengthMs: number;
  brandIntroDurationMs: number;
  brandOutroDurationMs: number;
  chapters: RemoteChapter[];
  /** Audnexus sets this false when the chapter times are not exact. */
  isAccurate?: boolean;
}

export interface RelayProduct {
  asin: string;
  title: string;
  subtitle?: string;
  authors?: string[];
  narrators?: string[];
  runtimeMin: number;
  format?: string;
}

export interface FoundChapter {
  title: string;
  startSeconds: number;
}

export interface LookupMatch {
  asin: string;
  title: string;
  narrator: string;
  runtimeLengthMs: number;
  brandIntroDurationMs: number;
  brandOutroDurationMs: number;
  shifted: boolean;
  fileCount: number;
  chapters: FoundChapter[];
  region: AudibleRegion;
  lengthMismatch?: boolean;
  adjusted?: boolean;
  /** Chapter times came from a listing Audnexus marked inaccurate, or were placed on pauses. */
  approximate?: boolean;
  /** Hoopla / MusicBrainz / file names / pause placement / embedded markers. Absent means an Audible listing. */
  origin?: "audible" | "hoopla" | "musicbrainz" | "files" | "recording" | "markers";
  sourceUrl?: string;
  /** Catalog id (Hoopla numeric id or MusicBrainz release MBID), when the link is not an ASIN. */
  sourceId?: string;
  /** False when this ASIN's Audnexus chapter fetch did not succeed. Absent means the names came from a successful fetch. */
  listed?: boolean;
  placedAtPauses?: boolean;
  /** Narrator of the edition whose pause positions were kept when titles came from somewhere else. */
  timingNarrator?: string;
  /** Pause positions kept, but the titles are not a published chapter list. */
  breaksOnly?: boolean;
  /** Names came from a different edition than the one whose boundaries were kept. */
  borrowedNames?: boolean;
  /** Another edition had the same chapter count, so its names were placed on stand-out pauses. */
  countMatched?: boolean;
  /** A title-matched Audnexus chapter fetch failed after its retry. */
  namesUnreachable?: boolean;
  /** Long recording with no online list: offer to scan the whole file. */
  offerBreaks?: boolean;
  /** Which embedded tag supplied the chapter list. */
  markerSource?: "mediamarkers" | "id3chap";
  /** Authors of the accepted listing, when the catalog named them. */
  authors?: string[];
  /** Every narrator of the accepted listing. `narrator` is these joined with ", ". */
  narrators?: string[];
}

export interface MisalignedBook {
  asin: string;
  region: AudibleRegion;
  title: string;
}

export interface LookupSession {
  status: LookupStatus;
  match: LookupMatch | null;
  titles: string[] | null;
  undo: string[] | null;
  edited: boolean;
  failure?: LookupFailure | null;
  offer?: boolean;
  manual?: boolean;
  /** First listing whose chapters did not line up, when failure is misaligned. */
  book?: MisalignedBook | null;
}

export interface NarratorState {
  source: FieldSource;
  narrator: string;
  open: boolean;
}

export interface LookupBookOptions {
  title: string;
  author: string;
  narrator?: string;
  totalSeconds: number;
  fileDurations: readonly number[];
  fileTitles?: readonly string[];
  pauses?: readonly number[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  relayUrl?: string;
  audnexUrl?: string;
  signal?: AbortSignal;
  /** Fired when a candidate's chapter list is requested, so a cover can load in parallel. */
  onAsin?(asin: string, region: AudibleRegion): void;
  /**
   * Other catalogs, pause matching, and file-name chapters.
   * Off by default so callers that only mock the Audible relay keep today's results.
   */
  sources?: boolean;
  altTimeoutMs?: number;
  onStatus?(text: string | null): void;
  detectPauses?(windows: readonly PauseWindow[], signal: AbortSignal, deadline?: number): Promise<{ pauses: PausePoint[]; decodedSeconds: number }>;
}

export interface LookupListingOptions {
  input: string;
  totalSeconds: number;
  fileDurations?: readonly number[];
  fileTitles?: readonly string[];
  pauses?: readonly number[];
  /** Detector output for a pasted link. Unit tests inject this instead of scanning audio. */
  pausePoints?: readonly PausePoint[];
  detectPauses?(windows: readonly PauseWindow[], signal: AbortSignal, deadline?: number): Promise<{ pauses: PausePoint[]; decodedSeconds: number }>;
  /** Undefined keeps the legacy path that still returns a length-mismatch match. */
  bookTitle?: string;
  author?: string;
  relayUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  audnexUrl?: string;
  signal?: AbortSignal;
}

export type ListingResult =
  | { ok: true; match: LookupMatch }
  | { ok: false; error: string; failure: ListingFailure };

interface RegionProduct {
  product: RelayProduct;
  region: AudibleRegion;
}

const GENERIC_WORD = "capítulo|capitulo|rozdział|hoofdstuk|chapter|chapitre|kapitel|partie|parte|глава|track|teil|disc|side|tape|part|cd";
const SEARCH_REGIONS: AudibleRegion[] = ["us", "uk", "ca", "au"];
const REGION_RANK: Record<AudibleRegion, number> = { us: 0, uk: 1, ca: 2, au: 3, de: 4, fr: 5 };
const AUDIBLE_HOST: Record<AudibleRegion, string> = {
  us: "www.audible.com",
  uk: "www.audible.co.uk",
  ca: "www.audible.ca",
  au: "www.audible.com.au",
  de: "www.audible.de",
  fr: "www.audible.fr",
};
const ASIN_RE = /B0[0-9A-Z]{8}|\d{9}[\dX]/i;
const SIZED_COVER_RE = /\._[^.]+(?=\.(jpe?g|png)(?:[?#]|$))/i;

function finiteNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function collapseSpace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function isRomanOrInt(token: string): boolean {
  if (/^\d+$/.test(token)) return true;
  if (/^i$/i.test(token)) return false;
  return /^(?:m{0,4})(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/i.test(token);
}

/** A library label such as "Chapter 12" or "Disc 2 Track 04", not a real title. */
export function isGenericTitle(title: string): boolean {
  const trimmed = title.trim();
  if (trimmed === "" || /^\d+$/.test(trimmed)) return true;
  let rest = trimmed;
  const disc = /^(disc|cd|side|tape)(?![\p{L}])\s*[-_.:]?\s*([0-9]+|[ivxlcdm]+)(?:\s*[-_.:]\s*|\s+)/iu.exec(rest);
  if (disc && isRomanOrInt(disc[2])) rest = rest.slice(disc[0].length).trim();
  const numbered = new RegExp(
    `^(${GENERIC_WORD})(?![\\p{L}])\\s*[-_.:]?\\s*([0-9]+|[ivxlcdm]+)(?:\\s+of\\s+[0-9]+)?$`,
    "iu",
  ).exec(rest);
  return numbered ? isRomanOrInt(numbered[2]) : false;
}

function stripTitleContext(title: string, book = "", author = ""): string {
  let text = ` ${collapseSpace(title)} `;
  const seeds = [book, author].map((part) => collapseSpace(part)).filter((part) => part.length >= 2);
  const tokens = [...seeds];
  for (const seed of seeds) {
    const article = /^(?:the|a|an)\s+(.+)$/i.exec(seed);
    if (article) tokens.push(article[1]);
  }
  tokens.sort((a, b) => b.length - a.length);
  for (const token of tokens) {
    text = text.replace(
      new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(token)}(?![\\p{L}\\p{N}])`, "giu"),
      "$1 ",
    );
  }
  text = text
    .replace(/[([]\s*\d{1,3}\s*(?:of|\/)\s*\d{1,3}\s*[)\]]/gi, " ")
    .replace(/(^|\s)\d{1,3}\s*(?:of|\/)\s*\d{1,3}(?=\s|$)/gi, "$1 ");
  return collapseSpace(text.replace(/^[\s\-–—_.:;|/]+|[\s\-–—_.:;|/]+$/g, ""));
}

function sharedNumberedPrefix(titles: readonly string[]): boolean {
  if (titles.length === 0) return false;
  let prefix: string | null = null;
  for (const title of titles) {
    const match = /^(.*?)(\d+)\s*$/.exec(title.trim());
    if (!match) return false;
    const head = match[1].trim().toLowerCase();
    if (!head || head.length > 24) return false;
    if (prefix === null) prefix = head;
    else if (prefix !== head) return false;
  }
  return prefix !== null;
}

export function titlesLookGeneric(titles: readonly string[], book = "", author = ""): boolean {
  if (titles.length === 0) return false;
  const stripped = titles.map((title) => stripTitleContext(title, book, author));
  return stripped.every((title) => isGenericTitle(title)) || sharedNumberedPrefix(stripped);
}

export function lookupSkipped(input: { edited: boolean; title: string; author: string; titles: readonly string[] }): boolean {
  if (input.edited || !input.title.trim() || input.titles.length === 0) return true;
  return !titlesLookGeneric(input.titles, input.title, input.author);
}

export function shouldLookup(input: {
  phase: string;
  edited: boolean;
  suppressed: boolean;
  title: string;
  author: string;
  titles: readonly string[];
}): boolean {
  if (input.phase !== "ready" || input.edited || input.suppressed || !input.title.trim() || !input.titles.length) {
    return false;
  }
  return titlesLookGeneric(input.titles, input.title, input.author);
}

/** Fold a chapter shorter than 5s into the next one, or into the previous one if it is last. */
export function foldShortChapters(chapters: readonly RemoteChapter[]): RemoteChapter[] {
  const kept: RemoteChapter[] = [];
  let pending: RemoteChapter | null = null;
  for (const chapter of chapters) {
    if (chapter.lengthMs < 5000) {
      pending = pending
        ? { title: pending.title, startOffsetMs: pending.startOffsetMs, lengthMs: pending.lengthMs + chapter.lengthMs }
        : { title: chapter.title, startOffsetMs: chapter.startOffsetMs, lengthMs: chapter.lengthMs };
      continue;
    }
    if (pending) {
      kept.push({
        title: chapter.title,
        startOffsetMs: pending.startOffsetMs,
        lengthMs: pending.lengthMs + chapter.lengthMs,
      });
      pending = null;
    } else {
      kept.push(chapter);
    }
  }
  if (pending && kept.length) {
    const last = kept[kept.length - 1];
    kept[kept.length - 1] = { ...last, lengthMs: last.lengthMs + pending.lengthMs };
  }
  return kept;
}

function lengthTolerance(seconds: number): number {
  return Math.max(3, Math.abs(seconds) * 0.001);
}

export function lengthsMatch(ours: number, runtime: number, intro = 0, outro = 0): { ok: boolean; shifted: boolean } {
  const tolerance = lengthTolerance(Math.max(ours, runtime));
  const direct = Math.abs(ours - runtime);
  const edge = intro + outro;
  const shifted = Math.abs(ours - (runtime - edge));
  const directOk = direct <= tolerance;
  const shiftedOk = edge > 0 && shifted <= tolerance;
  if (directOk && (!shiftedOk || direct <= shifted)) return { ok: true, shifted: false };
  if (shiftedOk) return { ok: true, shifted: true };
  return { ok: false, shifted: false };
}

function boundaryTolerance(position: number): number {
  return 2 + Math.abs(position) * 0.00022011513714866238;
}

function interiorBoundaries(durations: readonly number[]): number[] {
  const starts: number[] = [];
  let at = 0;
  for (let index = 0; index < durations.length; index += 1) {
    if (index > 0) starts.push(at);
    at += durations[index] ?? 0;
  }
  return starts;
}

function near(position: number, marks: readonly number[], tolerance: number): boolean {
  return marks.some((mark) => Math.abs(position - mark) <= tolerance);
}

function fileStarts(durations: readonly number[]): number[] {
  const starts = [0];
  let at = 0;
  for (let index = 0; index < durations.length - 1; index += 1) {
    at += durations[index] ?? 0;
    starts.push(at);
  }
  return starts;
}

/** Equal counts use the original 2s boundary rule, so a 2s first file is not "near" chapter 0. */
function markersHold(fileDurations: readonly number[], chapterStarts: readonly number[], pauses?: readonly number[]): boolean {
  if (fileDurations.length > 0 && fileDurations.length === chapterStarts.length) {
    const boundaries = fileStarts(fileDurations);
    return chapterStarts.every((start) => boundaries.some((boundary) => Math.abs(start - boundary) <= 2));
  }
  return boundariesHold(fileDurations, chapterStarts, pauses);
}

function boundariesHold(fileDurations: readonly number[], chapterStarts: readonly number[], pauses?: readonly number[]): boolean {
  const boundaries = interiorBoundaries(fileDurations);
  if (boundaries.length === 0) return true;
  const hits = boundaries.filter((boundary) => near(boundary, chapterStarts, boundaryTolerance(boundary))).length;
  if (hits / boundaries.length >= 0.8) return hits === boundaries.length;
  if (chapterStarts.length === 0) return false;
  const marks = pauses ?? [];
  return chapterStarts.filter((start) => near(start, marks, 2)).length / chapterStarts.length >= 0.8;
}

function alignChapters(totalSeconds: number, remote: RemoteChapters): { shifted: boolean; chapters: FoundChapter[] } | null {
  const folded = foldShortChapters(remote.chapters);
  const runtime = remote.runtimeLengthMs / 1000;
  const intro = remote.brandIntroDurationMs / 1000;
  const fit = lengthsMatch(totalSeconds, runtime, intro, remote.brandOutroDurationMs / 1000);
  if (!fit.ok) return null;
  const shift = fit.shifted ? intro : 0;
  const chapters: FoundChapter[] = [];
  for (const chapter of folded) {
    const start = chapter.startOffsetMs / 1000 - shift;
    if (start >= totalSeconds - 0.05) continue;
    chapters.push({ title: chapter.title, startSeconds: Math.max(0, start) });
  }
  return chapters.length === 0 ? null : { shifted: fit.shifted, chapters };
}

export function chaptersFromListing(totalSeconds: number, remote: RemoteChapters): {
  shifted: boolean;
  lengthMismatch: boolean;
  chapters: FoundChapter[];
} | null {
  const normalized = normalizeRemote(remote);
  const folded = foldShortChapters(normalized.chapters);
  if (folded.length === 0) return null;
  if (lengthsMatch(totalSeconds, normalized.runtimeLengthMs / 1000, normalized.brandIntroDurationMs / 1000, normalized.brandOutroDurationMs / 1000).ok) {
    const aligned = alignChapters(totalSeconds, normalized);
    return aligned ? { shifted: aligned.shifted, lengthMismatch: false, chapters: aligned.chapters } : null;
  }
  const clipped: FoundChapter[] = [];
  for (const chapter of folded) {
    const start = chapter.startOffsetMs / 1000;
    if (start >= totalSeconds - 0.05) continue;
    clipped.push({ title: chapter.title, startSeconds: Math.max(0, start) });
  }
  if (clipped.length === 0) {
    const end = Math.max(0, totalSeconds);
    for (const chapter of folded) {
      clipped.push({ title: chapter.title, startSeconds: Math.max(0, Math.min(end, chapter.startOffsetMs / 1000)) });
    }
  }
  return { shifted: false, lengthMismatch: true, chapters: clipped };
}

function normalizeRemote(remote: RemoteChapters): RemoteChapters {
  return {
    runtimeLengthMs: finiteNumber(remote.runtimeLengthMs),
    brandIntroDurationMs: finiteNumber(remote.brandIntroDurationMs),
    brandOutroDurationMs: finiteNumber(remote.brandOutroDurationMs),
    chapters: remote.chapters ?? [],
    ...(remote.isAccurate === false ? { isAccurate: false } : {}),
  };
}

function stripWww(host: string): string {
  return host.toLowerCase().replace(/^www\./, "");
}

function regionFromHost(host: string): AudibleRegion {
  const name = stripWww(host);
  if (name === "audible.com.au" || name.endsWith(".audible.com.au")) return "au";
  if (name === "audible.co.uk" || name.endsWith(".audible.co.uk")) return "uk";
  if (name === "audible.ca" || name.endsWith(".audible.ca")) return "ca";
  if (name === "audible.de" || name.endsWith(".audible.de")) return "de";
  if (name === "audible.fr" || name.endsWith(".audible.fr")) return "fr";
  return "us";
}

function isAudibleHost(host: string): boolean {
  const name = stripWww(host);
  return name === "audible.com" || name.endsWith(".audible.com")
    || name === "audible.co.uk" || name.endsWith(".audible.co.uk")
    || name === "audible.ca" || name.endsWith(".audible.ca")
    || name === "audible.com.au" || name.endsWith(".audible.com.au")
    || name === "audible.de" || name.endsWith(".audible.de")
    || name === "audible.fr" || name.endsWith(".audible.fr");
}

export function parseAudibleLink(input: string): { asin: string; region: AudibleRegion } | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const bare = /^(?:B0[0-9A-Z]{8}|\d{9}[\dX])$/i.exec(trimmed);
  if (bare) return { asin: bare[0].toUpperCase(), region: "us" };
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }
  if (!isAudibleHost(url.hostname)) return null;
  const asin = ASIN_RE.exec(url.pathname);
  return asin ? { asin: asin[0].toUpperCase(), region: regionFromHost(url.hostname) } : null;
}

const PRODUCT_ASIN = /^[A-Z0-9]{10}$/;
const MB_UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** The exact Audible product page in the store the listing came from. Never a search page. */
export function audibleListingUrl(
  asin: string,
  region: AudibleRegion = "us",
  _book: { title?: string; author?: string } = {},
): string | null {
  const id = asin.trim().toUpperCase();
  if (!PRODUCT_ASIN.test(id)) return null;
  const host = AUDIBLE_HOST[region] ?? AUDIBLE_HOST.us;
  return `https://${host}/pd/${id}?ipRedirectOverride=true`;
}

/** Canonical Hoopla audiobook page. Accepts a numeric id or a /title/ or /audiobook/ URL. */
export function hooplaListingUrl(idOrUrl: string): string | null {
  const trimmed = idOrUrl.trim();
  if (/^\d+$/.test(trimmed)) return `https://www.hoopladigital.com/audiobook/${trimmed}`;
  const id = trimmed.match(/\/(?:title|audiobook)\/(\d+)/i)?.[1];
  return id ? `https://www.hoopladigital.com/audiobook/${id}` : null;
}

/** MusicBrainz release page, only when the id is a UUID. */
export function musicBrainzListingUrl(idOrUrl: string): string | null {
  const id = idOrUrl.match(MB_UUID)?.[0];
  return id ? `https://musicbrainz.org/release/${id}` : null;
}

export function sourceLinkLabel(title: string, narrator: string, platform: string): string {
  const name = title.trim();
  const voice = narrator.trim();
  return voice ? `${name}, narrated by ${voice} (opens ${platform})` : `${name} (opens ${platform})`;
}

/** Tooltip for an audible.com search link, which is not a product page. */
export function audibleSearchLabel(title: string, author: string): string {
  const name = title.trim();
  const by = author.trim();
  return by ? `${name} by ${by} (Audible search)` : `${name} (Audible search)`;
}

export interface PausePlacementCopy {
  platform: "Audible" | "Hoopla" | "MusicBrainz";
  href: string | null;
  label: string | null;
}

/** Platform name and product page for a chapter-source line. No href means plain text. */
export function pausePlacementCopy(match: LookupMatch, author = ""): PausePlacementCopy {
  const platform = match.origin === "hoopla" ? "Hoopla" : match.origin === "musicbrainz" ? "MusicBrainz" : "Audible";
  const book = { title: match.title, author };
  let href: string | null = null;
  if (match.origin === "hoopla") {
    href = hooplaListingUrl(match.sourceId || match.sourceUrl || "");
  } else if (match.origin === "musicbrainz") {
    href = musicBrainzListingUrl(match.sourceId || match.sourceUrl || "");
  } else if (match.listed !== false) {
    href = audibleListingUrl(match.asin, match.region, book);
  }
  const label = href ? sourceLinkLabel(match.title, match.narrator, platform) : null;
  return { platform, href, label };
}

export function largerCoverUrl(url: string): string {
  return url.trim().replace(SIZED_COVER_RE, "");
}

export function coverCandidateUrls(url: string): string[] {
  const trimmed = url.trim();
  if (!trimmed) return [];
  const larger = largerCoverUrl(trimmed);
  return larger === trimmed ? [trimmed] : [larger, trimmed];
}

export function userSuppliedCover(flags: { picked: boolean; embedded: boolean; dropped: boolean }): boolean {
  return flags.picked || flags.embedded || flags.dropped;
}

export function withoutAudibleCover<T extends { id: string; source?: string }>(images: T[], coverId: string | null): { images: T[]; coverId: string | null } {
  if (!images.some((image) => image.source === "audible")) return { images, coverId };
  const kept = images.filter((image) => image.source !== "audible");
  return { images: kept, coverId: coverId != null && kept.some((image) => image.id === coverId) ? coverId : null };
}

function looksLikeImage(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  return (bytes[0] === 255 && bytes[1] === 216) || (bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71);
}

function callFetch(fetchImpl: typeof fetch, url: string, signal: AbortSignal): Promise<Response> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error("aborted"));
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve(fetchImpl(url, { signal })).then(
      (response) => {
        signal.removeEventListener("abort", abort);
        resolve(response);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok) return null;
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export async function fetchListingCover(options: {
  asin: string;
  region?: AudibleRegion;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  audnexUrl?: string;
  signal?: AbortSignal;
}): Promise<Uint8Array | null> {
  const asin = options.asin.trim();
  if (!asin || (typeof navigator !== "undefined" && navigator.onLine === false)) return null;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8000;
  const audnexUrl = options.audnexUrl ?? AUDNEX_URL;
  const region = options.region ?? "us";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const stop = () => controller.abort();
  options.signal?.addEventListener("abort", stop);
  try {
    const body = await readJson(await callFetch(fetchImpl, `${audnexUrl}/books/${encodeURIComponent(asin)}?region=${encodeURIComponent(region)}`, controller.signal));
    const image = typeof (body as { image?: unknown } | null)?.image === "string" ? (body as { image: string }).image : "";
    for (const url of coverCandidateUrls(image)) {
      try {
        const response = await callFetch(fetchImpl, url, controller.signal);
        if (!response.ok) continue;
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (!looksLikeImage(bytes)) continue;
        return bytes;
      } catch {
        // try the next candidate
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", stop);
  }
}

/** The listing's place in its series, when the catalog gives one. */
export async function fetchSeriesPosition(options: {
  asin: string;
  region?: AudibleRegion;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  audnexUrl?: string;
  signal?: AbortSignal;
}): Promise<number | null> {
  const asin = options.asin.trim();
  if (!asin || (typeof navigator !== "undefined" && navigator.onLine === false)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);
  const stop = () => controller.abort();
  options.signal?.addEventListener("abort", stop);
  try {
    const url = `${options.audnexUrl ?? AUDNEX_URL}/books/${encodeURIComponent(asin)}?region=${encodeURIComponent(options.region ?? "us")}`;
    const body = await readJson(await callFetch(options.fetchImpl ?? fetch, url, controller.signal)) as
      { seriesPrimary?: { position?: unknown } | null } | null;
    const raw = body?.seriesPrimary?.position;
    const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number.parseFloat(raw) : NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", stop);
  }
}

/** Colon, subtitle, and "unabridged" stripped. Used for the FIX-36 prefix comparison. */
export function normalizeBookTitle(title: string): string {
  let text = title.toLowerCase();
  text = text.replace(/\(\s*unabridged\s*\)/g, " ");
  text = text.replace(/\(\s*abridged\s*\)/g, " ");
  text = text.replace(/\bunabridged\b/g, " ");
  text = text.split(/\s*(?::|\u2014|\u2013|\s-\s)\s*/)[0] ?? "";
  text = text.replace(/\bbook\s+(?:\d+|[ivxlcdm]+)\b/g, " ");
  text = text.replace(/[^\p{L}\p{N}\s]+/gu, " ");
  text = text.replace(/\s+/g, " ").trim();
  text = text.replace(/^(?:the|a|an)\s+/, "");
  return text.trim();
}

/** Full title, keeping a colon subtitle. "(Unabridged)" still drops. */
export function normalizeFullTitle(title: string): string {
  let text = title.toLowerCase();
  text = text.replace(/\(\s*unabridged\s*\)/g, " ");
  text = text.replace(/\(\s*abridged\s*\)/g, " ");
  text = text.replace(/\bbook\s+(?:\d+|[ivxlcdm]+)\b/g, " ");
  text = text.replace(/[^\p{L}\p{N}\s]+/gu, " ");
  text = text.replace(/\s+/g, " ").trim();
  text = text.replace(/^(?:the|a|an)\s+/, "");
  return text.trim();
}

function titleSaysAbridged(title: string): boolean {
  return /\babridged\b/i.test(title) && !/\bunabridged\b/i.test(title);
}

function productIsAbridged(product: RelayProduct): boolean {
  return product.format?.trim().toLowerCase() === "abridged";
}

function titleSubtitle(title: string): string {
  return title.split(/\s*(?::|\u2014|\u2013|\s-\s)\s*/).slice(1).join(" ").trim();
}

function productFullTitle(product: { title?: string; subtitle?: string }): string {
  const subtitle = product.subtitle?.trim() ?? "";
  const title = product.title ?? "";
  const combined = subtitle && !title.toLowerCase().includes(subtitle.toLowerCase()) ? `${title} ${subtitle}` : title;
  return normalizeFullTitle(combined);
}

function subtitleEmpty(product: { title?: string; subtitle?: string }): boolean {
  return !(product.subtitle ?? "").trim() && titleSubtitle(product.title ?? "") === "";
}

function wordBag(value: string): string[] {
  return value.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, " ").split(/\s+/).filter(Boolean).sort();
}

function authorsOverlap(author: string, authors: readonly string[] | undefined): boolean {
  const ours = wordBag(author);
  if (!ours.length || !authors?.length) return false;
  return authors.some((name) => {
    const theirs = wordBag(name);
    if (!theirs.length) return false;
    const [shorter, longer] = ours.length <= theirs.length ? [ours, theirs] : [theirs, ours];
    const bag = new Set(longer);
    return shorter.every((word) => bag.has(word));
  });
}

function narratorMatches(product: { narrators?: readonly string[] }, narrator: string | undefined): boolean {
  const wanted = narrator?.trim().toLowerCase();
  if (!wanted) return false;
  return (product.narrators ?? []).some((name) => {
    const text = name.trim().toLowerCase();
    return text === wanted || text.includes(wanted) || wanted.includes(text);
  });
}

export function sameBookTitle(userTitle: string, listingTitle: string, listingSubtitle = ""): boolean {
  const listing = { title: listingTitle, subtitle: listingSubtitle };
  const full = normalizeFullTitle(userTitle);
  if (full && (productFullTitle(listing) === full || normalizeFullTitle(listingTitle) === full)) return true;
  const prefix = normalizeBookTitle(userTitle);
  return Boolean(prefix) && subtitleEmpty(listing) && normalizeBookTitle(listingTitle) === prefix;
}

function selectLoose(products: readonly RegionProduct[], title: string, author: string, totalSeconds: number, narrator: string | undefined): RegionProduct[] {
  const abridgedTitle = titleSaysAbridged(title);
  const authored = products.filter((item) => (abridgedTitle || !productIsAbridged(item.product)) && authorsOverlap(author, item.product.authors));
  const full = normalizeFullTitle(title);
  if (!full) return [];
  let matched = authored.filter((item) => productFullTitle(item.product) === full || normalizeFullTitle(item.product.title ?? "") === full);
  if (matched.length === 0) {
    const prefix = normalizeBookTitle(title);
    matched = authored.filter((item) => normalizeBookTitle(item.product.title ?? "") === prefix && subtitleEmpty(item.product));
  }
  if (matched.length === 0) return [];
  const narrated = matched.filter((item) => narratorMatches(item.product, narrator));
  const rest = narrated.length ? matched.filter((item) => !narratorMatches(item.product, narrator)) : [];
  const byRuntime = (list: RegionProduct[]) => list.slice().sort((a, b) => {
    const delta = Math.abs(a.product.runtimeMin * 60 - totalSeconds) - Math.abs(b.product.runtimeMin * 60 - totalSeconds);
    if (Math.abs(delta) > 1e-9) return delta;
    const us = (item: RegionProduct) => (item.region === "us" ? 0 : 1);
    return us(a) - us(b) || (REGION_RANK[a.region] ?? 9) - (REGION_RANK[b.region] ?? 9);
  });
  return narrated.length ? [...byRuntime(narrated), ...byRuntime(rest)] : byRuntime(matched);
}

function isEdgeCredits(title: string): boolean {
  return /^(opening|end|ending|closing)\s+credits$/i.test(title.trim());
}

function ignoredListingRow(title: string): boolean {
  const text = title.trim();
  return isEdgeCredits(text) || /^(?:intro|introduction|outro)$/i.test(text);
}

const GENERIC_DIGIT = /^(?:chapter|part|track|section|disc)?\s*[0-9ivxlc]+$/i;
const NUMBER_WORD = "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty(?:[- ]?[a-z]+)?";
const GENERIC_WORD_NUM = new RegExp(`^(?:chapter|part)\\s+(?:${NUMBER_WORD})$`, "i");

function placeholderKind(title: string): "digit" | "word" | "real" {
  const text = title.trim();
  if (text === "" || GENERIC_DIGIT.test(text)) return "digit";
  if (GENERIC_WORD_NUM.test(text)) return "word";
  return "real";
}

/**
 * Generic when at least 80% of the non-credit rows are placeholders.
 * Spelled numbers ("Chapter One") count only when the list has no real title,
 * so a contents list that also names a scene is not discarded for numbering the rest.
 */
export function isGeneric(titles: readonly string[]): boolean {
  const body = titles.map((title) => title.trim()).filter((title) => !ignoredListingRow(title));
  if (body.length === 0) return false;
  const kinds = body.map(placeholderKind);
  const hasReal = kinds.some((kind) => kind === "real");
  const counted = hasReal
    ? kinds.filter((kind) => kind === "digit").length
    : kinds.filter((kind) => kind !== "real").length;
  return counted / body.length >= 0.8 - 1e-9;
}

/** True when at least 80% of the non-credit titles are placeholders. */
export function listingTitlesAreGeneric(titles: readonly string[]): boolean {
  return isGeneric(titles);
}

function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

interface SnapGate {
  spanRatio: number;
  confidentRatio: number;
  minPause: number;
  medianRatio: number;
  /** Fewer than five pauses in the window counts as confident. Normal gate only. */
  shortWindowException: boolean;
}

export const NORMAL_SNAP: SnapGate = {
  spanRatio: 0.015,
  confidentRatio: 0.75,
  minPause: 2,
  medianRatio: 1.6,
  shortWindowException: true,
};

export const RELAXED_SNAP: SnapGate = {
  spanRatio: 0.025,
  confidentRatio: 0.6,
  minPause: 1.5,
  medianRatio: 1.4,
  shortWindowException: false,
};

/** A real chapter break is at least 2 s and clearly longer than the pauses around it. */
function pauseIsConfident(duration: number, windowDurations: readonly number[], gate: SnapGate = NORMAL_SNAP): boolean {
  if (!(duration >= gate.minPause - 1e-6)) return false;
  if (gate.shortWindowException && windowDurations.length < 5) return true;
  return duration + 1e-9 >= gate.medianRatio * medianOf(windowDurations);
}

/**
 * A shorter gap still counts when it stands out: at least 0.9 s, longer than the
 * snap-window median by the gate's ratio, and longer than the next pause within 90 s.
 */
function pauseIsProminent(
  chosen: { t: number; d: number },
  chosenIndex: number,
  marks: readonly { t: number; d: number }[],
  windowDurations: readonly number[],
  gate: SnapGate,
): boolean {
  if (!(chosen.d >= 0.9 - 1e-9)) return false;
  if (!(chosen.d + 1e-9 >= gate.medianRatio * medianOf(windowDurations))) return false;
  let longestOther = -1;
  for (let index = 0; index < marks.length; index += 1) {
    if (index === chosenIndex) continue;
    if (Math.abs(marks[index].t - chosen.t) > 90 + 1e-6) continue;
    if (marks[index].d > longestOther) longestOther = marks[index].d;
  }
  if (longestOther < 0) return true;
  return chosen.d + 1e-9 >= 1.25 * longestOther;
}

/** Snapped pauses on a real match sit a similar distance from their predicted times. */
function offsetsConsistent(offsets: readonly number[], span: number): boolean {
  if (offsets.length === 0) return false;
  const mid = medianOf(offsets);
  const band = Math.max(90, 0.3 * span);
  let close = 0;
  for (const off of offsets) {
    if (Math.abs(off - mid) <= band + 1e-9) close += 1;
  }
  return close + 1e-9 >= Math.ceil(offsets.length * 0.8 - 1e-9);
}

function namesAtBoundaries(titles: readonly string[], fileDurations: readonly number[]): FoundChapter[] {
  const chapters: FoundChapter[] = [];
  let at = 0;
  for (let index = 0; index < titles.length; index += 1) {
    chapters.push({ title: titles[index], startSeconds: at });
    at += fileDurations[index] ?? 0;
  }
  return chapters;
}

function snapProportional(chapters: readonly RemoteChapter[], totalSeconds: number, runtimeSeconds: number, pauses: readonly (number | PausePoint)[], gate: SnapGate = NORMAL_SNAP): FoundChapter[] | null {
  const rich = pauses.some((pause) => typeof pause !== "number");
  if (!rich) {
    const times = pauses as readonly number[];
    const scale = totalSeconds / runtimeSeconds;
    const tolerance = Math.max(60, totalSeconds * 0.02);
    const used = new Set<number>();
    const starts: number[] = [];
    let hits = 0;
    let countable = 0;
    for (let chapterIndex = 0; chapterIndex < chapters.length; chapterIndex += 1) {
      const chapter = chapters[chapterIndex];
      if (chapterIndex === 0) {
        starts.push(0);
        continue;
      }
      countable += 1;
      const scaled = (chapter.startOffsetMs / 1000) * scale;
      let best = -1;
      let distance = Infinity;
      for (let index = 0; index < times.length; index += 1) {
        if (used.has(index)) continue;
        const gap = Math.abs(times[index] - scaled);
        if (gap <= tolerance + 1e-6 && gap < distance) {
          best = index;
          distance = gap;
        }
      }
      if (best >= 0) {
        used.add(best);
        starts.push(times[best]);
        hits += 1;
      } else {
        starts.push(scaled);
      }
    }
    for (let index = 1; index < starts.length; index += 1) {
      if (!(starts[index] > starts[index - 1])) return null;
    }
    if (countable === 0 || hits / countable < 0.8) return null;
    return chapters.map((chapter, index) => ({ title: chapter.title, startSeconds: starts[index] }));
  }
  const scale = totalSeconds / runtimeSeconds;
  const span = Math.max(60, totalSeconds * gate.spanRatio);
  const marks = pauses.map((pause) => (typeof pause === "number" ? { t: pause, d: 0 } : pause));
  const used = new Set<number>();
  const starts: number[] = [];
  const offsets: number[] = [];
  let countable = 0;
  let hits = 0;
  let confident = 0;
  chapters.forEach((chapter, chapterIndex) => {
    if (chapterIndex === 0) {
      starts.push(0);
      return;
    }
    const scaled = (chapter.startOffsetMs / 1000) * scale;
    countable += 1;
    const previous = starts.length ? starts[starts.length - 1] : -Infinity;
    let best = -1;
    let bestScore = -Infinity;
    let bestGap = Infinity;
    for (let index = 0; index < marks.length; index += 1) {
      if (used.has(index)) continue;
      const gap = Math.abs(marks[index].t - scaled);
      if (gap > span + 1e-6) continue;
      if (marks[index].t < previous + 20 - 1e-6) continue;
      const score = marks[index].d - gap / span;
      const tie = Math.abs(score - bestScore) <= 1e-9;
      if (score > bestScore + 1e-9 || (tie && gap < bestGap)) {
        best = index;
        bestScore = score;
        bestGap = gap;
      }
    }
    if (best >= 0) {
      used.add(best);
      const chosen = marks[best];
      const around = marks.filter((mark) => Math.abs(mark.t - scaled) <= span + 1e-6).map((mark) => mark.d);
      if (pauseIsConfident(chosen.d, around, gate) || pauseIsProminent(chosen, best, marks, around, gate)) confident += 1;
      starts.push(chosen.t);
      offsets.push(chosen.t - scaled);
      hits += 1;
    } else {
      starts.push(scaled);
    }
  });
  for (let index = 1; index < starts.length; index += 1) {
    if (!(starts[index] >= starts[index - 1] + 20 - 1e-6)) return null;
  }
  if (countable === 0 || hits / countable < 0.8) return null;
  if (hits === 0 || confident / hits < gate.confidentRatio - 1e-9) return null;
  if (!offsetsConsistent(offsets, span)) return null;
  return chapters.map((chapter, index) => ({ title: chapter.title, startSeconds: starts[index] }));
}

function nearCountNames(chapters: readonly RemoteChapter[], fileDurations: readonly number[], fileTitles: readonly string[] | undefined): FoundChapter[] | null {
  const files = fileDurations.length;
  if (chapters.length === files + 1) {
    const credit = chapters.findIndex((chapter) => /credits/i.test(chapter.title));
    if (credit < 0) return null;
    return namesAtBoundaries(chapters.filter((_, index) => index !== credit).map((chapter) => chapter.title), fileDurations);
  }
  if (files === chapters.length + 1) {
    if (!fileTitles || fileTitles.length !== files) return null;
    const credit = fileTitles.findIndex((title) => /credits/i.test(title));
    if (credit < 0) return null;
    const named: FoundChapter[] = [];
    let at = 0;
    let cursor = 0;
    for (let index = 0; index < files; index += 1) {
      if (index === credit) {
        at += fileDurations[index] ?? 0;
        continue;
      }
      const title = chapters[cursor]?.title;
      if (!title) return null;
      named.push({ title, startSeconds: at });
      cursor += 1;
      at += fileDurations[index] ?? 0;
    }
    return named.length === chapters.length ? named : null;
  }
  return null;
}

export function alignLooseChapters(input: {
  remote: RemoteChapters;
  totalSeconds: number;
  fileDurations: readonly number[];
  fileTitles?: readonly string[];
  pauses?: readonly (number | PausePoint)[];
  /** Pause snap only. Count-matched names ignore this and keep the normal gate's caller. */
  gate?: SnapGate;
}): FoundChapter[] | null {
  const chapters = foldShortChapters((input.remote.chapters ?? []).filter((chapter) => !isEdgeCredits(chapter.title)));
  if (chapters.length === 0) return null;
  const files = input.fileDurations.length;
  if (files > 0 && chapters.length === files) return namesAtBoundaries(chapters.map((chapter) => chapter.title), input.fileDurations);
  const runtime = input.remote.runtimeLengthMs / 1000;
  if (runtime > 0 && input.totalSeconds > 0) {
    const snapped = snapProportional(chapters, input.totalSeconds, runtime, input.pauses ?? [], input.gate ?? NORMAL_SNAP);
    if (snapped) return snapped;
  }
  return Math.abs(chapters.length - files) === 1 ? nearCountNames(chapters, input.fileDurations, input.fileTitles) : null;
}

interface RegionSearch {
  region: AudibleRegion;
  ok: boolean;
  products: RelayProduct[];
}

async function searchRegions(fetchImpl: typeof fetch, relayUrl: string, query: string, signal: AbortSignal): Promise<RegionSearch[]> {
  return Promise.all(SEARCH_REGIONS.map(async (region) => {
    try {
      const response = await callFetch(fetchImpl, `${relayUrl}?q=${encodeURIComponent(query)}&region=${region}`, signal);
      if (!response.ok) return { region, ok: false, products: [] };
      let body: { products?: RelayProduct[] } | null;
      try {
        body = await response.json();
      } catch {
        return { region, ok: false, products: [] };
      }
      const products = Array.isArray(body?.products) ? body.products.filter((product) => product && product.asin) : [];
      return { region, ok: true, products };
    } catch {
      return { region, ok: false, products: [] };
    }
  }));
}

function mergeProducts(searches: readonly RegionSearch[]): RegionProduct[] {
  const rank: Record<string, number> = { us: 0, uk: 1, ca: 2, au: 3 };
  const chosen = new Map<string, { product: RelayProduct; region: AudibleRegion; rank: number }>();
  for (const search of searches) {
    if (!search.ok) continue;
    const regionRank = rank[search.region] ?? 9;
    for (const product of search.products) {
      const current = chosen.get(product.asin);
      if (!current || regionRank < current.rank) chosen.set(product.asin, { product, region: search.region, rank: regionRank });
    }
  }
  return [...chosen.values()].map(({ product, region }) => ({ product, region }));
}

type ChapterFetch = RemoteChapters | "missing" | "error";

async function fetchChapters(fetchImpl: typeof fetch, url: string, signal: AbortSignal): Promise<ChapterFetch> {
  try {
    const response = await callFetch(fetchImpl, url, signal);
    if (!response.ok) return response.status === 404 ? "missing" : "error";
    let body: RemoteChapters | null;
    try {
      body = await response.json();
    } catch {
      return "error";
    }
    return body?.chapters?.length ? body : "missing";
  } catch {
    return "error";
  }
}

function stripSeriesSuffix(title: string): string {
  let text = title.trim();
  for (;;) {
    const next = text
      .replace(/\s*\(\s*unabridged\s*\)\s*$/i, "")
      .replace(/\s*\[\s*unabridged\s*\]\s*$/i, "")
      .replace(/\s*\(\s*book\s+\d+\s*\)\s*$/i, "")
      .replace(/\s*\([^()]*,\s*book\s+\d+\s*\)\s*$/i, "")
      .trim();
    if (next === text) return text;
    text = next;
  }
}

/**
 * Book title hidden behind a series prefix, for one extra search.
 * "Series Name, Book 2: Book Title" → "Book Title".
 * "Archive Chronicles 1 - Book Title" → "Book Title" (the series side is more than one word).
 * Null when the title is already the book name.
 */
function seriesSearchTitle(raw: string): string | null {
  const original = raw.trim();
  if (!original) return null;
  const base = stripSeriesSuffix(original);
  const labeled = /^(.+?),?\s*(?:book|volume|vol\.?|part|#)\s*\d+\s*[:\-–—]\s*(.+)$/i.exec(base);
  let cleaned = labeled?.[2]?.trim() ?? "";
  if (!cleaned) {
    const numbered = /^(.+?)\s*\d+\s*[:\-–—]\s*(.+)$/i.exec(base);
    const words = numbered?.[1]?.trim().split(/\s+/).filter(Boolean).length ?? 0;
    if (numbered && words >= 2) cleaned = numbered[2].trim();
  }
  cleaned = stripSeriesSuffix(cleaned || base);
  if (!cleaned || cleaned.toLowerCase() === original.toLowerCase()) return null;
  return cleaned;
}

function hasText(values: readonly string[] | undefined): boolean {
  return Array.isArray(values) && values.some((value) => value.trim() !== "");
}

function productComplete(product: RelayProduct): boolean {
  return product.runtimeMin > 0 && hasText(product.authors) && hasText(product.narrators);
}

function rankTier1(products: readonly RegionProduct[], totalSeconds: number, narrator: string | undefined, title: string): RegionProduct[] {
  const wantAbridged = titleSaysAbridged(title);
  const close: { item: RegionProduct; index: number }[] = [];
  products.forEach((item, index) => {
    if (!productComplete(item.product)) return;
    if (!wantAbridged && productIsAbridged(item.product)) return;
    const slack = 120 + 0.002 * totalSeconds;
    if (Math.abs(item.product.runtimeMin * 60 - totalSeconds) > slack) return;
    close.push({ item, index });
  });
  close.sort((a, b) => {
    const score = (item: RegionProduct) => (item.region === "us" ? 0 : 2) + (narratorMatches(item.product, narrator) ? 0 : 1);
    return score(a.item) - score(b.item) || (REGION_RANK[a.item.region] ?? 9) - (REGION_RANK[b.item.region] ?? 9) || a.index - b.index;
  });
  return close.map(({ item }) => item);
}

export function selectEdition(products: readonly RelayProduct[], totalSeconds: number, narrator: string): RelayProduct | null {
  const close = products.filter((product) => Math.abs(product.runtimeMin * 60 - totalSeconds) <= 60);
  if (close.length === 0) return null;
  const matched = narrator.trim() ? close.filter((product) => narratorMatches(product, narrator)) : [];
  if (matched.length === 1) return matched[0];
  if (matched.length > 1) return null;
  return close.length === 1 ? close[0] : null;
}

export function matchRemote(input: {
  products: readonly RelayProduct[];
  remote: RemoteChapters;
  totalSeconds: number;
  fileDurations: readonly number[];
  narrator: string;
  pauses?: readonly number[];
  region?: AudibleRegion;
}): LookupMatch | null {
  const product = selectEdition(input.products, input.totalSeconds, input.narrator);
  if (!product) return null;
  const aligned = alignChapters(input.totalSeconds, normalizeRemote(input.remote));
  if (!aligned) return null;
  if (!markersHold(input.fileDurations, aligned.chapters.map((chapter) => chapter.startSeconds), input.pauses)) return null;
  const people = peopleFields(product.narrators, product.authors);
  return {
    asin: product.asin,
    title: product.title,
    narrator: people.narrator,
    ...(people.narrators ? { narrators: people.narrators } : {}),
    ...(people.authors ? { authors: people.authors } : {}),
    runtimeLengthMs: finiteNumber(input.remote.runtimeLengthMs),
    brandIntroDurationMs: finiteNumber(input.remote.brandIntroDurationMs),
    brandOutroDurationMs: finiteNumber(input.remote.brandOutroDurationMs),
    shifted: aligned.shifted,
    fileCount: input.fileDurations.length,
    chapters: aligned.chapters,
    region: input.region ?? "us",
    lengthMismatch: false,
  };
}

export function snapScaledChapters(
  chapters: readonly RemoteChapter[],
  totalSeconds: number,
  runtimeSeconds: number,
  pauses: readonly PausePoint[],
): FoundChapter[] | null {
  return snapProportional(chapters, totalSeconds, runtimeSeconds, pauses);
}

interface AltChapter {
  title: string;
  start: number;
  duration: number;
}

interface AltEdition {
  source: "hoopla" | "musicbrainz";
  id: string;
  url: string;
  title: string;
  subtitle: string;
  authors: string[];
  narrators: string[];
  chapters: AltChapter[];
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
}

function editionRuntime(edition: AltEdition): number {
  return edition.chapters.reduce((sum, chapter) => sum + (Number.isFinite(chapter.duration) ? chapter.duration : 0), 0);
}

function editionRemote(edition: AltEdition): RemoteChapters {
  return {
    runtimeLengthMs: Math.round(editionRuntime(edition) * 1000),
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: edition.chapters.map((chapter) => ({
      title: chapter.title,
      startOffsetMs: Math.round(chapter.start * 1000),
      lengthMs: Math.round(Math.max(0, chapter.duration) * 1000),
    })),
  };
}

/** Proportional placement is only useful when the editions are a similar length. */
function runtimeClose(runtime: number, total: number): boolean {
  if (!(runtime > 0) || !(total > 0)) return false;
  const ratio = runtime / total;
  return ratio >= 0.5 && ratio <= 2;
}

function parseAltEdition(value: unknown): AltEdition | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const source = row.source === "musicbrainz" ? "musicbrainz" : row.source === "hoopla" ? "hoopla" : null;
  if (!source || typeof row.title !== "string" || !row.title.trim()) return null;
  if (!Array.isArray(row.chapters)) return null;
  const chapters: AltChapter[] = [];
  for (const chapter of row.chapters) {
    if (!chapter || typeof chapter !== "object") continue;
    const item = chapter as Record<string, unknown>;
    const title = typeof item.title === "string" ? item.title : "";
    const start = typeof item.start === "number" ? item.start : Number(item.start);
    const duration = typeof item.duration === "number" ? item.duration : Number(item.duration);
    if (!title || !Number.isFinite(start) || !Number.isFinite(duration)) continue;
    chapters.push({ title, start, duration });
  }
  if (chapters.length === 0) return null;
  return {
    source,
    id: typeof row.id === "string" || typeof row.id === "number" ? String(row.id) : "",
    url: typeof row.url === "string" ? row.url : "",
    title: row.title,
    subtitle: typeof row.subtitle === "string" ? row.subtitle : "",
    authors: stringList(row.authors),
    narrators: stringList(row.narrators),
    chapters,
  };
}

async function fetchAltEditions(fetchImpl: typeof fetch, relayUrl: string, title: string, author: string, signal: AbortSignal): Promise<AltEdition[]> {
  try {
    const response = await callFetch(
      fetchImpl,
      `${relayUrl}/alt?title=${encodeURIComponent(title)}&author=${encodeURIComponent(author)}`,
      signal,
    );
    if (!response.ok) return [];
    let body: { editions?: unknown } | null;
    try {
      body = await response.json();
    } catch {
      return [];
    }
    if (!body || !Array.isArray(body.editions)) return [];
    return body.editions.flatMap((item) => {
      const edition = parseAltEdition(item);
      return edition ? [edition] : [];
    });
  } catch {
    return [];
  }
}

function rankAltEditions(editions: readonly AltEdition[], title: string, author: string, totalSeconds: number, narrator: string | undefined, withinTolerance: boolean): AltEdition[] {
  const slack = 120 + 0.002 * totalSeconds;
  const matched = editions.filter((edition) => {
    if (!authorsOverlap(author, edition.authors)) return false;
    if (!sameBookTitle(title, edition.title, edition.subtitle)) return false;
    const runtime = editionRuntime(edition);
    const within = Math.abs(runtime - totalSeconds) <= slack;
    return withinTolerance ? within : !within && runtimeClose(runtime, totalSeconds);
  });
  matched.sort((a, b) => {
    const narrated = (edition: AltEdition) => (narratorMatches(edition, narrator) ? 0 : 1);
    const source = (edition: AltEdition) => (edition.source === "hoopla" ? 0 : 1);
    const distance = (edition: AltEdition) => Math.abs(editionRuntime(edition) - totalSeconds);
    return narrated(a) - narrated(b) || source(a) - source(b) || distance(a) - distance(b);
  });
  return matched;
}

function matchFromEdition(edition: AltEdition, chapters: FoundChapter[], shifted: boolean, fileCount: number): LookupMatch {
  const people = peopleFields(edition.narrators, edition.authors);
  return {
    asin: "",
    title: edition.title,
    narrator: people.narrator,
    ...(people.narrators ? { narrators: people.narrators } : {}),
    ...(people.authors ? { authors: people.authors } : {}),
    runtimeLengthMs: Math.round(editionRuntime(edition) * 1000),
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    shifted,
    fileCount,
    chapters,
    region: "us",
    lengthMismatch: false,
    origin: edition.source,
    sourceId: edition.id,
    sourceUrl: edition.url,
  };
}

function fileNameMatch(options: LookupBookOptions): LookupMatch | null {
  const durations = options.fileDurations;
  if (durations.length === 0) return null;
  const titles = options.fileTitles && options.fileTitles.length === durations.length
    ? readableFileTitles(options.fileTitles)
    : numberedTitles(durations.length);
  return {
    asin: "",
    title: options.title.trim(),
    narrator: "",
    runtimeLengthMs: Math.round(options.totalSeconds * 1000),
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    shifted: false,
    fileCount: durations.length,
    chapters: namesAtBoundaries(titles, durations),
    region: "us",
    origin: "files",
    offerBreaks: durations.length <= 3 && options.totalSeconds > 2 * 3600,
  };
}

function contentChapters(remote: RemoteChapters): RemoteChapter[] {
  return foldShortChapters((remote.chapters ?? []).filter((chapter) => !isEdgeCredits(chapter.title)));
}

const AGREE_SPAN = 0.02;

function agreementChapters(remote: RemoteChapters): RemoteChapter[] {
  return foldShortChapters((remote.chapters ?? []).filter((chapter) => !ignoredListingRow(chapter.title)));
}

function bodyProportions(remote: RemoteChapters): number[] {
  const runtime = remote.runtimeLengthMs;
  if (!(runtime > 0)) return [];
  return agreementChapters(remote).map((chapter) => chapter.startOffsetMs / runtime);
}

function proportionsAgree(left: readonly number[], right: readonly number[]): boolean {
  if (left.length < 2 || left.length !== right.length) return false;
  const deltas = left.map((value, index) => Math.abs(value - right[index]));
  return medianOf(deltas) <= AGREE_SPAN + 1e-9;
}

/** A snapped edition is kept when it is the only one of its chapter count, or it agrees with one that is. */
function timingAgrees(remote: RemoteChapters, peers: readonly RemoteChapters[]): boolean {
  const mine = bodyProportions(remote);
  let others = 0;
  for (const peer of peers) {
    if (peer === remote) continue;
    const props = bodyProportions(peer);
    if (props.length !== mine.length) continue;
    others += 1;
    if (proportionsAgree(mine, props)) return true;
  }
  return others === 0;
}

function chaptersFromTimingGate(input: {
  remote: RemoteChapters;
  peers: readonly RemoteChapters[];
  totalSeconds: number;
  fileDurations: readonly number[];
  fileTitles?: readonly string[];
  pauses: readonly (number | PausePoint)[];
  gate?: SnapGate;
}): FoundChapter[] | null {
  const chapters = contentChapters(input.remote);
  if (chapters.length === 0) return null;
  const files = input.fileDurations.length;
  if (files > 0 && chapters.length === files) return namesAtBoundaries(chapters.map((chapter) => chapter.title), input.fileDurations);
  const runtime = input.remote.runtimeLengthMs / 1000;
  if (runtime > 0 && input.totalSeconds > 0) {
    const snapped = snapProportional(chapters, input.totalSeconds, runtime, input.pauses, input.gate ?? NORMAL_SNAP);
    if (snapped) return timingAgrees(input.remote, input.peers) ? snapped : null;
  }
  return Math.abs(chapters.length - files) === 1 ? nearCountNames(chapters, input.fileDurations, input.fileTitles) : null;
}

interface PauseEdition {
  origin: "audible" | "hoopla" | "musicbrainz";
  asin: string;
  region: AudibleRegion;
  title: string;
  narrator: string;
  narrators: string[];
  authors: string[];
  sourceUrl?: string;
  sourceId?: string;
  runtimeSec: number;
  remote: RemoteChapters;
  generic: boolean;
  narrated: boolean;
  us: boolean;
}

interface RankedCandidate {
  generic: boolean;
  narrated: boolean;
  region: AudibleRegion;
  runtimeSec: number;
  /** False for a non-Audible catalog that happens to carry region "us". */
  us?: boolean;
}

function candidateRank(a: RankedCandidate, b: RankedCandidate, totalSeconds: number): number {
  const us = (item: RankedCandidate) => ((item.us ?? item.region === "us") ? 0 : 1);
  const delta = (runtime: number) => Math.abs(runtime - totalSeconds);
  return (a.generic ? 1 : 0) - (b.generic ? 1 : 0)
    || (a.narrated ? 0 : 1) - (b.narrated ? 0 : 1)
    || us(a) - us(b)
    || delta(a.runtimeSec) - delta(b.runtimeSec)
    || (REGION_RANK[a.region] ?? 9) - (REGION_RANK[b.region] ?? 9);
}

/** Descriptive, then narrator, then US, then runtime. Stable for equal keys. */
export function orderChapterCandidates<T extends RankedCandidate>(items: readonly T[], totalSeconds: number): T[] {
  return items.slice().sort((a, b) => candidateRank(a, b, totalSeconds));
}

function predictedStarts(remote: RemoteChapters, totalSeconds: number): number[] {
  const chapters = contentChapters(remote);
  const runtime = remote.runtimeLengthMs / 1000;
  if (!(runtime > 0) || !(totalSeconds > 0)) return [];
  const scale = totalSeconds / runtime;
  return chapters.map((chapter) => (chapter.startOffsetMs / 1000) * scale);
}

async function mapPool<T>(items: readonly T[], limit: number, run: (item: T) => Promise<unknown>): Promise<void> {
  if (items.length === 0 || limit <= 0) return;
  let next = 0;
  const workers = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workers }, async () => {
    while (next < items.length) {
      const current = items[next];
      next += 1;
      await run(current);
    }
  }));
}

function waitFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort);
  });
}

function graftDescriptive(aligned: readonly FoundChapter[], donorTitles: readonly string[]): FoundChapter[] | null {
  const donorBody = donorTitles.map((title) => title.trim()).filter((title) => !ignoredListingRow(title));
  const slots: number[] = [];
  aligned.forEach((chapter, index) => {
    if (!ignoredListingRow(chapter.title)) slots.push(index);
  });
  if (donorBody.length === 0 || slots.length === 0) return null;
  if (Math.abs(donorBody.length - slots.length) > 1) return null;
  const next = aligned.map((chapter) => ({ ...chapter }));
  slots.forEach((index, cursor) => {
    const pos = donorBody.length === slots.length
      ? cursor
      : slots.length === 1
        ? 0
        : Math.round((cursor * (donorBody.length - 1)) / (slots.length - 1));
    next[index] = { ...next[index], title: donorBody[Math.min(donorBody.length - 1, pos)] ?? next[index].title };
  });
  return next;
}

function bestGraft<T>(aligned: readonly FoundChapter[], donors: readonly T[], titlesOf: (donor: T) => readonly string[]): { donor: T; chapters: FoundChapter[] } | null {
  let near: { donor: T; chapters: FoundChapter[] } | null = null;
  for (const donor of donors) {
    const chapters = graftDescriptive(aligned, titlesOf(donor));
    if (!chapters) continue;
    const donorBody = titlesOf(donor).map((title) => title.trim()).filter((title) => !ignoredListingRow(title));
    const slots = aligned.filter((chapter) => !ignoredListingRow(chapter.title)).length;
    if (donorBody.length === slots) return { donor, chapters };
    if (!near) near = { donor, chapters };
  }
  return near;
}

function personList(values: readonly string[] | undefined): string[] {
  return (values ?? []).map((name) => name.trim()).filter(Boolean);
}

function peopleFields(narrators: readonly string[] | undefined, authors: readonly string[] | undefined): {
  narrator: string;
  narrators?: string[];
  authors?: string[];
} {
  const names = personList(narrators);
  const writers = personList(authors);
  return {
    narrator: names.join(", "),
    ...(names.length ? { narrators: names } : {}),
    ...(writers.length ? { authors: writers } : {}),
  };
}

function authorSetKey(authors: readonly string[] | undefined): string {
  return personList(authors).map((name) => name.toLowerCase().replace(/\s+/g, " ")).sort().join("\n");
}

function creditKey(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Real file titles, only when there are two or more and they line up with the breaks. */
function fileNamesOnBreaks(options: LookupBookOptions, count: number): string[] | null {
  const titles = options.fileTitles;
  if (!titles || options.fileDurations.length < 2) return null;
  if (titles.length !== count || titles.length !== options.fileDurations.length) return null;
  const clean = titles.map((title) => title.trim());
  if (clean.some((title) => title === "")) return null;
  if (isGeneric(clean)) return null;
  return clean;
}

interface OwnEditionSource {
  asin: string;
  title: string;
  region: AudibleRegion;
  runtimeLengthMs: number;
  brandIntroDurationMs: number;
  brandOutroDurationMs: number;
  shifted: boolean;
  narrators?: readonly string[];
  authors?: readonly string[];
  adjusted?: boolean;
  approximate?: boolean;
  origin?: LookupMatch["origin"];
  sourceUrl?: string;
  sourceId?: string;
  listed?: boolean;
}

/** Generic listing with no named donor: keep its own titles, unless the files already name the chapters. */
function ownEditionMatch(options: LookupBookOptions, chapters: readonly FoundChapter[], source: OwnEditionSource): LookupMatch {
  const fileTitles = fileNamesOnBreaks(options, chapters.length);
  if (fileTitles) {
    const breaks = genericBreakMatch(options, chapters);
    return {
      ...breaks,
      chapters: chapters.map((chapter, index) => ({
        title: fileTitles[index] ?? chapter.title,
        startSeconds: chapter.startSeconds,
      })),
    };
  }
  const people = peopleFields(source.narrators, source.authors);
  return {
    asin: source.asin,
    title: source.title,
    narrator: people.narrator,
    ...(people.narrators ? { narrators: people.narrators } : {}),
    ...(people.authors ? { authors: people.authors } : {}),
    runtimeLengthMs: source.runtimeLengthMs,
    brandIntroDurationMs: source.brandIntroDurationMs,
    brandOutroDurationMs: source.brandOutroDurationMs,
    shifted: source.shifted,
    fileCount: options.fileDurations.length,
    chapters: chapters.map((chapter) => ({ title: chapter.title, startSeconds: chapter.startSeconds })),
    region: source.region,
    lengthMismatch: false,
    listed: source.listed ?? true,
    ...(source.adjusted ? { adjusted: true } : {}),
    ...(source.approximate ? { approximate: true } : {}),
    ...(source.origin ? { origin: source.origin } : {}),
    ...(source.sourceUrl ? { sourceUrl: source.sourceUrl } : {}),
    ...(source.sourceId ? { sourceId: source.sourceId } : {}),
  };
}

function genericBreakMatch(options: LookupBookOptions, chapters: readonly FoundChapter[]): LookupMatch {
  const titles = numberedTitles(chapters.length);
  return {
    asin: "",
    title: options.title.trim(),
    narrator: "",
    runtimeLengthMs: Math.round(options.totalSeconds * 1000),
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    shifted: false,
    fileCount: options.fileDurations.length,
    chapters: chapters.map((chapter, index) => ({
      title: titles[index] ?? chapter.title,
      startSeconds: chapter.startSeconds,
    })),
    region: "us",
    lengthMismatch: false,
    listed: false,
    origin: "audible",
    breaksOnly: true,
  };
}

function listingBody(chapters: readonly RemoteChapter[]): string[] {
  return chapters.filter((chapter) => !ignoredListingRow(chapter.title)).map((chapter) => chapter.title.trim());
}

function isOpeningCredits(title: string): boolean {
  return /^opening\s+credits$/i.test(title.trim());
}

function isClosingCredits(title: string): boolean {
  return /^(?:end|ending|closing)\s+credits$/i.test(title.trim());
}

const COUNT_EDGE_SECONDS = 120;
const COUNT_CHUNK_SECONDS = 120;

/** Chapter-like pauses: 0.9 s, 1.4× the 1.5% window median, and 1.25× the next pause within 90 s. */
function chapterLikePauses(pauses: readonly PausePoint[], totalSeconds: number): PausePoint[] {
  const span = Math.max(60, totalSeconds * 0.015);
  const chosen: PausePoint[] = [];
  pauses.forEach((pause, index) => {
    if (!(pause.d >= 0.9 - 1e-9)) return;
    const windowDurations: number[] = [];
    for (const other of pauses) {
      if (Math.abs(other.t - pause.t) <= span + 1e-6) windowDurations.push(other.d);
    }
    if (!(pause.d + 1e-9 >= 1.4 * medianOf(windowDurations))) return;
    let longestOther = -1;
    for (let otherIndex = 0; otherIndex < pauses.length; otherIndex += 1) {
      if (otherIndex === index) continue;
      if (Math.abs(pauses[otherIndex].t - pause.t) > 90 + 1e-6) continue;
      if (pauses[otherIndex].d > longestOther) longestOther = pauses[otherIndex].d;
    }
    if (longestOther >= 0 && !(pause.d + 1e-9 >= 1.25 * longestOther)) return;
    chosen.push(pause);
  });
  return chosen;
}

function longestPause(candidates: readonly PausePoint[], accept: (pause: PausePoint) => boolean): PausePoint | undefined {
  let best: PausePoint | undefined;
  for (const pause of candidates) {
    if (!accept(pause)) continue;
    if (!best || pause.d > best.d + 1e-9 || (Math.abs(pause.d - best.d) <= 1e-9 && pause.t < best.t)) best = pause;
  }
  return best;
}

function pickCountBreaks(candidates: readonly PausePoint[], totalSeconds: number, count: number): PausePoint[] | null {
  const spacing = 0.4 * totalSeconds / count;
  const ranked = candidates.slice().sort((a, b) => b.d - a.d || a.t - b.t);
  const kept: PausePoint[] = [];
  for (const pause of ranked) {
    if (kept.length >= count - 1) break;
    if (pause.t < spacing - 1e-6) continue;
    if (pause.t > totalSeconds - spacing + 1e-6) continue;
    if (kept.some((keptPause) => Math.abs(keptPause.t - pause.t) < spacing - 1e-6)) continue;
    kept.push(pause);
  }
  return kept.length >= count - 1 ? kept : null;
}

function breaksStandOut(kept: readonly PausePoint[], pauses: readonly PausePoint[], totalSeconds: number): boolean {
  let weakest = Infinity;
  for (const pause of kept) weakest = Math.min(weakest, pause.d);
  let next = 0;
  for (const pause of pauses) {
    if (pause.t <= COUNT_EDGE_SECONDS + 1e-9) continue;
    if (pause.t >= totalSeconds - COUNT_EDGE_SECONDS - 1e-9) continue;
    if (kept.some((keptPause) => Math.abs(keptPause.t - pause.t) <= 90 + 1e-6)) continue;
    if (pause.d > next) next = pause.d;
  }
  return weakest + 1e-9 >= 1.3 * next;
}

/**
 * Place another edition's names when it has the same number of chapters as the
 * recording's stand-out pauses. Credits rows are optional extras at the edges.
 */
export function chaptersByCount(chapters: readonly RemoteChapter[], pauses: readonly PausePoint[], totalSeconds: number): FoundChapter[] | null {
  if (!(totalSeconds > 0)) return null;
  const body = listingBody(chapters);
  const count = body.length;
  if (count < 2) return null;
  const like = chapterLikePauses(pauses, totalSeconds);
  const opening = chapters.find((chapter) => isOpeningCredits(chapter.title));
  const closing = chapters.find((chapter) => isClosingCredits(chapter.title));
  const openingPause = opening ? longestPause(like, (pause) => pause.t > 0 && pause.t <= COUNT_EDGE_SECONDS + 1e-6) : undefined;
  const closingPause = closing
    ? longestPause(like, (pause) => pause.t >= totalSeconds - COUNT_EDGE_SECONDS - 1e-6 && pause.t < totalSeconds - 1e-6)
    : undefined;
  const kept = pickCountBreaks(like.filter((pause) => pause !== openingPause && pause !== closingPause), totalSeconds, count);
  if (!kept || !breaksStandOut(kept, pauses, totalSeconds)) return null;
  const breaks = kept.slice().sort((a, b) => a.t - b.t);
  const rows: FoundChapter[] = [];
  if (opening && openingPause) {
    rows.push({ title: opening.title.trim(), startSeconds: 0 });
    rows.push({ title: body[0], startSeconds: openingPause.t });
  } else {
    rows.push({ title: body[0], startSeconds: 0 });
  }
  breaks.forEach((pause, index) => {
    const title = body[index + 1];
    if (title) rows.push({ title, startSeconds: pause.t });
  });
  if (closing && closingPause) rows.push({ title: closing.title.trim(), startSeconds: closingPause.t });
  return rows.length >= count ? rows : null;
}

function uncoveredChunks(covered: readonly PauseWindow[], totalSeconds: number): PauseWindow[] {
  if (!(totalSeconds > 0)) return [];
  const spans = covered
    .map((window) => ({ start: Math.max(0, window.start), end: Math.min(totalSeconds, window.end) }))
    .filter((window) => window.end > window.start + 1e-6)
    .sort((a, b) => a.start - b.start);
  const merged: PauseWindow[] = [];
  for (const window of spans) {
    const last = merged[merged.length - 1];
    if (last && window.start <= last.end + 1e-6) last.end = Math.max(last.end, window.end);
    else merged.push({ start: window.start, end: window.end });
  }
  const gaps: PauseWindow[] = [];
  let cursor = 0;
  for (const span of merged) {
    if (span.start > cursor + 0.05) gaps.push({ start: cursor, end: span.start });
    cursor = Math.max(cursor, span.end);
  }
  if (totalSeconds > cursor + 0.05) gaps.push({ start: cursor, end: totalSeconds });
  const chunks: PauseWindow[] = [];
  for (const gap of gaps) {
    let at = gap.start;
    while (at < gap.end - 0.05) {
      const end = Math.min(gap.end, at + COUNT_CHUNK_SECONDS);
      if (end > at + 0.05) chunks.push({ start: at, end });
      at = end;
    }
  }
  return chunks;
}

function mergePauses(left: readonly PausePoint[], right: readonly PausePoint[]): PausePoint[] {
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

async function decodeUncovered(
  detect: NonNullable<LookupBookOptions["detectPauses"]>,
  signal: AbortSignal,
  covered: readonly PauseWindow[],
  existing: readonly PausePoint[],
  totalSeconds: number,
): Promise<PausePoint[] | null> {
  const chunks = uncoveredChunks(covered, totalSeconds);
  if (chunks.length === 0) return existing.slice();
  const deadline = Date.now() + COUNT_MATCH_BUDGET_MS;
  const budgetCtrl = new AbortController();
  const timer = setTimeout(() => budgetCtrl.abort(), COUNT_MATCH_BUDGET_MS);
  const onAbort = () => budgetCtrl.abort();
  signal.addEventListener("abort", onAbort);
  try {
    if (signal.aborted) throw new Error("aborted");
    const found = await detect(chunks, budgetCtrl.signal, deadline);
    if (signal.aborted) throw new Error("aborted");
    if (budgetCtrl.signal.aborted || Date.now() > deadline) return null;
    return mergePauses(existing, found.pauses ?? []);
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

function breakChapterTitles(count: number, fileTitles: readonly string[] | undefined): string[] {
  if (fileTitles && fileTitles.length === count) {
    const readable = readableFileTitles(fileTitles);
    if (readable.length === count && !listingTitlesAreGeneric(readable)) return readable;
  }
  return numberedTitles(count);
}

async function placeAtPauses(
  options: LookupBookOptions,
  products: readonly RegionProduct[],
  editions: readonly AltEdition[],
  matchTitle: string,
  author: string,
  load: (asin: string, region: AudibleRegion) => Promise<ChapterFetch>,
  chapterFailed: (asin: string, region: AudibleRegion) => boolean,
  signal: AbortSignal,
): Promise<LookupMatch | null> {
  if (!options.detectPauses) return null;
  const loose = selectLoose(products, matchTitle, author, options.totalSeconds, options.narrator);
  await mapPool(loose, 4, async (item) => {
    const runtime = item.product.runtimeMin > 0 ? item.product.runtimeMin * 60 : 0;
    if (!runtimeClose(runtime, options.totalSeconds)) return;
    await load(item.product.asin, item.region);
  });
  const audibleMissed = loose.some((item) => chapterFailed(item.product.asin, item.region));
  const pool: PauseEdition[] = [];
  for (const item of loose) {
    const runtime = item.product.runtimeMin > 0 ? item.product.runtimeMin * 60 : 0;
    if (!runtimeClose(runtime, options.totalSeconds)) continue;
    const remote = await load(item.product.asin, item.region);
    if (remote === "error" || remote === "missing") continue;
    const normalized = normalizeRemote(remote);
    pool.push({
      origin: "audible",
      asin: item.product.asin,
      region: item.region,
      title: item.product.title,
      narrator: personList(item.product.narrators).join(", "),
      narrators: personList(item.product.narrators),
      authors: personList(item.product.authors),
      runtimeSec: runtime,
      remote: normalized,
      generic: listingTitlesAreGeneric(contentChapters(normalized).map((chapter) => chapter.title)),
      narrated: narratorMatches(item.product, options.narrator),
      us: item.region === "us",
    });
  }
  for (const edition of editions) {
    if (!authorsOverlap(author, edition.authors) || !sameBookTitle(matchTitle, edition.title, edition.subtitle)) continue;
    const runtime = editionRuntime(edition);
    if (!runtimeClose(runtime, options.totalSeconds)) continue;
    const remote = editionRemote(edition);
    pool.push({
      origin: edition.source,
      asin: "",
      region: "us",
      title: edition.title,
      narrator: personList(edition.narrators).join(", "),
      narrators: personList(edition.narrators),
      authors: personList(edition.authors),
      sourceUrl: edition.url,
      sourceId: edition.id,
      runtimeSec: runtime,
      remote,
      generic: listingTitlesAreGeneric(contentChapters(remote).map((chapter) => chapter.title)),
      narrated: narratorMatches(edition, options.narrator),
      us: false,
    });
  }
  const altMatched = editions.some((edition) => authorsOverlap(author, edition.authors) && sameBookTitle(matchTitle, edition.title, edition.subtitle));
  if (pool.length === 0 && loose.length === 0 && !altMatched) return null;
  let pauses: PausePoint[] = [];
  let covered: PauseWindow[] = [];
  let tried = false;
  const snapOne = (remote: RemoteChapters, gate: SnapGate = NORMAL_SNAP): FoundChapter[] | null => {
    if (!tried) return null;
    return chaptersFromTimingGate({
      remote,
      peers: pool.map((item) => item.remote),
      totalSeconds: options.totalSeconds,
      fileDurations: options.fileDurations,
      fileTitles: options.fileTitles,
      pauses,
      gate,
    });
  };
  const finish = (source: PauseEdition, chapters: FoundChapter[], timingNarrator?: string): LookupMatch => ({
    asin: source.origin === "audible" ? source.asin : "",
    title: source.title,
    narrator: source.narrator,
    ...(source.narrators.length ? { narrators: source.narrators } : {}),
    ...(source.authors.length ? { authors: source.authors } : {}),
    runtimeLengthMs: Math.round(options.totalSeconds * 1000),
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    shifted: false,
    fileCount: options.fileDurations.length,
    chapters,
    region: source.region,
    lengthMismatch: false,
    approximate: true,
    placedAtPauses: true,
    origin: source.origin,
    ...(source.origin === "audible" ? { listed: true } : {}),
    ...(source.sourceId ? { sourceId: source.sourceId } : {}),
    ...(source.sourceUrl ? { sourceUrl: source.sourceUrl } : {}),
    ...(timingNarrator ? { timingNarrator } : {}),
  });
  // Fast path: a same-narrator Audible edition that fits the length is read only around its own
  // chapter starts, as a pasted link is. A clear match ends the search before the wide scan.
  const quick: PausePoint[] = [];
  const quickTried = new Set<string>();
  for (const winner of orderChapterCandidates(pool, options.totalSeconds)) {
    if (winner.origin !== "audible" || !winner.narrated) continue;
    const remote = winner.remote;
    const content = remote.runtimeLengthMs / 1000 - remote.brandIntroDurationMs / 1000 - remote.brandOutroDurationMs / 1000;
    if (!(content > 0) || Math.abs(options.totalSeconds - content) > Math.max(600, options.totalSeconds * 0.05)) continue;
    const shape = `${remote.runtimeLengthMs}:${(remote.chapters ?? []).map((chapter) => chapter.startOffsetMs).join(",")}`;
    if (quickTried.has(shape)) continue;
    quickTried.add(shape);
    options.onStatus?.(PAUSE_STATUS_LINE);
    const own = await pausesForPaste({ input: "", totalSeconds: options.totalSeconds, detectPauses: options.detectPauses, signal }, remote, options.totalSeconds);
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    quick.push(...own);
    const mapped = chainSnapChapters(remote, options.totalSeconds, own);
    if (mapped.chapters.length >= 2 && mapped.eligible > 0 && mapped.snapped / mapped.eligible >= CLEAR_MATCH_RATIO) {
      return { ...finish(winner, mapped.chapters), approximate: false, adjusted: true };
    }
  }
  if (pool.length > 0) {
    options.onStatus?.(PAUSE_STATUS_LINE);
    const decodeRatio = Math.max(NORMAL_SNAP.spanRatio, RELAXED_SNAP.spanRatio);
    const windows = pauseWindows(
      pool.flatMap((item) => predictedStarts(item.remote, options.totalSeconds)),
      options.totalSeconds,
      decodeRatio,
    );
    if (windows.length > 0) {
      tried = true;
      try {
        const found = await options.detectPauses!(windows, signal);
        pauses = [...(found.pauses ?? []), ...quick].sort((a, b) => a.t - b.t);
        covered = windows.slice();
      } catch (error) {
        if (signal.aborted) throw error;
        pauses = [];
      }
    }
    const ordered = orderChapterCandidates(pool, options.totalSeconds);
    const descriptive = ordered.filter((item) => !item.generic);
    for (const winner of descriptive) {
      const chapters = snapOne(winner.remote);
      if (chapters) return finish(winner, chapters);
    }
    for (const winner of descriptive) {
      const chapters = snapOne(winner.remote, RELAXED_SNAP);
      if (chapters) return finish(winner, chapters);
    }
    // Same narrator, same book, runtime within the pasted-link limit: map it exactly as if the user had
    // pasted that edition's link (chained snap, FIX-69), so search and paste agree on one edition.
    if (tried) {
      for (const winner of orderChapterCandidates(pool, options.totalSeconds)) {
        if (winner.origin !== "audible" || !winner.narrated) continue;
        const remote = winner.remote;
        const content = remote.runtimeLengthMs / 1000 - remote.brandIntroDurationMs / 1000 - remote.brandOutroDurationMs / 1000;
        if (!(content > 0) || Math.abs(options.totalSeconds - content) > Math.max(600, options.totalSeconds * 0.05)) continue;
        // Read the pauses at this edition's own starts, the way a pasted link does. The pool-wide scan
        // above can run out of time on a long book before it reaches them.
        const own = await pausesForPaste({ input: "", totalSeconds: options.totalSeconds, detectPauses: options.detectPauses, signal }, remote, options.totalSeconds);
        const mapped = chainSnapChapters(remote, options.totalSeconds, own.length ? [...pauses, ...own].sort((a, b) => a.t - b.t) : pauses);
        if (mapped.chapters.length < 2) continue;
        const approximate = mapped.eligible > 0 && mapped.snapped / mapped.eligible < 0.7;
        return { ...finish(winner, mapped.chapters), approximate, ...(approximate ? {} : { adjusted: true }) };
      }
    }
    for (const winner of ordered) {
      if (!winner.generic) continue;
      const chapters = snapOne(winner.remote);
      if (!chapters) continue;
      const donor = bestGraft(chapters, descriptive, (item) => contentChapters(item.remote).map((chapter) => chapter.title));
      if (donor) return { ...finish(donor.donor, donor.chapters, winner.narrator), borrowedNames: true };
      const titles = breakChapterTitles(chapters.length, options.fileTitles);
      return {
        asin: "",
        title: options.title.trim(),
        narrator: "",
        runtimeLengthMs: Math.round(options.totalSeconds * 1000),
        brandIntroDurationMs: 0,
        brandOutroDurationMs: 0,
        shifted: false,
        fileCount: options.fileDurations.length,
        chapters: chapters.map((chapter, index) => ({ title: titles[index] ?? chapter.title, startSeconds: chapter.startSeconds })),
        region: "us",
        lengthMismatch: false,
        approximate: true,
        placedAtPauses: true,
        origin: "audible",
        breaksOnly: true,
        namesUnreachable: audibleMissed,
        listed: false,
      };
    }
  }
  const donors: PauseEdition[] = [];
  for (const item of loose) {
    const runtime = item.product.runtimeMin > 0 ? item.product.runtimeMin * 60 : 0;
    const remote = await load(item.product.asin, item.region);
    if (remote === "error" || remote === "missing") continue;
    const normalized = normalizeRemote(remote);
    donors.push({
      origin: "audible",
      asin: item.product.asin,
      region: item.region,
      title: item.product.title,
      narrator: personList(item.product.narrators).join(", "),
      narrators: personList(item.product.narrators),
      authors: personList(item.product.authors),
      runtimeSec: runtime,
      remote: normalized,
      generic: listingTitlesAreGeneric(contentChapters(normalized).map((chapter) => chapter.title)),
      narrated: narratorMatches(item.product, options.narrator),
      us: item.region === "us",
    });
  }
  for (const edition of editions) {
    if (!authorsOverlap(author, edition.authors) || !sameBookTitle(matchTitle, edition.title, edition.subtitle)) continue;
    const runtime = editionRuntime(edition);
    const remote = editionRemote(edition);
    donors.push({
      origin: edition.source,
      asin: "",
      region: "us",
      title: edition.title,
      narrator: personList(edition.narrators).join(", "),
      narrators: personList(edition.narrators),
      authors: personList(edition.authors),
      sourceUrl: edition.url,
      sourceId: edition.id,
      runtimeSec: runtime,
      remote,
      generic: listingTitlesAreGeneric(contentChapters(remote).map((chapter) => chapter.title)),
      narrated: narratorMatches(edition, options.narrator),
      us: false,
    });
  }
  const usable = orderChapterCandidates(donors, options.totalSeconds).filter((item) => !item.generic && listingBody(item.remote.chapters).length >= 2);
  if (usable.length > 0) {
    options.onStatus?.(PAUSE_STATUS_LINE);
    const full = await decodeUncovered(options.detectPauses!, signal, covered, pauses, options.totalSeconds);
    if (full) {
      for (const donor of usable) {
        const rows = chaptersByCount(donor.remote.chapters, full, options.totalSeconds);
        if (!rows) continue;
        return { ...finish(donor, rows), countMatched: true };
      }
    }
  }
  if (!tried) return null;
  return fileNameMatch(options);
}

export const NO_CHAPTER_NAMES_LINE = "No chapter names found online.";
export const FILE_CHAPTER_LINE = NO_CHAPTER_NAMES_LINE;
export const PAUSE_BREAKS_LINE = NO_CHAPTER_NAMES_LINE;
export const RECORDING_PAUSE_LINE = "Chapters split at long silences in the audio.";
export const MARKER_CHAPTER_LINE = "Chapter names found in the files.";

/** Wrong-names is only offered when the chapter titles came from an online listing. */
export function showsOnlineNames(match: LookupMatch | null | undefined): boolean {
  if (!match || match.breaksOnly) return false;
  return match.origin !== "files" && match.origin !== "recording" && match.origin !== "markers";
}
export const PAUSE_STATUS_LINE = "Searching online for chapter names";
/** Share of an edition's chapter starts that must land on pauses to end the search early. */
export const CLEAR_MATCH_RATIO = 0.85;
export const NAMES_UNREACHABLE_LINE = "Couldn't reach the chapter name sources.";
export const ANOTHER_EDITION_SUFFIX = "(from another edition).";
export const COUNT_MATCH_LINE = "Chapter names found online.";

/** Title-only search: exact title, exact runtime, and chapter boundaries. No loose or pause pass. */
async function lookupTitleOnly(
  options: LookupBookOptions,
  title: string,
  fetchImpl: typeof fetch,
  relayUrl: string,
  audnexUrl: string,
  signal: AbortSignal,
): Promise<{ match: LookupMatch | null; failure: LookupFailure | null }> {
  const searches = await searchRegions(fetchImpl, relayUrl, title, signal);
  if (searches.every((search) => !search.ok)) return { match: null, failure: "offline" };
  const products = mergeProducts(searches);
  const wantAbridged = titleSaysAbridged(title);
  const hits: {
    item: RegionProduct;
    gap: number;
    remote: RemoteChapters;
    aligned: { shifted: boolean; chapters: FoundChapter[] };
  }[] = [];
  for (const item of products) {
    if (signal.aborted) throw new Error("aborted");
    const product = item.product;
    if (!sameBookTitle(title, product.title, product.subtitle)) continue;
    if (!wantAbridged && (productIsAbridged(product) || titleSaysAbridged(`${product.title} ${product.subtitle ?? ""}`))) continue;
    const runtime = product.runtimeMin * 60;
    if (!(runtime > 0) || !lengthsMatch(options.totalSeconds, runtime).ok) continue;
    options.onAsin?.(product.asin, item.region);
    const remote = await fetchChapters(
      fetchImpl,
      `${audnexUrl}/books/${encodeURIComponent(product.asin)}/chapters?region=${encodeURIComponent(item.region)}`,
      signal,
    );
    if (remote === "error" || remote === "missing") continue;
    const normalized = normalizeRemote(remote);
    const aligned = alignChapters(options.totalSeconds, normalized);
    if (!aligned || !boundariesHold(options.fileDurations, aligned.chapters.map((chapter) => chapter.startSeconds), options.pauses)) continue;
    hits.push({ item, gap: Math.abs(options.totalSeconds - runtime), remote: normalized, aligned });
  }
  hits.sort((a, b) => a.gap - b.gap);
  if (hits.length === 0) return { match: null, failure: "none" };
  const best = hits[0];
  const bestAuthors = authorSetKey(best.item.product.authors);
  const nextDifferent = hits.find((hit) => authorSetKey(hit.item.product.authors) !== bestAuthors);
  if (nextDifferent && nextDifferent.gap < best.gap + 60) return { match: null, failure: "none" };
  const people = peopleFields(best.item.product.narrators, best.item.product.authors);
  return {
    match: {
      asin: best.item.product.asin,
      title: best.item.product.title,
      narrator: people.narrator,
      ...(people.narrators ? { narrators: people.narrators } : {}),
      ...(people.authors ? { authors: people.authors } : {}),
      runtimeLengthMs: finiteNumber(best.remote.runtimeLengthMs),
      brandIntroDurationMs: finiteNumber(best.remote.brandIntroDurationMs),
      brandOutroDurationMs: finiteNumber(best.remote.brandOutroDurationMs),
      shifted: best.aligned.shifted,
      fileCount: options.fileDurations.length,
      chapters: best.aligned.chapters,
      region: best.item.region,
      lengthMismatch: false,
      listed: true,
      ...(best.remote.isAccurate === false ? { approximate: true } : {}),
    },
    failure: null,
  };
}

export async function lookupBook(options: LookupBookOptions): Promise<{ match: LookupMatch | null; failure: LookupFailure | null; book?: MisalignedBook | null }> {
  // A tag title that opens with a bracketed series index ("[Series 01] - Title") is searched and
  // matched as the book title alone, the way a pasted link's title check already reads it.
  const rawTitle = options.title.trim();
  const title = trimTitleSeparators(rawTitle.replace(/^[[(][^[\]()]*\d[^[\]()]*[\])]/, "")) || rawTitle;
  const author = options.author.trim();
  if (!title) return { match: null, failure: null };
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { match: null, failure: "offline" };
  const fetchImpl = options.fetchImpl ?? fetch;
  const relayTimeoutMs = Math.min(options.timeoutMs ?? 8000, 8000);
  const relayUrl = options.relayUrl ?? RELAY_URL;
  const audnexUrl = options.audnexUrl ?? AUDNEX_URL;
  const budgetDeadline = Date.now() + 30_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), relayTimeoutMs);
  const stop = () => controller.abort();
  options.signal?.addEventListener("abort", stop);
  const useSources = options.sources === true;
  const altController = new AbortController();
  const abortAlt = () => altController.abort();
  if (useSources) options.signal?.addEventListener("abort", abortAlt);
  const altTimer = useSources ? setTimeout(abortAlt, options.altTimeoutMs ?? ALT_TIMEOUT_MS) : 0;
  const altPromise = useSources && author
    ? fetchAltEditions(fetchImpl, relayUrl, title, author, altController.signal)
    : Promise.resolve([] as AltEdition[]);
  try {
    if (!author) return lookupTitleOnly(options, title, fetchImpl, relayUrl, audnexUrl, controller.signal);
    let searches = await searchRegions(fetchImpl, relayUrl, `${title} ${author}`, controller.signal);
    if (searches.every((search) => !search.ok)) return { match: null, failure: "offline" };
    let products = mergeProducts(searches);
    if (products.length === 0) {
      searches = await searchRegions(fetchImpl, relayUrl, title, controller.signal);
      if (searches.every((search) => !search.ok)) return { match: null, failure: "offline" };
      products = mergeProducts(searches).filter(({ product }) => authorsOverlap(author, product.authors));
    }
    const cleaned = seriesSearchTitle(title);
    const settled = new Map<string, ChapterFetch>();
    const inflight = new Map<string, Promise<ChapterFetch>>();
    const failed = new Set<string>();
    const chapterKey = (asin: string, region: AudibleRegion) => `${asin}\n${region}`;
    const fetchOnce = async (asin: string, region: AudibleRegion): Promise<ChapterFetch> => {
      const local = new AbortController();
      const chapterTimer = setTimeout(() => local.abort(), 10_000);
      const onUser = () => local.abort();
      options.signal?.addEventListener("abort", onUser);
      try {
        return await fetchChapters(
          fetchImpl,
          `${audnexUrl}/books/${encodeURIComponent(asin)}/chapters?region=${encodeURIComponent(region)}`,
          local.signal,
        );
      } finally {
        clearTimeout(chapterTimer);
        options.signal?.removeEventListener("abort", onUser);
      }
    };
    const fetchWithRetry = async (asin: string, region: AudibleRegion): Promise<ChapterFetch> => {
      const first = await fetchOnce(asin, region);
      if (options.signal?.aborted) throw new Error("aborted");
      if (first !== "error") return first;
      if (Date.now() > budgetDeadline) return "error";
      await waitFor(1_000, options.signal);
      if (options.signal?.aborted) throw new Error("aborted");
      if (Date.now() > budgetDeadline) return "error";
      const second = await fetchOnce(asin, region);
      if (options.signal?.aborted) throw new Error("aborted");
      return second;
    };
    const load = (asin: string, region: AudibleRegion): Promise<ChapterFetch> => {
      const key = chapterKey(asin, region);
      const done = settled.get(key);
      if (done) return Promise.resolve(done);
      if (failed.has(key)) return Promise.resolve("error");
      const pending = inflight.get(key);
      if (pending) return pending;
      if (Date.now() > budgetDeadline) {
        failed.add(key);
        return Promise.resolve("error");
      }
      options.onAsin?.(asin, region);
      const promise = fetchWithRetry(asin, region).then(
        (result) => {
          inflight.delete(key);
          if (result === "error") failed.add(key);
          else settled.set(key, result);
          return result;
        },
        (error: unknown) => {
          inflight.delete(key);
          throw error;
        },
      );
      inflight.set(key, promise);
      return promise;
    };
    const chapterFailed = (asin: string, region: AudibleRegion) => failed.has(chapterKey(asin, region));
    const attempt = async (list: RegionProduct[], matchTitle: string, tierOnly = false) => {
      let misaligned = false;
      let misalignedBook: MisalignedBook | null = null;
      let errored = false;
      let missing = false;
      const noteMisaligned = (asin: string, region: AudibleRegion, title: string) => {
        const id = asin.trim();
        if (!misalignedBook && id) misalignedBook = { asin: id, region, title };
        misaligned = true;
      };
      const tier1 = rankTier1(list, options.totalSeconds, options.narrator, matchTitle);
      const loose = selectLoose(list, matchTitle, author, options.totalSeconds, options.narrator);
      const considered = tier1.length + loose.length;
      const pack = (match: LookupMatch | null) => ({
        match,
        misaligned,
        book: misalignedBook,
        errored,
        missing,
        considered,
      });
      interface NameDonor {
        asin: string;
        region: AudibleRegion;
        title: string;
        narrator: string;
        narrators: string[];
        authors: string[];
        remote: RemoteChapters;
        titles: string[];
        generic: boolean;
      }
      const donors: NameDonor[] = [];
      let timing: { donor: NameDonor; chapters: FoundChapter[]; shifted: boolean } | null = null;
      const graftFrom = (chapters: readonly FoundChapter[]) => bestGraft(
        chapters,
        donors.filter((item) => !item.generic && item !== timing?.donor),
        (item) => item.titles,
      );
      const borrowed = (
        chapters: FoundChapter[],
        donor: NameDonor,
        timingRemote: RemoteChapters,
        shifted: boolean,
        timingNarrator: string,
        adjusted: boolean,
      ): LookupMatch => {
        const people = peopleFields(donor.narrators, donor.authors);
        return {
          asin: donor.asin,
          title: donor.title,
          narrator: people.narrator,
          ...(people.narrators ? { narrators: people.narrators } : {}),
          ...(people.authors ? { authors: people.authors } : {}),
          runtimeLengthMs: adjusted ? Math.round(options.totalSeconds * 1000) : finiteNumber(timingRemote.runtimeLengthMs),
          brandIntroDurationMs: adjusted ? 0 : finiteNumber(timingRemote.brandIntroDurationMs),
          brandOutroDurationMs: adjusted ? 0 : finiteNumber(timingRemote.brandOutroDurationMs),
          shifted: adjusted ? false : shifted,
          fileCount: options.fileDurations.length,
          chapters,
          region: donor.region,
          lengthMismatch: false,
          listed: true,
          borrowedNames: true,
          ...(adjusted ? { adjusted: true } : {}),
          ...(timingRemote.isAccurate === false || donor.remote.isAccurate === false ? { approximate: true } : {}),
          ...(timingNarrator ? { timingNarrator } : {}),
        };
      };
      for (const candidate of tier1) {
        const remote = await load(candidate.product.asin, candidate.region);
        if (remote === "error") {
          errored = true;
          continue;
        }
        if (remote === "missing") {
          missing = true;
          continue;
        }
        const normalized = normalizeRemote(remote);
        const titles = contentChapters(normalized).map((chapter) => chapter.title);
        const aligned = alignChapters(options.totalSeconds, normalized);
        const held = Boolean(aligned && boundariesHold(options.fileDurations, aligned.chapters.map((chapter) => chapter.startSeconds), options.pauses));
        const donor: NameDonor = {
          asin: candidate.product.asin,
          region: candidate.region,
          title: candidate.product.title,
          narrator: personList(candidate.product.narrators).join(", "),
          narrators: personList(candidate.product.narrators),
          authors: personList(candidate.product.authors),
          remote: normalized,
          titles,
          generic: isGeneric(held && aligned ? aligned.chapters.map((chapter) => chapter.title) : titles),
        };
        donors.push(donor);
        if (!held || !aligned) {
          noteMisaligned(candidate.product.asin, candidate.region, candidate.product.title);
          continue;
        }
        if (!timing) {
          timing = { donor, chapters: aligned.chapters, shifted: aligned.shifted };
          if (!donor.generic) {
            return pack({
              asin: donor.asin,
              title: donor.title,
              narrator: donor.narrator,
              ...(donor.narrators.length ? { narrators: donor.narrators } : {}),
              ...(donor.authors.length ? { authors: donor.authors } : {}),
              runtimeLengthMs: finiteNumber(remote.runtimeLengthMs),
              brandIntroDurationMs: finiteNumber(remote.brandIntroDurationMs),
              brandOutroDurationMs: finiteNumber(remote.brandOutroDurationMs),
              shifted: aligned.shifted,
              fileCount: options.fileDurations.length,
              chapters: aligned.chapters,
              region: donor.region,
              lengthMismatch: false,
              listed: true,
              ...(remote.isAccurate === false ? { approximate: true } : {}),
            });
          }
        }
      }
      if (timing?.donor.generic) {
        const early = graftFrom(timing.chapters);
        if (early) return pack(borrowed(early.chapters, early.donor, timing.donor.remote, timing.shifted, timing.donor.narrator, false));
        if (tierOnly) return pack(null);
      }
      if (tierOnly) return pack(null);
      await mapPool(loose, 4, (item) => load(item.product.asin, item.region));
      const fetched: {
        product: RelayProduct;
        region: AudibleRegion;
        remote: RemoteChapters;
        generic: boolean;
        narrated: boolean;
        runtimeSec: number;
      }[] = [];
      for (const item of loose) {
        const remote = await load(item.product.asin, item.region);
        if (remote === "error") {
          errored = true;
          continue;
        }
        if (remote === "missing") {
          missing = true;
          continue;
        }
        const normalized = normalizeRemote(remote);
        const titles = contentChapters(normalized).map((chapter) => chapter.title);
        if (!donors.some((row) => row.asin === item.product.asin && row.region === item.region)) {
          donors.push({
            asin: item.product.asin,
            region: item.region,
            title: item.product.title,
            narrator: personList(item.product.narrators).join(", "),
            narrators: personList(item.product.narrators),
            authors: personList(item.product.authors),
            remote: normalized,
            titles,
            generic: isGeneric(titles),
          });
        }
        fetched.push({
          product: item.product,
          region: item.region,
          remote: normalized,
          generic: isGeneric(titles),
          narrated: narratorMatches(item.product, options.narrator),
          runtimeSec: item.product.runtimeMin * 60,
        });
      }
      if (timing?.donor.generic) {
        const later = graftFrom(timing.chapters);
        if (later) return pack(borrowed(later.chapters, later.donor, timing.donor.remote, timing.shifted, timing.donor.narrator, false));
        return pack(ownEditionMatch(options, timing.chapters, {
          asin: timing.donor.asin,
          title: timing.donor.title,
          region: timing.donor.region,
          runtimeLengthMs: finiteNumber(timing.donor.remote.runtimeLengthMs),
          brandIntroDurationMs: finiteNumber(timing.donor.remote.brandIntroDurationMs),
          brandOutroDurationMs: finiteNumber(timing.donor.remote.brandOutroDurationMs),
          shifted: timing.shifted,
          narrators: timing.donor.narrators,
          authors: timing.donor.authors,
          approximate: timing.donor.remote.isAccurate === false,
          listed: true,
        }));
      }
      const orderedLoose = orderChapterCandidates(fetched, options.totalSeconds);
      const loosePeers = orderedLoose.map((item) => item.remote);
      for (const item of orderedLoose) {
        const looseChapters = chaptersFromTimingGate({
          remote: item.remote,
          peers: loosePeers,
          totalSeconds: options.totalSeconds,
          fileDurations: options.fileDurations,
          fileTitles: options.fileTitles,
          pauses: options.pauses ?? [],
        });
        if (!looseChapters) {
          noteMisaligned(item.product.asin, item.region, item.product.title);
          continue;
        }
        if (!isGeneric(looseChapters.map((chapter) => chapter.title))) {
          const people = peopleFields(item.product.narrators, item.product.authors);
          return pack({
            asin: item.product.asin,
            title: item.product.title,
            narrator: people.narrator,
            ...(people.narrators ? { narrators: people.narrators } : {}),
            ...(people.authors ? { authors: people.authors } : {}),
            runtimeLengthMs: Math.round(options.totalSeconds * 1000),
            brandIntroDurationMs: 0,
            brandOutroDurationMs: 0,
            shifted: false,
            fileCount: options.fileDurations.length,
            chapters: looseChapters,
            region: item.region,
            lengthMismatch: false,
            adjusted: true,
            listed: true,
            ...(item.remote.isAccurate === false ? { approximate: true } : {}),
          });
        }
        const grafted = graftFrom(looseChapters);
        if (grafted) {
          const people = peopleFields(grafted.donor.narrators, grafted.donor.authors);
          return pack({
            asin: grafted.donor.asin,
            title: grafted.donor.title,
            narrator: people.narrator,
            ...(people.narrators ? { narrators: people.narrators } : {}),
            ...(people.authors ? { authors: people.authors } : {}),
            runtimeLengthMs: Math.round(options.totalSeconds * 1000),
            brandIntroDurationMs: 0,
            brandOutroDurationMs: 0,
            shifted: false,
            fileCount: options.fileDurations.length,
            chapters: grafted.chapters,
            region: grafted.donor.region,
            lengthMismatch: false,
            adjusted: true,
            listed: true,
            borrowedNames: true,
            ...(item.remote.isAccurate === false || grafted.donor.remote.isAccurate === false ? { approximate: true } : {}),
            ...(item.product.narrators?.[0] ? { timingNarrator: item.product.narrators[0] } : {}),
          });
        }
        return pack(ownEditionMatch(options, looseChapters, {
          asin: item.product.asin,
          title: item.product.title,
          region: item.region,
          runtimeLengthMs: Math.round(options.totalSeconds * 1000),
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          shifted: false,
          narrators: item.product.narrators,
          authors: item.product.authors,
          adjusted: true,
          approximate: item.remote.isAccurate === false,
          listed: true,
        }));
      }
      return pack(null);
    };
    let outcome = await attempt(products, title, useSources);
    let book = outcome.book ?? null;
    let activeTitle = title;
    if (outcome.match) return { match: outcome.match, failure: null };
    if (cleaned && outcome.considered === 0) {
      outcome = await attempt(products, cleaned, useSources);
      activeTitle = cleaned;
      book = book ?? outcome.book ?? null;
      if (outcome.match) return { match: outcome.match, failure: null };
    }
    if (cleaned && outcome.considered === 0) {
      searches = await searchRegions(fetchImpl, relayUrl, `${cleaned} ${author}`, controller.signal);
      if (searches.every((search) => !search.ok)) return { match: null, failure: "offline" };
      products = mergeProducts(searches);
      outcome = await attempt(products, cleaned, useSources);
      activeTitle = cleaned;
      book = book ?? outcome.book ?? null;
      if (outcome.match) return { match: outcome.match, failure: null };
    }
    if (useSources) {
      const editions = await altPromise;
      const sameEdition = rankAltEditions(editions, activeTitle, author, options.totalSeconds, options.narrator, true);
      let genericAlt: { edition: AltEdition; chapters: FoundChapter[]; shifted: boolean } | null = null;
      for (const edition of sameEdition) {
        const remote = editionRemote(edition);
        const aligned = alignChapters(options.totalSeconds, remote);
        if (!aligned || !boundariesHold(options.fileDurations, aligned.chapters.map((chapter) => chapter.startSeconds), options.pauses)) {
          outcome = { ...outcome, misaligned: true };
          continue;
        }
        if (isGeneric(aligned.chapters.map((chapter) => chapter.title))) {
          if (!genericAlt) genericAlt = { edition, chapters: aligned.chapters, shifted: aligned.shifted };
          continue;
        }
        return { match: matchFromEdition(edition, aligned.chapters, aligned.shifted, options.fileDurations.length), failure: null };
      }
      const looseOutcome = await attempt(products, activeTitle, false);
      book = book ?? looseOutcome.book ?? null;
      outcome = { ...looseOutcome, book: book };
      if (looseOutcome.match) return { match: looseOutcome.match, failure: null };
      const placed = await placeAtPauses(options, products, editions, activeTitle, author, load, chapterFailed, options.signal ?? new AbortController().signal);
      if (placed) return { match: placed, failure: null };
      if (genericAlt) {
        return {
          match: ownEditionMatch(options, genericAlt.chapters, {
            asin: "",
            title: genericAlt.edition.title,
            region: "us",
            runtimeLengthMs: Math.round(editionRuntime(genericAlt.edition) * 1000),
            brandIntroDurationMs: 0,
            brandOutroDurationMs: 0,
            shifted: genericAlt.shifted,
            narrators: genericAlt.edition.narrators,
            authors: genericAlt.edition.authors,
            origin: genericAlt.edition.source,
            sourceUrl: genericAlt.edition.url,
            sourceId: genericAlt.edition.id,
            listed: true,
          }),
          failure: null,
        };
      }
    }
    if (outcome.misaligned) return { match: null, failure: "misaligned", book };
    if (outcome.errored) return { match: null, failure: "offline" };
    if (outcome.missing) return { match: null, failure: "no-chapters" };
    if (useSources && options.detectPauses && options.totalSeconds > 2 * 3600) {
      const named = fileNameMatch(options);
      if (named) return { match: named, failure: null };
    }
    return { match: null, failure: "none" };
  } catch {
    return { match: null, failure: "offline" };
  } finally {
    clearTimeout(timer);
    clearTimeout(altTimer);
    altController.abort();
    options.signal?.removeEventListener("abort", stop);
    options.signal?.removeEventListener("abort", abortAlt);
  }
}

export async function lookupChapters(options: LookupBookOptions): Promise<LookupMatch | null> {
  const result = await lookupBook(options);
  return result.match;
}

function differentBookNote(audibleSeconds: number, fileSeconds: number): string {
  return `That link is a different book (${formatStatsDuration(audibleSeconds)} at that link; your files are ${formatStatsDuration(fileSeconds)}).`;
}

/** Bracket groups that are only a series, volume, or "unabridged" marker. */
function dropIndexedBrackets(title: string): string {
  return title.replace(/[([][^[\]()]*[)\]]/g, (group) => {
    const inner = group.slice(1, -1);
    if (/\d/.test(inner) || /\b(?:series|book|volume|vol|unabridged)\b/i.test(inner)) return " ";
    return group;
  });
}

function trimTitleSeparators(title: string): string {
  return title.replace(/^[\s\-–—:,]+|[\s\-–—:,]+$/g, "").replace(/\s+/g, " ").trim();
}

/** Pasted-link title check. A series index or marketing subtitle does not by itself make it a different book. */
function loosePasteTitle(userTitle: string, audibleTitle: string, audibleSubtitle = ""): boolean {
  if (!userTitle.trim()) return true;
  const user = trimTitleSeparators(dropIndexedBrackets(userTitle));
  const audible = trimTitleSeparators(dropIndexedBrackets(audibleTitle));
  if (sameBookTitle(user, audibleTitle, audibleSubtitle) || sameBookTitle(user, audible, audibleSubtitle)) return true;
  const userNorm = normalizeBookTitle(user);
  const audibleNorm = normalizeBookTitle(audible);
  if (userNorm && userNorm === audibleNorm) return true;
  const left = wordBag(user);
  const right = wordBag(audible);
  if (left.length === 0 || right.length === 0) return false;
  const [shorter, longer] = left.length <= right.length ? [left, right] : [right, left];
  const bag = new Set(longer);
  return shorter.every((word) => bag.has(word));
}

function bookAuthorNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim()) names.push(item.trim());
    else if (item && typeof item === "object" && "name" in item && typeof item.name === "string" && item.name.trim()) names.push(item.name.trim());
  }
  return names;
}

/** True only when both sides name someone and they share no name token. */
function authorsClearlyDiffer(fileAuthor: string, audibleAuthors: readonly string[]): boolean {
  const ours = new Set(wordBag(fileAuthor));
  const theirs = new Set(audibleAuthors.flatMap((name) => wordBag(name)));
  if (ours.size === 0 || theirs.size === 0) return false;
  for (const token of ours) if (theirs.has(token)) return false;
  return true;
}

function quotedTitle(title: string): string {
  const text = title.trim().replace(/\s+/g, " ");
  return text.length > 60 ? `${text.slice(0, 60)}\u2026` : text;
}

function differentBookTitleNote(audibleTitle: string, fileTitle: string): string {
  return `That link is a different book ("${quotedTitle(audibleTitle)}" at that link; your files are "${quotedTitle(fileTitle)}").`;
}

function contentStarts(chapters: readonly RemoteChapter[], intro: number): number[] {
  return chapters.map((chapter, index) => (index === 0 ? 0 : chapter.startOffsetMs / 1000 - intro));
}

function mergeSnapWindows(estimates: readonly number[], totalSeconds: number, half: number): PauseWindow[] {
  const raw = estimates
    .filter((start) => Number.isFinite(start))
    .map((start) => ({ start: Math.max(0, start - half), end: Math.min(totalSeconds, start + half) }))
    .filter((window) => window.end > window.start + 1e-6)
    .sort((a, b) => a.start - b.start);
  const merged: PauseWindow[] = [];
  for (const window of raw) {
    const last = merged[merged.length - 1];
    if (last && window.start <= last.end + 1e-6) last.end = Math.max(last.end, window.end);
    else merged.push({ start: window.start, end: window.end });
  }
  return merged;
}

/**
 * Chained pause snap for a pasted listing. A later audible gap under 20s is a part
 * title and stays on the scaled step so it is not swallowed by the next chapter.
 */
function chainSnapChapters(
  remote: RemoteChapters,
  totalSeconds: number,
  pauses: readonly PausePoint[],
): { chapters: FoundChapter[]; eligible: number; snapped: number } {
  const folded = foldShortChapters(remote.chapters ?? []);
  if (folded.length === 0 || !(totalSeconds > 0)) return { chapters: [], eligible: 0, snapped: 0 };
  const runtime = remote.runtimeLengthMs / 1000;
  const intro = remote.brandIntroDurationMs / 1000;
  const outro = remote.brandOutroDurationMs / 1000;
  const base = runtime - intro - outro;
  const scale = base > 0 ? totalSeconds / base : 1;
  const audible = contentStarts(folded, intro);
  const chapters: FoundChapter[] = [{ title: folded[0].title, startSeconds: 0 }];
  let eligible = 0;
  let snapped = 0;
  for (let index = 1; index < folded.length; index += 1) {
    const delta = audible[index] - audible[index - 1];
    const previous = chapters[chapters.length - 1]?.startSeconds ?? 0;
    const estimate = previous + delta * scale;
    const partGap = index > 1 && delta < 20;
    let start = estimate;
    if (!partGap) {
      eligible += 1;
      let best: PausePoint | null = null;
      for (const pause of pauses) {
        if (!(pause.d >= 1.5)) continue;
        if (!(pause.t > previous + 1)) continue;
        if (Math.abs(pause.t - estimate) > 30) continue;
        if (
          !best
          || pause.d > best.d + 1e-9
          || (Math.abs(pause.d - best.d) <= 1e-9 && Math.abs(pause.t - estimate) < Math.abs(best.t - estimate))
        ) {
          best = pause;
        }
      }
      if (best) {
        start = best.t;
        snapped += 1;
      }
    }
    if (start >= totalSeconds - 1) continue;
    if (!(start > previous)) continue;
    chapters.push({ title: folded[index].title, startSeconds: start });
  }
  return { chapters, eligible, snapped };
}

async function pausesForPaste(
  options: LookupListingOptions,
  remote: RemoteChapters,
  totalSeconds: number,
): Promise<PausePoint[]> {
  if (options.pausePoints?.length) return options.pausePoints.slice();
  if (!options.detectPauses) return [];
  const intro = remote.brandIntroDurationMs / 1000;
  const outro = remote.brandOutroDurationMs / 1000;
  const runtime = remote.runtimeLengthMs / 1000;
  const base = runtime - intro - outro;
  const scale = base > 0 ? totalSeconds / base : 1;
  const folded = foldShortChapters(remote.chapters ?? []);
  const estimates = contentStarts(folded, intro).map((start) => Math.max(0, start * scale));
  const windows = mergeSnapWindows(estimates, totalSeconds, 45);
  if (windows.length === 0) return [];
  const deadline = Date.now() + PAUSE_BUDGET_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PAUSE_BUDGET_MS);
  const stop = () => controller.abort();
  options.signal?.addEventListener("abort", stop);
  try {
    const found = await options.detectPauses(windows, controller.signal, deadline);
    return found?.pauses ?? [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", stop);
  }
}

function narratorFromBook(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "name" in value && typeof value.name === "string") return value.name;
  return "";
}

interface AudnexusBook {
  title?: unknown;
  subtitle?: unknown;
  authors?: unknown;
  narrators?: unknown;
  runtimeLengthMin?: unknown;
}

function attachBookPeople(match: LookupMatch, book: AudnexusBook | "offline"): LookupMatch {
  if (book === "offline") return match;
  const narrators = Array.isArray(book.narrators)
    ? book.narrators.map(narratorFromBook).map((name) => name.trim()).filter(Boolean)
    : [];
  const authors = bookAuthorNames(book.authors);
  return {
    ...match,
    ...(narrators.length ? { narrator: narrators.join(", "), narrators } : {}),
    ...(authors.length ? { authors } : {}),
  };
}

async function fetchBook(fetchImpl: typeof fetch, url: string, signal: AbortSignal): Promise<AudnexusBook | "offline"> {
  try {
    const response = await callFetch(fetchImpl, url, signal);
    if (!response.ok) return "offline";
    let body: AudnexusBook | null;
    try {
      body = await response.json();
    } catch {
      return "offline";
    }
    if (!body || typeof body !== "object") return "offline";
    return body;
  } catch {
    return "offline";
  }
}

export function parseHooplaLink(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }
  const host = stripWww(url.hostname);
  if (host !== "hoopladigital.com" && !host.endsWith(".hoopladigital.com")) return null;
  const id = url.pathname.match(/\/(?:title|audiobook)\/(\d+)/i);
  return id?.[1] ?? null;
}

async function lookupHooplaListing(options: LookupListingOptions, id: string): Promise<ListingResult> {
  const title = options.bookTitle?.trim() ?? "";
  const author = options.author?.trim() ?? "";
  if (!title || !author) return { ok: false, error: LISTING_ERROR, failure: "invalid" };
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { ok: false, error: LISTING_ERROR, failure: "offline" };
  const fetchImpl = options.fetchImpl ?? fetch;
  const relayUrl = options.relayUrl ?? RELAY_URL;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);
  const stop = () => controller.abort();
  options.signal?.addEventListener("abort", stop);
  try {
    const editions = await fetchAltEditions(fetchImpl, relayUrl, title, author, controller.signal);
    const edition = editions.find((item) => item.id === id);
    if (!edition) return { ok: false, error: LISTING_ERROR, failure: "no-chapters" };
    const remote = editionRemote(edition);
    const fileDurations = options.fileDurations ?? [];
    const aligned = alignChapters(options.totalSeconds, remote);
    const held = aligned && (fileDurations.length === 0 || boundariesHold(fileDurations, aligned.chapters.map((chapter) => chapter.startSeconds), options.pauses));
    const chapters = held && aligned
      ? aligned.chapters
      : alignLooseChapters({
        remote,
        totalSeconds: options.totalSeconds,
        fileDurations,
        fileTitles: options.fileTitles,
        pauses: options.pauses,
      });
    if (!chapters) return { ok: false, error: EDITION_ERROR, failure: "edition" };
    const loose = !(held && aligned);
    return {
      ok: true,
      match: {
        ...matchFromEdition(edition, Array.isArray(chapters) ? chapters : chapters, !loose && aligned ? aligned.shifted : false, fileDurations.length),
        ...(loose ? { adjusted: true, approximate: true, placedAtPauses: Boolean(options.pauses?.length) } : {}),
      },
    };
  } catch {
    return { ok: false, error: LISTING_ERROR, failure: "offline" };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", stop);
  }
}

export async function lookupListingDetail(options: LookupListingOptions): Promise<ListingResult> {
  const hooplaId = parseHooplaLink(options.input);
  if (hooplaId) return lookupHooplaListing(options, hooplaId);
  const parsed = parseAudibleLink(options.input);
  if (!parsed) return { ok: false, error: LISTING_ERROR, failure: "invalid" };
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { ok: false, error: LISTING_ERROR, failure: "offline" };
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8000;
  const audnexUrl = options.audnexUrl ?? AUDNEX_URL;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const stop = () => controller.abort();
  options.signal?.addEventListener("abort", stop);
  try {
    const responsePromise = callFetch(
      fetchImpl,
      `${audnexUrl}/books/${encodeURIComponent(parsed.asin)}/chapters?region=${encodeURIComponent(parsed.region)}`,
      controller.signal,
    );
    const bookPromise = fetchBook(
      fetchImpl,
      `${audnexUrl}/books/${encodeURIComponent(parsed.asin)}?region=${encodeURIComponent(parsed.region)}`,
      controller.signal,
    );
    const response = await responsePromise;
    if (!response.ok) return { ok: false, error: LISTING_ERROR, failure: response.status === 404 ? "no-chapters" : "offline" };
    let body: RemoteChapters | null;
    try {
      body = await response.json();
    } catch {
      return { ok: false, error: LISTING_ERROR, failure: "offline" };
    }
    if (!body?.chapters?.length) return { ok: false, error: LISTING_ERROR, failure: "no-chapters" };
    const remote = normalizeRemote(body);
    const aligned = chaptersFromListing(options.totalSeconds, remote);
    if (!aligned) return { ok: false, error: LISTING_ERROR, failure: "no-chapters" };
    const fileDurations = options.fileDurations ?? [];
    const withPeople = (match: LookupMatch) => bookPromise.then((book) => attachBookPeople(match, book));
    if (remote.isAccurate === false && !aligned.lengthMismatch) {
      const starts = aligned.chapters.map((chapter) => chapter.startSeconds);
      if (fileDurations.length === 0 || boundariesHold(fileDurations, starts, options.pauses)) {
        return {
          ok: true,
          match: await withPeople({
            asin: parsed.asin,
            title: "",
            narrator: "",
            runtimeLengthMs: finiteNumber(body.runtimeLengthMs),
            brandIntroDurationMs: finiteNumber(body.brandIntroDurationMs),
            brandOutroDurationMs: finiteNumber(body.brandOutroDurationMs),
            shifted: aligned.shifted,
            fileCount: fileDurations.length,
            chapters: aligned.chapters,
            region: parsed.region,
            lengthMismatch: false,
            approximate: true,
            listed: true,
          }),
        };
      }
      const loose = alignLooseChapters({
        remote,
        totalSeconds: options.totalSeconds,
        fileDurations,
        fileTitles: options.fileTitles,
        pauses: options.pauses,
      });
      if (!loose) return { ok: false, error: EDITION_ERROR, failure: "edition" };
      return {
        ok: true,
        match: await withPeople({
          asin: parsed.asin,
          title: "",
          narrator: "",
          runtimeLengthMs: Math.round(options.totalSeconds * 1000),
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          shifted: false,
          fileCount: fileDurations.length,
          chapters: loose,
          region: parsed.region,
          lengthMismatch: false,
          adjusted: true,
          approximate: true,
          listed: true,
        }),
      };
    }
    if (!aligned.lengthMismatch || options.bookTitle === undefined) {
      return {
        ok: true,
        match: await withPeople({
          asin: parsed.asin,
          title: "",
          narrator: "",
          runtimeLengthMs: finiteNumber(body.runtimeLengthMs),
          brandIntroDurationMs: finiteNumber(body.brandIntroDurationMs),
          brandOutroDurationMs: finiteNumber(body.brandOutroDurationMs),
          shifted: aligned.shifted,
          fileCount: fileDurations.length,
          chapters: aligned.chapters,
          region: parsed.region,
          lengthMismatch: aligned.lengthMismatch,
          listed: true,
        }),
      };
    }
    const book = await bookPromise;
    if (book === "offline") return { ok: false, error: LISTING_ERROR, failure: "offline" };
    const listingTitle = typeof book.title === "string" ? book.title.trim() : "";
    if (!listingTitle) return { ok: false, error: LISTING_ERROR, failure: "offline" };
    const listingSubtitle = typeof book.subtitle === "string" ? book.subtitle : "";
    const narrators = Array.isArray(book.narrators) ? book.narrators.map(narratorFromBook).map((name) => name.trim()).filter(Boolean) : [];
    const narrator = narrators.join(", ");
    const audibleSeconds = remote.runtimeLengthMs > 0
      ? remote.runtimeLengthMs / 1000
      : typeof book.runtimeLengthMin === "number" && book.runtimeLengthMin > 0
        ? book.runtimeLengthMin * 60
        : options.totalSeconds;
    const intro = remote.brandIntroDurationMs / 1000;
    const outro = remote.brandOutroDurationMs / 1000;
    const content = audibleSeconds - intro - outro;
    const gap = Math.abs(options.totalSeconds - content);
    const limit = Math.max(600, options.totalSeconds * 0.05);
    if (gap <= limit) {
      const fileTitle = options.bookTitle.trim();
      if (fileTitle && !loosePasteTitle(fileTitle, listingTitle, listingSubtitle)) {
        return { ok: false, error: differentBookTitleNote(listingTitle, fileTitle), failure: "different-book" };
      }
      const audibleAuthors = bookAuthorNames(book.authors);
      if (authorsClearlyDiffer(options.author ?? "", audibleAuthors)) {
        return { ok: false, error: differentBookTitleNote(listingTitle, fileTitle), failure: "different-book" };
      }
      const pauses = await pausesForPaste(options, remote, options.totalSeconds);
      const mapped = chainSnapChapters(remote, options.totalSeconds, pauses);
      const approximate = mapped.eligible > 0 && mapped.snapped / mapped.eligible < 0.7;
      return {
        ok: true,
        match: await withPeople({
          asin: parsed.asin,
          title: listingTitle,
          narrator,
          ...(narrators.length ? { narrators } : {}),
          ...(audibleAuthors.length ? { authors: audibleAuthors } : {}),
          runtimeLengthMs: Math.round(options.totalSeconds * 1000),
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          shifted: false,
          fileCount: fileDurations.length,
          chapters: mapped.chapters,
          region: parsed.region,
          lengthMismatch: false,
          adjusted: !approximate,
          listed: true,
          ...(approximate ? { approximate: true } : {}),
        }),
      };
    }
    if (!sameBookTitle(options.bookTitle, listingTitle, listingSubtitle)) {
      return { ok: false, error: differentBookNote(audibleSeconds, options.totalSeconds), failure: "different-book" };
    }
    const loose = alignLooseChapters({
      remote,
      totalSeconds: options.totalSeconds,
      fileDurations,
      fileTitles: options.fileTitles,
      pauses: options.pauses,
    });
    if (!loose) return { ok: false, error: EDITION_ERROR, failure: "edition" };
    return {
      ok: true,
      match: await withPeople({
        asin: parsed.asin,
        title: listingTitle,
        narrator,
        ...(narrators.length ? { narrators } : {}),
        runtimeLengthMs: Math.round(options.totalSeconds * 1000),
        brandIntroDurationMs: 0,
        brandOutroDurationMs: 0,
        shifted: false,
        fileCount: fileDurations.length,
        chapters: loose,
        region: parsed.region,
        lengthMismatch: false,
        adjusted: true,
        listed: true,
        ...(remote.isAccurate === false ? { approximate: true } : {}),
      }),
    };
  } catch {
    return { ok: false, error: LISTING_ERROR, failure: "offline" };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", stop);
  }
}

export async function lookupListing(options: LookupListingOptions): Promise<{ ok: true; match: LookupMatch } | { ok: false; error: string }> {
  const result = await lookupListingDetail(options);
  if (result.ok) return { ok: true, match: result.match };
  return { ok: false, error: result.error };
}

export function doneChapterNote(source: "lookup" | "files" | undefined): string {
  if (source === "lookup") return DONE_ADDED;
  if (source === "files") return DONE_FAILED;
  return "";
}

export function lookupLine(match: LookupMatch | null, looking: boolean): string {
  if (looking) return LOOKING_LINE;
  if (!match) return "";
  if (match.lengthMismatch) return LENGTH_LINE;
  return SOURCED_LINE;
}

export function numberedTitles(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `Chapter ${index + 1}`);
}

export function applyLookupTitles(current: readonly string[], found: readonly string[], edited: readonly boolean[]): string[] | null {
  void current;
  if (edited.some(Boolean)) return null;
  return found.slice();
}

export function planForEncode(
  chapters: { fileIndex: number; title: string }[],
  match: LookupMatch | null,
  titles: readonly string[] | null,
): {
  chapters: { fileIndex: number; title: string }[];
  found?: {
    runtimeLengthMs: number;
    brandIntroDurationMs: number;
    brandOutroDurationMs: number;
    chapters: FoundChapter[];
  };
} {
  if (!match || !titles) return { chapters };
  return {
    chapters,
    found: {
      runtimeLengthMs: match.runtimeLengthMs,
      brandIntroDurationMs: match.brandIntroDurationMs,
      brandOutroDurationMs: match.brandOutroDurationMs,
      chapters: match.chapters.map((chapter, index) => ({
        title: titles[index] ?? chapter.title,
        startSeconds: chapter.startSeconds,
      })),
    },
  };
}

export function emptyLookup(): LookupSession {
  return { status: "idle", match: null, titles: null, undo: null, edited: false };
}

export function noteEdited(session: LookupSession, index: number, title: string): LookupSession {
  if (session.titles && index >= 0 && index < session.titles.length) {
    const titles = session.titles.slice();
    titles[index] = title;
    return { ...session, titles, edited: true };
  }
  return { ...session, edited: true };
}

export function applyMatch(session: LookupSession, match: LookupMatch | null, stitching: boolean, failure: LookupFailure | null = null, book: MisalignedBook | null = null): LookupSession {
  if (session.manual) return session;
  if (session.edited || stitching || session.status === "reverted") {
    if (session.status === "looking") return { ...session, status: session.titles ? "found" : "idle" };
    return session;
  }
  if (match) {
    return {
      ...session,
      status: "found",
      match,
      titles: match.chapters.map((chapter) => chapter.title),
      undo: null,
      failure: null,
      offer: false,
      book: null,
    };
  }
  return { ...session, status: "miss", match: null, titles: null, undo: null, failure: failure ?? "none", offer: false, book: failure === "misaligned" ? book : null };
}

export function applyLandedNames(
  session: LookupSession,
  match: LookupMatch | null,
  fileTitles: readonly string[],
  editedFlags: readonly boolean[],
  stitching: boolean,
  failure: LookupFailure | null = null,
  book: MisalignedBook | null = null,
): LookupSession {
  if (!editedFlags.some(Boolean) || session.manual || stitching || session.status === "reverted" || session.titles) {
    return applyMatch(session, match, stitching, failure, book);
  }
  if (!match) return applyMatch(session, null, stitching, failure, book);
  if (fileTitles.length > 0 && match.chapters.length === fileTitles.length) {
    const titles = match.chapters.map((chapter, index) => (editedFlags[index] && fileTitles[index]?.trim()) || chapter.title);
    return { ...session, status: "found", match, titles, undo: null, failure: null, edited: true, offer: false, book: null };
  }
  return { ...session, status: "idle", match, titles: null, undo: null, failure: null, edited: true, offer: true, book: null };
}

export function applyManual(session: LookupSession, match: LookupMatch): LookupSession {
  if (session.edited) return session;
  return {
    ...session,
    status: "found",
    match,
    titles: match.chapters.map((chapter) => chapter.title),
    undo: null,
    manual: true,
    failure: null,
  };
}

export function revertToNumbered(session: LookupSession): LookupSession {
  if (!session.titles) return session;
  return { ...session, status: "reverted", titles: null, undo: session.titles };
}

export function undoRevert(session: LookupSession): LookupSession {
  if (!session.undo) return session;
  return { ...session, status: "found", titles: session.undo, undo: null };
}

export function narratorFromTags(narrator: string | undefined): NarratorState {
  const text = narrator?.trim() ?? "";
  return text ? { source: "tags", narrator: text, open: true } : { source: "none", narrator: "", open: false };
}

export function narratorAfterEdit(narrator: string): NarratorState {
  return { source: "user", narrator, open: narrator.trim() !== "" };
}

export function narratorAfterMatch(source: FieldSource, narrator: string, audible: string, tagNarrator = ""): NarratorState {
  if (source === "user") return { source, narrator, open: narrator.trim() !== "" };
  const next = audible.trim();
  if (next) return { source: "audible", narrator: next, open: true };
  const tag = tagNarrator.trim() || (source === "tags" ? narrator.trim() : "");
  if (tag) return { source: "tags", narrator: tag, open: true };
  if (source === "audible") return { source: "none", narrator: "", open: false };
  return { source, narrator, open: narrator.trim() !== "" };
}

export function narratorAfterDrop(source: FieldSource, narrator: string, tagNarrator = ""): NarratorState {
  if (source !== "audible") return { source, narrator, open: narrator.trim() !== "" };
  const tag = tagNarrator.trim();
  if (tag) return { source: "tags", narrator: tag, open: true };
  return { source: "none", narrator: "", open: false };
}

const LOOKUP_CACHE_KEY = "stitch.lookups.v1";
const LOOKUP_CACHE_MAX = 40;

/** Same title, author, and file lengths in the same order: the same finished lookup. */
export function lookupCacheKey(title: string, author: string, durations: readonly number[]): string {
  return `${title.trim().toLowerCase()}\n${author.trim().toLowerCase()}\n${durations.map((n) => n.toFixed(2)).join(",")}`;
}

type CacheStore = Pick<Storage, "getItem" | "setItem">;

function browserStore(): CacheStore | null {
  try {
    // Automated browsers swap catalog answers between runs on one page; they opt in explicitly.
    const automated = typeof navigator !== "undefined" && navigator.webdriver && !(globalThis as { __STITCH_LOOKUP_CACHE__?: boolean }).__STITCH_LOOKUP_CACHE__;
    return automated || typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readCache(store: CacheStore): [string, LookupMatch][] {
  try {
    const raw = JSON.parse(store.getItem(LOOKUP_CACHE_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((item) => Array.isArray(item) && typeof item[0] === "string" && item[1]?.chapters) : [];
  } catch {
    return [];
  }
}

/** A lookup this browser already finished for the same book, or null. */
export function cachedLookup(key: string, store: CacheStore | null = browserStore()): LookupMatch | null {
  if (!store) return null;
  return readCache(store).find(([at]) => at === key)?.[1] ?? null;
}

/** Keep a found match; the newest few are kept. */
export function rememberLookup(key: string, match: LookupMatch, store: CacheStore | null = browserStore()): void {
  if (!store) return;
  const kept = readCache(store).filter(([at]) => at !== key);
  kept.unshift([key, match]);
  try {
    store.setItem(LOOKUP_CACHE_KEY, JSON.stringify(kept.slice(0, LOOKUP_CACHE_MAX)));
  } catch {
    // Storage full or blocked: the next lookup just searches again.
  }
}

/**
 * Found chapters after the files are reordered. Each start keeps its place inside its file and
 * moves with that file; names travel with their starts. `order[k]` is the old index of the file now at k.
 */
export function retimeChapters(
  chapters: readonly FoundChapter[],
  titles: readonly string[],
  durations: readonly number[],
  order: readonly number[],
): { chapters: FoundChapter[]; titles: string[] } {
  const oldStarts: number[] = [];
  let at = 0;
  for (const duration of durations) {
    oldStarts.push(at);
    at += Math.max(0, duration);
  }
  const newStarts = new Array<number>(durations.length).fill(0);
  at = 0;
  for (const index of order) {
    newStarts[index] = at;
    at += Math.max(0, durations[index] ?? 0);
  }
  const moved = chapters.map((chapter, index) => {
    let file = 0;
    for (let j = 0; j < oldStarts.length; j += 1) if (oldStarts[j] <= chapter.startSeconds + 0.001) file = j;
    const offset = Math.max(0, chapter.startSeconds - (oldStarts[file] ?? 0));
    return { chapter: { ...chapter, startSeconds: (newStarts[file] ?? 0) + offset }, title: titles[index] ?? chapter.title, index };
  });
  moved.sort((a, b) => a.chapter.startSeconds - b.chapter.startSeconds || a.index - b.index);
  return { chapters: moved.map((item) => item.chapter), titles: moved.map((item) => item.title) };
}

/** Title shown and written after an online match. A typed title is never replaced. */
export function titleAfterMatch(
  source: FieldSource,
  title: string,
  match: Pick<LookupMatch, "title" | "origin" | "breaksOnly">,
): { title: string; source: FieldSource } {
  if (source === "user") return { title, source };
  const online = !match.origin || match.origin === "audible" || match.origin === "hoopla" || match.origin === "musicbrainz";
  const next = match.title?.trim() ?? "";
  if (!online || match.breaksOnly || !next) return { title, source };
  return { title: next, source: "audible" };
}

/** A dropped match puts back the tag title it replaced. */
export function titleAfterDrop(source: FieldSource, title: string, tagTitle: string): { title: string; source: FieldSource } {
  if (source !== "audible") return { title, source };
  const tag = tagTitle.trim();
  return { title: tag, source: tag ? "tags" : "none" };
}

/** Put tag people on the side the listing confirms. Fills an empty author from the listing. */
export function reconcileAuthor(input: {
  author: string;
  source: FieldSource;
  tagAuthor: string;
  audibleAuthor: string;
  tagValues: readonly string[];
  matchAuthors: readonly string[];
  matchNarrators: readonly string[];
  /** Narrator the tags named. Stays off the author unless the listing credits them as an author. */
  tagNarrator?: string;
}): { author: string; source: FieldSource } {
  const current = input.author.trim();
  if (input.source === "user" && current) return { author: input.author, source: "user" };
  const matchAuthors = personList(input.matchAuthors);
  const authorKeys = new Set(matchAuthors.map(creditKey));
  const narratorKeys = new Set(personList(input.matchNarrators).map(creditKey));
  for (const name of (input.tagNarrator ?? "").split(",")) if (name.trim()) narratorKeys.add(creditKey(name));
  const tagValues = personList(input.tagValues);
  const holdsTag = input.tagAuthor.trim() !== "" && creditKey(input.author) === creditKey(input.tagAuthor);
  const holdsAutofill = input.source === "audible" && creditKey(input.author) === creditKey(input.audibleAuthor);
  if (tagValues.length > 0 && holdsTag) {
    const authors = tagValues.filter((name) => {
      const key = creditKey(name);
      if (narratorKeys.has(key) && !authorKeys.has(key)) return false;
      return true;
    });
    if (authors.length > 0) return { author: authors.join(", "), source: "tags" };
  }
  if ((current === "" || holdsAutofill || holdsTag) && matchAuthors.length > 0) {
    return { author: matchAuthors.join(", "), source: "audible" };
  }
  return { author: input.author, source: input.source };
}

/** A found chapter is one whole file when its span is that file and no other marker sits inside it. */
export function chapterIsWholeFile(fileDurations: readonly number[], starts: readonly number[], index: number, totalSeconds: number): boolean {
  if (index < 0 || index >= starts.length || fileDurations.length === 0) return false;
  const start = starts[index] ?? 0;
  const end = index + 1 < starts.length ? starts[index + 1] : totalSeconds;
  if (!(end > start)) return false;
  let at = 0;
  let cover: { start: number; end: number } | null = null;
  for (const duration of fileDurations) {
    const next = at + Math.max(0, duration);
    if (next > start + 0.001 && at < end - 0.001) {
      if (cover) return false;
      cover = { start: at, end: next };
    }
    at = next;
  }
  if (!cover || Math.abs(cover.start - start) > 0.5 || Math.abs(cover.end - end) > 0.5) return false;
  for (let mark = 0; mark < starts.length; mark += 1) {
    if (mark === index) continue;
    const position = starts[mark] ?? 0;
    if (position > cover.start + 0.5 && position < cover.end - 0.5) return false;
  }
  return true;
}

export function withoutChapterMarker(session: LookupSession, index: number): LookupSession {
  if (session.status !== "found" || !session.match || !session.titles || index < 0 || index >= session.titles.length || index >= session.match.chapters.length || session.titles.length < 2) {
    return session;
  }
  const titles = session.titles.slice();
  const chapters = session.match.chapters.map((chapter) => ({ ...chapter }));
  const start = chapters[index]?.startSeconds ?? 0;
  titles.splice(index, 1);
  chapters.splice(index, 1);
  if (index === 0 && chapters[0]) chapters[0] = { ...chapters[0], startSeconds: start };
  return {
    ...session,
    status: "found",
    titles,
    match: { ...session.match, chapters },
    edited: true,
    failure: null,
    offer: false,
  };
}
