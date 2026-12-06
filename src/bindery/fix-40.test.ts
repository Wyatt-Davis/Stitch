import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import { rowProblemText } from "./copy.ts";
import { dragShift, dragTargetByHeights } from "./format.ts";
import { headerLooksLikeMp3, skipFolderFile } from "./files.ts";
import { lookupBook, lookupListingDetail, type RemoteChapters } from "./lookup.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const PRIVACY = "Only the title and author are sent online, to find chapter names and a cover. Your audio never leaves this device.";

function mp3(name: string, seconds: number): string {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix40-"));
  const file = path.join(dir, name);
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", String(seconds), "-c:a", "libmp3lame", "-q:a", "9", file,
  ], { stdio: "ignore" });
  return file;
}

function jpeg(): Buffer {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix40-jpg-"));
  const file = path.join(dir, "cover.jpg");
  execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=red:s=80x80", "-frames:v", "1", file], { stdio: "ignore" });
  return readFileSync(file);
}

async function tmpNames(page: Page): Promise<string[]> {
  return page.evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    try {
      const dir = await root.getDirectoryHandle("bindery-tmp");
      const names = [];
      for await (const [name] of dir.entries()) names.push(name);
      return names;
    } catch (e) {
      return [];
    }
  })()`);
}

test("extensionless names are sniffed, and hidden files stay silent", () => {
  assert.equal(headerLooksLikeMp3(Uint8Array.from([0x49, 0x44, 0x33, 0, 0])), true);
  assert.equal(headerLooksLikeMp3(Uint8Array.from([0xff, 0xfb, 0x90, 0])), true);
  assert.equal(headerLooksLikeMp3(Uint8Array.from([0xff, 0xe0])), false);
  assert.equal(headerLooksLikeMp3(Uint8Array.from([0x68, 0x65, 0x6c, 0x6c, 0x6f])), false);
  assert.equal(skipFolderFile("Book/10 Tenth no extension", "10 Tenth no extension", ""), false);
  assert.equal(skipFolderFile("Book/.secret", ".secret", ""), true);
  assert.equal(skipFolderFile("Book/Thumbs.db", "Thumbs.db", ""), true);
  assert.equal(skipFolderFile("Book/notes.txt", "notes.txt", "text/plain"), true);
  assert.equal(rowProblemText("not-audio"), "This isn't an MP3. Remove it.");
});

test("inaccurate Audnexus times stay a match only when the strict boundaries hold", async () => {
  const product = {
    asin: "B0TEST0001",
    title: "Sample Book",
    authors: ["Ada Author"],
    narrators: ["Nora Narrator"],
    runtimeMin: 5,
  };
  const remote = (starts: number[], count: number, accurate: boolean): RemoteChapters => ({
    runtimeLengthMs: 300_000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    isAccurate: accurate,
    chapters: Array.from({ length: count }, (_, index) => ({
      title: `Scene ${index + 1}: Held`,
      startOffsetMs: starts[index] * 1000,
      lengthMs: 40_000,
    })),
  });
  const search = (body: RemoteChapters) => async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("audnex")) return Response.json(body);
    return Response.json({ products: [product] });
  };
  const held = await lookupBook({
    title: "Sample Book",
    author: "Ada Author",
    totalSeconds: 300,
    fileDurations: [100, 100, 100],
    fetchImpl: search(remote([0, 100, 200], 3, false)),
  });
  assert.equal(held.match?.approximate, true);
  assert.equal(held.match?.adjusted, undefined);
  assert.deepEqual(held.match?.chapters.map((chapter) => chapter.startSeconds), [0, 100, 200]);

  const loose = await lookupBook({
    title: "Sample Book",
    author: "Ada Author",
    totalSeconds: 300,
    fileDurations: [100, 100, 100],
    fetchImpl: search(remote([0, 10, 20], 3, false)),
  });
  assert.equal(loose.match?.approximate, true);
  assert.equal(loose.match?.adjusted, true);

  const exact = await lookupBook({
    title: "Sample Book",
    author: "Ada Author",
    totalSeconds: 300,
    fileDurations: [100, 100, 100],
    fetchImpl: search(remote([0, 100, 200], 3, true)),
  });
  assert.equal(exact.match?.approximate, undefined);
  assert.equal(exact.match?.adjusted, undefined);

  const urls: string[] = [];
  const listing = await lookupListingDetail({
    input: "https://www.audible.com/pd/Sample/B0TEST0001",
    totalSeconds: 300,
    fileDurations: [100, 100, 100],
    bookTitle: "Sample Book",
    fetchImpl: async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/chapters")) return Response.json(remote([0, 100, 200], 3, false));
      return Response.json({});
    },
  });
  assert.equal(listing.ok, true);
  if (listing.ok) {
    assert.equal(listing.match.approximate, true);
    assert.equal(listing.match.adjusted, undefined);
  }
  assert.deepEqual(urls.map((url) => url.includes("/chapters")), [true, false]);

  const missed: string[] = [];
  const edition = await lookupListingDetail({
    input: "https://www.audible.com/pd/Sample/B0TEST0001",
    totalSeconds: 300,
    fileDurations: [100, 100, 100],
    bookTitle: "Sample Book",
    fetchImpl: async (input) => {
      const url = String(input);
      missed.push(url);
      if (url.includes("/chapters")) return Response.json(remote([0, 40, 80, 140, 180, 240], 6, false));
      return Response.json({});
    },
  });
  assert.equal(edition.ok, false);
  if (!edition.ok) assert.equal(edition.failure, "edition");
  assert.deepEqual(missed.map((url) => url.includes("/chapters")), [true, false]);
});

test("drag steps follow each row's height", () => {
  const heights = [55, 80, 55];
  assert.equal(dragTargetByHeights(0, 10, heights, 9), 0);
  assert.equal(dragTargetByHeights(0, 32, heights, 9), 1);
  assert.equal(dragTargetByHeights(0, 96, [55, 55, 55], 9), 2);
  assert.equal(dragShift(1, 0, 2, heights, 9), -(55 + 9));
  assert.equal(dragShift(0, 0, 2, heights, 9), 0);
  assert.equal(dragShift(1, 2, 0, heights, 9), 55 + 9);
});

test("privacy copy is the cover sentence", () => {
  const src = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  assert.match(src, /<li>Only the title and author are sent online, to find chapter names and a cover\. Your audio never leaves this device\.<\/li>/);
  assert.equal(src.includes("Only the title and author are looked up online, to find chapter names."), false);
});

test("cancel stops the bar quickly and the next stitch still starts", { timeout: 180_000 }, async () => {
  const file = mp3("Chapter 1.mp3", 90);
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage();
  try {
    await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    await page.locator("h1.wordmark").waitFor();
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(file);
    await page.locator("#book-title").waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill("Cancel Probe");
    await page.locator("#book-author").fill("Ada Author");
    await page.getByRole("button", { name: "Stitch It" }).click();
    await page.waitForFunction(() => {
      const line = document.querySelector(".progress-line2")?.textContent ?? "";
      const match = /(\d+)%/.exec(line);
      return !!match && Number(match[1]) >= 15;
    }, undefined, { timeout: 120_000 });
    const started = Date.now();
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.locator(".progress-line1", { hasText: "Cancelling…" }).waitFor({ timeout: 200 });
    const cancellingMs = Date.now() - started;
    assert.equal(await page.getByRole("button", { name: "Cancel" }).isDisabled(), true);
    await page.getByRole("button", { name: "Stitch It" }).waitFor({ timeout: 1_500 });
    const readyMs = Date.now() - started;
    assert.ok(cancellingMs <= 200, `cancelling text ${cancellingMs}ms`);
    assert.ok(readyMs <= 1_500, `ready ${readyMs}ms`);
    assert.match(await page.evaluate(() => document.activeElement?.textContent ?? ""), /Stitch It/);
    const left = 2_000 - (Date.now() - started);
    if (left > 0) await page.waitForTimeout(left);
    assert.deepEqual(await tmpNames(page), []);
    await page.getByRole("button", { name: "Stitch It" }).click();
    await page.getByRole("button", { name: "Cancel" }).waitFor({ timeout: 30_000 });
    assert.equal(await page.locator("#book-title").isDisabled(), true);
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Stitch It" }).waitFor({ timeout: 15_000 });
  } finally {
    await browser.close();
  }
});

test("reloading mid-run leaves no temp file", { timeout: 180_000 }, async () => {
  const file = mp3("Chapter 1.mp3", 60);
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage();
  try {
    await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    await page.locator("h1.wordmark").waitFor();
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(file);
    await page.locator("#book-title").waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill("Reload Probe");
    await page.locator("#book-author").fill("Ada Author");
    await page.getByRole("button", { name: "Stitch It" }).click();
    await page.waitForFunction(`(async () => {
      try {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle("bindery-tmp");
        for await (const [name] of dir.entries()) if (String(name).endsWith(".payload")) return true;
      } catch (e) {}
      return false;
    })()`, undefined, { timeout: 60_000 });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator("h1.wordmark").waitFor();
    await page.waitForTimeout(2_000);
    assert.deepEqual(await tmpNames(page), []);
  } finally {
    await browser.close();
  }
});

test("a delayed Audible cover is still in the file when Stitch It is immediate", { timeout: 180_000 }, async () => {
  const cover = jpeg();
  const files = [mp3("01.mp3", 6), mp3("02.mp3", 6)];
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage();
  let sawCover: () => void = () => {};
  const coverStarted = new Promise<void>((resolve) => {
    sawCover = resolve;
  });
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      await route.fulfill({
        json: {
          products: [{
            asin: "B0TEST0001",
            title: "Sample Book",
            authors: ["Ada Author"],
            narrators: ["Nora Narrator"],
            runtimeMin: 1,
          }],
        },
      });
    });
    await page.route("**/api.audnex.us/**", async (route) => {
      const url = route.request().url();
      if (url.includes("/chapters")) {
        await route.fulfill({
          json: {
            runtimeLengthMs: 12_000,
            brandIntroDurationMs: 0,
            brandOutroDurationMs: 0,
            chapters: [
              { title: "Opening", startOffsetMs: 0, lengthMs: 6_000 },
              { title: "Closing", startOffsetMs: 6_000, lengthMs: 6_000 },
            ],
          },
        });
        return;
      }
      await route.fulfill({ json: { image: "https://m.media-amazon.com/images/I/cover.jpg" } });
    });
    await page.route("**/m.media-amazon.com/**", async (route) => {
      sawCover();
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      await route.fulfill({ status: 200, contentType: "image/jpeg", body: cover });
    });
    await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    await page.locator("h1.wordmark").waitFor();
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(files);
    await page.locator("#book-title").waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill("Sample Book");
    await page.locator("#book-author").fill("Ada Author");
    await page.getByRole("button", { name: "Stitch It" }).waitFor();
    await coverStarted;
    await page.getByRole("button", { name: "Stitch It" }).click();
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 180_000 }),
      page.getByRole("button", { name: "Download" }).click(),
    ]);
    const saved = path.join(tmpdir(), `fix40-${Date.now()}.m4b`);
    await download.saveAs(saved);
    assert.ok(readFileSync(saved).includes(Buffer.from("covr")));
  } finally {
    await browser.close();
  }
});

test("an extensionless MP3 is kept and a nameless text file is rejected", { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix40-folder-"));
  const good = mp3("track.mp3", 1);
  const bare = path.join(dir, "10 Tenth no extension");
  writeFileSync(bare, readFileSync(good));
  writeFileSync(path.join(dir, "readme"), Buffer.from("hello this is not audio"));
  writeFileSync(path.join(dir, ".secret"), Buffer.from("hidden"));
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    await page.locator("h1.wordmark").waitFor();
    await page.locator('input[type="file"][webkitdirectory]').setInputFiles(dir);
    await page.locator(".row").first().waitFor({ timeout: 60_000 });
    const text = await page.locator(".rows").innerText();
    assert.match(text, /Tenth no extension/);
    assert.match(text, /This isn't an MP3\. Remove it\./);
    assert.doesNotMatch(text, /secret/);
  } finally {
    await browser.close();
  }
});

test("rows do not overlap at 320px and small controls hit 44px at 390px", { timeout: 180_000 }, async () => {
  const whole = mp3("01.mp3", 2);
  const cut = path.join(path.dirname(whole), "02.mp3");
  const bytes = readFileSync(whole);
  writeFileSync(cut, bytes.subarray(0, Math.max(64, bytes.length - 80)));
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 320, height: 800 } });
  try {
    await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    await page.locator("h1.wordmark").waitFor();
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([whole, cut]);
    await page.locator(".cut-line").waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill("Rows");
    await page.locator("#book-author").fill("Ada Author");
    const overlap = await page.evaluate(() => {
      const rows = [...document.querySelectorAll<HTMLElement>(".row")];
      const gaps = rows.slice(0, -1).map((row, index) => {
        const next = rows[index + 1];
        return row.getBoundingClientRect().bottom <= next.getBoundingClientRect().top;
      });
      const note = document.querySelector<HTMLElement>(".cut-line");
      if (!note) return { gaps, clipped: true, sample: true };
      const own = note.scrollHeight <= note.clientHeight + 1;
      note.textContent = "123456789012345678901234567890123456789012345678901234567890";
      const sample = note.scrollHeight <= note.clientHeight + 1;
      return { gaps, clipped: !own, sample: !sample };
    });
    assert.ok(overlap.gaps.every(Boolean), `overlap ${overlap.gaps.join(",")}`);
    assert.equal(overlap.clipped, false);
    assert.equal(overlap.sample, false);

    const sizeOf = () => page.evaluate(() => {
      const size = (el: Element | null) => {
        if (!el) return { w: 0, h: 0 };
        const before = getComputedStyle(el, "::before");
        return { w: parseFloat(before.width), h: parseFloat(before.height) };
      };
      const toolbar = document.querySelector(".list-toolbar");
      const add = [...toolbar?.querySelectorAll("button") ?? []].find((button) => button.textContent?.includes("+ Add more"));
      const edit = [...toolbar?.querySelectorAll("button") ?? []].find((button) => button.textContent?.trim() === "Edit");
      return {
        add: size(add ?? null),
        edit: size(edit ?? null),
        grip: size(document.querySelector(".row .handle")),
        name: size(document.querySelector(".row .name")),
        menu: size(document.querySelector(".menu-btn")),
        narrator: size(document.querySelector(".add-narrator")),
      };
    });
    const narrow = await sizeOf();
    for (const name of ["grip", "name"] as const) {
      const box = narrow[name];
      assert.ok(box.w >= 44 && box.h >= 44, `320 ${name} ${box.w}x${box.h}`);
    }
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const remove = await page.evaluate(() => {
      const button = document.querySelector<HTMLElement>(".row .remove");
      if (!button) return { w: 0, h: 0 };
      const rect = button.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const hit = (x: number, y: number) => {
        const el = document.elementFromPoint(x, y);
        return !!el && (el === button || button.contains(el));
      };
      let left = cx;
      let right = cx;
      let top = cy;
      let bottom = cy;
      for (let x = Math.floor(cx); x >= 0 && hit(x, cy); x -= 1) left = x;
      for (let x = Math.ceil(cx); x < window.innerWidth && hit(x, cy); x += 1) right = x;
      for (let y = Math.floor(cy); y >= 0 && hit(cx, y); y -= 1) top = y;
      for (let y = Math.ceil(cy); y < window.innerHeight && hit(cx, y); y += 1) bottom = y;
      return { w: right - left + 1, h: bottom - top + 1 };
    });
    assert.ok(remove.w >= 44 && remove.h >= 44, `320 remove ${remove.w}x${remove.h}`);
    await page.getByRole("button", { name: "Done editing" }).click();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => document.fonts.ready);
    const hits = await sizeOf();
    for (const [name, box] of Object.entries(hits)) {
      assert.ok(box.w >= 44 && box.h >= 44, `${name} ${box.w}x${box.h}`);
    }

    await page.getByRole("button", { name: "Menu" }).click();
    await page.getByRole("button", { name: "Privacy" }).click();
    assert.match(await page.locator(".how-dialog").innerText(), new RegExp(PRIVACY.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  } finally {
    await browser.close();
  }
});
