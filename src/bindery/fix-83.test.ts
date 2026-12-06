import assert from "node:assert/strict";
import test from "node:test";
import { acceptedDropFiles, emptyDropNote, skipFolderFile } from "./files.ts";
import { groupBatch, routeDrop } from "./batch.ts";

const f = (path: string, type = "") => ({ file: { name: path.split("/").pop()!, type }, path });

test("inside a folder only MP3s and images are kept; other audio, sidecars and OS junk are skipped", () => {
  assert.equal(skipFolderFile("Book/01.mp3", "01.mp3"), false);
  assert.equal(skipFolderFile("Book/cover.jpg", "cover.jpg"), false);
  for (const name of ["Book.m4b", "Book.M4B", "track.m4a", "track.flac", "track.wav", "track.ogg", "track.aac", "Book.aax"]) {
    assert.equal(skipFolderFile(`Book/${name}`, name), true, name);
  }
  assert.equal(skipFolderFile("Book/Book.cue", "Book.cue"), true);
  assert.equal(skipFolderFile("Book/.DS_Store", ".DS_Store"), true);
  assert.equal(skipFolderFile("Book/._01.mp3", "._01.mp3"), true);
  assert.equal(skipFolderFile("__MACOSX/Book/01.mp3", "01.mp3"), true);
  assert.equal(skipFolderFile("Book/notes.zip", "notes.zip"), true);
  // No extension: MIME decides, and only MPEG audio counts inside a folder.
  assert.equal(skipFolderFile("Book/track", "track", "audio/mpeg"), false);
  assert.equal(skipFolderFile("Book/track", "track", "audio/mp4"), true);
});

test("a loose non-MP3 still shows its row so the reason is visible", () => {
  assert.equal(skipFolderFile("Book.m4b", "Book.m4b"), false);
  assert.equal(skipFolderFile("track.m4a", "track.m4a"), false);
});

// The three attached folders: one MP3 book, two already-made M4B books with a cue sheet (and cover).
const series = [
  f("Series/ABK2.5 The List (Novella) [2015]/Mick Herron - The List.mp3", "audio/mpeg"),
  f("Series/ABK5.5 The Drop (Novella) [2018]/The Drop.m4b", "audio/x-m4b"),
  f("Series/ABK5.5 The Drop (Novella) [2018]/The Drop.cue"),
  f("Series/ABK6.3 The Catch (Novella) [2020]/The Catch.jpg", "image/jpeg"),
  f("Series/ABK6.3 The Catch (Novella) [2020]/The Catch.cue"),
  f("Series/ABK6.3 The Catch (Novella) [2020]/The Catch.m4b", "audio/x-m4b"),
  f("Series/.DS_Store"),
];

test("folders holding only M4Bs are not queued as books that fail with no audio", () => {
  const kept = acceptedDropFiles(series);
  assert.deepEqual(kept.map((item) => item.file.name), ["Mick Herron - The List.mp3", "The Catch.jpg"]);
  const books = groupBatch(kept);
  assert.deepEqual(books.map((book) => book.label), ["ABK2.5 The List (Novella) [2015]"]);
  assert.equal(books[0].files.length, 1);
  // One usable book left, so a folder drop loads it on its own.
  assert.equal(routeDrop(kept).kind, "single");
});

test("a folder with only an M4B says there are no MP3s instead of loading a failing book", () => {
  const drop = series.filter((item) => item.path.includes("The Drop"));
  assert.deepEqual(acceptedDropFiles(drop), []);
  assert.equal(emptyDropNote(drop), "No MP3s found in that folder.");
});
