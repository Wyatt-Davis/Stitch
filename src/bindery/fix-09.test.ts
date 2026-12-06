import assert from "node:assert/strict";
import test from "node:test";
import type { InspectResult } from "../../packages/engine/src/inspect.ts";
import { suggestBook } from "../../packages/engine/src/plan.ts";
import { rowProblemText } from "./copy.ts";
import { emptyDropNote, filesFromList } from "./files.ts";
import { NEW_BOOK_ASK, WAIT_NOTE, intakeAction, skipAlreadyListed, skippedFilesNote, type AudioIdentity } from "./intake.ts";
import { groupRows, layoutDrop } from "./model.ts";

function happy(n: number): AudioIdentity {
  return {
    name: `Chapter ${n}.mp3`,
    path: `happy-path/Chapter ${n}.mp3`,
    size: 1000 + n,
    lastModified: 5000 + n,
  };
}

function inspection(over: Partial<InspectResult> = {}): InspectResult {
  return {
    rejected: false,
    durationEstimate: 12,
    expectedDurationSeconds: 12,
    tags: null,
    mpeg: null,
    size: 1000,
    ms: 1,
    ...over,
  };
}

test("adding happy-path twice gives 5 chapters plus the skipped note", () => {
  const first = [1, 2, 3, 4, 5].map(happy);
  const added = skipAlreadyListed(first, []);
  assert.equal(added.skipped, 0);
  assert.equal(added.next.length, 5);

  const again = skipAlreadyListed(first, added.next);
  assert.equal(again.skipped, 5);
  assert.equal(again.next.length, 0);
  assert.equal(skippedFilesNote(again.skipped), "Skipped 5 files already in the list.");

  const touched = { ...first[0], lastModified: first[0].lastModified + 1 };
  const partial = skipAlreadyListed([touched, first[1]], first);
  assert.equal(partial.skipped, 1);
  assert.equal(partial.next.length, 1);
  assert.equal(partial.next[0]?.path, touched.path);

  const loose = { name: "Chapter 1.mp3", path: "Chapter 1.mp3", size: 10, lastModified: 1 };
  assert.equal(skipAlreadyListed([{ ...loose, lastModified: 999 }], [loose]).skipped, 1);
  assert.equal(skipAlreadyListed([{ ...loose, size: 11 }], [loose]).skipped, 0);
});

test("a drop during stitching shows the note and doesn't change the list", () => {
  const list = ["Chapter 1.mp3", "Chapter 2.mp3", "Chapter 3.mp3", "Chapter 4.mp3", "Chapter 5.mp3"];
  const before = [...list];
  let asked = false;
  const action = intakeAction("making", { downloaded: false, saved: false }, () => {
    asked = true;
    return true;
  });
  assert.equal(action, "wait");
  assert.equal(asked, false);
  assert.equal(WAIT_NOTE, "Wait for this book to finish, or cancel it, before adding files.");
  assert.deepEqual(list, before);
});

test("a drop on the Done screen starts a new book with the new files", () => {
  const existing = [1, 2, 3, 4, 5].map(happy);
  const incoming = [happy(9)];
  const asks: string[] = [];
  const declined = intakeAction("done", { downloaded: false, saved: false }, (message) => {
    asks.push(message);
    return false;
  });
  assert.equal(declined, "stop");
  assert.deepEqual(asks, [NEW_BOOK_ASK]);
  assert.equal(NEW_BOOK_ASK, "Start a new book? This one hasn't been downloaded.");
  assert.equal(existing.length, 5);

  const accepted = intakeAction("done", { downloaded: false, saved: false }, () => true);
  assert.equal(accepted, "replace");
  const loaded = accepted === "replace" ? incoming : [...existing, ...incoming];
  assert.deepEqual(loaded.map((file) => file.name), ["Chapter 9.mp3"]);

  let prompted = false;
  const confirm = () => {
    prompted = true;
    return false;
  };
  assert.equal(intakeAction("done", { downloaded: true, saved: false }, confirm), "replace");
  assert.equal(intakeAction("done", { downloaded: false, saved: true }, confirm), "replace");
  assert.equal(prompted, false);
});

