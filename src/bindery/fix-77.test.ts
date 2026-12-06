import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { cachedLookup, lookupBook, lookupCacheKey, rememberLookup, type LookupMatch } from "./lookup.ts";
import type { PausePoint, PauseWindow } from "./pauses.ts";

const auto = JSON.parse(readFileSync(new URL("../../FIX-74-fixtures/real-slowhorses-auto.json", import.meta.url), "utf8")) as {
  title: string;
  author: string;
  narrator: string;
  fileTitles: string[];
  fileDurations: number[];
  responses: Record<string, unknown>;
  pauses: string;
};

function recordedPauses(): PausePoint[] {
  let at = 0;
  return auto.pauses.split(",").map((pair) => {
    const [dt, d] = pair.split(":").map(Number);
    at += dt;
    return { t: at / 100, d: d / 100 };
  });
}

test("a same-narrator edition that fits is read only near its chapter starts and ends the search", async () => {
  const pauses = recordedPauses();
  const total = auto.fileDurations.reduce((sum, value) => sum + value, 0);
  const calls: PauseWindow[][] = [];
  const found = await lookupBook({
    title: auto.title,
    author: auto.author,
    narrator: auto.narrator,
    totalSeconds: total,
    fileDurations: auto.fileDurations,
    fileTitles: auto.fileTitles,
    sources: true,
    fetchImpl: async (input) => {
      const body = auto.responses[String(input)];
      return body === undefined ? new Response("", { status: 404 }) : Response.json(body);
    },
    detectPauses: async (windows) => {
      calls.push(windows.slice());
      return {
        pauses: pauses.filter((pause) => windows.some((window) => pause.t + 0.25 > window.start - 0.05 && pause.t + 0.25 - pause.d < window.end + 0.05)),
        decodedSeconds: 1,
      };
    },
  });
  assert.equal(found.match?.chapters.length, 23);
  assert.equal(found.match?.approximate, false);
  assert.equal(found.match?.narrator, "Sean Barrett");
  const scanned = calls.flat().reduce((sum, window) => sum + window.end - window.start, 0);
  assert.equal(calls.length, 1, "one narrow scan, no wide scan");
  assert.ok(scanned < total * 0.15, `scanned ${Math.round(scanned)} of ${Math.round(total)} s`);
});

test("a finished lookup is kept per title, author, and file lengths", () => {
  const data = new Map<string, string>();
  const store = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
  const match = { asin: "B00TEST001", title: "Sample", narrator: "Ada", chapters: [{ title: "One", startSeconds: 0 }] } as unknown as LookupMatch;
  const key = lookupCacheKey(" Sample ", "Ada Author", [60.004, 120]);
  assert.equal(cachedLookup(key, store), null);
  rememberLookup(key, match, store);
  assert.deepEqual(cachedLookup(lookupCacheKey("sample", "ada author", [60, 120]), store), match);
  assert.equal(cachedLookup(lookupCacheKey("Sample", "Ada Author", [120, 60]), store), null);
  assert.equal(cachedLookup(lookupCacheKey("Sample", "Other", [60, 120]), store), null);
  for (let index = 0; index < 50; index += 1) rememberLookup(lookupCacheKey(`Book ${index}`, "A", [index + 1]), match, store);
  assert.equal(cachedLookup(key, store), null, "old entries roll off");
  assert.ok(cachedLookup(lookupCacheKey("Book 49", "A", [50]), store));
  assert.equal(cachedLookup(key, null), null);
});

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

function mp3(dir: string, name: string, seconds: number, tags: Record<string, string>): string {
  const file = path.join(dir, name);
  const meta = Object.entries(tags).flatMap(([key, value]) => ["-metadata", `${key}=${value}`]);
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", String(seconds), "-c:a", "libmp3lame", "-q:a", "9", ...meta, "-id3v2_version", "3", file,
  ], { stdio: "ignore" });
  return file;
}

test("dropping the same book again uses the kept lookup and does not search", { timeout: 180_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.addInitScript(() => { (globalThis as { __STITCH_LOOKUP_CACHE__?: boolean }).__STITCH_LOOKUP_CACHE__ = true; });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix77-"));
  let searches = 0;
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/alt")) {
        await route.fulfill({ json: { editions: [] } });
        return;
      }
      searches += 1;
      await route.fulfill({
        json: url.searchParams.get("region") !== "us" ? { products: [] } : { products: [{ asin: "B00RDN62Z4", title: "The Buried Giant", authors: ["Kazuo Ishiguro"], narrators: ["David Horovitch"], runtimeMin: 0.2 }] },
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
    const tags = { album: "The Buried Giant", artist: "Kazuo Ishiguro" };
    const files = [mp3(dir, "Part 1.mp3", 6, { ...tags, track: "1" }), mp3(dir, "Part 2.mp3", 6, { ...tags, track: "2" })];
    for (const round of [0, 1]) {
      await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
      await page.locator("h1.wordmark").waitFor();
      const before = searches;
      await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(files);
      await page.locator(".lookup-line", { hasText: "Chapter names found on" }).waitFor({ timeout: 60_000 });
      if (round === 0) assert.ok(searches > before, "the first drop searches");
      else assert.equal(searches, before, "the second drop uses the kept lookup");
      assert.equal(await page.locator("#book-title").inputValue(), "The Buried Giant");
    }
  } finally {
    await browser.close();
  }
});
