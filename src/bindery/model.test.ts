import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { cleanChapterTitle, outputFilename } from "../../packages/engine/src/ingest.ts";
import { suggestBook } from "../../packages/engine/src/plan.ts";
import type { Id3Tags } from "../../packages/engine/src/id3.ts";
import type { InspectResult } from "../../packages/engine/src/inspect.ts";
import { problemFromCode, bookErrorMessage, browserKind, rowProblemText, slowNote } from "./copy.ts";
import { cleanupOnce } from "./engine-client.ts";
import {
  advanceChapter,
  chapterTitle,
  contrastRatio,
  disposeDelay,
  dragTarget,
  dragOffset,
  autoScrollStep,
  rowPitch,
  formatBytes,
  formatEta,
  holdBook,
  progressLines,
  releaseAllHeld,
  releaseHeld,
  stableEta,
  type EtaHold,
  type Hold,
} from "./format.ts";
import { gapPairs, imagesFromCover, layoutDrop, nextPhase, otherImages } from "./model.ts";

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

function jpeg(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0xff, 0xd9,
  ]);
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

function item(name: string, id = name) {
  return { id, file: new File([new Uint8Array([1])], name), path: name };
}

test("leading separators are stripped and years stay", () => {
  assert.equal(cleanChapterTitle("02_Opening"), "Opening");
  assert.equal(cleanChapterTitle("02-Opening"), "Opening");
  assert.equal(cleanChapterTitle("02.Opening"), "Opening");
  assert.equal(cleanChapterTitle("1984"), "1984");
  assert.equal(cleanChapterTitle("02_1984"), "1984");
});

test("file codes map to friendly row states", () => {
  assert.equal(problemFromCode("EMPTY_FILE", true), "empty");
  assert.equal(problemFromCode("NOT_AUDIO", true), "not-audio");
  assert.equal(problemFromCode("BAD_FILE", true), "bad-file");
  assert.equal(problemFromCode("TRUNCATED", false), "truncated");
  assert.equal(problemFromCode("SOMETHING_NEW", true), "bad-file");
  assert.equal(problemFromCode("SOMETHING_NEW", false), "bad-file");
  assert.equal(problemFromCode(undefined, false), undefined);
  assert.equal(rowProblemText("empty"), "This file is empty. Remove it.");
  assert.equal(rowProblemText("not-audio"), "This isn't an MP3. Remove it.");
  assert.equal(rowProblemText("bad-file"), "Couldn't read this file. Remove it.");
  assert.equal(bookErrorMessage("BAD_FILE", { chapter: "Part 2" }), "Part 2 couldn't be read. Remove it and try again.");
  assert.equal(bookErrorMessage("NOPE"), "Couldn't make the audiobook. Try again.");
  assert.equal(bookErrorMessage("OUT_OF_MEMORY"), "Couldn't make the audiobook. Try again.");
  assert.equal(bookErrorMessage("CANCELLED"), "");
});

test("problem rows stay put and cut-off files stay in the book", async () => {
  const items = [
    item("02_Opening.mp3", "a"),
    item("notes.txt", "bad"),
    item("03_Later.mp3", "b"),
    item("04_End.mp3", "cut"),
  ];
  const tags = (track: string): Id3Tags => ({ version: "2.3.0", size: 0, pictures: [], track });
  const inspections = [
    inspection({ tags: tags("2") }),
    inspection({ rejected: true, code: "NOT_AUDIO", durationEstimate: 0, expectedDurationSeconds: 0 }),
    inspection({ tags: tags("1") }),
    inspection({ code: "TRUNCATED", tags: tags("3") }),
  ];
  const sug = await suggestBook(items.map((entry) => entry.path), inspections, []);
  const rows = layoutDrop(items, inspections, sug);
  assert.deepEqual(
    rows.map((row) => [row.name, row.included, row.problem ?? "", row.title]),
    [
      ["03_Later.mp3", true, "", "Later"],
      ["02_Opening.mp3", true, "", "Opening"],
      ["04_End.mp3", true, "truncated", "End"],
      ["notes.txt", false, "not-audio", "notes.txt"],
    ],
  );
  assert.equal(rows.filter((row) => row.included).length, 3);
});

