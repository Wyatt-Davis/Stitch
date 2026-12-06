import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import {
  FILE_CHAPTER_LINE,
  NAMES_UNREACHABLE_LINE,
  PAUSE_BREAKS_LINE,
  RECORDING_PAUSE_LINE,
  showsOnlineNames,
  type LookupMatch,
  type RelayProduct,
  type RemoteChapters,
} from "./lookup.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const BOOK = "Sample Book";
const AUTHOR = "Ada Author";
const WRONG = "(wrong chapter names?)";

function baseMatch(extra: Partial<LookupMatch> = {}): LookupMatch {
  return {
    asin: "B00SAMPLE1",
    title: BOOK,
    narrator: "Narrator",
    runtimeLengthMs: 60_000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    shifted: false,
    fileCount: 2,
    chapters: [{ title: "The Saxon Road", startSeconds: 0 }],
    region: "us",
    ...extra,
  };
}

test("showsOnlineNames is true only for online chapter titles", () => {
  for (const origin of ["audible", "hoopla", "musicbrainz"] as const) {
    assert.equal(showsOnlineNames(baseMatch({ origin })), true, origin);
  }
  assert.equal(showsOnlineNames(baseMatch()), true);
  assert.equal(showsOnlineNames(baseMatch({ origin: "files" })), false);
  assert.equal(showsOnlineNames(baseMatch({ origin: "recording" })), false);
  assert.equal(showsOnlineNames(baseMatch({ breaksOnly: true })), false);
  assert.equal(showsOnlineNames(baseMatch({ origin: "audible", breaksOnly: true })), false);
  assert.equal(showsOnlineNames(baseMatch({ origin: "files", offerBreaks: true })), false);
  assert.equal(showsOnlineNames(null), false);
  assert.equal(showsOnlineNames(undefined), false);
});

function mp3(dir: string, name: string, seconds: number): string {
  const file = path.join(dir, name);
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", String(seconds), "-c:a", "libmp3lame", "-q:a", "9", file,
  ], { stdio: "ignore" });
  return file;
}

function tone(dir: string, name: string, seconds: number, gaps: readonly (readonly [number, number])[]): string {
  const file = path.join(dir, name);
  const enable = gaps.length > 0 ? gaps.map(([start, end]) => `between(t,${start},${end})`).join("+") : "0";
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", `sine=frequency=220:sample_rate=8000:duration=${seconds}`,
    "-af", `volume=0:enable='${enable}'`,
    "-c:a", "libmp3lame", "-b:a", "24k", file,
  ], { stdio: "ignore" });
  return file;
}

function product(asin: string, runtimeSec: number, narrator = "Narrator"): RelayProduct {
  return { asin, title: BOOK, authors: [AUTHOR], narrators: [narrator], runtimeMin: runtimeSec / 60 };
}

function listed(runtimeSec: number, titles: readonly string[], starts: readonly number[]): RemoteChapters {
  return {
    runtimeLengthMs: Math.round(runtimeSec * 1000),
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: titles.map((title, index) => {
      const start = starts[index] ?? 0;
      const end = starts[index + 1] ?? runtimeSec;
      return { title, startOffsetMs: Math.round(start * 1000), lengthMs: Math.max(6_000, Math.round((end - start) * 1000)) };
    }),
  };
}

async function open(page: Page) {
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
}

async function drop(page: Page, files: string[]) {
  await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(files);
  await page.locator("#book-title").waitFor({ timeout: 60_000 });
  await page.locator("#book-title").fill(BOOK);
  await page.locator("#book-author").fill(AUTHOR);
}

async function wrongCount(page: Page) {
  return page.getByRole("button", { name: WRONG }).count();
}

async function openWrongNames(page: Page) {
  assert.equal(await wrongCount(page), 1);
  await page.getByRole("button", { name: WRONG }).click();
  await page.locator(".lookup-form input").waitFor();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.locator(".lookup-form").waitFor({ state: "hidden" });
}

