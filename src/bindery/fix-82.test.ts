import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { BatchUndo, batchSearchState, sameOrder, seriesPosition, seriesPositionFromText, sortBySeries } from "./batch.ts";
import { prepareBatchBook, type PrepDeps, type PrepInspection, type PrepSuggestion } from "./batch-prep.ts";
import type { LookupMatch } from "./lookup.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

test("a series place is read from common folder and title shapes", () => {
  assert.equal(seriesPositionFromText("[Series 03] - Title"), 3);
  assert.equal(seriesPositionFromText("Saga, Book 2: Title"), 2);
  assert.equal(seriesPositionFromText("Saga Vol. 4"), 4);
  assert.equal(seriesPositionFromText("Saga #5"), 5);
  assert.equal(seriesPositionFromText("07 - Title"), 7);
  assert.equal(seriesPositionFromText("Saga 2.5 - Title"), 2.5);
  assert.equal(seriesPositionFromText("Writer - Saga 6 - Title"), 6);
  assert.equal(seriesPositionFromText("Title"), null);
  assert.equal(seriesPositionFromText("Title (2019)"), null);
  assert.equal(seriesPositionFromText(""), null);
  assert.equal(seriesPosition([null, "Title", "Book 9"]), 9);
});

test("books with a known place sort by it; the rest follow in name order", () => {
  const books = [
    { id: "a", label: "Zeta" },
    { id: "b", label: "Book 10", position: 10 },
    { id: "c", label: "Alpha" },
    { id: "d", label: "Other", position: 2 },
    { id: "e", label: "Book 2", position: 2 },
  ];
  assert.deepEqual(sortBySeries(books).map((book) => book.id), ["e", "d", "b", "c", "a"]);
  assert.equal(sameOrder(books, [...books]), true);
  assert.equal(sameOrder(books, sortBySeries(books)), false);
});

test("row state: Searching while looked up, nothing once found or before its turn, Not found otherwise", () => {
  assert.equal(batchSearchState({ prep: "pending" }, null), "");
  assert.equal(batchSearchState({ prep: "looking" }, null), "Searching");
  assert.equal(batchSearchState({ prep: "done", missed: false }, null), "");
  assert.equal(batchSearchState({ prep: "done", missed: true }, null), "Not found");
  assert.equal(batchSearchState({ prep: "done", missed: true }, "looking"), "Searching");
  assert.equal(batchSearchState({ prep: "done", missed: true }, "found"), "");
  assert.equal(batchSearchState({ prep: "done", missed: false }, "miss"), "Not found");
  assert.equal(batchSearchState({ prep: "done", missed: true }, "idle"), "Not found");
});

test("batch undo returns the newest change first and drops the oldest past its limit", () => {
  const undo = new BatchUndo<number>(2);
  assert.deepEqual(undo.push(1), []);
  assert.deepEqual(undo.push(2), []);
  assert.deepEqual(undo.push(3), [1]);
  assert.equal(undo.size, 2);
  assert.equal(undo.pop(), 3);
  assert.deepEqual(undo.clear(), [2]);
  assert.equal(undo.pop(), undefined);
});

function prepDeps(over: Partial<PrepDeps<PrepInspection, PrepSuggestion>> = {}, found: LookupMatch | null = null) {
  const d: PrepDeps<PrepInspection, PrepSuggestion> = {
    inspect: async () => [{ rejected: false, durationEstimate: 100, tags: { album: "Saga Book 4" } } as PrepInspection],
    suggest: async () => ({
      plan: { chapters: [{ fileIndex: 0, title: "Chapter 1" }] },
      missingTracks: [],
      method: "path",
      metadata: { title: "Plain Title", author: "Tag Writer" },
      credits: { author: "Tag Writer", values: ["Tag Writer"] },
    }),
    lookup: async () => ({ match: found }),
    detectPauses: () => async () => ({ pauses: [], decodedSeconds: 0 }),
    cached: () => null,
    remember: () => {},
    ...over,
  };
  return d;
}

const one = [{ file: new File([new Uint8Array(4)], "01.mp3"), path: "Folder/01.mp3" }];
const listing = { asin: "B000000009", title: "Plain Title", narrator: "", chapters: [{ title: "One", startSeconds: 0 }], region: "us", fileCount: 1 } as unknown as LookupMatch;

