import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import { normalizeCover } from "./cover.ts";
import { renderSquareCover } from "../../packages/engine/src/cover-fit.ts";
import { chooseCover, type CoverCandidate } from "../../packages/engine/src/ingest.ts";
import { audibleListingUrl, lookupBook, type RelayProduct, type RemoteChapters } from "./lookup.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

function pixels(width: number, height: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = (x * 3 + 20) & 255;
      data[i + 1] = (y * 5 + 40) & 255;
      data[i + 2] = (x + y * 2 + 70) & 255;
      data[i + 3] = 255;
    }
  }
  return data;
}

function sofJpeg(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0xff, 0xd9,
  ]);
}

function dropped(name: string, width: number, height: number): CoverCandidate {
  return { bytes: sofJpeg(width, height), source: "dropped", name };
}

test("a portrait and a landscape are fitted onto a square and a square is left alone", async () => {
  const portrait = pixels(510, 680);
  const fitted = renderSquareCover(portrait, 510, 680, 2400);
  assert.equal(fitted.width, 680);
  assert.equal(fitted.height, 680);
  let mismatch = "";
  for (let y = 0; y < 680 && !mismatch; y++) {
    for (let x = 85; x < 595; x++) {
      const si = (y * 510 + (x - 85)) * 4;
      const di = (y * 680 + x) * 4;
      if (fitted.data[di] !== portrait[si] || fitted.data[di + 1] !== portrait[si + 1] || fitted.data[di + 2] !== portrait[si + 2]) {
        mismatch = `${x},${y}`;
        break;
      }
    }
  }
  assert.equal(mismatch, "");
  for (const x of [0, 10, 679]) {
    const i = x * 4;
    assert.equal(fitted.data[i + 3], 255);
    assert.ok(fitted.data[i] + fitted.data[i + 1] + fitted.data[i + 2] > 0, `side band ${x} is black`);
  }

  const landscape = renderSquareCover(pixels(680, 510), 680, 510, 2400);
  assert.equal(landscape.width, 680);
  assert.equal(landscape.height, 680);
  assert.equal(landscape.data[3], 255);
  assert.ok(landscape.data[0] + landscape.data[1] + landscape.data[2] > 0);

  const square = spawnSync("python3", ["-c", `
from io import BytesIO
from PIL import Image
buf = BytesIO()
Image.new("RGB", (1000, 1000), (12, 34, 56)).save(buf, "JPEG", quality=90, progressive=False)
import sys
sys.stdout.buffer.write(buf.getvalue())
`], { maxBuffer: 8 * 1024 * 1024 });
  assert.equal(square.status, 0);
  const source = new Uint8Array(square.stdout);
  const settled = await normalizeCover("square.jpg", source);
  assert.equal(settled.ok, true);
  if (settled.ok) assert.deepEqual(settled.bytes, source);
});

test("a named cover is chosen and a decodable image is never left unchosen", () => {
  const chosen = chooseCover([
    dropped("The Remains of the Day.jpg", 120, 160),
    dropped("The Remains of the Day-Cover.jpg", 510, 680),
  ]);
  assert.ok(chosen);
  assert.match(chosen.candidate.name ?? "", /-Cover\.jpg$/);
  assert.equal(chosen.reason, "named");

  const wide = chooseCover([dropped("banner.jpg", 1000, 400)]);
  assert.ok(wide);
  assert.equal(chooseCover([{ bytes: new Uint8Array([1, 2, 3, 4]), source: "dropped", name: "broken.jpg" }]), null);
});