test("The Buried Giant tags become the acceptance book", async () => {
  const art = jpeg(500, 500);
  const loose = jpeg(500, 500);
  assert.equal(art.every((b, i) => b === loose[i]), true);
  const order = [9, 1, 17, 3, 2, 8, 4, 16, 5, 15, 6, 14, 7, 13, 10, 12, 11];
  const items = order.map((n) => {
    const name = `${n.toString(16).padStart(40, "a")}.mp3`;
    return { id: `t${n}`, file: new File([new Uint8Array([0])], name), path: `The Buried Giant/${name}` };
  });
  const inspections = order.map((n) => {
    const num = String(n).padStart(2, "0");
    const tags: Id3Tags = {
      version: "2.3.0",
      size: 10,
      title: `Buried Giant, The (${num} of 17)`,
      album: "Buried Giant, The",
      artist: "Ishiguro, Kazuo",
      albumArtist: "Horovitch, David (narrator)",
      track: `${num}/17`,
      year: "2015",
      pictures: [{ mime: "image/jpeg", pictureType: 3, description: "", data: art }],
    };
    return inspection({ tags, durationEstimate: 2500 + n });
  });
  const sug = await suggestBook(
    items.map((entry) => entry.path),
    inspections,
    [{ name: "cover.jpg", bytes: loose }],
  );
  const rows = layoutDrop(items, inspections, sug);
  assert.equal(sug.metadata.title, "The Buried Giant");
  assert.equal(sug.metadata.author, "Kazuo Ishiguro");
  assert.equal(sug.metadata.narrator, "David Horovitch");
  assert.equal(sug.metadata.year, "2015");
  assert.equal(gapPairs(sug.plan.chapters.map((ch) => inspections[ch.fileIndex]?.tags?.track), sug.missingTracks, sug.method).length, 0);
  assert.deepEqual(
    rows.map((row) => row.title),
    Array.from({ length: 17 }, (_, i) => `Chapter ${i + 1}`),
  );
  assert.equal(rows.every((row) => row.included), true);
  assert.equal(outputFilename(sug.metadata.title, sug.metadata.author), "The Buried Giant - Kazuo Ishiguro.m4b");
  const built = imagesFromCover(sug.cover);
  assert.equal(built.images.length, 1);
  assert.equal(built.images[0]?.width, 500);
  assert.equal(otherImages(built.images, built.coverId).length, 0);

  const wide = png(1000, 400);
  const stray = await suggestBook(
    items.map((entry) => entry.path),
    inspections,
    [{ name: "banner.png", bytes: wide }],
  );
  const strayBuilt = imagesFromCover(stray.cover);
  const cover = strayBuilt.images.find((img) => img.id === strayBuilt.coverId);
  assert.equal(cover?.width, 500);
  const alts = otherImages(strayBuilt.images, strayBuilt.coverId);
  assert.equal(alts.length, 1);
  assert.equal(alts[0]?.width, 1000);
  assert.equal(alts[0]?.skipped, "not-chosen");
});

test("shown chapter never decreases and the title follows that number", () => {
  assert.equal(advanceChapter(0, 0), 1);
  assert.equal(advanceChapter(3, 1), 3);
  assert.equal(advanceChapter(3, 4), 5);
  const rows = [{ title: "Opening" }, { title: "Later" }];
  assert.equal(chapterTitle(rows, 1), "Opening");
  assert.equal(chapterTitle(rows, 2), "Later");
  assert.equal(chapterTitle(rows, advanceChapter(2, 0)), "Later");
  assert.equal(chapterTitle(rows, 0), "");
});

test("progress is two lines and does not swap on a timer", () => {
  assert.deepEqual(progressLines({ hasProgress: false, title: "Opening", n: 1, total: 6, pct: 0, eta: null }), {
    line1: "",
    line2: "Estimating time…",
  });
  assert.deepEqual(progressLines({ hasProgress: true, title: "Opening", n: 2, total: 6, pct: 42, eta: null }), {
    line1: "Working on Opening (2 of 6)",
    line2: "42% · Estimating time…",
  });
  assert.deepEqual(
    progressLines({ hasProgress: true, title: "Opening", n: 2, total: 6, pct: 42, eta: "About 7 min left" }),
    { line1: "Working on Opening (2 of 6)", line2: "42% · About 7 min left" },
  );
});