test("file names hide the wrong-names button until a pasted link supplies names", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix64-files-"));
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/alt")) {
        await route.fulfill({ json: { editions: [] } });
        return;
      }
      const region = url.searchParams.get("region");
      await route.fulfill({
        json: { products: region === "us" ? [product("B00NOMATCH1", 12)] : [] },
      });
    });
    await page.route("**/api.audnex.us/**", (route) => {
      const url = route.request().url();
      if (url.includes("B00SAMPLE1")) {
        return route.fulfill({ json: listed(12, ["The Saxon Road", "The Hollow Hill"], [0, 6]) });
      }
      return route.fulfill({
        json: listed(12, ["North Hall", "South Hall", "East Hall", "West Hall", "Far Hall"], [0, 0.4, 0.8, 1.2, 1.6]),
      });
    });
    await open(page);
    await drop(page, [tone(dir, "Part 01.mp3", 6, []), tone(dir, "Part 02.mp3", 6, [])]);
    await page.getByText(FILE_CHAPTER_LINE).waitFor({ timeout: 20_000 });
    assert.equal(await wrongCount(page), 0);
    assert.equal(await page.getByRole("button", { name: "Add a link" }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "Split at silences" }).count(), 0);
    await page.getByRole("button", { name: "Add a link" }).click();
    await page.locator(".lookup-form input").fill("https://www.audible.com/pd/B00SAMPLE1");
    await page.getByRole("button", { name: "Use this link" }).click();
    await page.getByRole("button", { name: WRONG }).waitFor({ timeout: 20_000 });
    assert.match(await page.locator(".lookup-line").innerText(), /Chapter names found on Audible/);
    await openWrongNames(page);
  } finally {
    await browser.close();
  }
});

test("a long file-name fallback and pause placement hide the wrong-names button", { timeout: 180_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix64-long-"));
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", (route) => route.fulfill({ json: { products: [], editions: [] } }));
    await page.route("**/api.audnex.us/**", (route) => route.fulfill({ json: {} }));
    await open(page);
    const seconds = 2500;
    await drop(page, [0, 1, 2].map((index) => tone(dir, `Part 0${index + 1}.mp3`, seconds, [])));
    await page.getByText(FILE_CHAPTER_LINE).waitFor({ timeout: 20_000 });
    assert.equal(await wrongCount(page), 0);
    assert.equal(await page.getByRole("button", { name: "Split at silences" }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "Add a link" }).count(), 1);
    await page.getByRole("button", { name: "Split at silences" }).click();
    await page.getByText(RECORDING_PAUSE_LINE).waitFor({ timeout: 120_000 });
    assert.equal(await wrongCount(page), 0);
    await page.getByRole("button", { name: "Add a link" }).click();
    await page.locator(".lookup-form input").waitFor();
  } finally {
    await browser.close();
  }
});

test("the no-names line has add-a-link and try-again without the wrong-names button", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix64-miss-"));
  const mode: { kind: "plain" | "unreachable" } = { kind: "plain" };
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/alt")) {
        await route.fulfill({ json: { editions: [] } });
        return;
      }
      const region = url.searchParams.get("region");
      const products = mode.kind === "plain"
        ? []
        : region === "us"
          ? [product("B00FAIL0001", 60, "Narrator A")]
          : region === "uk"
            ? [product("B00GENRIC1", 60, "Narrator B")]
            : [];
      await route.fulfill({ json: { products } });
    });
    await page.route("**/api.audnex.us/**", async (route) => {
      const url = route.request().url();
      if (mode.kind === "unreachable" && url.includes("B00FAIL0001")) {
        await route.fulfill({ status: 503, body: "no" });
        return;
      }
      const runtime = mode.kind === "plain" ? 12 : 60;
      const starts = mode.kind === "plain" ? [0, 6] : [0, 30];
      await route.fulfill({ json: listed(runtime, ["Chapter 1", "Chapter 2"], starts) });
    });
    await open(page);
    await drop(page, [mp3(dir, "Chapter 1.mp3", 6), mp3(dir, "Chapter 2.mp3", 6)]);
    await page.getByText(PAUSE_BREAKS_LINE).waitFor({ timeout: 20_000 });
    assert.equal(await wrongCount(page), 0);
    assert.equal(await page.getByText(NAMES_UNREACHABLE_LINE).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Try again" }).count(), 0);
    await page.getByRole("button", { name: "Add a link" }).click();
    await page.locator(".lookup-form input").waitFor();
    await page.getByRole("button", { name: "Cancel" }).click();

    mode.kind = "unreachable";
    await page.reload({ waitUntil: "domcontentloaded" });
    await drop(page, [
      tone(dir, "Part 01.mp3", 15, []),
      tone(dir, "Part 02.mp3", 15, []),
      tone(dir, "Part 03.mp3", 15, [[0, 3]]),
      tone(dir, "Part 04.mp3", 15, []),
    ]);
    await page.getByText(PAUSE_BREAKS_LINE).waitFor({ timeout: 20_000 });
    assert.equal(await wrongCount(page), 0);
    assert.equal(await page.getByText(NAMES_UNREACHABLE_LINE).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Try again" }).count(), 0);
    await page.getByRole("button", { name: "Add a link" }).click();
    await page.locator(".lookup-form input").waitFor();
  } finally {
    await browser.close();
  }
});