test("prep takes the listing's series place first, then the tags or folder name", async () => {
  const listed = await prepareBatchBook(one, "Folder", prepDeps({ seriesPosition: async () => 3 }, listing));
  assert.equal(listed.position, 3);
  const tagged = await prepareBatchBook(one, "Folder", prepDeps({ seriesPosition: async () => null }, listing));
  assert.equal(tagged.position, 4);
  const missed = await prepareBatchBook(one, "Saga 01 - Folder", prepDeps({}, null));
  assert.equal(missed.missed, true);
  assert.equal(missed.position, 1);
});

test("batch rows: series order, state, left arrow, undo, and the open book's layout", { timeout: 180_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-82-"));
  // Folder names say nothing; the tags give the series order.
  for (const [folder, album] of [["Alpha", "Saga Book 2"], ["Beta", "Saga Book 1"]]) {
    mkdirSync(path.join(dir, "Series", folder), { recursive: true });
    for (const n of ["01", "02"]) {
      execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "2", "-c:a", "libmp3lame", "-q:a", "9", "-metadata", `album=${album}`, "-metadata", "artist=Ada Author", path.join(dir, "Series", folder, `${n}.mp3`)], { stdio: "ignore" });
    }
  }
  const browser = await chromium.launch({ executablePath: chrome });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    await page.route("**/*", (route) => (route.request().url().startsWith("http://127.0.0.1:8080") ? route.continue() : route.fulfill({ status: 404, body: "" })));
    await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    await page.locator(".zone").waitFor();
    const input = page.locator("input[data-batch]");
    await input.evaluate((el) => el.setAttribute("webkitdirectory", ""));
    await input.setInputFiles(path.join(dir, "Series"));
    await page.waitForFunction(() => {
      const titles = [...document.querySelectorAll(".batch-title")].map((el) => el.textContent);
      return titles.length === 2 && titles[0] === "Saga Book 1" && titles[1] === "Saga Book 2";
    }, undefined, { timeout: 30_000 });
    assert.equal(await page.getByText("Waiting").count(), 0);
    assert.equal(await page.locator(".batch-icon", { hasText: /[↑↓]/ }).count(), 0);
    const arrow = await page.locator(".batch-toggle").first().evaluate((el) => {
      const before = getComputedStyle(el, "::before");
      return { content: before.content, left: before.left, after: getComputedStyle(el, "::after").content };
    });
    assert.equal(arrow.left, "3px");
    assert.notEqual(arrow.content, "none");
    assert.equal(await page.locator(".batch-undo").count(), 0);

    // The open book: chapter-name line on top in place of the Chapters header; Add more files at the bottom.
    await page.locator(".batch-toggle").first().click();
    await page.locator(".batch-open #book-title").waitFor({ timeout: 30_000 });
    await page.locator(".batch-body.opening").waitFor({ state: "detached" });
    assert.equal(await page.locator(".batch-open .section-head").isVisible(), false);
    const box = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
    const line = await box(".batch-open .lookup-line");
    const firstRow = await box(".batch-open .row");
    const lastRow = (await page.locator(".batch-open .row").last().boundingBox())!;
    const add = (await page.locator(".batch-open .list-toolbar > .text-btn", { hasText: "+ Add more files" }).boundingBox())!;
    assert.ok(line.y + line.height <= firstRow.y, "the chapter-name line heads the list");
    assert.ok(add.y >= lastRow.y + lastRow.height, "Add more files sits below the chapters");
    // The single book keeps its layout.
    assert.match(await page.evaluate(() => getComputedStyle(document.querySelector(".batch-open .list-block")!).display), /flex/);
    assert.equal(await page.locator(".batch-body").count(), 1);
    await page.locator(".batch-toggle").first().click();
    assert.equal(await page.locator(".batch-body.closing").count(), 1, "closing slides shut first");
    await page.locator(".batch-open").waitFor({ state: "detached" });

    // Remove, then Undo brings it back in its place.
    await page.getByRole("button", { name: "Remove Saga Book 1" }).click();
    assert.equal(await page.locator(".batch-title").count(), 1);
    await page.locator(".batch-undo", { hasText: "Undo" }).click();
    await page.waitForFunction(() => [...document.querySelectorAll(".batch-title")].map((el) => el.textContent).join("|") === "Saga Book 1|Saga Book 2");
    assert.equal(await page.locator(".batch-undo").count(), 0);
  } finally {
    await browser.close();
  }
});