test("eta rounds up and a new value waits 5 seconds", () => {
  assert.equal(formatEta(0), "Less than a minute left");
  assert.equal(formatEta(59), "Less than a minute left");
  assert.equal(formatEta(60), "About 1 min left");
  assert.equal(formatEta(61), "About 2 min left");
  assert.equal(formatEta(7 * 60), "About 7 min left");
  assert.equal(formatEta(80 * 60), "About 1 h 20 min left");
  assert.equal(formatEta(2 * 60 * 60), "About 2 h left");
  let hold: EtaHold = { shown: null, candidate: null, since: null };
  hold = stableEta(hold, "About 7 min left", 0);
  assert.equal(hold.shown, "About 7 min left");
  hold = stableEta(hold, "About 6 min left", 1000);
  assert.equal(hold.shown, "About 7 min left");
  hold = stableEta(hold, "About 6 min left", 5999);
  assert.equal(hold.shown, "About 7 min left");
  hold = stableEta(hold, "About 6 min left", 6000);
  assert.equal(hold.shown, "About 6 min left");
  hold = stableEta(hold, "About 5 min left", 7000);
  hold = stableEta(hold, "About 4 min left", 8000);
  hold = stableEta(hold, "About 4 min left", 12999);
  assert.equal(hold.shown, "About 6 min left");
  hold = stableEta(hold, "About 4 min left", 13000);
  assert.equal(hold.shown, "About 4 min left");
});

test("dispose waits out the rest of the download minute", () => {
  assert.equal(disposeDelay(10_000, null), 0);
  assert.equal(disposeDelay(1_000, 1_000), 60_000);
  assert.equal(disposeDelay(31_000, 1_000), 30_000);
  assert.equal(disposeDelay(61_000, 1_000), 0);
});

test("sizes use decimal units", () => {
  assert.equal(formatBytes(354_717_128), "355 MB");
  assert.equal(formatBytes(1500), "1.5 KB");
  assert.equal(formatBytes(500), "500 B");
  assert.equal(formatBytes(2_500_000_000), "2.5 GB");
});

test("progress line contrast is at least 4.5:1 on the surface", () => {
  assert.ok(contrastRatio("#78716c", "#ffffff") >= 4.5);
  assert.ok(contrastRatio("#a1a1aa", "#17171a") >= 4.5);
});

test("no included chapter returns to the drop screen", () => {
  assert.equal(nextPhase([]), "empty");
  assert.equal(nextPhase([{ included: false }, { included: false }]), "empty");
  assert.equal(nextPhase([{ included: false }, { included: true }]), "ready");
});

test("slow note names other browsers only outside Chrome and Safari", () => {
  assert.equal(slowNote(true, "chrome", 60 * 60), undefined);
  assert.equal(slowNote(null, "other", 60 * 60), undefined);
  assert.equal(slowNote(false, "chrome", 60 * 60), "This may take a while on this computer.");
  assert.equal(slowNote(false, "safari", 60 * 60), "This may take a while on this computer.");
  assert.equal(slowNote(false, "other", 60 * 60), "This may take a while in this browser. Chrome or Safari is faster.");
  assert.equal(browserKind("Mozilla/5.0 Chrome/120.0.0 Safari/537.36"), "chrome");
  assert.equal(browserKind("Mozilla/5.0 (iPhone) CriOS/120.0.0 Mobile Safari/604.1"), "chrome");
  assert.equal(browserKind("Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15"), "safari");
  assert.equal(browserKind("Mozilla/5.0 Chrome/120.0.0 Safari/537.36 Edg/120.0.0"), "other");
  assert.equal(browserKind("Mozilla/5.0 Firefox/120.0"), "other");
});