test("online chapter names keep the wrong-names button", { timeout: 180_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix64-online-"));
  const mode: { kind: "exact" | "borrowed" | "timing" | "count" | "hoopla" } = { kind: "exact" };
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/alt")) {
        await route.fulfill({
          json: {
            editions: mode.kind === "hoopla" ? [{
              source: "hoopla",
              id: "12009368",
              url: "https://www.hoopladigital.com/title/12009368",
              title: BOOK,
              authors: [AUTHOR],
              narrators: ["Narrator"],
              chapters: [
                { title: "The Saxon Road", start: 0, duration: 6 },
                { title: "The Hollow Hill", start: 6, duration: 6 },
              ],
            }] : [],
          },
        });
        return;
      }
      const region = url.searchParams.get("region");
      let products: RelayProduct[] = [];
      if (mode.kind === "exact" && region === "us") products = [product("B00SAMPLE1", 12)];
      if (mode.kind === "borrowed" && region === "us") products = [product("B00GENRIC1", 12, "Narrator A")];
      if (mode.kind === "borrowed" && region === "uk") products = [product("B00DESCR01", 12, "Narrator B")];
      if (mode.kind === "timing" && region === "us") products = [product("B00TIMING1", 60)];
      if (mode.kind === "count" && region === "us") products = [product("B00COUNT01", 180 * 60)];
      await route.fulfill({ json: { products } });
    });
    await page.route("**/api.audnex.us/**", async (route) => {
      const url = route.request().url();
      if (mode.kind === "exact") {
        await route.fulfill({ json: listed(12, ["The Saxon Road", "The Hollow Hill"], [0, 6]) });
        return;
      }
      if (mode.kind === "borrowed") {
        const descriptive = url.includes("B00DESCR01");
        await route.fulfill({
          json: listed(12, descriptive ? ["The Saxon Road", "The Hollow Hill"] : ["Chapter 1", "Chapter 2"], [0, 6]),
        });
        return;
      }
      if (mode.kind === "timing") {
        await route.fulfill({ json: listed(60, ["The Saxon Road", "The Hollow Hill"], [0, 40]) });
        return;
      }
      await route.fulfill({
        json: listed(180 * 60, ["The Saxon Road", "The Hollow Hill"], [0, 90 * 60]),
      });
    });
    await open(page);
    await drop(page, [mp3(dir, "Part 01.mp3", 6), mp3(dir, "Part 02.mp3", 6)]);
    await page.getByText("Chapter names found on Audible.").waitFor({ timeout: 20_000 });
    assert.equal((await page.locator(".lookup-line").innerText()).includes("another edition"), false);
    await openWrongNames(page);

    mode.kind = "borrowed";
    await page.reload({ waitUntil: "domcontentloaded" });
    await drop(page, [mp3(dir, "Part 01.mp3", 6), mp3(dir, "Part 02.mp3", 6)]);
    await page.locator(".lookup-line").getByText("(from another edition).").waitFor({ timeout: 20_000 });
    assert.match(await page.locator(".lookup-line").innerText(), /Chapter names found on Audible \(from another edition\)\./);
    await openWrongNames(page);

    mode.kind = "timing";
    await page.reload({ waitUntil: "domcontentloaded" });
    await drop(page, [
      tone(dir, "Part 01.mp3", 20, []),
      tone(dir, "Part 02.mp3", 20, []),
      tone(dir, "Part 03.mp3", 20, [[0, 3]]),
    ]);
    await page.getByText("Chapter names found on Audible.").waitFor({ timeout: 20_000 });
    await page.locator(".name", { hasText: "The Hollow Hill" }).waitFor({ timeout: 10_000 });
    await openWrongNames(page);

    mode.kind = "count";
    await page.reload({ waitUntil: "domcontentloaded" });
    await drop(page, [tone(dir, "Part 01.mp3", 90, [[20, 21], [45, 48], [70, 71]])]);
    await page.getByText("Chapter names found online.").waitFor({ timeout: 30_000 });
    await openWrongNames(page);

    mode.kind = "hoopla";
    await page.reload({ waitUntil: "domcontentloaded" });
    await drop(page, [mp3(dir, "Part 01.mp3", 6), mp3(dir, "Part 02.mp3", 6)]);
    await page.getByText("Chapter names found on Hoopla.").waitFor({ timeout: 20_000 });
    await openWrongNames(page);
  } finally {
    await browser.close();
  }
});

test("app code has no title, author, narrator, or ASIN literals", () => {
  const source = ["lookup.ts", "app.tsx"].map((name) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8")).join("\n");
  assert.equal(/\bB0[0-9A-Z]{8}\b/.test(source), false);
  assert.equal(/\b\d{9}[\dX]\b/.test(source), false);
  for (const literal of ["Buried Giant", "Ishiguro", "Remains of the Day", "Dune", "Frank Herbert", "Kazuo", "Dominic West", "Horovitch", "Nicholas Guy", "Gawain"]) {
    assert.equal(source.includes(literal), false, literal);
  }
});