test("a folder of only .txt and .pdf shows No MP3s found", async () => {
  const folder = [
    { file: { name: "notes.txt", type: "text/plain" }, path: "Book/notes.txt" },
    { file: { name: "extra.pdf", type: "application/pdf" }, path: "Book/extra.pdf" },
  ];
  assert.equal(emptyDropNote(folder), "No MP3s found in that folder.");
  assert.equal(
    emptyDropNote([
      { file: { name: "notes.txt", type: "text/plain" }, path: "notes.txt" },
      { file: { name: "extra.pdf", type: "application/pdf" }, path: "extra.pdf" },
    ]),
    "No MP3s found in those files.",
  );
  assert.equal(emptyDropNote([...folder, { file: { name: "01.mp3", type: "audio/mpeg" }, path: "Book/01.mp3" }]), null);
  assert.equal(emptyDropNote([]), null);

  const txt = new File(["hi"], "notes.txt", { type: "text/plain" });
  const pdf = new File(["%PDF"], "extra.pdf", { type: "application/pdf" });
  Object.defineProperty(txt, "webkitRelativePath", { value: "Book/notes.txt" });
  Object.defineProperty(pdf, "webkitRelativePath", { value: "Book/extra.pdf" });
  const batch = await filesFromList([txt, pdf]);
  assert.equal(batch.files.length, 0);
  assert.equal(batch.note, "No MP3s found in that folder.");

  const loose = await filesFromList([
    new File(["hi"], "notes.txt", { type: "text/plain" }),
    new File(["%PDF"], "extra.pdf", { type: "application/pdf" }),
  ]);
  assert.equal(loose.note, "No MP3s found in those files.");
});

test("in the broken fixture, the rejects are listed after the 6 valid chapters", async () => {
  const names = [
    "broken/01 Good 1.mp3",
    "broken/07_text_renamed.mp3",
    "broken/03 Good 3.mp3",
    "broken/02 Good 2.mp3",
    "broken/empty.mp3",
    "broken/04 Good 4.mp3",
    "broken/06 Good 6.mp3",
    "broken/05 Good 5.mp3",
  ];
  const items = names.map((path) => {
    const name = path.split("/").pop() || path;
    return { id: path, file: new File([new Uint8Array([1])], name), path };
  });
  const bad = new Set(["broken/07_text_renamed.mp3", "broken/empty.mp3"]);
  const inspections = names.map((path) => {
    if (path.endsWith("07_text_renamed.mp3")) {
      return inspection({ rejected: true, code: "NOT_AUDIO", durationEstimate: 0, expectedDurationSeconds: 0 });
    }
    if (path.endsWith("empty.mp3")) {
      return inspection({ rejected: true, code: "EMPTY_FILE", durationEstimate: 0, expectedDurationSeconds: 0 });
    }
    return inspection();
  });
  assert.equal(bad.size, 2);
  const sug = await suggestBook(items.map((entry) => entry.path), inspections, []);
  const rows = layoutDrop(items, inspections, sug);
  assert.deepEqual(
    rows.filter((row) => row.included).map((row) => row.title),
    ["Good 1", "Good 2", "Good 3", "Good 4", "Good 5", "Good 6"],
  );
  assert.equal(rows.findIndex((row) => !row.included), 6);
  assert.deepEqual(
    rows.filter((row) => !row.included).map((row) => [row.name, row.problem, rowProblemText(row.problem ?? "bad-file")]),
    [
      ["07_text_renamed.mp3", "not-audio", "This isn't an MP3. Remove it."],
      ["empty.mp3", "empty", "This file is empty. Remove it."],
    ],
  );

  const regrouped = groupRows([
    { included: true, name: "Good 2.mp3" },
    { included: false, name: "z.txt" },
    { included: true, name: "Good 1.mp3" },
    { included: false, name: "07_text_renamed.mp3" },
  ]);
  assert.deepEqual(regrouped.map((row) => row.name), ["Good 2.mp3", "Good 1.mp3", "07_text_renamed.mp3", "z.txt"]);
});
