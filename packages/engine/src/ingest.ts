import { needsCoverFit, renderSquareCover } from './cover-fit.ts';

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function comparePath(a: string, b: string): number {
  return collator.compare(a, b) || (a < b ? -1 : +(a > b));
}

function parseTrack(raw: string | undefined): { number: number; total?: number } | undefined {
  if (!raw) return undefined;
  const match = /^\s*(\d+)\s*(?:(?:\/|of)\s*(\d+))?/i.exec(raw);
  if (!match) return undefined;
  return { number: parseInt(match[1], 10), total: match[2] ? parseInt(match[2], 10) : undefined };
}

const FRONT_MATTER = new Set(['prologue', 'intro', 'introduction', 'foreword', 'preface', 'opening credits']);
const BACK_MATTER = new Set(['epilogue', 'afterword', 'acknowledgments', 'credits', 'end credits', 'outro']);
const GENERIC_LABEL = /^(chapter|part|track|book|disc|section|episode)$/i;
const LEADING_NUMBER = /^\d{1,3}(?:\s*[-–—_:)]|\.(?!\d)|\s)\s*/;

function matterRank(item: { path?: string; name: string }): number {
  const base = ((item.path ?? item.name).split('/').pop() || item.name)
    .replace(/\.[a-z0-9]{2,4}$/i, '')
    .replace(/_+/g, ' ')
    .replace(LEADING_NUMBER, '');
  const key = collapse(base).toLowerCase();
  if (FRONT_MATTER.has(key)) return -1;
  return BACK_MATTER.has(key) ? 1 : 0;
}

export type OrderMethod = 'track' | 'path';

export interface OrderableFile {
  name: string;
  path?: string;
  track?: string;
  disc?: string;
}

export function orderFiles<T extends OrderableFile>(files: readonly T[]): { files: T[]; method: OrderMethod } {
  const rows = files.map((file, index) => ({
    file,
    index,
    track: parseTrack(file.track)?.number,
    disc: parseTrack(file.disc)?.number ?? 1,
  }));
  const tagged = rows.length > 0 && rows.every((row) => row.track !== undefined);
  const unique = new Set(rows.map((row) => `${row.disc}:${row.track}`)).size === rows.length;
  if (tagged && unique) {
    rows.sort((a, b) => a.disc - b.disc || (a.track ?? 0) - (b.track ?? 0));
    return { files: rows.map((row) => row.file), method: 'track' };
  }
  rows.sort((a, b) => matterRank(a.file) - matterRank(b.file) || comparePath(a.file.path ?? a.file.name, b.file.path ?? b.file.name) || a.index - b.index);
  return { files: rows.map((row) => row.file), method: 'path' };
}

export function missingTracks(files: readonly { track?: string }[]): number[] {
  const tracks = files.map((file) => parseTrack(file.track)).filter((track): track is { number: number; total?: number } => !!track);
  if (tracks.length === 0) return [];
  const total = Math.max(...tracks.map((track) => track.total ?? 0), ...tracks.map((track) => track.number));
  const have = new Set(tracks.map((track) => track.number));
  const missing: number[] = [];
  for (let n = 1; n <= total; n++) if (!have.has(n)) missing.push(n);
  return missing;
}

const NARRATOR_TAIL = /\s*[([]\s*(narrator|narrated by|reader|read by|author|translator|editor|introduction)\s*[)\]]/gi;
const NARRATOR_MARK = /[([]\s*(narrator|narrated by|reader|read by)\s*[)\]]/i;
const NAME_SUFFIX = /\b(jr|sr|ii|iii|iv|phd|md|esq)\b\.?/i;

function stripRoleTail(value: string): string {
  return collapse(value.replace(NARRATOR_TAIL, ''));
}