test("CD1 and CD2 folders stay in disc order", async () => {
  const names = ["CD2/03.mp3", "CD1/02.mp3", "CD2/01.mp3", "CD1/03.mp3", "CD2/02.mp3", "CD1/01.mp3"];
  const items = names.map((path) => ({
    id: path,
    file: new File([new Uint8Array([1])], path.split("/").pop()!),
    path,
  }));
  const inspections = names.map(() => inspection());
  const sug = await suggestBook(items.map((entry) => entry.path), inspections, []);
  const rows = layoutDrop(items, inspections, sug);
  assert.equal(sug.method, "path");
  assert.deepEqual(
    rows.map((row) => row.path),
    ["CD1/01.mp3", "CD1/02.mp3", "CD1/03.mp3", "CD2/01.mp3", "CD2/02.mp3", "CD2/03.mp3"],
  );
  assert.equal(rows.length, 6);
  assert.equal(rows.every((row) => row.included), true);
});

test("two resets inside a minute dispose both books at their own times", () => {
  type Book = { id: string };
  const a: Book = { id: "a" };
  const b: Book = { id: "b" };
  const disposed: string[] = [];
  let held: Hold<Book>[] = [];
  const timers: { book: Book; at: number }[] = [];

  const reset = (book: Book, now: number, lastDownloadAt: number | null) => {
    const planned = holdBook(held, book, now, lastDownloadAt);
    if (planned.disposeNow) {
      disposed.push(planned.disposeNow.id);
      held = planned.held;
      return;
    }
    held = planned.held;
    timers.push({ book, at: planned.held.at(-1)!.at });
  };
  const tick = (now: number) => {
    for (const timer of timers.filter((item) => item.at <= now)) {
      held = releaseHeld(held, timer.book);
      disposed.push(timer.book.id);
    }
    for (let i = timers.length - 1; i >= 0; i--) {
      if (timers[i]!.at <= now) timers.splice(i, 1);
    }
  };

  reset(a, 1_000, 0);
  reset(b, 10_000, 5_000);
  assert.equal(timers.length, 2);
  assert.equal(timers[0]!.at, 60_000);
  assert.equal(timers[1]!.at, 65_000);
  assert.deepEqual(held.map((item) => item.book.id), ["a", "b"]);
  tick(60_000);
  assert.deepEqual(disposed, ["a"]);
  assert.deepEqual(held.map((item) => item.book.id), ["b"]);
  tick(65_000);
  assert.deepEqual(disposed, ["a", "b"]);
  assert.equal(held.length, 0);
});

test("a reset with no recent download disposes only the current book", () => {
  const earlier = { id: "earlier" };
  const current = { id: "current" };
  const held = holdBook([], earlier, 1_000, 0).held;
  const planned = holdBook(held, current, 20_000, null);
  assert.equal(planned.disposeNow, current);
  assert.deepEqual(
    planned.held.map((item) => item.book.id),
    ["earlier"],
  );
  assert.equal(planned.held[0]!.at, 60_000);
});

test("pagehide disposes every held book and the live one", () => {
  const a = { id: "a" };
  const b = { id: "b" };
  const live = { id: "live" };
  let held = holdBook([], a, 1_000, 0).held;
  held = holdBook(held, b, 10_000, 5_000).held;
  assert.deepEqual(
    releaseAllHeld(held, live).map((book) => book.id),
    ["a", "b", "live"],
  );
  assert.deepEqual(
    releaseAllHeld(held, a).map((book) => book.id),
    ["a", "b"],
  );
  assert.deepEqual(releaseAllHeld([], null), []);
});

test("orphan sweep runs once with no run id and ignores failure", async () => {
  const calls: unknown[][] = [];
  const gate = { started: false };
  const load = async () => ({
    async cleanupOrphans(...args: unknown[]) {
      calls.push(args);
      return [] as string[];
    },
  });
  await cleanupOnce(load, gate);
  await cleanupOnce(load, gate);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], []);
  assert.equal(gate.started, true);

  await cleanupOnce(async () => {
    throw new Error("load failed");
  }, { started: false });
  await cleanupOnce(
    async () => ({
      async cleanupOrphans() {
        throw new Error("sweep failed");
      },
    }),
    { started: false },
  );
});

