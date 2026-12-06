const AUDIO_EXT = new Set([
  "mp3", "mp2", "mp1", "mpeg", "wav", "wave", "flac", "ogg", "oga", "opus",
  "m4a", "m4b", "aac", "aif", "aiff", "wma", "caf", "aa", "aax", "alac",
  "ac3", "amr", "au", "ape", "wv", "tta", "spx", "mka",
]);
/** Audio Stitch can convert. Other audio inside a folder (M4B, M4A, FLAC…) is skipped. */
const INPUT_AUDIO_EXT = new Set(["mp3"]);
const INPUT_AUDIO_MIME = new Set(["audio/mpeg", "audio/mp3", "audio/mpeg3", "audio/x-mpeg", "audio/x-mpeg-3", "audio/x-mp3"]);
const IMAGE_EXT = new Set(["jpg", "jpeg", "png", "webp", "heic", "heif"]);
const SKIP_EXT = new Set([
  "m3u", "m3u8", "pls", "xspf", "wpl", "asx", "cue",
  "nfo", "sfv", "md5", "log", "txt", "pdf", "url",
]);
const JUNK_NAMES = new Set(["thumbs.db", "desktop.ini", "icon\r", ".localized"]);

export interface NamedDrop {
  file: { name: string; type?: string };
  path: string;
}

/** True when the path came from inside a dropped or picked folder. */
export function isFolderFile(path: string): boolean {
  return path.includes("/");
}

function baseName(path: string, name: string): string {
  return (name || path).split("/").filter(Boolean).pop() || name || path;
}

function extension(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "";
  return name.slice(dot + 1).toLowerCase();
}

/**
 * Files to ignore, loose or inside a folder. Hidden and system names are
 * skipped everywhere. Playlist and sidecar extensions are skipped whatever
 * their MIME type. Inside a folder only MP3s and images are kept: other audio,
 * such as an already-made M4B, is skipped. A loose file with a known audio or
 * image extension is kept (a deliberate .m4a still shows its row). MIME is used
 * only when the extension is missing or unknown.
 */
export function skipFolderFile(path: string, name: string, mime = ""): boolean {
  const segments = path.split("/").filter(Boolean);
  const base = baseName(path, name);
  if (base.startsWith(".") || segments.some((seg) => seg.startsWith("."))) return true;
  if (segments.some((seg) => seg.toLowerCase() === "__macosx")) return true;
  if (JUNK_NAMES.has(base.toLowerCase())) return true;

  const ext = extension(base);
  if (ext && SKIP_EXT.has(ext)) return true;
  const inFolder = isFolderFile(path);
  if (AUDIO_EXT.has(ext)) return inFolder && !INPUT_AUDIO_EXT.has(ext);
  if (IMAGE_EXT.has(ext)) return false;

  const type = mime.toLowerCase().split(";")[0].trim();
  if (inFolder && type.startsWith("audio/") && !INPUT_AUDIO_MIME.has(type)) return true;
  const audio = type.startsWith("audio/");
  const image = type === "image/jpeg" || type === "image/jpg" || type === "image/png" || type === "image/webp" || type === "image/heic" || type === "image/heif";
  if (audio || image) return false;
  if (!ext) return false;
  return isFolderFile(path);
}

/** An already-made audiobook (.m4b) that is not a hidden or system file. Batch lists these instead of queueing them. */
export function isAlreadyM4b(path: string, name: string): boolean {
  const segments = path.split("/").filter(Boolean);
  const base = baseName(path, name);
  if (base.startsWith(".") || segments.some((seg) => seg.startsWith(".") || seg.toLowerCase() === "__macosx")) return false;
  return extension(base) === "m4b";
}

