import { test } from "node:test";
import assert from "node:assert/strict";
import { filesFromDataTransfer, walkEntry, walkHandle, type HandleLike } from "./files.ts";
import { routeDrop } from "./batch.ts";

const mp3 = (name: string) => new File([new Uint8Array([0x49, 0x44, 0x33, 0, 0])], name, { type: "audio/mpeg" });

function fileEntry(fullPath: string): FileSystemEntry {
  const name = fullPath.split("/").pop()!;
  return {
    isFile: true,
    isDirectory: false,
    name,
    fullPath,
    file: (resolve: (file: File) => void) => resolve(mp3(name)),
  } as unknown as FileSystemEntry;
}

/** A directory whose reader hands back children in chunks of two, like browsers do. */
function dirEntry(fullPath: string, children: FileSystemEntry[]): FileSystemEntry {
  return {
    isFile: false,
    isDirectory: true,
    name: fullPath.split("/").pop()!,
    fullPath,
    createReader() {
      let at = 0;
      return {
        readEntries(resolve: (batch: FileSystemEntry[]) => void) {
          const batch = children.slice(at, at + 2);
          at += batch.length;
          resolve(batch);
        },
      };
    },
  } as unknown as FileSystemEntry;
}

function seriesEntry(): FileSystemEntry {
  return dirEntry("/Series", [
    dirEntry("/Series/Book 10", [fileEntry("/Series/Book 10/01.mp3")]),
    dirEntry("/Series/Book 2", [fileEntry("/Series/Book 2/01.mp3"), fileEntry("/Series/Book 2/02.mp3"), fileEntry("/Series/Book 2/03.mp3")]),
    dirEntry("/Series/Book 1", [fileEntry("/Series/Book 1/01.mp3")]),
    fileEntry("/Series/.DS_Store"),
  ]);
}

function dropOf(items: object[], files: File[] = []) {
  return { items: items as unknown as DataTransferItemList, files: files as unknown as FileList };
}

test("folder entries are read recursively, past the first chunk, with folder paths", async () => {
  const out = await walkEntry(seriesEntry());
  assert.deepEqual(out.map((item) => item.path).sort(), [
    "Series/.DS_Store",
    "Series/Book 1/01.mp3",
    "Series/Book 10/01.mp3",
    "Series/Book 2/01.mp3",
    "Series/Book 2/02.mp3",
    "Series/Book 2/03.mp3",
  ]);
});

test("a dropped series folder goes to the batch queue in natural order", async () => {
  const drop = await filesFromDataTransfer(dropOf([{ kind: "file", webkitGetAsEntry: () => seriesEntry() }]));
  assert.equal(drop.files.some((item) => item.path.endsWith(".DS_Store")), false);
  const route = routeDrop(drop.files);
  assert.equal(route.kind, "batch");
  if (route.kind !== "batch") return;
  assert.deepEqual(route.groups.map((group) => [group.label, group.files.length]), [["Book 1", 1], ["Book 2", 3], ["Book 10", 1]]);
});

test("several book folders dropped together go to the batch queue", async () => {
  const one = dirEntry("/Alpha", [fileEntry("/Alpha/01.mp3")]);
  const two = dirEntry("/Beta", [fileEntry("/Beta/01.mp3")]);
  const drop = await filesFromDataTransfer(dropOf([{ kind: "file", webkitGetAsEntry: () => one }, { kind: "file", webkitGetAsEntry: () => two }]));
  const route = routeDrop(drop.files);
  assert.equal(route.kind, "batch");
  if (route.kind === "batch") assert.deepEqual(route.groups.map((group) => group.label), ["Alpha", "Beta"]);
});

test("a folder holding one book, even split into discs, loads as a single book", async () => {
  const book = dirEntry("/Book", [
    dirEntry("/Book/CD1", [fileEntry("/Book/CD1/01.mp3"), fileEntry("/Book/CD1/02.mp3")]),
    dirEntry("/Book/CD2", [fileEntry("/Book/CD2/01.mp3")]),
  ]);
  const drop = await filesFromDataTransfer(dropOf([{ kind: "file", webkitGetAsEntry: () => book }]));
  const route = routeDrop(drop.files);
  assert.equal(route.kind, "single");
  if (route.kind === "single") assert.equal(route.files.length, 3);
});

test("plain dropped files keep loading as one book, whatever their names", async () => {
  const drop = await filesFromDataTransfer(dropOf([
    { kind: "file", webkitGetAsEntry: () => fileEntry("/First Title - 01.mp3") },
    { kind: "file", webkitGetAsEntry: () => fileEntry("/First Title - 02.mp3") },
    { kind: "file", webkitGetAsEntry: () => fileEntry("/Other Title - 01.mp3") },
    { kind: "file", webkitGetAsEntry: () => fileEntry("/Other Title - 02.mp3") },
  ]));
  assert.deepEqual(drop.files.map((item) => item.path), ["First Title - 01.mp3", "First Title - 02.mp3", "Other Title - 01.mp3", "Other Title - 02.mp3"]);
  assert.equal(routeDrop(drop.files).kind, "single");
});

test("without entries, the drop falls back to its file list", async () => {
  const drop = await filesFromDataTransfer(dropOf([{ kind: "file" }], [mp3("a.mp3"), mp3("b.mp3")]));
  assert.deepEqual(drop.files.map((item) => item.path), ["a.mp3", "b.mp3"]);
  assert.equal(routeDrop(drop.files).kind, "single");
});

function handleFile(name: string): HandleLike {
  return { kind: "file", name, getFile: async () => mp3(name) };
}

function handleDir(name: string, children: HandleLike[]): HandleLike {
  return {
    kind: "directory",
    name,
    async *values() {
      for (const child of children) yield child;
    },
  };
}

test("file system handles are walked when entries are not available", async () => {
  const series = handleDir("Series", [handleDir("Two", [handleFile("01.mp3")]), handleDir("One", [handleFile("01.mp3"), handleFile("02.mp3")])]);
  const walked = await walkHandle(series, "");
  assert.deepEqual(walked.map((item) => item.path).sort(), ["Series/One/01.mp3", "Series/One/02.mp3", "Series/Two/01.mp3"]);
  const drop = await filesFromDataTransfer(dropOf([{ kind: "file", getAsFileSystemHandle: async () => series }]));
  const route = routeDrop(drop.files);
  assert.equal(route.kind, "batch");
  if (route.kind === "batch") assert.deepEqual(route.groups.map((group) => group.label), ["One", "Two"]);
  const loose = await filesFromDataTransfer(dropOf([{ kind: "file", getAsFileSystemHandle: async () => handleFile("solo.mp3") }]));
  assert.deepEqual(loose.files.map((item) => item.path), ["solo.mp3"]);
});