test("a misaligned listing keeps the first book's Audible page", async () => {
  const dune = await lookupBook({
    title: "Dune",
    author: "Frank Herbert",
    totalSeconds: 22 * 60,
    fileDurations: [440, 440, 440],
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) {
        return Response.json({
          runtimeLengthMs: 1262 * 60 * 1000,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters: Array.from({ length: 8 }, (_, index) => ({
            title: `Chapter ${index + 1}`,
            startOffsetMs: index * 60 * 1000,
            lengthMs: 60 * 1000,
          })),
        } satisfies RemoteChapters);
      }
      const region = url.searchParams.get("region");
      const products: RelayProduct[] = region === "us"
        ? [{ asin: "B002V1OF70", title: "Dune", authors: ["Frank Herbert"], narrators: ["Scott Brick"], runtimeMin: 1262 }]
        : [];
      return Response.json({ products });
    },
  });
  assert.equal(dune.failure, "misaligned");
  assert.equal(dune.book?.asin, "B002V1OF70");
  assert.equal(dune.book?.region, "us");
  assert.equal(audibleListingUrl(dune.book?.asin ?? "", dune.book?.region), "https://www.audible.com/pd/B002V1OF70?ipRedirectOverride=true");

  const uk = await lookupBook({
    title: "Sample Book",
    author: "Ada Author",
    totalSeconds: 120,
    fileDurations: [60, 60],
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) {
        return Response.json({
          runtimeLengthMs: 21 * 60 * 1000,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters: [{ title: "Only", startOffsetMs: 0, lengthMs: 1000 }],
        } satisfies RemoteChapters);
      }
      if (url.searchParams.get("region") !== "uk") return Response.json({ products: [] });
      return Response.json({
        products: [{ asin: "B0UKBOOK01", title: "Sample Book", authors: ["Ada Author"], narrators: ["Narrator"], runtimeMin: 2 }],
      });
    },
  });
  assert.equal(uk.failure, "misaligned");
  assert.equal(audibleListingUrl(uk.book?.asin ?? "", uk.book?.region, { title: "Sample Book", author: "Ada Author" }), `https://www.audible.co.uk/pd/B0UKBOOK01?ipRedirectOverride=true`);

  const blank = await lookupBook({
    title: "Sample Book",
    author: "Ada Author",
    totalSeconds: 120,
    fileDurations: [60, 60],
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) {
        return Response.json({
          runtimeLengthMs: 21 * 60 * 1000,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters: [{ title: "Only", startOffsetMs: 0, lengthMs: 1000 }],
        } satisfies RemoteChapters);
      }
      if (url.searchParams.get("region") !== "us") return Response.json({ products: [] });
      return Response.json({
        products: [{ asin: " ", title: "Sample Book", authors: ["Ada Author"], narrators: ["Narrator"], runtimeMin: 2 }],
      });
    },
  });
  assert.equal(blank.failure, "misaligned");
  assert.equal(blank.book ?? null, null);
});

function mp3(dir: string, name: string, seconds = 1): string {
  const file = path.join(dir, name);
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", String(seconds), "-c:a", "libmp3lame", "-q:a", "9", file,
  ], { stdio: "ignore" });
  return file;
}

function jpegFile(dir: string, name: string, size: string, color: string): string {
  const file = path.join(dir, name);
  execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", `color=c=${color}:s=${size}`, "-frames:v", "1", file], { stdio: "ignore" });
  return file;
}

async function open(page: Page) {
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
  await page.evaluate(() => document.fonts.ready);
}

test("portrait covers are used square, without too-tall lines", { timeout: 180_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix50-cover-"));
  const files = [
    mp3(dir, "01.mp3"),
    jpegFile(dir, "The Remains of the Day.jpg", "120x160", "red"),
    jpegFile(dir, "The Remains of the Day-Cover.jpg", "510x680", "0x2255aa"),
  ];
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await open(page);
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(files);
    await page.locator(".row").first().waitFor({ timeout: 60_000 });
    await page.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>(".cover img");
      return !!img && img.complete && img.naturalWidth > 0 && img.naturalWidth === img.naturalHeight;
    }, undefined, { timeout: 30_000 });
    const body = await page.locator("body").innerText();
    assert.equal(await page.locator(".alts .why").count(), 0);
    assert.doesNotMatch(body, /too tall|too wide/i);
    assert.equal(await page.locator(".thumb").count(), 2);
    const before = await page.locator(".cover img").getAttribute("src");
    const thumbs = page.locator(".thumb");
    let clicked = false;
    for (let i = 0; i < 2; i++) {
      const src = await thumbs.nth(i).locator("img").getAttribute("src");
      if (src && src !== before) {
        await thumbs.nth(i).click();
        clicked = true;
        break;
      }
    }
    assert.equal(clicked, true);
    await page.waitForFunction((prev) => {
      const img = document.querySelector<HTMLImageElement>(".cover img");
      return !!img && img.getAttribute("src") !== prev && img.complete && img.naturalWidth > 0 && img.naturalWidth === img.naturalHeight;
    }, before);
  } finally {
    await browser.close();
  }
});