export function flipAuthor(value: string): string {
  const text = stripRoleTail(value);
  if (/[;&]|\sand\s/i.test(text) || NAME_SUFFIX.test(text)) return text;
  const parts = text.split(',');
  if (parts.length !== 2) return text;
  const last = parts[0].trim();
  const first = parts[1].trim();
  if (!last || !first) return text;
  return `${first} ${last}`;
}

const UNABRIDGED_TAIL = /\s*(?:[([]\s*(?:unabridged|abridged)\s*[)\]]|-\s*(?:unabridged|abridged))\s*$/i;

export function normalizeTitle(value: string): string {
  let text = collapse(value);
  let previous = '';
  while (text !== previous) {
    previous = text;
    text = collapse(text.replace(UNABRIDGED_TAIL, ''));
  }
  const article = /^(.+?),\s*(the|a|an)$/i.exec(text);
  if (!article) return text;
  const word = article[2];
  return `${word[0].toUpperCase()}${word.slice(1).toLowerCase()} ${article[1]}`;
}

function hasInitials(value: string): boolean {
  return /\b\p{Lu}\.(?:\s*\p{Lu}\.)+/u.test(value);
}

function looksLikeAuthor(value: string): boolean {
  const text = collapse(value);
  if (!text || /^(the|a|an)\b/i.test(text) || /\d/.test(text)) return false;
  if (hasInitials(text)) return true;
  if (/^\p{Lu}[\p{L}'’.\-]+,\s+\p{Lu}/u.test(text)) return true;
  return /^\p{Lu}[\p{L}'’.\-]+(?:\s+\p{Lu}[\p{L}'’.\-]+){1,3}$/u.test(text);
}

function authorWeight(value: string): number {
  if (hasInitials(value)) return 2;
  return looksLikeAuthor(value) ? 1 : 0;
}

export function titleAuthorFromFolder(value: string): { title: string; author: string } | null {
  const text = collapse(value);
  if (!text) return null;
  const parts = text.split(/\s-\s/);
  if (parts.length === 1) return { title: normalizeTitle(text), author: '' };
  const pair = (author: string, title: string) => ({ title: normalizeTitle(title), author: flipAuthor(author) });
  if (parts.length === 2) {
    const [left, right] = parts;
    const leftWeight = authorWeight(left);
    const rightWeight = authorWeight(right);
    if (rightWeight > leftWeight) return pair(right, left);
    if (leftWeight > rightWeight) return pair(left, right);
    if (leftWeight > 0 && rightWeight > 0) return pair(right, left);
    return null;
  }
  const last = parts[parts.length - 1];
  const head = parts.slice(0, -1).join(' - ');
  if (authorWeight(last) > authorWeight(head)) return pair(last, head);
  const first = parts[0];
  const rest = parts.slice(1).join(' - ');
  if (authorWeight(first) > authorWeight(rest)) return pair(first, rest);
  return null;
}

const GENERIC_FOLDER = /^(?:cd ?\d+|dis[ck] ?\d+|part ?\d+|disc|disk|cd|mp3|m4a|m4b|aac|flac|audio|audiobooks?|files|tracks|downloads|desktop|music|books|unabridged|\d+)$/i;

export function sharedFolderName(paths: readonly string[]): string | null {
  const dirs = paths.map((path) => path.split('/').filter(Boolean).slice(0, -1));
  if (dirs.length === 0 || dirs.every((dir) => dir.length === 0)) return null;
  let depth = 0;
  while (dirs.every((dir) => dir.length > depth && dir[depth] === dirs[0][depth])) depth += 1;
  for (let i = depth - 1; i >= 0; i--) {
    if (!GENERIC_FOLDER.test(dirs[0][i])) return dirs[0][i];
  }
  return null;
}

const LEADING_NARRATOR = /^(narrated by|narrator|read by|reader|performed by)\s*[:.\-–—]*\s*/i;
const COMMENT_NARRATOR = /^(narrator|narrated by|read by|reader)[\s.:]+(.+)$/i;

export interface CreditTags {
  artist?: string;
  artistValues?: readonly string[];
  albumArtist?: string;
  albumArtistValues?: readonly string[];
  composer?: string;
  composerValues?: readonly string[];
  comment?: string;
  /** Compared with the composer when the caller already chose an author. */
  author?: string;
}

export interface AssignedCredits {
  author: string;
  narrator?: string;
  /** Author and narrator values that came from the tags, in role order. */
  values: string[];
}

function personKey(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').trim();
}

function personValues(values: readonly string[] | undefined, fallback?: string): string[] {
  if (values && values.length > 0) return values.map((value) => value.trim()).filter(Boolean);
  const text = fallback?.trim() ?? '';
  if (!text) return [];
  return text.split(/\s*\/\s*/).map((value) => value.trim()).filter(Boolean);
}

function cleanPerson(raw: string): { text: string; narrator: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) return { text: '', narrator: false };
  if (NARRATOR_MARK.test(trimmed)) return { text: flipAuthor(trimmed), narrator: true };
  const label = LEADING_NARRATOR.exec(trimmed);
  if (label) {
    const rest = trimmed.slice(label[0].length).trim();
    return { text: rest ? flipAuthor(rest) : '', narrator: true };
  }
  return { text: flipAuthor(trimmed), narrator: false };
}

