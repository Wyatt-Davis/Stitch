import assert from "node:assert/strict";
import test from "node:test";
import { rowProblemText } from "./copy.ts";
import { acceptedDropFiles, skipFolderFile } from "./files.ts";
import { layoutDrop } from "./model.ts";

function drop(path: string, type = "") {
  const name = path.split("/").pop() || path;
  return { file: { name, type }, path };
}

test("folder drops skip hidden, system, and non-audio files", () => {
  const items = [
    drop("Book/.DS_Store"),
    drop("Book/._01 Chapter.mp3"),
    drop("Book/Thumbs.db"),
    drop("Book/desktop.ini"),
    drop("Book/__MACOSX/._01 Chapter.mp3"),
    drop("Book/__macosx/nested/cover.jpg", "image/jpeg"),
    drop("Book/.hidden/01.mp3", "audio/mpeg"),
    drop("Book/notes.txt", "text/plain"),
    drop("Book/readme.pdf", "application/pdf"),
    drop("Book/cover.gif", "image/gif"),
    drop("Book/cover.jpg", "image/jpeg"),
    drop("Book/Cover.PNG", "image/png"),
    drop("Book/01 Chapter.mp3", "audio/mpeg"),
    drop("Book/02 Chapter.MP3"),
    drop("Book/side.wav", "audio/wav"),
    drop("Book/track.bin", "audio/mpeg"),
    drop("notes.txt", "text/plain"),
    drop(".DS_Store"),
    drop("loose.mp3", "audio/mpeg"),
  ];
  assert.deepEqual(
    acceptedDropFiles(items).map((item) => item.path),
    [
      "Book/cover.jpg",
      "Book/Cover.PNG",
      "Book/01 Chapter.mp3",
      "Book/02 Chapter.MP3",
      "Book/track.bin",
      "loose.mp3",
    ],
  );
});

test("an audio-looking file in a folder is kept so a bad decode can still be reported", () => {
  assert.equal(skipFolderFile("Book/broken.mp3", "broken.mp3", ""), false);
  assert.equal(skipFolderFile("Book/empty.mp3", "empty.mp3", "audio/mpeg"), false);
  assert.equal(rowProblemText("bad-file"), "Couldn't read this file. Remove it.");
  assert.equal(skipFolderFile("Book/notes.txt", "notes.txt", "text/plain"), true);
  assert.equal(skipFolderFile("notes.txt", "notes.txt", "text/plain"), true);
});

test("loose system files next to two MP3s give 2 chapters and no error rows", () => {
  const kept = acceptedDropFiles([
    drop(".DS_Store"),
    drop("._01.mp3", "audio/mpeg"),
    drop("Thumbs.db"),
    drop("desktop.ini"),
    drop("01.mp3", "audio/mpeg"),
    drop("02.mp3", "audio/mpeg"),
  ]);
  const rows = layoutDrop(
    kept.map((item, index) => ({ id: String(index), file: item.file as File, path: item.path })),
    kept.map(() => ({ rejected: false, durationEstimate: 12 })),
    {
      plan: { chapters: [{ fileIndex: 0, title: "01" }, { fileIndex: 1, title: "02" }] },
      missingTracks: [],
      method: "path",
    },
  );
  assert.equal(rows.length, 2);
  assert.equal(rows.filter((row) => row.included).length, 2);
  assert.equal(rows.filter((row) => row.problem).length, 0);
});

test("a folder playlist is skipped even when Chrome types it as audio", () => {
  const kept = acceptedDropFiles([
    drop("Book/playlist.m3u", "audio/x-mpegurl"),
    drop("Book/list.pls", "audio/x-scpls"),
    drop("Book/book.cue", "text/plain"),
  ]);
  assert.deepEqual(kept, []);
});

test("a loose m4a still shows that it isn't an MP3", () => {
  const kept = acceptedDropFiles([drop("notes.m4a", "audio/mp4")]);
  assert.equal(kept.length, 1);
  const rows = layoutDrop(
    [{ id: "1", file: kept[0]!.file as File, path: kept[0]!.path }],
    [{ rejected: true, durationEstimate: 0, code: "NOT_AUDIO" }],
    { plan: { chapters: [] }, missingTracks: [], method: "path" },
  );
  assert.equal(rows.length, 1);
  assert.equal(rowProblemText(rows[0]!.problem ?? "bad-file"), "This isn't an MP3. Remove it.");
});