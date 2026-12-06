import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { prepareBatchBook, type PrepDeps, type PrepInspection, type PrepSuggestion } from "./batch-prep.ts";
import { lookupCacheKey, type LookupBookOptions, type LookupMatch } from "./lookup.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

const files = [
  { file: new File([new Uint8Array(4)], "01.mp3"), path: "Series/Book 2/01.mp3" },
  { file: new File([new Uint8Array(4)], "02.mp3"), path: "Series/Book 2/02.mp3" },
  { file: new File([new Uint8Array(4)], "cover.jpg"), path: "Series/Book 2/cover.jpg" },
];

function match(over: Partial<LookupMatch> = {}): LookupMatch {
  return {
    asin: "B000000001",
    title: "Listed Title",
    narrator: "Listed Reader",
    authors: ["Listed Writer"],
    narrators: ["Listed Reader"],
    runtimeLengthMs: 1,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    shifted: false,
    fileCount: 2,
    chapters: [{ title: "One", startSeconds: 0 }, { title: "Two", startSeconds: 100 }],
    region: "us",
    origin: "audible",
    ...over,
  } as LookupMatch;
}

function deps(opts: { tagTitle?: string; author?: string; titles?: string[]; cached?: LookupMatch | null; found?: LookupMatch | null }) {
  const calls = { inspect: 0, lookups: [] as LookupBookOptions[], remembered: [] as [string, LookupMatch][] };
  const d: PrepDeps<PrepInspection, PrepSuggestion> = {
    inspect: async (list) => {
      calls.inspect += 1;
      assert.equal(list.length, 2, "only audio is read");
      return [{ rejected: false, durationEstimate: 100 }, { rejected: false, durationEstimate: 200 }];
    },
    suggest: async () => ({
      plan: { chapters: [{ fileIndex: 0, title: opts.titles?.[0] ?? "Chapter 1" }, { fileIndex: 1, title: opts.titles?.[1] ?? "Chapter 2" }] },
      missingTracks: [],
      method: "path",
      metadata: { title: opts.tagTitle ?? "Tag Title", author: opts.author ?? "Tag Writer" },
      credits: { author: opts.author ?? "Tag Writer", values: [opts.author ?? "Tag Writer"] },
    }),
    lookup: async (options) => {
      calls.lookups.push(options);
      return { match: opts.found ?? null };
    },
    detectPauses: () => async () => ({ pauses: [], decodedSeconds: 0 }),
    cached: () => opts.cached ?? null,
    remember: (key, value) => calls.remembered.push([key, value]),
  };
  return { d, calls };
}

test("a queued book is looked up right away and cached under the open book's key", async () => {
  const { d, calls } = deps({ found: match() });
  const prep = await prepareBatchBook(files, "Book 2", d);
  assert.equal(calls.lookups.length, 1);
  assert.equal(calls.lookups[0].title, "Tag Title");
  assert.deepEqual(calls.lookups[0].fileDurations, [100, 200]);
  assert.equal(calls.lookups[0].sources, true);
  assert.deepEqual(calls.remembered.map(([key]) => key), [lookupCacheKey("Tag Title", "Tag Writer", [100, 200])]);
  assert.deepEqual(prep, { title: "Listed Title", author: "Tag Writer", narrator: "Listed Reader", found: true, missed: false, position: 2 });
});

test("a cached match is reused without searching again", async () => {
  const { d, calls } = deps({ cached: match({ title: "Cached Title" }) });
  const prep = await prepareBatchBook(files, "Book 2", d);
  assert.equal(calls.lookups.length, 0);
  assert.equal(calls.remembered.length, 0);
  assert.equal(prep.title, "Cached Title");
  assert.equal(prep.found, true);
});

test("a book with no tag title searches with its folder name, the title the open book gets", async () => {
  const { d, calls } = deps({ tagTitle: "", author: "", found: match() });
  const prep = await prepareBatchBook(files, "[Series 02] - Book Two", d);
  assert.equal(calls.lookups[0].title, "Book Two");
  assert.deepEqual(calls.remembered.map(([key]) => key), [lookupCacheKey("Book Two", "", [100, 200])]);
  assert.equal(prep.author, "Listed Writer");
});

test("a pause-only result is not cached and keeps the tag details", async () => {
  const { d, calls } = deps({ found: match({ breaksOnly: true }) });
  const prep = await prepareBatchBook(files, "Book 2", d);
  assert.equal(calls.remembered.length, 0);
  assert.deepEqual(prep, { title: "Tag Title", author: "Tag Writer", narrator: "", found: false, missed: true, position: 2 });
});

test("a book whose files already have real chapter names is not searched", async () => {
  const { d, calls } = deps({ titles: ["The Arrival", "The Departure"] });
  const prep = await prepareBatchBook(files, "Book 2", d);
  assert.equal(calls.lookups.length, 0);
  assert.equal(prep.found, false);
  assert.equal(prep.title, "Tag Title");
});

test("batch books open one at a time with the single-book settings, and edits stay with their book", { timeout: 180_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-81-"));
  for (const book of ["Book 1", "Book 2"]) {
    mkdirSync(path.join(dir, "Series", book), { recursive: true });
    for (const n of ["01", "02"]) {
      execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "2", "-c:a", "libmp3lame", "-q:a", "9", "-metadata", `album=Sample ${book}`, "-metadata", "artist=Ada Author", path.join(dir, "Series", book, `${n}.mp3`)], { stdio: "ignore" });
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
    // Names and people fill in before anything is opened or started.
    await page.locator(".batch-title", { hasText: "Sample Book 2" }).waitFor({ timeout: 30_000 });
    assert.equal(await page.locator(".batch-open").count(), 0);
    const toggles = page.locator(".batch-toggle");
    await toggles.nth(0).click();
    await page.locator(".batch-open #book-title").waitFor({ timeout: 30_000 });
    assert.equal(await page.locator(".batch-open .row").count(), 2);
    assert.equal(await page.locator("main.card").count(), 0);
    await page.locator("#book-title").fill("Edited Title");
    await toggles.nth(1).click();
    await page.waitForFunction(() => (document.querySelector<HTMLInputElement>("#book-title")?.value ?? "") === "Sample Book 2", undefined, { timeout: 30_000 });
    assert.equal(await page.locator(".batch-open").count(), 1);
    assert.equal(await page.locator('.batch-toggle[aria-expanded="true"]').count(), 1);
    assert.equal(await toggles.nth(1).getAttribute("aria-expanded"), "true");
    assert.equal(await page.locator(".batch-title").first().innerText(), "Edited Title");
    await toggles.nth(0).click();
    await page.waitForFunction(() => (document.querySelector<HTMLInputElement>("#book-title")?.value ?? "") === "Edited Title", undefined, { timeout: 30_000 });
    await toggles.nth(0).click();
    await page.locator(".batch-open").waitFor({ state: "detached" });
    assert.equal(await page.locator('.batch-toggle[aria-expanded="true"]').count(), 0);
  } finally {
    await browser.close();
  }
});