test("one unreadable image is a single status line that leaves", { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix50-bad-"));
  const good = jpegFile(dir, "portrait.jpg", "40x80", "green");
  const bad = path.join(dir, "broken.jpg");
  writeFileSync(bad, Buffer.from("this is not a jpeg"));
  const files = [mp3(dir, "01.mp3"), good, bad];
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await open(page);
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(files);
    await page.locator(".row").first().waitFor({ timeout: 60_000 });
    const note = page.locator(".alts .unread");
    await note.waitFor({ timeout: 20_000 });
    assert.equal(await note.count(), 1);
    assert.equal((await note.innerText()).trim(), "1 image couldn't be read.");
    assert.equal(await note.getAttribute("role"), "status");
    assert.equal(await page.locator(".alts .cap").count(), 0);
    await page.waitForTimeout(7000);
    assert.equal(await page.locator(".alts .unread").count(), 0);
    assert.doesNotMatch(await page.locator("body").innerText(), /couldn't be read/);
  } finally {
    await browser.close();
  }
});

function covrJpeg(file: Buffer): Buffer | null {
  const covrAt = file.indexOf(Buffer.from("covr"));
  if (covrAt < 4) return null;
  const covrSize = file.readUInt32BE(covrAt - 4);
  const slice = file.subarray(covrAt, Math.min(file.length, covrAt - 4 + covrSize));
  const dataAt = slice.indexOf(Buffer.from("data"));
  if (dataAt < 0) return null;
  const payload = slice.subarray(dataAt + 4 + 8);
  const end = payload.indexOf(Buffer.from([0xff, 0xd9]));
  if (end < 0) return null;
  return payload.subarray(0, end + 2);
}

function jpegSize(bytes: Buffer): { width: number; height: number } | null {
  let p = 2;
  while (p + 8 < bytes.length) {
    if (bytes[p] !== 0xff) { p += 1; continue; }
    const marker = bytes[p + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { p += 2; continue; }
    const len = (bytes[p + 2] << 8) | bytes[p + 3];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: (bytes[p + 5] << 8) | bytes[p + 6], width: (bytes[p + 7] << 8) | bytes[p + 8] };
    }
    if (len < 2) return null;
    p += 2 + len;
  }
  return null;
}

test("the made m4b embeds a square cover", { timeout: 180_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix50-m4b-"));
  const files = [mp3(dir, "01.mp3", 2), jpegFile(dir, "poster.jpg", "40x80", "navy")];
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", (route) => route.fulfill({ json: { products: [] } }));
    await page.route("**/api.audnex.us/**", (route) => route.fulfill({ status: 404, body: "missing" }));
    await open(page);
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(files);
    await page.locator("#book-title").waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill("Square Cover");
    await page.locator("#book-author").fill("Ada Author");
    await page.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>(".cover img");
      return !!img && img.naturalWidth > 0 && img.naturalWidth === img.naturalHeight;
    }, undefined, { timeout: 30_000 });
    await page.getByRole("button", { name: "Stitch It" }).click();
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 180_000 }),
      page.getByRole("button", { name: "Download" }).click(),
    ]);
    const saved = path.join(dir, "book.m4b");
    await download.saveAs(saved);
    const jpeg = covrJpeg(readFileSync(saved));
    assert.ok(jpeg, "missing covr");
    const size = jpegSize(jpeg);
    assert.ok(size);
    assert.equal(size.width, size.height);
    assert.ok(size.width > 0);
  } finally {
    await browser.close();
  }
});

const DUNE_CHAPTERS = {
  runtimeLengthMs: 1262 * 60 * 1000,
  brandIntroDurationMs: 0,
  brandOutroDurationMs: 0,
  chapters: Array.from({ length: 8 }, (_, index) => ({
    title: `Chapter ${index + 1}`,
    startOffsetMs: index * 60 * 1000,
    lengthMs: 60 * 1000,
  })),
};

async function misalignedPage(page: Page, products: (region: string | null) => RelayProduct[]) {
  await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
    const url = new URL(route.request().url());
    await route.fulfill({ json: { products: products(url.searchParams.get("region")) } });
  });
  await page.route("**/api.audnex.us/**", (route) => route.fulfill({ json: DUNE_CHAPTERS }));
  await open(page);
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix50-dune-"));
  await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([mp3(dir, "01.mp3"), mp3(dir, "02.mp3"), mp3(dir, "03.mp3")]);
  await page.locator("#book-title").waitFor({ timeout: 60_000 });
}