test("a higher estimate waits 30 seconds and a new candidate restarts the clock", () => {
  let hold: EtaHold = { shown: null, candidate: null, since: null };
  hold = stableEta(hold, "About 7 min left", 0);
  hold = stableEta(hold, "About 8 min left", 0);
  assert.equal(hold.shown, "About 7 min left");
  hold = stableEta(hold, "About 8 min left", 5_000);
  assert.equal(hold.shown, "About 7 min left");
  hold = stableEta(hold, "About 8 min left", 29_000);
  assert.equal(hold.shown, "About 7 min left");
  hold = stableEta(hold, "About 8 min left", 30_000);
  assert.equal(hold.shown, "About 8 min left");

  hold = stableEta(hold, "About 9 min left", 31_000);
  hold = stableEta(hold, "About 10 min left", 40_000);
  assert.equal(hold.shown, "About 8 min left");
  hold = stableEta(hold, "About 10 min left", 69_000);
  assert.equal(hold.shown, "About 8 min left");
  hold = stableEta(hold, "About 10 min left", 70_000);
  assert.equal(hold.shown, "About 10 min left");

  hold = stableEta(hold, "Less than a minute left", 70_000);
  assert.equal(hold.shown, "About 10 min left");
  hold = stableEta(hold, "Less than a minute left", 75_000);
  assert.equal(hold.shown, "Less than a minute left");
});

test("a drag of one and a half rows moves two steps either way", () => {
  assert.equal(dragTarget(5, 72, 20), 7);
  assert.equal(dragTarget(5, -72, 20), 3);
  assert.equal(dragTarget(5, 0, 20), 5);
  assert.equal(dragTarget(0, -72, 20), 0);
  assert.equal(dragTarget(19, 72, 20), 19);
});

test("dragging by k pitches moves exactly k slots at 1280 and 390", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const css = fs.readFileSync(path.join(root, "src/styles.css"), "utf8");
  const rowsRule = css.match(/\.rows\s*\{[^}]*\}/)?.[0] ?? "";
  const rowRule = css.match(/\.row\s*\{[^}]*\}/)?.[0] ?? "";
  const gap = Number(rowsRule.match(/gap:\s*(\d+)px/)?.[1]);
  const height = Number(rowRule.match(/min-height:\s*(\d+)px/)?.[1]);
  const pitch = height + gap;
  assert.equal(pitch, 64);
  assert.equal(css.includes("@media (max-width: 390px)") && /@media \(max-width: 390px\)[\s\S]*\.row\s*\{[^}]*min-height/.test(css), false);
  for (const width of [1280, 390]) {
    const measured = rowPitch([0, pitch], [height], gap, width > 400 ? 0 : 0);
    assert.equal(measured, pitch);
    for (const k of [1, 3, 10]) {
      assert.equal(dragTarget(1, k * measured, 60, measured), 1 + k);
      assert.equal(dragTarget(20, -k * measured, 60, measured), 20 - k);
    }
  }
  assert.equal(rowPitch([10], [55], 9, 0), 64);
});

test("holding the pointer at the bottom of a 60-row list scrolls to index 40 or later", () => {
  const rows = 60;
  const pitch = 64;
  const rowHeight = 55;
  const gap = 9;
  const view = 456;
  const scrollHeight = rows * rowHeight + (rows - 1) * gap;
  const maxScroll = Math.max(0, scrollHeight - view);
  const boxTop = 80;
  const pointerY = boxTop + view;
  const startY = boxTop + 8;
  let scroll = 0;
  let to = 0;
  for (let frame = 0; frame < 500 && to < 40; frame++) {
    const step = autoScrollStep(pointerY, boxTop, view);
    assert.ok(step >= 8 && step <= 16);
    const next = Math.min(maxScroll, scroll + step);
    assert.ok(next > scroll);
    scroll = next;
    const dy = dragOffset(pointerY - startY, scroll, 0);
    to = dragTarget(0, dy, rows, pitch);
  }
  assert.ok(scroll > 0);
  assert.ok(to >= 40);
});

test("card max-width is 560px", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const css = fs.readFileSync(path.join(root, "src/styles.css"), "utf8");
  const block = css.match(/\.card\s*\{[^}]*\}/);
  assert.ok(block);
  assert.match(block[0], /max-width:\s*560px/);
  assert.match(block[0], /width:\s*min\(560px,\s*calc\(100vw - 48px\)\)/);
  const zone = css.match(/\.zone\s*\{[^}]*\}/);
  assert.ok(zone);
  assert.match(zone[0], /min-height:\s*260px/);
});