function commentNarrators(comment: string | undefined): string[] {
  if (!comment) return [];
  const found: string[] = [];
  const inline = /\b(?:narrated|read)\s+by\s*:?\s*([^.;\n]+)/i.exec(comment);
  if (inline?.[1]?.trim()) found.push(flipAuthor(inline[1].trim()));
  for (const line of comment.split(/\r?\n/)) {
    const match = COMMENT_NARRATOR.exec(line.trim());
    if (match?.[2]?.trim()) found.push(flipAuthor(match[2].trim()));
  }
  return found.filter(Boolean);
}

/** Author and narrator from artist / album-artist / composer / comment. */
export function assignCredits(tags: CreditTags): AssignedCredits {
  const artist = personValues(tags.artistValues, tags.artist).map(cleanPerson).filter((person) => person.text);
  const album = personValues(tags.albumArtistValues, tags.albumArtist).map(cleanPerson).filter((person) => person.text);
  const composer = personValues(tags.composerValues, tags.composer).map(cleanPerson).filter((person) => person.text);
  const people = artist.length > 0 ? artist : album;
  const narrators: string[] = [];
  const narratorKeys = new Set<string>();
  const authors: string[] = [];
  const authorKeys = new Set<string>();
  const pushNarrator = (name: string) => {
    const key = personKey(name);
    if (!key || narratorKeys.has(key)) return;
    narratorKeys.add(key);
    narrators.push(name.trim());
  };
  const pushAuthor = (name: string) => {
    const key = personKey(name);
    if (!key || narratorKeys.has(key) || authorKeys.has(key)) return;
    authorKeys.add(key);
    authors.push(name.trim());
  };
  for (const person of [...artist, ...album, ...composer]) if (person.narrator) pushNarrator(person.text);
  for (const name of commentNarrators(tags.comment)) pushNarrator(name);
  const labelled = narrators.length > 0;
  if (!labelled && people.length >= 2) {
    pushAuthor(people[0].text);
    for (const person of people.slice(1)) pushNarrator(person.text);
  } else {
    for (const person of people) {
      if (person.narrator || (labelled && narratorKeys.has(personKey(person.text)))) pushNarrator(person.text);
      else pushAuthor(person.text);
    }
  }
  if (narrators.length === 0) {
    const author = authors.join(', ');
    const given = personKey(tags.author ?? author);
    for (const person of composer) {
      if (personKey(person.text) === given) continue;
      pushNarrator(person.text);
    }
  }
  return {
    author: authors.join(', '),
    narrator: narrators.length > 0 ? narrators.join(', ') : undefined,
    values: [...authors, ...narrators],
  };
}

