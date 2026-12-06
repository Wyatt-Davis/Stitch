import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import {
  COUNT_MATCH_LINE,
  FILE_CHAPTER_LINE,
  MARKER_CHAPTER_LINE,
  NO_CHAPTER_NAMES_LINE,
  PAUSE_BREAKS_LINE,
  PAUSE_STATUS_LINE,
  RECORDING_PAUSE_LINE,
  sourceLinkLabel,
  type RelayProduct,
  type RemoteChapters,
} from "./lookup.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const BOOK = "Sample Book";
const AUTHOR = "Ada Author";
const LINE = "No chapter names found online.";
const ONLINE = "https://www.audible.com/pd/B00COUNT01?ipRedirectOverride=true";
const OLD = ["Find chapter breaks", "Want Audible chapter names?", "Chapters placed at pauses", "chapters use your file names", "Couldn't find this book on Audible", "Chapters didn't line up, so Stitch used one chapter per file.", "to the right book.", "matched by chapter count"];

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function u32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value >>> 0);
  return out;
}

function syncsafe(value: number): Uint8Array {
  return Uint8Array.from([(value >> 21) & 0x7f, (value >> 14) & 0x7f, (value >> 7) & 0x7f, value & 0x7f]);
}

function frame(id: string, data: Uint8Array): Uint8Array {
  const header = new Uint8Array(10);
  header.set(Buffer.from(id));
  header.set(u32(data.length), 4);
  return concat([header, data]);
}

function tag(frames: Uint8Array[]): Uint8Array {
  const body = concat(frames);
  const header = new Uint8Array(10);
  header.set([0x49, 0x44, 0x33, 3, 0, 0]);
  header.set(syncsafe(body.length), 6);
  return concat([header, body]);
}

function txxx(description: string, value: string): Uint8Array {
  return concat([
    Uint8Array.of(3),
    new Uint8Array(Buffer.from(`${description}\0`, "utf8")),
    new Uint8Array(Buffer.from(value, "utf8")),
  ]);
}