/** ID3 header, or an MPEG frame sync (0xFF followed by 0xE0 bits, layer not reserved) in the first 64 KB. */
export function headerLooksLikeMp3(bytes: Uint8Array): boolean {
  if (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true;
  const end = Math.min(bytes.length, 65536);
  for (let i = 0; i + 1 < end; i += 1) {
    if (bytes[i] !== 0xff) continue;
    const second = bytes[i + 1];
    if ((second & 0xe0) !== 0xe0) continue;
    if (((second >> 1) & 3) === 0) continue;
    return true;
  }
  return false;
}

/** Keep extensionless files that sniff as MP3. Everything else with no extension is a visible reject, not a silent skip. */
export async function partitionExtensionless<T extends { file: File; path: string }>(
  items: readonly T[],
): Promise<{ audio: T[]; rejected: T[] }> {
  const audio: T[] = [];
  const rejected: T[] = [];
  for (const item of items) {
    const ext = extension(baseName(item.path, item.file.name));
    if (ext) {
      audio.push(item);
      continue;
    }
    const head = new Uint8Array(await item.file.slice(0, 65536).arrayBuffer());
    if (headerLooksLikeMp3(head)) audio.push(item);
    else rejected.push(item);
  }
  return { audio, rejected };
}

export function acceptedDropFiles<T extends NamedDrop>(items: readonly T[]): T[] {
  return items.filter((item) => !skipFolderFile(item.path, item.file.name, item.file.type ?? ""));
}

/** Shown when a drop or pick contained nothing Stitch can use. */
export function emptyDropNote(items: readonly NamedDrop[]): string | null {
  if (items.length === 0 || acceptedDropFiles(items).length > 0) return null;
  return items.some((item) => item.path.includes("/")) ? "No MP3s found in that folder." : "No MP3s found in those files.";
}

export interface DropBatch<T> {
  files: T[];
  note: string | null;
  /** Already-made M4Bs in the drop, kept or skipped, for the batch's "Already M4B" line. */
  m4b: T[];
}

function asBatch<T extends NamedDrop>(items: T[]): DropBatch<T> {
  return { files: acceptedDropFiles(items), note: emptyDropNote(items), m4b: items.filter((item) => isAlreadyM4b(item.path, item.file.name)) };
}

export async function filesFromList(list: FileList | File[]): Promise<DropBatch<{ file: File; path: string }>> {
  return asBatch([...list].map((file) => ({
    file,
    path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
  })));
}

export interface HandleLike {
  kind: "file" | "directory";
  name: string;
  getFile?: () => Promise<File>;
  values?: () => AsyncIterable<HandleLike>;
}

type DropItem = Pick<DataTransferItem, "kind"> & {
  webkitGetAsEntry?: () => FileSystemEntry | null;
  getAsFileSystemHandle?: () => Promise<HandleLike | null>;
};

/**
 * Files from a drop, walking dropped folders recursively. Entries and handles
 * must be taken while the drop event is still running, so both are read
 * synchronously before anything is awaited.
 */
export async function filesFromDataTransfer(dt: Pick<DataTransfer, "items" | "files">): Promise<DropBatch<{ file: File; path: string }>> {
  const items = [...dt.items] as unknown as DropItem[];
  const entries = items
    .map((item) => (typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null))
    .filter((e): e is FileSystemEntry => !!e);
  const handles = entries.length === 0
    ? items
      .filter((item) => item.kind === "file" && typeof item.getAsFileSystemHandle === "function")
      .map((item) => item.getAsFileSystemHandle!())
    : [];
  const out: { file: File; path: string }[] = [];
  if (entries.length) {
    for (const entry of entries) out.push(...(await walkEntry(entry)));
  } else if (handles.length) {
    for (const handle of await Promise.all(handles.map((p) => p.catch(() => null)))) {
      if (handle) out.push(...(await walkHandle(handle, "")));
    }
  } else {
    return filesFromList(dt.files);
  }
  return out.length ? asBatch(out) : filesFromList(dt.files);
}

/** Walk a file system handle; folder files get folder-relative paths. */
export async function walkHandle(handle: HandleLike, prefix: string): Promise<{ file: File; path: string }[]> {
  const path = prefix ? `${prefix}/${handle.name}` : handle.name;
  if (handle.kind === "file") {
    if (!handle.getFile) return [];
    const file = await handle.getFile();
    return [{ file, path: prefix ? path : file.name }];
  }
  const out: { file: File; path: string }[] = [];
  if (!handle.values) return out;
  for await (const child of handle.values()) out.push(...(await walkHandle(child, path)));
  return out;
}

export async function walkEntry(entry: FileSystemEntry): Promise<{ file: File; path: string }[]> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    return [{ file, path: entry.fullPath.replace(/^\/+/, "") || file.name }];
  }
  if (!entry.isDirectory) return [];
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const all: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (batch.length === 0) break;
    all.push(...batch);
  }
  const out: { file: File; path: string }[] = [];
  for (const child of all) out.push(...(await walkEntry(child)));
  return out;
}