export function pickNarrator(tags: { albumArtist?: string; artist?: string; composer?: string; comment?: string; author?: string }): string | undefined {
  return assignCredits(tags).narrator;
}

export function pickAuthor(tags: { artist?: string; albumArtist?: string }): string {
  return assignCredits(tags).author;
}

export interface ChapterTitleOptions {
  bookTitles?: readonly string[];
  authors?: readonly string[];
  fallbackLabel?: string;
}

interface CleanedTitle {
  text: string;
  fromCounter: boolean;
}

function cleanTaggedTitle(value: string | undefined | null, options: ChapterTitleOptions = {}): CleanedTitle {
  if (!value) return { text: '', fromCounter: false };
  let text = ` ${collapse(value)} `;
  const phrases = [...(options.bookTitles ?? []), ...(options.authors ?? [])].map(collapse).filter(Boolean).sort((a, b) => b.length - a.length);
  for (const phrase of phrases) text = text.replace(new RegExp(escapeRe(phrase), 'gi'), ' ');
  let counter: number | undefined;
  const take = (raw: string) => {
    if (counter === undefined) counter = parseInt(raw, 10);
    return ' ';
  };
  text = text
    .replace(/[([]\s*(\d{1,3})\s*(?:of|\/)\s*\d{1,3}\s*[)\]]/gi, (_all, num: string) => take(num))
    .replace(/(^|\s)(\d{1,3})\s*(?:of|\/)\s*\d{1,3}(?=\s|$)/gi, (_all, _lead: string, num: string) => take(num));
  const trim = (raw: string) => collapse(raw.replace(/^[\s\-–—_.:,;|()[\]]+|[\s\-–—_.:,;|([]+$/g, ''));
  text = trim(text);
  if (counter !== undefined && (text === '' || GENERIC_LABEL.test(text))) {
    return { text: `${text || options.fallbackLabel || 'Chapter'} ${counter}`, fromCounter: true };
  }
  text = trim(text.replace(LEADING_NUMBER, ''));
  return { text, fromCounter: false };
}

export function cleanChapterTitle(value: string): string {
  return cleanTaggedTitle(value).text;
}

export function suggestChapterTitles(titles: readonly (string | undefined | null)[], options: ChapterTitleOptions = {}): string[] {
  const label = options.fallbackLabel ?? 'Chapter';
  const cleaned = titles.map((title) => cleanTaggedTitle(title, options));
  if (cleaned.length > 0 && cleaned.every((item) => !item.fromCounter && /^\d+$/.test(item.text) && !isHashName(item.text))) {
    if (cleaned.every((item) => item.text.length >= 4 && !item.text.startsWith('0'))) return cleaned.map((item) => item.text);
    return cleaned.map((_item, index) => `${label} ${index + 1}`);
  }
  const texts = cleaned.map((item) => (item.text === '' || /^\d{1,3}$/.test(item.text) || isHashName(item.text) ? '' : item.text));
  const shared = texts.length > 1 && texts.every((text) => text.toLowerCase() === texts[0].toLowerCase());
  return texts.map((text, index) => (text === '' || shared ? `${label} ${index + 1}` : text));
}

export function titleFromFilename(name: string): string | undefined {
  const base = name.replace(/^.*\//, '').replace(/\.[a-z0-9]{2,4}$/i, '').trim();
  if (!base || isHashName(base)) return undefined;
  return collapse(base.replace(/_+/g, ' ')) || undefined;
}

function isHashName(value: string): boolean {
  return /^[0-9a-f]{16,}$/i.test(value.replace(/[-_\s]/g, ''));
}

export function outputFilename(title: string, author?: string): string {
  const ext = '.m4b';
  const safeTitle = filenameText(title) || 'Audiobook';
  const safeAuthor = author ? filenameText(author) : '';
  const authorPart = safeAuthor ? fitUtf8(safeAuthor, 60) : '';
  const sep = authorPart ? ' - ' : '';
  const room = 180 - utf8Size(ext) - utf8Size(sep) - utf8Size(authorPart);
  return `${fitUtf8(safeTitle, room) || 'Audiobook'}${sep}${authorPart}${ext}`;
}

const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
const utf8Encoder = new TextEncoder();

function utf8Size(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

function graphemesOf(value: string): string[] {
  if (!segmenter) return Array.from(value);
  const parts: string[] = [];
  for (const part of segmenter.segment(value)) parts.push(part.segment);
  return parts;
}

function dropBrokenScalars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 0xfffd) continue;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += value[i] + value[i + 1];
        i += 1;
      }
    } else if (code < 0xdc00 || code > 0xdfff) {
      out += value[i];
    }
  }
  return out;
}

