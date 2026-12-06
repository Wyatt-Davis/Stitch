import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { foundChapterAt, progressLines } from "./format.ts";
import { titleAfterDrop, titleAfterMatch } from "./lookup.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const appSource = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");

function mp3(dir: string, name: string, seconds: number, tags: Record<string, string>): string {
  const file = path.join(dir, name);
  const meta = Object.entries(tags).flatMap(([key, value]) => ["-metadata", `${key}=${value}`]);
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", String(seconds), "-c:a", "libmp3lame", "-q:a", "9", ...meta, "-id3v2_version", "3", file,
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

test("an online match fills the title, a typed title stays, and a dropped match puts the tag title back", () => {
  const listing = { title: "The Buried Giant", origin: "audible" as const };
  assert.deepEqual(titleAfterMatch("tags", "[Saga 02] - The Buried Giant", listing), { title: "The Buried Giant", source: "audible" });
  assert.deepEqual(titleAfterMatch("none", "", listing), { title: "The Buried Giant", source: "audible" });
  assert.deepEqual(titleAfterMatch("user", "My Title", listing), { title: "My Title", source: "user" });
  assert.deepEqual(titleAfterMatch("tags", "Tag Title", { title: "Tag Title", origin: "markers" }), { title: "Tag Title", source: "tags" });
  assert.deepEqual(titleAfterMatch("tags", "Tag Title", { title: "Tag Title", origin: "audible", breaksOnly: true }), { title: "Tag Title", source: "tags" });
  assert.deepEqual(titleAfterMatch("tags", "Tag Title", { title: "  ", origin: "hoopla" }), { title: "Tag Title", source: "tags" });
  assert.deepEqual(titleAfterDrop("audible", "The Buried Giant", "[Saga 02] - The Buried Giant"), { title: "[Saga 02] - The Buried Giant", source: "tags" });
  assert.deepEqual(titleAfterDrop("user", "Mine", "Tag"), { title: "Mine", source: "user" });
});

test("the progress line names the found chapter at the current book time", () => {
  const found = [
    { title: "Opening Credits", startSeconds: 0 },
    { title: "Chapter 1", startSeconds: 20 },
    { title: "Part One", startSeconds: 978 },
    { title: "Chapter 2", startSeconds: 984 },
  ];
  assert.equal(foundChapterAt(found, 0), 0);
  assert.equal(foundChapterAt(found, 500), 1);
  assert.equal(foundChapterAt(found, 983.6), 3);
  assert.equal(foundChapterAt(found, 5000), 3);
  assert.equal(foundChapterAt([{ startSeconds: 10 }], 2), -1);
  const lines = progressLines({ hasProgress: true, title: found[1].title, n: 2, total: 4, pct: 12, eta: "3 min left" });
  assert.equal(lines.line1, "Working on Chapter 1 (2 of 4)");
  assert.match(appSource, /foundChapterAt\(runFound\.current, info\.decodedSeconds\)/);
});

test("the Ready card drops the file line and the added-names line, and the cover label is singular", () => {
  assert.equal(appSource.includes('className="filemeta'), false);
  assert.equal(appSource.includes("result.chapterNote ?"), false);
  assert.equal(appSource.includes(">Covers<"), false);
  assert.ok(appSource.includes('<p className="cap">Cover</p>'));
});

test("Slow-Horses-style tags take the listing's title and narrator, end to end", { timeout: 240_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix75-"));
  let searches = 0;
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/alt")) {
        await route.fulfill({ json: { editions: [] } });
        return;
      }
      searches += 1;
      if (url.searchParams.get("region") !== "us") {
        await route.fulfill({ json: { products: [] } });
        return;
      }
      await route.fulfill({
        json: { products: [{ asin: "B00RDN62Z4", title: "The Buried Giant", authors: ["Kazuo Ishiguro"], narrators: ["David Horovitch"], runtimeMin: 0.2 }] },
      });
    });
    await page.route("**/api.audnex.us/**", async (route) => {
      await route.fulfill({
        json: {
          runtimeLengthMs: 12_000,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters: [
            { title: "The Saxon Road", startOffsetMs: 0, lengthMs: 6_000 },
            { title: "The Hollow Hill", startOffsetMs: 6_000, lengthMs: 6_000 },
          ],
        },
      });
    });
    await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    await page.locator("h1.wordmark").waitFor();
    const tags = { album: "[Saga 02] - The Buried Giant", artist: "Kazuo Ishiguro", composer: "Narrator..........Jane Tagreader" };
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([
      mp3(dir, "Giant - CD 01.mp3", 6, { ...tags, title: "Giant - CD 01", track: "1" }),
      mp3(dir, "Giant - CD 02.mp3", 6, { ...tags, title: "Giant - CD 02", track: "2" }),
    ]);
    await page.locator("#book-title").waitFor({ timeout: 60_000 });
    await page.waitForFunction(() => (document.querySelector("#book-title") as HTMLInputElement | null)?.value === "The Buried Giant", null, { timeout: 60_000 });
    assert.equal(await page.locator("#book-author").inputValue(), "Kazuo Ishiguro");
    assert.equal(await page.locator("#book-narrator").inputValue(), "David Horovitch");

    await page.getByRole("button", { name: "Stitch It" }).click();
    await page.getByRole("heading", { name: "Ready" }).waitFor({ timeout: 180_000 });
    assert.equal(await page.locator(".summary-title").innerText(), "The Buried Giant");
    assert.match(await page.locator(".summary-meta").first().innerText(), /^Kazuo Ishiguro · [\d.]+ (?:B|KB|MB) · 2 chapters$/);
    const card = await page.locator(".success").innerText();
    assert.doesNotMatch(card, /\.m4b|published audiobook/);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download" }).click()]);
    assert.equal(download.suggestedFilename(), "The Buried Giant - Kazuo Ishiguro.m4b");
    const saved = path.join(dir, "book.m4b");
    await download.saveAs(saved);
    const bytes = readFileSync(saved);
    assert.equal(ilstText(bytes, Buffer.from([0xa9, 0x6e, 0x61, 0x6d])), "The Buried Giant");
    assert.equal(ilstText(bytes, Buffer.from([0xa9, 0x41, 0x52, 0x54])), "Kazuo Ishiguro");

    await page.getByRole("button", { name: "Start over" }).click();
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([
      mp3(dir, "Giant - CD 01.mp3", 6, { ...tags, title: "Giant - CD 01", track: "1" }),
      mp3(dir, "Giant - CD 02.mp3", 6, { ...tags, title: "Giant - CD 02", track: "2" }),
    ]);
    await page.waitForFunction(() => (document.querySelector("#book-title") as HTMLInputElement | null)?.value === "The Buried Giant", null, { timeout: 60_000 });
    const before = searches;
    await page.locator("#book-title").fill("The Buried Giant (My Copy)");
    await page.waitForTimeout(3_000);
    assert.ok(searches > before, "an edited title looks up again");
    assert.equal(await page.locator("#book-title").inputValue(), "The Buried Giant (My Copy)");
  } finally {
    await browser.close();
  }
});