function clock(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  const frac = String(ms % 1000).padStart(3, "0");
  const whole = Math.floor(ms / 1000);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}.${frac}`;
}

function markerXml(rows: { name: string; t: number }[]): string {
  const body = rows.map((row) => `<Marker><Name>${row.name}</Name><Time>${clock(row.t)}</Time></Marker>`).join("");
  return `<Markers>${body}</Markers>`;
}

function mp3(dir: string, name: string, seconds: number): string {
  const file = path.join(dir, name);
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono",
    "-t", String(seconds), "-c:a", "libmp3lame", "-b:a", "16k", file,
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

function withMarkers(dir: string, name: string, seconds: number, rows: { name: string; t: number }[]): string {
  const bare = mp3(dir, `${name}.bare.mp3`, seconds);
  const file = path.join(dir, name);
  const audio = readFileSync(bare);
  const id3 = tag([frame("TXXX", txxx("OverDrive MediaMarkers", markerXml(rows)))]);
  writeFileSync(file, Buffer.concat([Buffer.from(id3), audio]));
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
      return { title, startOffsetMs: Math.round(start * 1000), lengthMs: Math.max(1000, Math.round((end - start) * 1000)) };
    }),
  };
}

function productionFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...productionFiles(full));
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

async function open(page: Page) {
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
}

async function drop(page: Page, files: string[], author = AUTHOR) {
  await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(files);
  await page.locator("#book-title").waitFor({ timeout: 60_000 });
  await page.locator("#book-title").fill(BOOK);
  if (author) await page.locator("#book-author").fill(author);
}

async function buttons(page: Page): Promise<string[]> {
  return (await page.locator(".lookup-status button").allInnerTexts()).map((text) => text.trim());
}

async function icon(page: Page, root = ".lookup-status"): Promise<string> {
  return (await page.locator(`${root} svg.lookup-mark`).getAttribute("class")) ?? "";
}

async function assertNoTryAgain(page: Page) {
  const line = page.locator(".lookup-line", { hasText: LINE });
  if (await line.count()) assert.equal(await line.getByRole("button", { name: "Try again" }).count(), 0);
  for (const phrase of ["Find chapter breaks", "Want Audible chapter names?", "Chapters placed at pauses"]) {
    assert.equal(await page.getByText(phrase).count(), 0, phrase);
  }
}

test("the no-names sentence is defined once and the old lines are gone", () => {
  assert.equal(NO_CHAPTER_NAMES_LINE, LINE);
  assert.equal(FILE_CHAPTER_LINE, LINE);
  assert.equal(PAUSE_BREAKS_LINE, LINE);
  assert.equal(MARKER_CHAPTER_LINE, "Chapter names found in the files.");
  assert.equal(RECORDING_PAUSE_LINE, "Chapters split at long silences in the audio.");
  assert.equal(COUNT_MATCH_LINE, "Chapter names found online.");
  assert.equal(PAUSE_STATUS_LINE, "Searching online for chapter names");
  const app = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  const lookup = readFileSync(new URL("./lookup.ts", import.meta.url), "utf8");
  const root = path.resolve(new URL("../../src", import.meta.url).pathname);
  const hits = productionFiles(root).filter((file) => readFileSync(file, "utf8").includes(LINE));
  assert.deepEqual(hits.map((file) => path.basename(file)), ["lookup.ts"]);
  assert.equal((lookup.match(/No chapter names found online\./g) ?? []).length, 1);
  assert.equal(app.includes(LINE), false);
  for (const phrase of OLD) assert.equal(app.includes(phrase), false, phrase);
  assert.match(app, /Search online for chapter names/);
  assert.match(app, /Split at silences/);
  assert.match(app, /function searchOnline\(/);
  assert.match(app, /openDifferentLink\(\)/);
  assert.match(app.slice(app.indexOf("async function searchOnline"), app.indexOf("function acceptOfferedNames")), /lookupBook\(/);
  const source = [app, lookup].join("\n");
  assert.equal(/\bB0[0-9A-Z]{8}\b/.test(source), false);
  assert.equal(/\b\d{9}[\dX]\b/.test(source), false);
  for (const literal of ["Buried Giant", "Ishiguro", "Remains of the Day", "Dune", "Frank Herbert", "Kazuo", "Dominic West", "Horovitch"]) {
    assert.equal(source.includes(literal), false, literal);
  }
});

test("marker files use the file-names line and one add-a-link button", { timeout: 90_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix67-mark-"));
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", (route) => route.fulfill({ json: { products: [], editions: [] } }));
    await page.route("**/api.audnex.us/**", (route) => route.fulfill({ json: {} }));
    await open(page);
    await drop(page, [withMarkers(dir, "Part 01.mp3", 8, [
      { name: "Opening Scene", t: 0 },
      { name: "Later Scene", t: 3 },
    ])]);
    await page.getByText(MARKER_CHAPTER_LINE).waitFor({ timeout: 20_000 });
    assert.match(await icon(page), /\bcheck\b/);
    assert.equal((await icon(page)).includes("miss"), false);
    assert.deepEqual(await buttons(page), ["Add a link"]);
    assert.equal(await page.getByRole("button", { name: "(wrong chapter names?)" }).count(), 0);
    assert.equal(await page.getByText("Chapters from your files' chapter markers.").count(), 0);
    await page.getByRole("button", { name: "Add a link" }).click();
    await page.locator(".lookup-form input").waitFor();
    await assertNoTryAgain(page);
  } finally {
    await browser.close();
  }
});

test("a count-matched edition links online, and a missing page leaves it plain", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix67-count-"));
  const mode: { kind: "audible" | "hoopla" } = { kind: "audible" };
  const label = sourceLinkLabel(BOOK, "Narrator", "Audible");
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/alt")) {
        await route.fulfill({
          json: {
            editions: mode.kind === "hoopla" ? [{
              source: "hoopla",
              id: "not-a-page",
              url: "https://example.com/book",
              title: BOOK,
              authors: [AUTHOR],
              narrators: ["Narrator"],
              chapters: [
                { title: "The Saxon Road", start: 0, duration: 5400 },
                { title: "The Hollow Hill", start: 5400, duration: 5400 },
              ],
            }] : [],
          },
        });
        return;
      }
      const region = url.searchParams.get("region");
      await route.fulfill({
        json: { products: mode.kind === "audible" && region === "us" ? [product("B00COUNT01", 180 * 60)] : [] },
      });
    });
    await page.route("**/api.audnex.us/**", (route) => route.fulfill({
      json: listed(180 * 60, ["The Saxon Road", "The Hollow Hill"], [0, 90 * 60]),
    }));
    await open(page);
    const clip = tone(dir, "Part 01.mp3", 90, [[20, 21], [45, 48], [70, 71]]);
    await drop(page, [clip]);
    await page.getByText(COUNT_MATCH_LINE).waitFor({ timeout: 40_000 });
    assert.match(await icon(page), /\bcheck\b/);
    const link = page.locator(".lookup-status a", { hasText: "online" });
    assert.equal(await link.count(), 1);
    assert.equal(await link.getAttribute("href"), ONLINE);
    assert.equal(await link.getAttribute("target"), "_blank");
    const rel = await link.getAttribute("rel") ?? "";
    assert.match(rel, /noopener/);
    assert.match(rel, /noreferrer/);
    assert.equal(await link.getAttribute("title"), label);
    assert.equal(await link.getAttribute("aria-label"), label);
    assert.equal(await page.getByRole("button", { name: "(wrong chapter names?)" }).count(), 1);
    assert.equal(await page.getByText("matched by chapter count").count(), 0);
    await assertNoTryAgain(page);

    mode.kind = "hoopla";
    await page.reload({ waitUntil: "domcontentloaded" });
    await drop(page, [clip]);
    await page.getByText(COUNT_MATCH_LINE).waitFor({ timeout: 40_000 });
    assert.match(await icon(page), /\bcheck\b/);
    assert.equal(await page.locator(".lookup-status a").count(), 0);
    const plain = await page.locator(".lookup-status").evaluate((el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        if ((node.textContent ?? "").includes("online") && node.parentElement?.tagName !== "A") return true;
        node = walker.nextNode();
      }
      return false;
    });
    assert.equal(plain, true);
    assert.equal(await page.getByText("matched by chapter count").count(), 0);
    await assertNoTryAgain(page);
  } finally {
    await browser.close();
  }
});

test("file-name fallback offers split only when offerBreaks is already set", { timeout: 240_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix67-files-"));
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", (route) => route.fulfill({ json: { products: [], editions: [] } }));
    await page.route("**/api.audnex.us/**", (route) => route.fulfill({ json: {} }));
    await open(page);
    await drop(page, [0, 1, 2].map((index) => mp3(dir, `Part 0${index + 1}.mp3`, 2410)));
    await page.getByText(LINE).waitFor({ timeout: 30_000 });
    assert.match(await icon(page), /\bmiss\b/);
    assert.deepEqual(await buttons(page), ["Add a link", "Split at silences"]);
    assert.equal(await page.getByText("chapters use your file names").count(), 0);
    assert.equal(await page.getByText("Find chapter breaks").count(), 0);
    await page.getByRole("button", { name: "Split at silences" }).click();
    await page.getByText(RECORDING_PAUSE_LINE).waitFor({ timeout: 180_000 });
    assert.match(await icon(page), /\bcheck\b/);
    assert.deepEqual(await buttons(page), ["Add a link"]);
    assert.equal(await page.getByRole("button", { name: "(wrong chapter names?)" }).count(), 0);
    assert.equal(await page.getByText("Chapters placed at pauses").count(), 0);
    await page.getByRole("button", { name: "Add a link" }).click();
    await page.locator(".lookup-form input").waitFor();
    await page.getByRole("button", { name: "Cancel" }).click();

    await page.reload({ waitUntil: "domcontentloaded" });
    await drop(page, [0, 1, 2, 3].map((index) => mp3(dir, `Quiet 0${index + 1}.mp3`, 1810)));
    await page.getByText(LINE).waitFor({ timeout: 30_000 });
    assert.match(await icon(page), /\bmiss\b/);
    assert.deepEqual(await buttons(page), ["Add a link"]);
    assert.equal(await page.getByText("chapters use your file names").count(), 0);
    assert.equal(await page.getByText("Find chapter breaks").count(), 0);
    assert.deepEqual(await page.locator(".rows .name").allInnerTexts(), ["Chapter 1", "Chapter 2", "Chapter 3", "Chapter 4"]);
    await assertNoTryAgain(page);
  } finally {
    await browser.close();
  }
});

test("a short miss is the shared line without the old book sentence", { timeout: 90_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix67-miss-"));
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", (route) => route.fulfill({ json: { products: [], editions: [] } }));
    await page.route("**/api.audnex.us/**", (route) => route.fulfill({ json: {} }));
    await open(page);
    await drop(page, [mp3(dir, "Part 01.mp3", 6), mp3(dir, "Part 02.mp3", 6)]);
    await page.getByText(LINE).waitFor({ timeout: 20_000 });
    assert.match(await icon(page), /\bmiss\b/);
    assert.deepEqual(await buttons(page), ["Add a link"]);
    assert.equal(await page.getByText("Couldn't find this book on Audible").count(), 0);
    assert.equal(await page.getByText("to the right book.").count(), 0);
    assert.equal(await page.getByRole("button", { name: "Try again" }).count(), 0);
    await assertNoTryAgain(page);
  } finally {
    await browser.close();
  }
});

test("a stitch that cannot snap chapters shows the shared line on the result", { timeout: 180_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix67-encode-"));
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", (route) => route.fulfill({ json: { products: [], editions: [] } }));
    await page.route("**/api.audnex.us/**", (route) => {
      const url = route.request().url();
      if (url.includes("/chapters")) {
        return route.fulfill({
          json: listed(40, ["North Hall", "South Hall", "East Hall", "West Hall", "Inner Court", "Outer Court"], [0, 12, 18, 24, 30, 36]),
        });
      }
      return route.fulfill({ json: {} });
    });
    await open(page);
    await drop(page, [tone(dir, "Part 01.mp3", 40, [])]);
    await page.getByText(LINE).waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "Add a link" }).click();
    await page.locator(".lookup-form input").fill("https://www.audible.com/pd/B00SAMPLE1");
    await page.getByRole("button", { name: "Use this link" }).click();
    await page.locator(".name", { hasText: "North Hall" }).waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "Stitch It" }).click();
    await page.locator(".encode-fallback").waitFor({ timeout: 150_000 });
    assert.match(await page.locator(".encode-fallback").innerText(), /No chapter names found online\./);
    assert.match(await icon(page, ".encode-fallback"), /\bmiss\b/);
    assert.equal(await page.getByText("Chapters didn't line up").count(), 0);
    assert.equal(await page.getByText("to your edition.").count(), 0);
    await page.locator(".encode-fallback").getByRole("button", { name: "Add a link" }).click();
    await page.locator(".lookup-form input").waitFor();
    await assertNoTryAgain(page);
  } finally {
    await browser.close();
  }
});

test("search online runs past the skip gate and restores edits", { timeout: 180_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix67-skip-"));
  const mode: { kind: "count" | "exact" | "miss" | "hold" } = { kind: "count" };
  let release = () => {};
  let gate = Promise.resolve();
  let hits = 0;
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      hits += 1;
      if (mode.kind === "hold") await gate;
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/alt")) {
        await route.fulfill({ json: { editions: [] } });
        return;
      }
      const region = url.searchParams.get("region");
      const products = mode.kind === "miss" || mode.kind === "hold"
        ? []
        : region === "us"
          ? [product(mode.kind === "count" ? "B00COUNT01" : "B00SAMPLE1", mode.kind === "count" ? 180 * 60 : 12)]
          : [];
      await route.fulfill({ json: { products } });
    });
    await page.route("**/api.audnex.us/**", async (route) => {
      hits += 1;
      if (mode.kind === "hold") await gate;
      if (mode.kind === "count") {
        await route.fulfill({ json: listed(180 * 60, ["The Saxon Road", "The Hollow Hill"], [0, 90 * 60]) });
        return;
      }
      await route.fulfill({ json: listed(12, ["The Saxon Road", "The Hollow Hill"], [0, 6]) });
    });
    await open(page);
    const counted = tone(dir, "Dawn Road.mp3", 90, [[20, 21], [45, 48], [70, 71]]);
    await drop(page, [counted]);
    await page.getByRole("button", { name: "Search online for chapter names" }).waitFor({ timeout: 20_000 });
    assert.equal(await page.locator(".lookup-status svg.lookup-mark").count(), 0);
    assert.deepEqual(await buttons(page), ["Search online for chapter names", "Add a link"]);
    const skipped = await page.locator(".lookup-status").innerText();
    assert.equal(skipped.includes("(replaces your edits)"), false);
    assert.equal(skipped.includes("Use them"), false);
    assert.equal(skipped.includes("Chapter names found."), false);
    assert.equal(skipped.includes("Want Audible chapter names?"), false);

    await page.locator(".name").first().click();
    await page.locator(".name-input").fill("Edited Road");
    await page.locator(".name-input").press("Enter");
    await page.locator(".lookup-alt", { hasText: "(replaces your edits)" }).waitFor();
    assert.deepEqual(await buttons(page), ["Search online for chapter names", "Add a link"]);

    mode.kind = "hold";
    gate = new Promise((resolve) => {
      release = resolve;
    });
    await page.getByRole("button", { name: "Search online for chapter names" }).click();
    await page.getByText(PAUSE_STATUS_LINE, { exact: true }).waitFor({ timeout: 10_000 });
    mode.kind = "count";
    release();
    await page.getByText(COUNT_MATCH_LINE).waitFor({ timeout: 40_000 });
    assert.match(await icon(page), /\bcheck\b/);
    const link = page.locator(".lookup-status a", { hasText: "online" });
    assert.equal(await link.getAttribute("href"), ONLINE);
    await page.locator(".name", { hasText: "The Saxon Road" }).waitFor();
    await page.getByRole("button", { name: "Undo" }).click();
    await page.locator(".name", { hasText: "Edited Road" }).waitFor({ timeout: 10_000 });
    assert.equal(await page.getByText(COUNT_MATCH_LINE).count(), 0);
    await page.locator(".lookup-alt", { hasText: "(replaces your edits)" }).waitFor();

    mode.kind = "exact";
    await page.reload({ waitUntil: "domcontentloaded" });
    await drop(page, [mp3(dir, "Dawn Road.mp3", 6), mp3(dir, "Dusk Hill.mp3", 6)]);
    await page.getByRole("button", { name: "Search online for chapter names" }).click();
    await page.getByText("Chapter names found on Audible.").waitFor({ timeout: 20_000 });
    assert.match(await icon(page), /\bcheck\b/);
    await page.locator(".name", { hasText: "The Hollow Hill" }).waitFor();

    mode.kind = "miss";
    await page.reload({ waitUntil: "domcontentloaded" });
    await drop(page, [mp3(dir, "Dawn Road.mp3", 6), mp3(dir, "Dusk Hill.mp3", 6)]);
    await page.getByRole("button", { name: "Search online for chapter names" }).click();
    await page.getByText(LINE).waitFor({ timeout: 20_000 });
    assert.match(await icon(page), /\bmiss\b/);
    assert.deepEqual(await buttons(page), ["Add a link"]);
    assert.equal(await page.getByRole("button", { name: "Try again" }).count(), 0);
    await assertNoTryAgain(page);

    mode.kind = "miss";
    await page.reload({ waitUntil: "domcontentloaded" });
    const before = hits;
    await drop(page, [mp3(dir, "Dawn Road.mp3", 6)], "");
    await page.getByRole("button", { name: "Search online for chapter names" }).click();
    await page.getByText(LINE).waitFor({ timeout: 20_000 });
    assert.ok(hits > before);
    assert.equal(await page.locator(".lookup-form").count(), 0);
  } finally {
    release();
    await browser.close();
  }
});

test("an unreachable name list has no try-again beside the shared line", { timeout: 90_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix67-down-"));
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/alt")) {
        await route.fulfill({ json: { editions: [] } });
        return;
      }
      const region = url.searchParams.get("region");
      const products = region === "us"
        ? [product("B00FAIL0001", 60, "Narrator A")]
        : region === "uk"
          ? [product("B00GENRIC1", 60, "Narrator B")]
          : [];
      await route.fulfill({ json: { products } });
    });
    await page.route("**/api.audnex.us/**", async (route) => {
      if (route.request().url().includes("B00FAIL0001")) {
        await route.fulfill({ status: 503, body: "no" });
        return;
      }
      await route.fulfill({ json: listed(60, ["Chapter 1", "Chapter 2"], [0, 30]) });
    });
    await open(page);
    await drop(page, [
      tone(dir, "Part 01.mp3", 15, []),
      tone(dir, "Part 02.mp3", 15, []),
      tone(dir, "Part 03.mp3", 15, [[0, 3]]),
      tone(dir, "Part 04.mp3", 15, []),
    ]);
    await page.getByText(LINE).waitFor({ timeout: 20_000 });
    assert.match(await icon(page), /\bmiss\b/);
    assert.deepEqual(await buttons(page), ["Add a link"]);
    assert.equal(await page.getByRole("button", { name: "Try again" }).count(), 0);
    assert.equal(await page.getByText("Couldn't reach the chapter name sources.").count(), 0);
    await assertNoTryAgain(page);
  } finally {
    await browser.close();
  }
});