function stripDotsAndSpaces(value: string): string {
  return value.replace(/^[. ]+|[. ]+$/g, '');
}

function filenameText(value: string): string {
  return stripDotsAndSpaces(collapse(dropBrokenScalars(value).replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')));
}

function fitUtf8(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  if (utf8Size(value) <= maxBytes) return value;
  const parts = graphemesOf(value);
  const kept: string[] = [];
  let used = 0;
  for (const part of parts) {
    const size = utf8Size(part);
    if (used + size > maxBytes) break;
    kept.push(part);
    used += size;
  }
  let end = kept.length;
  const earliest = Math.max(0, kept.length - 1 - 20);
  for (let i = kept.length - 1; i >= earliest; i--) {
    if (kept[i] === ' ') {
      end = i;
      break;
    }
  }
  return stripDotsAndSpaces(kept.slice(0, end).join(''));
}

export type ImageMime = 'image/jpeg' | 'image/png';

export interface ImageInfo {
  mime: ImageMime;
  width: number;
  height: number;
}

export function readImageInfo(bytes: Uint8Array): ImageInfo | null {
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    return { mime: 'image/png', width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let p = 2;
    while (p + 9 < bytes.length) {
      if (bytes[p] !== 0xff) { p += 1; continue; }
      const marker = bytes[p + 1];
      if (marker === 0xff) { p += 1; continue; }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { p += 2; continue; }
      const len = (bytes[p + 2] << 8) | bytes[p + 3];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { mime: 'image/jpeg', height: (bytes[p + 5] << 8) | bytes[p + 6], width: (bytes[p + 7] << 8) | bytes[p + 8] };
      }
      p += 2 + len;
    }
  }
  return null;
}

export function isCleanBaselineRgbJpeg(bytes: Uint8Array, maxSide = COVER_MAX_SIDE): boolean {
  const info = inspectJpeg(bytes);
  if (!info?.complete || !info.baseline || info.components !== 3) return false;
  return info.width > 0 && info.height > 0 && Math.max(info.width, info.height) <= maxSide;
}

interface JpegInfo {
  baseline: boolean;
  components: number;
  width: number;
  height: number;
  complete: boolean;
}

function inspectJpeg(bytes: Uint8Array): JpegInfo | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let p = 2;
  let baseline = false;
  let components = 0;
  let width = 0;
  let height = 0;
  let sawSof = false;
  while (p + 1 < bytes.length) {
    if (bytes[p] !== 0xff) return null;
    while (p < bytes.length && bytes[p] === 0xff) p += 1;
    if (p >= bytes.length) break;
    const marker = bytes[p++];
    if (marker === 0xd9) return sawSof ? { baseline, components, width, height, complete: true } : null;
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (p + 1 >= bytes.length) break;
    const len = (bytes[p] << 8) | bytes[p + 1];
    if (len < 2 || p + len > bytes.length) return sawSof ? { baseline, components, width, height, complete: false } : null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      height = (bytes[p + 3] << 8) | bytes[p + 4];
      width = (bytes[p + 5] << 8) | bytes[p + 6];
      components = bytes[p + 7];
      baseline = marker === 0xc0 && bytes[p + 2] === 8;
      sawSof = true;
    }
    if (marker === 0xda) {
      p += len;
      while (p + 1 < bytes.length) {
        if (bytes[p] !== 0xff) { p += 1; continue; }
        const next = bytes[p + 1];
        if (next === 0x00) { p += 2; continue; }
        if (next === 0xff) { p += 1; continue; }
        if (next === 0xd9) return { baseline, components, width, height, complete: sawSof };
        if (next >= 0xd0 && next <= 0xd7) { p += 2; continue; }
        p += 2;
      }
      return sawSof ? { baseline, components, width, height, complete: false } : null;
    }
    p += len;
  }
  return sawSof ? { baseline, components, width, height, complete: false } : null;
}

