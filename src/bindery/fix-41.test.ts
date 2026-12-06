import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import type { InspectResult } from "../../packages/engine/src/inspect.ts";
import { outputFilename } from "../../packages/engine/src/ingest.ts";
import { suggestBook } from "../../packages/engine/src/plan.ts";
import { lookupBook, sameBookTitle, type RelayProduct, type RemoteChapters } from "./lookup.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

function inspection(): InspectResult {
  return {
    rejected: false,
    durationEstimate: 60,
    expectedDurationSeconds: 60,
    tags: null,
    mpeg: null,
    size: 1000,
    ms: 1,
  };
}

function mp3(name: string, seconds: number): string {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix41-"));
  const file = path.join(dir, name);
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", String(seconds), "-c:a", "libmp3lame", "-q:a", "9", file,
  ], { stdio: "ignore" });
  return file;
}

function ilstText(bytes: Buffer, key: Buffer): string | null {
  for (let i = 0; i <= bytes.length - 24; i++) {
    if (!bytes.subarray(i, i + 4).equals(key)) continue;
    if (bytes.toString("ascii", i + 8, i + 12) !== "data") continue;
    const dataSize = bytes.readUInt32BE(i + 4);
    if (dataSize < 16 || i + 4 + dataSize > bytes.length) continue;
    return bytes.subarray(i + 20, i + 4 + dataSize).toString("utf8");
  }
  return null;
}

test("a catalog minute that is one low still reaches the exact edition", async () => {
  const durations = Array.from({ length: 46 }, () => 390);
  durations[45] = 17940.51 - 390 * 45;
  const total = durations.reduce((sum, n) => sum + n, 0);
  assert.equal(total, 17940.51);
  let at = 0;
  const chapters = durations.map((seconds, index) => {
    const startOffsetMs = Math.round(at * 1000);
    const lengthMs = Math.round(seconds * 1000);
    at += seconds;
    return { title: `Kapitel ${index + 1}`, startOffsetMs, lengthMs };
  });
  const remote: RemoteChapters = {
    runtimeLengthMs: 17_940_505,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters,
  };
  const product: RelayProduct = {
    asin: "B00TLZ1YVY",
    title: "Der Vorleser",
    authors: ["Bernhard Schlink"],
    narrators: ["Frank Arnold"],
    runtimeMin: 298,
  };
  const found = await lookupBook({
    title: "Der Vorleser",
    author: "Bernhard Schlink",
    totalSeconds: total,
    fileDurations: durations,
    fetchImpl: async (input) => {
      const url = String(input);
      if (url.includes("audnex")) return Response.json(remote);
      return Response.json({ products: [product] });
    },
  });
  assert.equal(found.match?.adjusted, undefined);
  assert.equal(found.match?.asin, "B00TLZ1YVY");
  assert.equal(found.match?.chapters.length, 46);
  assert.deepEqual(
    found.match?.chapters.map((chapter) => chapter.startSeconds),
    chapters.map((chapter) => chapter.startOffsetMs / 1000),
  );
});

test("a wrapped tag-less folder uses the inner Title - Author name", async () => {
  const names = [
    "wrap/The Hobbit - J.R.R. Tolkien/01.mp3",
    "wrap/The Hobbit - J.R.R. Tolkien/02.mp3",
  ];
  const sug = await suggestBook(names, names.map(() => inspection()), []);
  assert.equal(sug.metadata.title, "The Hobbit");
  assert.equal(sug.metadata.author, "J.R.R. Tolkien");
});

