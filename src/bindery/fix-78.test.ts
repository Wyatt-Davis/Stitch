import { test } from "node:test";
import assert from "node:assert/strict";
import {
  batchPrefix,
  batchSummary,
  bookStem,
  groupBatch,
  moveBatchItem,
  naturalCompare,
  titleFromLabel,
} from "./batch.ts";

const f = (path: string) => ({ path, file: { name: path.split("/").pop()! } });
const shape = (groups: { label: string; files: { path: string }[] }[]) =>
  groups.map((group) => [group.label, group.files.map((item) => item.path)]);

test("natural order puts book 2 before book 10", () => {
  const names = ["Book 10", "Book 2", "Book 1", "book 3"];
  assert.deepEqual(names.slice().sort(naturalCompare), ["Book 1", "Book 2", "book 3", "Book 10"]);
});

test("each subfolder of the picked folder is one book, in natural order", () => {
  const groups = groupBatch([
    f("Series/Book 10 - Last/01.mp3"),
    f("Series/Book 2 - Middle/01.mp3"),
    f("Series/Book 2 - Middle/02.mp3"),
    f("Series/Book 2 - Middle/cover.jpg"),
    f("Series/Book 1 - First/01.mp3"),
  ]);
  assert.deepEqual(shape(groups), [
    ["Book 1 - First", ["Series/Book 1 - First/01.mp3"]],
    ["Book 2 - Middle", ["Series/Book 2 - Middle/01.mp3", "Series/Book 2 - Middle/02.mp3", "Series/Book 2 - Middle/cover.jpg"]],
    ["Book 10 - Last", ["Series/Book 10 - Last/01.mp3"]],
  ]);
});

test("disc folders stay inside their book", () => {
  const groups = groupBatch([
    f("Series/Alpha/CD 1/01.mp3"),
    f("Series/Alpha/CD 2/01.mp3"),
    f("Series/Beta/Disc1/01.mp3"),
    f("Series/Beta/Disc2/01.mp3"),
    f("Series/Beta/folder.jpg"),
  ]);
  assert.deepEqual(groups.map((group) => [group.label, group.files.length]), [["Alpha", 2], ["Beta", 3]]);
});

test("a single book picked by itself, with or without disc folders, is one book", () => {
  assert.deepEqual(groupBatch([f("Gamma/01.mp3"), f("Gamma/02.mp3"), f("Gamma/03.mp3")]).map((g) => [g.label, g.files.length]), [["Gamma", 3]]);
  assert.deepEqual(groupBatch([f("Gamma/CD1/01.mp3"), f("Gamma/CD2/01.mp3")]).map((g) => [g.label, g.files.length]), [["Gamma", 2]]);
});

test("nested series folders are walked down to the books", () => {
  const groups = groupBatch([
    f("Library/Series A/Book 1/01.mp3"),
    f("Library/Series A/Book 2/01.mp3"),
    f("Library/Series B/Book 1/01.mp3"),
    f("Library/notes/readme.jpg"),
  ]);
  assert.equal(groups.length, 3);
  assert.deepEqual(groups.map((group) => group.files[0].path), [
    "Library/Series A/Book 1/01.mp3",
    "Library/Series B/Book 1/01.mp3",
    "Library/Series A/Book 2/01.mp3",
  ]);
});

test("loose files in one folder are split by shared file name", () => {
  const groups = groupBatch([
    f("Series/Second Title - 01.mp3"),
    f("Series/First Title - 02.mp3"),
    f("Series/First Title - 01.mp3"),
    f("Series/Second Title - 02.mp3"),
    f("Series/First Title.jpg"),
  ]);
  assert.deepEqual(shape(groups), [
    ["First Title", ["Series/First Title - 02.mp3", "Series/First Title - 01.mp3", "Series/First Title.jpg"]],
    ["Second Title", ["Series/Second Title - 01.mp3", "Series/Second Title - 02.mp3"]],
  ]);
});

test("numbered chapter files in one folder stay one book", () => {
  const groups = groupBatch([f("Book/01 - Prologue.mp3"), f("Book/02 - The Call.mp3"), f("Book/03 - Home.mp3"), f("Book/cover.png")]);
  assert.deepEqual(groups.map((g) => [g.label, g.files.length]), [["Book", 4]]);
  const plain = groupBatch([f("Book/Chapter 01.mp3"), f("Book/Chapter 02.mp3")]);
  assert.deepEqual(plain.map((g) => [g.label, g.files.length]), [["Book", 2]]);
});

test("whole-book files in one folder are one book each, in natural order", () => {
  const groups = groupBatch([f("Series/Book 10.m4b"), f("Series/Book 2.m4b"), f("Series/Book 1.m4b")]);
  assert.deepEqual(groups.map((g) => g.files[0].path), ["Series/Book 1.m4b", "Series/Book 2.m4b", "Series/Book 10.m4b"]);
  const parts = groupBatch([f("Series/Long Book Part 2.m4b"), f("Series/Long Book Part 1.m4b"), f("Series/Other.m4b")]);
  assert.deepEqual(parts.map((g) => [g.label, g.files.length]), [["Long Book", 2], ["Other", 1]]);
});

test("loose dropped files with no folder are one book", () => {
  assert.deepEqual(groupBatch([f("a 01.mp3"), f("a 02.mp3")]).map((g) => g.files.length), [2]);
  assert.deepEqual(groupBatch([]), []);
});

test("folders with only images are not books", () => {
  assert.deepEqual(groupBatch([f("Series/Art/cover.jpg"), f("Series/One/01.mp3")]).map((g) => g.label), ["One"]);
});

test("file stems drop track and part numbers", () => {
  assert.equal(bookStem("Some Book - 01.mp3"), "Some Book");
  assert.equal(bookStem("Some Book Part 3 of 9.mp3"), "Some Book");
  assert.equal(bookStem("07 Some Book.mp3"), "Some Book");
  assert.equal(bookStem("Book 1 - Chapter 01.mp3"), "Book 1");
  assert.equal(bookStem("01.mp3"), "01");
});

test("queue helpers", () => {
  assert.equal(titleFromLabel("[Series 03] - A Title"), "A Title");
  assert.equal(titleFromLabel("A_Title"), "A Title");
  assert.deepEqual(moveBatchItem(["a", "b", "c"], 0, 2), ["b", "c", "a"]);
  assert.deepEqual(moveBatchItem(["a", "b", "c"], 2, 5), ["a", "b", "c"]);
  assert.equal(batchPrefix(1, 5), "Book 2 of 5 · ");
  assert.equal(batchPrefix(0, 1), "");
  assert.equal(batchSummary([{ status: "done" }, { status: "failed" }, { status: "queued" }]), "1 of 3 done · 1 failed");
});