export interface CoverCandidate {
  bytes: Uint8Array;
  source: 'dropped' | 'embedded';
  name?: string;
  pictureType?: number;
}

export interface ChosenCover {
  candidate: CoverCandidate;
  info: ImageInfo;
  reason: 'named' | 'embedded-front' | 'largest-square' | 'only-image';
}

export const COVER_MAX_ASPECT = 1.25;

export function isRoughlySquare(width: number, height: number): boolean {
  if (width <= 0 || height <= 0) return false;
  return Math.max(width, height) / Math.min(width, height) <= COVER_MAX_ASPECT;
}

const NAMED_COVER_RE = /^(cover|folder|front)([ _.-].*)?\.(jpe?g|png|webp|heic|heif)$/i;
const IMAGE_EXT_RE = /\.(jpe?g|png|webp|heic|heif)$/i;
const MIN_COVER_SHORT = 300;

function isNamedCover(name: string | undefined): boolean {
  if (!name) return false;
  const base = baseName(name);
  if (NAMED_COVER_RE.test(base)) return true;
  return /cover/i.test(base) && IMAGE_EXT_RE.test(base);
}

function aspectRatio(info: ImageInfo): number {
  return Math.max(info.width, info.height) / Math.min(info.width, info.height);
}

function pickCloser<T extends { info: ImageInfo }>(list: readonly T[]): T {
  return list.reduce((best, item) => {
    const bestRatio = aspectRatio(best.info);
    const itemRatio = aspectRatio(item.info);
    if (Math.abs(itemRatio - bestRatio) > 1e-9) return itemRatio < bestRatio ? item : best;
    return item.info.width * item.info.height > best.info.width * best.info.height ? item : best;
  });
}

export function chooseCover(candidates: readonly CoverCandidate[]): ChosenCover | null {
  const withInfo = candidates
    .map((candidate) => ({ candidate, info: readImageInfo(candidate.bytes) }))
    .filter((item): item is { candidate: CoverCandidate; info: ImageInfo } => item.info !== null);
  if (withInfo.length === 0) return null;
  const usable = withInfo.filter((item) => Math.min(item.info.width, item.info.height) >= MIN_COVER_SHORT);
  const pool = usable.length > 0 ? usable : withInfo;
  const named = pool.filter((item) => item.candidate.source === 'dropped' && isNamedCover(item.candidate.name));
  if (named.length) {
    const chosen = pickCloser(named);
    return { candidate: chosen.candidate, info: chosen.info, reason: 'named' };
  }
  const embedded = pool.filter((item) => item.candidate.source === 'embedded');
  if (embedded.length) {
    const fronts = embedded.filter((item) => item.candidate.pictureType === 3);
    const chosen = pickCloser(fronts.length ? fronts : embedded);
    return { candidate: chosen.candidate, info: chosen.info, reason: 'embedded-front' };
  }
  const dropped = pool.filter((item) => item.candidate.source === 'dropped');
  const chosen = pickCloser(dropped.length ? dropped : pool);
  return { candidate: chosen.candidate, info: chosen.info, reason: pool.length === 1 ? 'only-image' : 'largest-square' };
}

export interface OtherImage {
  candidate: CoverCandidate;
  info: ImageInfo;
  sha256: string;
  duplicates: CoverCandidate[];
  skipped: 'not-chosen';
}

