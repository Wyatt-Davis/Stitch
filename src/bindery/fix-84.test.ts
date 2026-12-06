import assert from "node:assert/strict";
import test from "node:test";
import { filesFromList, isAlreadyM4b } from "./files.ts";
import { ALREADY_M4B_LABEL, alreadyM4bLabels, mergeLabels } from "./batch.ts";

const f = (path: string) => ({ file: { name: path.split("/").pop()! }, path });

test("only real .m4b files count as already made", () => {
  assert.equal(isAlreadyM4b("Series/Book/Book.m4b", "Book.m4b"), true);
  assert.equal(isAlreadyM4b("Book.M4B", "Book.M4B"), true);
  assert.equal(isAlreadyM4b("Series/Book/._Book.m4b", "._Book.m4b"), false);
  assert.equal(isAlreadyM4b("__MACOSX/Book/Book.m4b", "Book.m4b"), false);
  assert.equal(isAlreadyM4b("Series/Book/track.m4a", "track.m4a"), false);
  assert.equal(isAlreadyM4b("Series/Book/01.mp3", "01.mp3"), false);
  assert.equal(ALREADY_M4B_LABEL, "Already M4B");
});

test("a folder holding only an M4B is named by its folder", () => {
  const m4bs = [f("Series/Second Book [2018]/Second.m4b"), f("Series/Third Book [2020]/Third.m4b")];
  const usable = [f("Series/First Book/01.mp3"), f("Series/Third Book [2020]/cover.jpg")];
  assert.deepEqual(alreadyM4bLabels(m4bs, usable), ["Second Book [2018]", "Third Book [2020]"]);
});

test("an M4B beside MP3s, at the top of the picked folder, or added loose is named by its file", () => {
  assert.deepEqual(alreadyM4bLabels([f("Series/First Book/First Book.m4b")], [f("Series/First Book/01.mp3")]), ["First Book"]);
  assert.deepEqual(alreadyM4bLabels([f("Series/Loose_Title.m4b")], [f("Series/First Book/01.mp3")]), ["Loose Title"]);
  assert.deepEqual(alreadyM4bLabels([f("Loose.m4b")], []), ["Loose"]);
  assert.deepEqual(alreadyM4bLabels([], [f("Series/First Book/01.mp3")]), []);
});

test("several M4Bs in one folder name it once; names stay in natural order across adds", () => {
  assert.deepEqual(alreadyM4bLabels([f("A/Book 10/x.m4b"), f("A/Book 10/y.m4b"), f("A/Book 2/z.m4b")], []), ["Book 2", "Book 10"]);
  const first = ["Book 2"];
  assert.equal(mergeLabels(first, ["Book 2"]), first);
  assert.deepEqual(mergeLabels(first, ["Book 10", "Book 1"]), ["Book 1", "Book 2", "Book 10"]);
});

test("a picked folder reports its M4Bs even though they are skipped", async () => {
  const file = (name: string, rel: string) => Object.assign(new File([new Uint8Array(4)], name), { webkitRelativePath: rel });
  const picked = await filesFromList([
    file("01.mp3", "Series/First/01.mp3"),
    file("Second.m4b", "Series/Second/Second.m4b"),
    file("Second.cue", "Series/Second/Second.cue"),
    file(".DS_Store", "Series/.DS_Store"),
  ]);
  assert.deepEqual(picked.files.map((item) => item.path), ["Series/First/01.mp3"]);
  assert.deepEqual(picked.m4b.map((item) => item.path), ["Series/Second/Second.m4b"]);
});
