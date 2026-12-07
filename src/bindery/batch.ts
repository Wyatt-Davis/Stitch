/** Batch mode: split a picked folder into books and order them. */

export interface BatchFile {
  path: string;
  file: { name: string };
}

export interface BatchGroup<T extends BatchFile> {
  /** Folder or shared file name the book came from. */
  label: string;
  files: T[];
}

export type BatchStatus = "queued" | "working" | "done" | "failed";

export const BATCH_PICK_LABEL = "Choose a folder";
export const BATCH_EMPTY_NOTE = "No audiobooks found in that folder.";
export const ALREADY_M4B_LABEL = "Already M4B";

const IMAGE_NAME = /\.(?:jpe?g|png|webp|heic|heif)$/i;
const WHOLE_BOOK = /\.(?:m4b|m4a|aax|aa)$/i;
/** Disc or part folders inside one book. */
const DISC_DIR = /^(?:cd|disc|disk|part|pt|vol(?:ume)?)\s*[-_.#]?\s*\d+(?:\D.*)?$/i;
const PART_MARK = /[\s._-]*[([]?(?:cd|disc|disk|part|pt)\s*[-_.#]?\s*\d+(?:\s*(?:of|\/)\s*\d+)?[)\]]?\s*$/i;
const LEADING_TRACK = /^\s*\d{1,3}(?:[\s._-]+)/;
const TRAILING_TRACK = /[\s._-]*[([]?(?:(?:cd|disc|disk|part|pt|track|trk|chapter|chap|ch|section|file)\s*[-_.#]?\s*)?\d+(?:\s*(?:of|\/)\s*\d+)?[)\]]?\s*$/i;

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Natural order, so "Book 2" comes before "Book 10". */
export function naturalCompare(a: string, b: string): number {
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

function segments(path: string, name: string): string[] {
  const parts = (path || name).split("/").filter(Boolean);
  return parts.length ? parts : [name];
}

function isImage(item: BatchFile): boolean {
  return IMAGE_NAME.test(item.file.name);
}

function stem(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

function tidy(text: string): string {
  return text.replace(/[_]+/g, " ").replace(/\s+/g, " ").replace(/^[\s._-]+|[\s._-]+$/g, "").trim();
}

/**
 * Names for already-made M4Bs: the folder it sits in when that folder is its
 * own book (no MP3s beside it and not the picked folder itself), otherwise
 * the file name. Unique, in natural order.
 */
export function alreadyM4bLabels<T extends BatchFile>(m4bs: readonly T[], all: readonly T[]): string[] {
  if (m4bs.length === 0) return [];
  const everything = [...all, ...m4bs];
  const paths = everything.map((item) => segments(item.path, item.file.name));
  const first = paths[0]?.length > 1 ? paths[0][0] : "";
  const shared = first !== "" && paths.every((parts) => parts.length > 1 && parts[0] === first);
  const isM4b = (item: T) => /\.m4b$/i.test(item.file.name);
  const audioDirs = new Set(
    all.filter((item) => !isImage(item) && !isM4b(item)).map((item) => segments(item.path, item.file.name).slice(0, -1).join("/")),
  );
  const labels = new Set<string>();
  for (const item of m4bs) {
    const parts = segments(item.path, item.file.name);
    const dir = parts.slice(0, -1);
    const ownFolder = dir.length > 0 && !(shared && dir.length === 1) && !audioDirs.has(dir.join("/"));
    const label = ownFolder ? tidy(dir[dir.length - 1]) : tidy(stem(item.file.name));
    if (label) labels.add(label);
  }
  return [...labels].sort(naturalCompare);
}

/** Adds new names to the list already shown, keeping natural order. */
export function mergeLabels(prev: readonly string[], next: readonly string[]): string[] {
  const out = new Set(prev);
  for (const label of next) out.add(label);
  return out.size === prev.length ? (prev as string[]) : [...out].sort(naturalCompare);
}

/** File name with its track or part number removed: the part every file of one book shares. */
export function bookStem(name: string): string {
  let base = stem(name);
  const lead = base.replace(LEADING_TRACK, "");
  if (tidy(lead)) base = lead;
  const trail = base.replace(TRAILING_TRACK, "");
  if (tidy(trail)) base = trail;
  return tidy(base);
}

interface DirNode<T> {
  name: string;
  files: T[];
  dirs: Map<string, DirNode<T>>;
}

function node<T>(name: string): DirNode<T> {
  return { name, files: [], dirs: new Map() };
}

function hasAudio<T extends BatchFile>(dir: DirNode<T>): boolean {
  return dir.files.some((item) => !isImage(item)) || [...dir.dirs.values()].some(hasAudio);
}

function everything<T>(dir: DirNode<T>): T[] {
  return [...dir.files, ...[...dir.dirs.values()].flatMap(everything)];
}

/** Loose files in one folder: one book, unless the names clearly belong to different books. */
export function splitByName<T extends BatchFile>(files: readonly T[], label: string): BatchGroup<T>[] {
  const audio = files.filter((item) => !isImage(item));
  const images = files.filter(isImage);
  if (audio.length === 0) return [];
  const wholeBooks = audio.every((item) => WHOLE_BOOK.test(item.file.name));
  const groups = new Map<string, { label: string; files: T[] }>();
  for (const item of audio) {
    // A finished audiobook file is a book by itself unless it is marked as one part of one.
    const shown = wholeBooks ? tidy(stem(item.file.name).replace(PART_MARK, "")) : bookStem(item.file.name);
    const key = shown.toLowerCase();
    const group = groups.get(key);
    if (group) group.files.push(item);
    else groups.set(key, { label: shown, files: [item] });
  }
  const all = [...groups.values()];
  const singletons = all.every((group) => group.files.length === 1);
  // Single files that are not finished audiobooks are chapters of one book.
  if (all.length <= 1 || (singletons && !wholeBooks) || all.every((group) => !group.label)) {
    return [{ label, files: [...audio, ...images] }];
  }
  return all.map((group) => {
    const key = group.label.toLowerCase();
    const own = images.filter((image) => [bookStem(image.file.name), tidy(stem(image.file.name))].some((name) => name.toLowerCase() === key));
    return { label: group.label || label, files: [...group.files, ...own] };
  });
}

/**
 * Group a picked folder into books. Each subfolder holding audio is a book;
 * disc or part folders stay inside their book. Loose files in the picked
 * folder are split by file name. Books come back in natural order.
 */
export function groupBatch<T extends BatchFile>(items: readonly T[]): BatchGroup<T>[] {
  if (items.length === 0) return [];
  const paths = items.map((item) => segments(item.path, item.file.name));
  const first = paths[0]?.length > 1 ? paths[0][0] : "";
  const shared = first !== "" && paths.every((parts) => parts.length > 1 && parts[0] === first);
  const root = node<T>(shared ? first : "");
  items.forEach((item, i) => {
    const parts = shared ? paths[i].slice(1) : paths[i];
    let at = root;
    for (const dir of parts.slice(0, -1)) {
      let next = at.dirs.get(dir);
      if (!next) {
        next = node<T>(dir);
        at.dirs.set(dir, next);
      }
      at = next;
    }
    at.files.push(item);
  });

  const books: BatchGroup<T>[] = [];
  const visit = (dir: DirNode<T>, isRoot: boolean) => {
    const audioHere = dir.files.some((item) => !isImage(item));
    const children = [...dir.dirs.values()].filter(hasAudio);
    const discs = children.filter((child) => DISC_DIR.test(child.name));
    const others = children.filter((child) => !DISC_DIR.test(child.name));
    const label = tidy(dir.name);
    if (others.length === 0 && (audioHere || discs.length > 0)) {
      if (isRoot && discs.length === 0) books.push(...splitByName(dir.files, label));
      else books.push({ label, files: [...dir.files, ...discs.flatMap(everything)] });
      return;
    }
    if (audioHere) {
      if (isRoot) books.push(...splitByName(dir.files, label));
      else books.push({ label, files: dir.files.slice() });
    }
    for (const child of [...discs, ...others]) visit(child, false);
  };
  visit(root, true);

  return books
    .filter((book) => book.files.some((item) => !isImage(item)))
    .map((book) => ({ label: book.label || "Untitled", files: book.files }))
    .sort((a, b) => naturalCompare(a.label, b.label) || naturalCompare(a.files[0]?.path ?? "", b.files[0]?.path ?? ""));
}

export type DropRoute<T extends BatchFile> =
  | { kind: "single"; files: T[] }
  | { kind: "batch"; groups: BatchGroup<T>[] };

/**
 * Where a homepage drop goes. Loose files always load as one book, as before.
 * Folders that hold more than one book go to the batch queue.
 */
export function routeDrop<T extends BatchFile>(files: readonly T[]): DropRoute<T> {
  if (!files.some((item) => item.path.includes("/"))) return { kind: "single", files: files.slice() };
  const groups = groupBatch(files);
  return groups.length > 1 ? { kind: "batch", groups } : { kind: "single", files: files.slice() };
}

/**
 * The batch card takes the drop box card's place, with the open book's
 * settings inside its row. A book loaded outside the batch keeps the main
 * card, and the batch card sits below it.
 */
export function batchReplacesDropBox(books: readonly unknown[], phase: string, bookOpen: boolean): boolean {
  return books.length > 0 && (bookOpen || phase === "empty");
}

const POSITION_PATTERNS: RegExp[] = [
  // "[Series 02]", "(Series Book 3)"
  /[[(][^\])]*?\b(\d{1,3}(?:\.\d)?)\s*[\])]/,
  // "Book 2", "Vol. 3", "Part 4", "#5", "No. 6"
  /(?:\b(?:book|bk|volume|vol|part|no|number)\.?\s*#?|#)\s*(\d{1,3}(?:\.\d)?)\b/i,
  // "02 - Title", "2. Title"
  /^\s*(\d{1,3}(?:\.\d)?)\s*(?:[-–—._:)]|\s-\s)/,
  // "Series Name 2 - Title"
  /\D\s(\d{1,3}(?:\.\d)?)\s*[-–—:]\s*\S/,
];

/** A book's place in its series from a title, album, or folder name, when it says. */
export function seriesPositionFromText(text: string): number | null {
  const value = text.trim();
  if (!value) return null;
  for (const pattern of POSITION_PATTERNS) {
    const found = pattern.exec(value);
    if (!found) continue;
    const n = Number(found[1]);
    if (Number.isFinite(n) && n > 0 && n < 1000) return n;
  }
  return null;
}

/** First position any of these texts gives. */
export function seriesPosition(texts: readonly (string | null | undefined)[]): number | null {
  for (const text of texts) {
    const n = seriesPositionFromText(text ?? "");
    if (n != null) return n;
  }
  return null;
}

/**
 * Series order: books with a known place come first, by that place; the rest
 * follow in natural name order. Ties keep natural name order.
 */
export function sortBySeries<T extends { label: string; position?: number | null }>(books: readonly T[]): T[] {
  const byName = (a: T, b: T) => naturalCompare(a.label, b.label);
  const placed = books.filter((book) => book.position != null).sort((a, b) => (a.position! - b.position!) || byName(a, b));
  const rest = books.filter((book) => book.position == null).sort(byName);
  return [...placed, ...rest];
}

export function sameOrder<T extends { id: string }>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item, i) => item.id === b[i].id);
}

/**
 * A queued book's search state: "Searching" while chapter names are looked up,
 * nothing once found or before its turn, "Not found" when none were.
 * An open book follows the editor's own search.
 */
export function batchSearchState(
  book: { prep: "pending" | "looking" | "done"; missed?: boolean },
  openLookup: "idle" | "looking" | "found" | "miss" | "reverted" | null,
): string {
  if (openLookup === "looking") return "Searching";
  if (openLookup === "miss") return "Not found";
  if (openLookup === "found") return "";
  if (book.prep === "looking") return "Searching";
  return book.prep === "done" && book.missed ? "Not found" : "";
}

/** Batch-level undo: the last few changes, newest first out. */
export class BatchUndo<T> {
  private items: T[] = [];
  private readonly limit: number;
  constructor(limit = 20) {
    this.limit = limit;
  }
  /** Adds a change; returns any that fell off the end. */
  push(item: T): T[] {
    this.items.push(item);
    return this.items.length > this.limit ? this.items.splice(0, this.items.length - this.limit) : [];
  }
  pop(): T | undefined {
    return this.items.pop();
  }
  /** Empties the stack and returns what was in it. */
  clear(): T[] {
    return this.items.splice(0);
  }
  get size(): number {
    return this.items.length;
  }
}

/** A title to start from when a book's files carry none. */
export function titleFromLabel(label: string): string {
  return tidy(label.replace(/^[[(][^[\]()]*[\])]\s*[-–—:]?\s*/, "")) || tidy(label);
}

export function moveBatchItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list.slice();
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/** "Book 2 of 5 · " in front of the progress line while a batch runs. */
export function batchPrefix(index: number, total: number): string {
  return total > 1 ? `Book ${index + 1} of ${total} · ` : "";
}

export function batchSummary(items: readonly { status: BatchStatus }[]): string {
  const done = items.filter((item) => item.status === "done").length;
  const failed = items.filter((item) => item.status === "failed").length;
  const parts = [`${done} of ${items.length} done`];
  if (failed) parts.push(`${failed} failed`);
  return parts.join(" · ");
}

interface DirectoryHandleLike {
  kind: "directory";
  name: string;
  values(): AsyncIterable<{ kind: "file" | "directory"; name: string; getFile?: () => Promise<File> } & Record<string, unknown>>;
}

/** Walk a showDirectoryPicker handle into files with folder-relative paths. */
export async function filesFromDirectoryHandle(handle: DirectoryHandleLike, prefix = handle.name): Promise<{ file: File; path: string }[]> {
  const out: { file: File; path: string }[] = [];
  for await (const entry of handle.values()) {
    const path = `${prefix}/${entry.name}`;
    if (entry.kind === "file" && entry.getFile) out.push({ file: await entry.getFile(), path });
    else if (entry.kind === "directory") out.push(...(await filesFromDirectoryHandle(entry as unknown as DirectoryHandleLike, path)));
  }
  return out;
}