export interface CoverPlan {
  cover: ChosenCover | null;
  coverSha256: string | null;
  otherImages: OtherImage[];
  sameAsCover: CoverCandidate[];
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
  let out = '';
  for (const byte of digest) out += byte.toString(16).padStart(2, '0');
  return out;
}

export async function planCover(candidates: readonly CoverCandidate[]): Promise<CoverPlan> {
  const cover = chooseCover(candidates);
  const hashes = await Promise.all(candidates.map((candidate) => sha256Hex(candidate.bytes)));
  const hashOf = new Map<CoverCandidate, string>(candidates.map((candidate, index) => [candidate, hashes[index]]));
  const coverSha256 = cover ? hashOf.get(cover.candidate) ?? (await sha256Hex(cover.candidate.bytes)) : null;
  const coverLike = new Set<string>();
  if (coverSha256) coverLike.add(coverSha256);
  candidates.forEach((candidate, index) => { if (candidate.source === 'embedded') coverLike.add(hashes[index]); });
  const otherImages: OtherImage[] = [];
  const sameAsCover: CoverCandidate[] = [];
  const byHash = new Map<string, OtherImage>();
  candidates.forEach((candidate, index) => {
    if (candidate.source !== 'dropped' || (cover && candidate === cover.candidate)) return;
    const hash = hashes[index];
    if (coverLike.has(hash)) { sameAsCover.push(candidate); return; }
    const seen = byHash.get(hash);
    if (seen) { seen.duplicates.push(candidate); return; }
    const info = readImageInfo(candidate.bytes);
    if (!info) return;
    const entry: OtherImage = { candidate, info, sha256: hash, duplicates: [], skipped: 'not-chosen' };
    byHash.set(hash, entry);
    otherImages.push(entry);
  });
  return { cover, coverSha256, otherImages, sameAsCover };
}

export const COVER_MAX_SIDE = 2400;

export function coverTargetSize(width: number, height: number, maxSide = COVER_MAX_SIDE): { width: number; height: number; resize: boolean } {
  const long = Math.max(width, height);
  if (long <= maxSide) return { width, height, resize: false };
  const scale = maxSide / long;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), resize: true };
}

function blurSupported(): boolean {
  if (typeof OffscreenCanvas === 'undefined') return true;
  const context = new OffscreenCanvas(1, 1).getContext('2d');
  return !!context && 'filter' in context;
}

export async function prepareCover(bytes: Uint8Array, quality = 0.9): Promise<{ bytes: Uint8Array; mime: 'image/jpeg' }> {
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]));
  try {
    const width = bitmap.width;
    const height = bitmap.height;
    if (isCleanBaselineRgbJpeg(bytes) && !needsCoverFit(width, height)) return { bytes, mime: 'image/jpeg' };
    if (needsCoverFit(width, height)) {
      const source = new OffscreenCanvas(width, height);
      const sourceContext = source.getContext('2d');
      if (!sourceContext) throw new Error('2d canvas unavailable');
      sourceContext.drawImage(bitmap, 0, 0);
      const pixels = sourceContext.getImageData(0, 0, width, height);
      const fitted = renderSquareCover(pixels.data, width, height, COVER_MAX_SIDE, { blur: blurSupported() });
      const canvas = new OffscreenCanvas(fitted.width, fitted.height);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('2d canvas unavailable');
      context.putImageData(new ImageData(fitted.data as Uint8ClampedArray<ArrayBuffer>, fitted.width, fitted.height), 0, 0);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/jpeg' };
    }
    const target = coverTargetSize(width, height);
    const canvas = new OffscreenCanvas(target.width, target.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('2d canvas unavailable');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, target.width, target.height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, target.width, target.height);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/jpeg' };
  } finally {
    bitmap.close();
  }
}

function baseName(path: string): string {
  return path.replace(/^.*\//, '');
}

function collapse(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function escapeRe(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