test("a series subtitle still names the book, and a colon title does not", async () => {
  assert.equal(sameBookTitle("Dune", "Dune", "Book One in the Dune Chronicles"), true);
  assert.equal(sameBookTitle("Dune", "Dune: The Road to Dune", ""), false);
  const fetched: string[] = [];
  const found = await lookupBook({
    title: "Dune",
    author: "Frank Herbert",
    totalSeconds: 22 * 60,
    fileDurations: [440, 440, 440],
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) {
        const asin = decodeURIComponent(url.pathname.split("/").filter(Boolean)[1] ?? "");
        fetched.push(asin);
        return Response.json({
          runtimeLengthMs: (asin === "B002V1OF70" ? 1262 : 878) * 60 * 1000,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters: Array.from({ length: 8 }, (_, index) => ({
            title: `Chapter ${index + 1}`,
            startOffsetMs: index * 60_000,
            lengthMs: 60_000,
          })),
        } satisfies RemoteChapters);
      }
      const region = url.searchParams.get("region");
      const products: RelayProduct[] = region === "us"
        ? [{
          asin: "B002V1OF70",
          title: "Dune",
          subtitle: "Book One in the Dune Chronicles",
          authors: ["Frank Herbert"],
          narrators: ["Scott Brick"],
          runtimeMin: 1262,
        }]
        : region === "uk"
          ? [{
            asin: "B09M4BJSH8",
            title: "Dune: The Road to Dune",
            authors: ["Frank Herbert"],
            narrators: ["Scott Brick"],
            runtimeMin: 878,
          }]
          : [];
      return Response.json({ products });
    },
  });
  assert.equal(found.match, null);
  assert.equal(found.failure, "misaligned");
  assert.equal(fetched[0], "B002V1OF70");
  const app = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  assert.match(app, /Found the book, but its chapters didn't line up with your files\./);
});

test("an empty title is Untitled.m4b", () => {
  assert.equal(outputFilename("Untitled"), "Untitled.m4b");
  assert.equal(outputFilename("Untitled", "Ada Author"), "Untitled - Ada Author.m4b");
});

test("warning text stays inside the row at 320, 390, and 1280", { timeout: 180_000 }, async () => {
  const whole = mp3("01.mp3", 2);
  const cut = path.join(path.dirname(whole), "02.mp3");
  writeFileSync(cut, readFileSync(whole).subarray(0, Math.max(64, readFileSync(whole).length - 80)));
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 320, height: 800 } });
  try {
    await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    await page.locator("h1.wordmark").waitFor();
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([whole, cut]);
    await page.locator(".cut-line").waitFor({ timeout: 60_000 });
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const overflow = await page.evaluate(() => {
        const rows = [...document.querySelectorAll<HTMLElement>(".row")];
        const bad: string[] = [];
        rows.forEach((row, index) => {
          const bottom = row.getBoundingClientRect().bottom;
          let max = bottom;
          for (const el of row.querySelectorAll<HTMLElement>("*")) {
            max = Math.max(max, el.getBoundingClientRect().bottom);
          }
          if (max > bottom + 0.5) bad.push(`${index}:${(max - bottom).toFixed(1)}`);
          const next = rows[index + 1];
          if (next && bottom > next.getBoundingClientRect().top + 0.5) bad.push(`overlap ${index}`);
        });
        return bad;
      });
      assert.deepEqual(overflow, [], `width ${width}`);
    }
  } finally {
    await browser.close();
  }
});

test("an empty Title still stitches Untitled.m4b", { timeout: 180_000 }, async () => {
  const files = [mp3("01.mp3", 1), mp3("02.mp3", 1)];
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage();
  try {
    await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    await page.locator("h1.wordmark").waitFor();
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(files);
    await page.locator("#book-title").waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill("");
    await page.getByRole("button", { name: "Stitch It" }).click();
    await page.getByRole("button", { name: "Download" }).waitFor({ timeout: 180_000 });
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 30_000 }),
      page.getByRole("button", { name: "Download" }).click(),
    ]);
    assert.equal(download.suggestedFilename(), "Untitled.m4b");
    const saved = path.join(tmpdir(), `fix41-${Date.now()}.m4b`);
    await download.saveAs(saved);
    const title = ilstText(readFileSync(saved), Buffer.from([0xa9, 0x6e, 0x61, 0x6d]));
    assert.equal(title, "Untitled");
  } finally {
    await browser.close();
  }
});