test("the misaligned line links to the book that was found", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await misalignedPage(page, (region) => region === "us"
      ? [{ asin: "B002V1OF70", title: "Dune", authors: ["Frank Herbert"], narrators: ["Scott Brick"], runtimeMin: 1262 }]
      : []);
    await page.locator("#book-title").fill("Dune");
    await page.locator("#book-author").fill("Frank Herbert");
    const link = page.locator(".lookup-copy a.link");
    await link.waitFor({ timeout: 20_000 });
    assert.equal((await link.innerText()).trim(), "the book");
    assert.equal(await link.getAttribute("href"), "https://www.audible.com/pd/B002V1OF70?ipRedirectOverride=true");
    assert.equal(await link.getAttribute("target"), "_blank");
    const rel = await link.getAttribute("rel") ?? "";
    assert.match(rel, /noopener/);
    assert.match(rel, /noreferrer/);
    assert.equal(await link.getAttribute("title"), "Dune (opens Audible)");
    assert.equal(await link.getAttribute("disabled"), null);
    const button = page.locator(".lookup-copy button.link");
    assert.equal((await button.innerText()).trim(), "Add a link");
    assert.equal(await button.evaluate((el) => el.tagName), "BUTTON");
  } finally {
    await browser.close();
  }
});

test("a misaligned failure with no candidate ASIN renders no anchor", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await misalignedPage(page, (region) => region === "us"
      ? [{ asin: " ", title: "Dune", authors: ["Frank Herbert"], narrators: ["Scott Brick"], runtimeMin: 1262 }]
      : []);
    await page.locator("#book-title").fill("Dune");
    await page.locator("#book-author").fill("Frank Herbert");
    await page.getByText("Found the book, but its chapters didn't line up with your files.").waitFor({ timeout: 20_000 });
    assert.equal(await page.locator(".lookup-copy a.link").count(), 0);
    assert.equal(await page.locator(".lookup-copy button.link").count(), 1);
  } finally {
    await browser.close();
  }
});

test("files leave space above the wordmark and the empty state does not move", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await open(page);
    const wordTop = async () => page.evaluate(() => {
      const bindery = document.querySelector<HTMLElement>(".bindery");
      if (bindery) bindery.scrollTop = 0;
      return document.querySelector(".wordmark")?.getBoundingClientRect().top ?? -1;
    });
    const near = async (width: number, height: number, expected: number) => {
      await page.setViewportSize({ width, height });
      const top = await wordTop();
      assert.ok(Math.abs(top - expected) <= 2, `empty ${width}x${height} wordmark ${top} !~ ${expected}`);
    };
    await near(390, 800, 72.203125);
    await near(1280, 900, 93.625);
    await near(1440, 900, 91);
    await near(1280, 800, 68.625);

    const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix50-logo-"));
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([mp3(dir, "01.mp3"), mp3(dir, "02.mp3")]);
    await page.locator(".row").nth(1).waitFor({ timeout: 60_000 });

    const measure = async () => page.evaluate(() => {
      const bindery = document.querySelector<HTMLElement>(".bindery");
      if (bindery) bindery.scrollTop = 0;
      const word = document.querySelector<HTMLElement>(".wordmark");
      const card = document.querySelector<HTMLElement>(".card");
      if (!word || !card || !bindery) throw new Error("missing layout");
      const wr = word.getBoundingClientRect();
      const shadow = getComputedStyle(word).textShadow;
      let bleed = 0;
      for (const match of shadow.matchAll(/(-?\d+(?:\.\d+)?)px\s+(-?\d+(?:\.\d+)?)px/g)) {
        bleed = Math.max(bleed, Math.abs(Number(match[2])));
      }
      const inkTop = wr.top - bleed;
      let clipped = false;
      let el: HTMLElement | null = word.parentElement;
      while (el) {
        const style = getComputedStyle(el);
        if ((style.overflowY === "hidden" || style.overflowY === "clip") && el.getBoundingClientRect().top > inkTop + 0.5) clipped = true;
        el = el.parentElement;
      }
      return {
        wordTop: wr.top,
        gap: card.getBoundingClientRect().top - wr.bottom,
        inkTop,
        clipped,
        scroll: bindery.scrollTop,
      };
    });

    const check = async (width: number, height: number, minTop: number) => {
      await page.setViewportSize({ width, height });
      const box = await measure();
      assert.equal(box.scroll, 0);
      assert.ok(box.wordTop >= minTop, `${width}x${height} wordmark ${box.wordTop} < ${minTop}`);
      assert.ok(box.inkTop >= -0.5, `${width}x${height} shadow clipped at ${box.inkTop}`);
      assert.equal(box.clipped, false, `${width}x${height} ancestor clips the shadow`);
      return box;
    };
    const desktop = await check(1280, 800, 28);
    assert.ok(Math.abs(desktop.gap - 62) <= 2, `wordmark-to-card ${desktop.gap}`);
    await check(960, 800, 28);
    await check(1440, 900, 28);
    await check(390, 800, 18);
    await check(320, 568, 18);
    await check(1280, 680, 14);
  } finally {
    await browser.close();
  }
});
