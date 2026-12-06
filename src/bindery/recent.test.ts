import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  GONE_NOTICE,
  QUOTA_NOTICE,
  SAVE_NOTICE,
  formatRecentDate,
  idsToEvict,
  isQuotaError,
  openRecent,
  rememberFinished,
  saveRecentBook,
  storedBytes,
  takeRecentDownload,
  type RecentDb,
  type RecentRecord,
} from "./recent.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function book(id: string, savedAt: number, size = 10): RecentRecord {
  return { id, title: id, name: `${id}.m4b`, size, savedAt, blob: new Blob([new Uint8Array(size)]), thumb: null };
}

function deadBlob(size: number): Blob {
  return {
    size,
    async arrayBuffer() {
      const err = new Error("missing");
      err.name = "NotFoundError";
      throw err;
    },
  } as unknown as Blob;
}

/** A file whose bytes disappear when the temp book is disposed, like an OPFS payload. */
function tempFile(bytes: Uint8Array): { blob: Blob; dispose: () => void } {
  let gone = false;
  const blob = {
    size: bytes.byteLength,
    async arrayBuffer() {
      if (gone) {
        const err = new Error("missing");
        err.name = "NotFoundError";
        throw err;
      }
      return bytes.slice().buffer;
    },
  } as unknown as Blob;
  return { blob, dispose() { gone = true; } };
}

function memoryDb(seed: RecentRecord[] = [], failPut = false): RecentDb & { rows: Map<string, RecentRecord> } {
  const rows = new Map(seed.map((row) => [row.id, row]));
  return {
    rows,
    async all() { return [...rows.values()]; },
    async put(record) {
      if (failPut) {
        const err = new Error("quota");
        err.name = "QuotaExceededError";
        throw err;
      }
      rows.set(record.id, record);
    },
    async delete(id) { rows.delete(id); },
  };
}

test("only the five newest books are kept", () => {
  const books = [1, 2, 3, 4, 5, 6].map((n) => ({ id: `b${n}`, savedAt: n }));
  assert.deepEqual(idsToEvict(books), ["b1"]);
  assert.deepEqual(idsToEvict(books.slice(0, 5)), []);
  const tied = [
    { id: "a", savedAt: 1 },
    { id: "c", savedAt: 1 },
    { id: "b", savedAt: 1 },
  ];
  assert.deepEqual(idsToEvict(tied, 1), ["a", "b"]);
});

test("saving evicts the oldest and a full disk skips the new book", async () => {
  const db = memoryDb([1, 2, 3, 4, 5].map((n) => book(`b${n}`, n, 100)));
  const saved = await saveRecentBook(db, book("new", 9, 250));
  assert.equal(saved.ok, true);
  assert.equal(db.rows.has("b1"), false);
  assert.equal(db.rows.has("new"), true);
  assert.equal(db.rows.size, 5);
  assert.equal(storedBytes([...db.rows.values()]), 650);

  const full = memoryDb([book("keep", 1)], true);
  const skipped = await saveRecentBook(full, book("extra", 2));
  assert.deepEqual(skipped, { ok: false, notice: QUOTA_NOTICE });
  assert.equal(full.rows.has("keep"), true);
  assert.equal(full.rows.has("extra"), false);
});

test("quota errors are recognized and dates stay local", () => {
  assert.equal(isQuotaError({ name: "QuotaExceededError" }), true);
  assert.equal(isQuotaError({ name: "NS_ERROR_DOM_QUOTA_REACHED" }), true);
  assert.equal(isQuotaError(new Error("nope")), false);
  assert.equal(isQuotaError(null), false);
  assert.equal(formatRecentDate(new Date(2026, 0, 5).getTime()), "Jan 5, 2026");
  assert.equal(SAVE_NOTICE.includes("on this device"), true);
});

test("privacy text keeps finished books on this device", () => {
  const src = fs.readFileSync(path.join(root, "src/bindery/app.tsx"), "utf8");
  assert.match(src, /Recent books are saved only in this browser/);
  assert.match(src, /Recent books/);
  assert.match(src, /recentNote/);
});

test("the recent copy survives disposing the temp book", async () => {
  const original = new Uint8Array([1, 2, 3, 4, 5, 9, 8, 7]);
  const temp = tempFile(original);
  const db = memoryDb();
  const saved = await rememberFinished({
    title: "Offline Book",
    name: "Offline Book.m4b",
    size: original.byteLength,
    blob: temp.blob,
  }, db);
  assert.equal(saved.ok, true);
  temp.dispose();
  await assert.rejects(() => temp.blob.arrayBuffer(), (err: { name?: string }) => err?.name === "NotFoundError");
  const opened = await openRecent(db);
  assert.equal(opened.notice, null);
  assert.equal(opened.books.length, 1);
  assert.equal(opened.books[0]?.size, original.byteLength);
  const back = new Uint8Array(await opened.books[0]!.blob.arrayBuffer());
  assert.equal(back.byteLength, original.byteLength);
  assert.deepEqual(back, original);
});

test("evicting the sixth book deletes its stored copy", async () => {
  const copies = new Map<string, Uint8Array>();
  const db = memoryDb();
  const put = db.put.bind(db);
  const remove = db.delete.bind(db);
  db.put = async (record) => {
    copies.set(record.id, new Uint8Array(await record.blob.arrayBuffer()));
    await put(record);
  };
  db.delete = async (id) => {
    copies.delete(id);
    await remove(id);
  };
  for (let n = 1; n <= 5; n++) await saveRecentBook(db, book(`b${n}`, n, 8));
  const saved = await saveRecentBook(db, book("b6", 6, 8));
  assert.equal(saved.ok, true);
  assert.equal(db.rows.has("b1"), false);
  assert.equal(copies.has("b1"), false);
  assert.equal(copies.has("b6"), true);
  assert.equal(copies.size, 5);
  const kept = await openRecent(db);
  assert.equal(storedBytes(kept.books), 40);
});

test("an unreadable entry shows the message and is removed", async () => {
  const good = book("good", 2, 20);
  const bad = book("bad", 1, 50);
  bad.blob = deadBlob(50);
  const db = memoryDb([good, bad]);
  const opened = await openRecent(db);
  assert.equal(opened.notice, GONE_NOTICE);
  assert.deepEqual(opened.books.map((row) => row.id), ["good"]);
  assert.equal(storedBytes(opened.books), 20);
  assert.equal(db.rows.has("bad"), false);

  const missing = await takeRecentDownload({ id: "good", blob: deadBlob(20), size: 20 }, db);
  assert.deepEqual(missing, { ok: false, notice: GONE_NOTICE });
  assert.equal(db.rows.has("good"), false);
  assert.equal(GONE_NOTICE, "This book is no longer available on this device.");
});
