export const RECENT_LIMIT = 5;
export const QUOTA_NOTICE = "Couldn't save this book on this device. Storage is full.";
export const SAVE_NOTICE = "Couldn't save this book on this device.";
export const GONE_NOTICE = "This book is no longer available on this device.";

const DB_NAME = "stitch-recent";
const STORE = "books";

export interface RecentRecord {
  id: string;
  title: string;
  name: string;
  size: number;
  savedAt: number;
  blob: Blob;
  thumb: Blob | null;
}

export interface RecentDb {
  all(): Promise<RecentRecord[]>;
  put(record: RecentRecord): Promise<void>;
  delete(id: string): Promise<void>;
}

export function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = "name" in err ? String((err as { name?: unknown }).name) : "";
  return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED";
}

/** Ids to drop so only the newest `limit` records remain. Oldest savedAt first; id breaks ties. */
export function idsToEvict(books: { id: string; savedAt: number }[], limit = RECENT_LIMIT): string[] {
  if (books.length <= limit) return [];
  const ordered = [...books].sort((a, b) => a.savedAt - b.savedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return ordered.slice(0, ordered.length - limit).map((book) => book.id);
}

export function storedBytes(books: { size: number }[]): number {
  return books.reduce((sum, book) => sum + (Number.isFinite(book.size) ? book.size : 0), 0);
}

export function formatRecentDate(ms: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
}

export async function bookIsReadable(blob: Blob, size: number): Promise<boolean> {
  try {
    const bytes = await blob.arrayBuffer();
    return bytes.byteLength === size && bytes.byteLength === blob.size;
  } catch {
    return false;
  }
}

/** A memory Blob that no longer points at the temp OPFS file. */
export async function snapshotBook(blob: Blob): Promise<Blob> {
  const bytes = await blob.arrayBuffer();
  return new Blob([bytes], { type: "audio/mp4" });
}

export async function saveRecentBook(
  db: RecentDb,
  record: RecentRecord,
): Promise<{ ok: true } | { ok: false; notice: string }> {
  try {
    await db.put(record);
    const all = await db.all();
    const mine = all.find((row) => row.id === record.id);
    if (!mine || !(await bookIsReadable(mine.blob, record.size))) {
      await db.delete(record.id);
      return { ok: false, notice: SAVE_NOTICE };
    }
    for (const id of idsToEvict(all)) await db.delete(id);
    return { ok: true };
  } catch (err) {
    if (isQuotaError(err)) return { ok: false, notice: QUOTA_NOTICE };
    await db.delete(record.id).catch(() => undefined);
    return { ok: false, notice: SAVE_NOTICE };
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error(SAVE_NOTICE));
  });
}

function runTx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return openDb().then((db) => new Promise((resolve, reject) => {
    let settled = false;
    const finish = (ok: boolean, value?: T, err?: unknown) => {
      if (settled) return;
      settled = true;
      db.close();
      if (ok) resolve(value);
      else reject(err ?? new Error(SAVE_NOTICE));
    };
    const tx = db.transaction(STORE, mode);
    let result: T | undefined;
    const req = fn(tx.objectStore(STORE));
    if (req) req.onsuccess = () => { result = req.result; };
    tx.oncomplete = () => finish(true, result);
    tx.onerror = (event) => {
      event.preventDefault();
      finish(false, undefined, tx.error);
    };
    tx.onabort = () => finish(false, undefined, tx.error);
  }));
}

function browserDb(): RecentDb {
  return {
    all: async () => (await runTx<RecentRecord[]>("readonly", (store) => store.getAll())) ?? [],
    put: async (record) => { await runTx("readwrite", (store) => store.put(record)); },
    delete: async (id) => { await runTx("readwrite", (store) => store.delete(id)); },
  };
}

export async function thumbBlob(file: Blob, max = 96): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return null;
    }
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    return await new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), "image/jpeg", 0.72));
  } catch {
    return null;
  }
}

function askToPersist(): void {
  const pending = navigator.storage?.persist?.();
  if (pending) void pending.catch(() => undefined);
}

export async function rememberFinished(input: {
  title: string;
  name: string;
  size: number;
  blob: Blob;
  cover?: Blob | null;
}, db: RecentDb = browserDb()): Promise<{ ok: true } | { ok: false; notice: string }> {
  askToPersist();
  let copy: Blob;
  try {
    copy = await snapshotBook(input.blob);
  } catch {
    return { ok: false, notice: SAVE_NOTICE };
  }
  if (copy.size !== input.blob.size) return { ok: false, notice: SAVE_NOTICE };
  const thumb = input.cover ? await thumbBlob(input.cover) : null;
  const record: RecentRecord = {
    id: crypto.randomUUID(),
    title: input.title.trim() || "Untitled",
    name: input.name || "audiobook.m4b",
    size: copy.size,
    savedAt: Date.now(),
    blob: copy,
    thumb,
  };
  return saveRecentBook(db, record);
}

export async function listRecent(): Promise<RecentRecord[]> {
  const rows = await browserDb().all();
  return rows.sort((a, b) => b.savedAt - a.savedAt || (a.id < b.id ? 1 : -1));
}

/** Drop entries whose bytes are gone. The notice is null when every row still reads. */
export async function openRecent(db: RecentDb = browserDb()): Promise<{ books: RecentRecord[]; notice: string | null }> {
  const rows = await db.all();
  const kept: RecentRecord[] = [];
  let removed = false;
  for (const row of rows) {
    if (await bookIsReadable(row.blob, row.size)) kept.push(row);
    else {
      removed = true;
      await db.delete(row.id);
    }
  }
  kept.sort((a, b) => b.savedAt - a.savedAt || (a.id < b.id ? 1 : -1));
  return { books: kept, notice: removed ? GONE_NOTICE : null };
}

export async function takeRecentDownload(
  book: { id: string; blob: Blob; size: number },
  db: RecentDb = browserDb(),
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; notice: string }> {
  try {
    const bytes = new Uint8Array(await book.blob.arrayBuffer());
    if (bytes.byteLength !== book.size) {
      await db.delete(book.id);
      return { ok: false, notice: GONE_NOTICE };
    }
    return { ok: true, bytes };
  } catch {
    await db.delete(book.id);
    return { ok: false, notice: GONE_NOTICE };
  }
}

export async function deleteRecent(id: string): Promise<void> {
  await browserDb().delete(id);
}
