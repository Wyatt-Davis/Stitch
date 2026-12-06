import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import {
  narratorAfterDrop,
  narratorAfterEdit,
  narratorAfterMatch,
  narratorFromTags,
} from "./lookup.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const ASIN = "B00RDN62Z4";
const COVER_URL = "https://m.media-amazon.com/images/I/fix31cover.jpg";

test("audible narrator fills only a blank field and is the only one a miss clears", () => {
  assert.deepEqual(narratorFromTags("David Horovitch"), { source: "tags", narrator: "David Horovitch", open: true });
  assert.deepEqual(narratorFromTags("  "), { source: "none", narrator: "", open: false });
  assert.deepEqual(narratorAfterEdit("Ada Narrator"), { source: "user", narrator: "Ada Narrator", open: true });
  assert.deepEqual(narratorAfterEdit(""), { source: "user", narrator: "", open: false });

  assert.deepEqual(narratorAfterMatch("none", "", "David Horovitch"), { source: "audible", narrator: "David Horovitch", open: true });
  assert.deepEqual(narratorAfterMatch("audible", "David Horovitch", "New Name"), { source: "audible", narrator: "New Name", open: true });
  assert.deepEqual(narratorAfterMatch("user", "Ada Narrator", "David Horovitch"), { source: "user", narrator: "Ada Narrator", open: true });
  assert.deepEqual(narratorAfterMatch("tags", "David Horovitch", "Someone Else"), { source: "audible", narrator: "Someone Else", open: true });
  assert.deepEqual(narratorAfterMatch("audible", "David Horovitch", ""), { source: "none", narrator: "", open: false });
  assert.deepEqual(narratorAfterMatch("tags", "David Horovitch", ""), { source: "tags", narrator: "David Horovitch", open: true });

  assert.deepEqual(narratorAfterDrop("audible", "David Horovitch"), { source: "none", narrator: "", open: false });
  assert.deepEqual(narratorAfterDrop("audible", "Someone Else", "David Horovitch"), { source: "tags", narrator: "David Horovitch", open: true });
  assert.deepEqual(narratorAfterDrop("user", "Ada Narrator"), { source: "user", narrator: "Ada Narrator", open: true });
  assert.deepEqual(narratorAfterDrop("tags", "David Horovitch"), { source: "tags", narrator: "David Horovitch", open: true });
  assert.deepEqual(narratorAfterDrop("none", ""), { source: "none", narrator: "", open: false });
});

function bookFiles(): { audio: string[]; cover: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix31-"));
  const cover = path.join(dir, "user-cover.jpg");
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "color=c=blue:s=80x80", "-frames:v", "1", cover,
  ], { stdio: "ignore" });
  const audio: string[] = [];
  for (let n = 1; n <= 2; n++) {
    const file = path.join(dir, `Chapter ${n}.mp3`);
    execFileSync("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
      "-t", "6", "-c:a", "libmp3lame", "-q:a", "9", file,
    ], { stdio: "ignore" });
    audio.push(file);
  }
  return { audio, cover };
}

function audibleJpeg(): Buffer {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix31-jpg-"));
  const file = path.join(dir, "audible.jpg");
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "color=c=red:s=80x80", "-frames:v", "1", file,
  ], { stdio: "ignore" });
  return readFileSync(file);
}

async function mockAudible(page: Page, jpeg: Buffer) {
  const chapters = {
    runtimeLengthMs: 12_000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: [
      { title: "Opening Bell", startOffsetMs: 0, lengthMs: 6_000 },
      { title: "Closing Bell", startOffsetMs: 6_000, lengthMs: 6_000 },
    ],
  };
  await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
    const q = new URL(route.request().url()).searchParams.get("q") ?? "";
    if (!/buried/i.test(q)) {
      await route.fulfill({ json: { products: [] } });
      return;
    }
    await route.fulfill({
      json: {
        products: [{
          asin: ASIN,
          title: "The Buried Giant",
          authors: ["Kazuo Ishiguro"],
          narrators: ["David Horovitch"],
          runtimeMin: 0,
        }],
      },
    });
  });
  await page.route("**/api.audnex.us/**", async (route) => {
    const url = route.request().url();
    if (url.includes("/chapters")) await route.fulfill({ json: chapters });
    else await route.fulfill({ json: { image: COVER_URL } });
  });
  await page.route("**/m.media-amazon.com/**", async (route) => {
    await route.fulfill({ status: 200, contentType: "image/jpeg", body: jpeg });
  });
}

async function loadMatch(page: Page, audio: string[]) {
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
  await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(audio);
  await page.locator("#book-title").waitFor({ timeout: 60_000 });
  await page.locator("#book-title").fill("The Buried Giant");
  await page.locator("#book-author").fill("Kazuo Ishiguro");
  await page.locator(".name", { hasText: "Opening Bell" }).waitFor({ timeout: 20_000 });
  await page.locator("#book-narrator").waitFor();
  await page.locator(".cover img").waitFor();
}

test("a failed lookup clears audible cover, narrator, and chapter names, including after undo", { timeout: 90_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const { audio } = bookFiles();
  try {
    await mockAudible(page, audibleJpeg());
    await loadMatch(page, audio);
    assert.equal(await page.locator("#book-narrator").inputValue(), "David Horovitch");
    assert.equal(await page.locator(".name", { hasText: "Closing Bell" }).count(), 1);

    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("button", { name: "Delete All" }).click();
    await page.locator(".cleared-undo").getByRole("button", { name: "Undo" }).click();
    await page.locator(".name", { hasText: "Opening Bell" }).waitFor();
    assert.equal(await page.locator("#book-narrator").inputValue(), "David Horovitch");
    assert.equal(await page.locator(".cover img").count(), 1);

    await page.locator("#book-title").fill("Nope");
    await page.getByText("No chapter names found online.").waitFor({ timeout: 20_000 });
    assert.equal(await page.locator("#book-narrator").count(), 0);
    assert.equal(await page.getByRole("button", { name: "Add cover" }).count(), 1);
    assert.deepEqual(await page.locator(".rows .name").allInnerTexts(), ["Chapter 1", "Chapter 2"]);
  } finally {
    await browser.close();
  }
});

test("a typed narrator and a chosen cover stay when the audible match fails", { timeout: 90_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const { audio, cover } = bookFiles();
  try {
    await mockAudible(page, audibleJpeg());
    await loadMatch(page, audio);
    const audibleSrc = await page.locator(".cover img").getAttribute("src");
    await page.locator("#book-narrator").fill("Ada Narrator");
    await page.locator('input[type="file"][accept="image/jpeg,image/png,image/webp,image/heic,.jpg,.jpeg,.png,.webp,.heic"]').setInputFiles(cover);
    await page.waitForFunction((previous) => {
      const img = document.querySelector<HTMLImageElement>(".cover img");
      return !!img && img.getAttribute("src") !== previous;
    }, audibleSrc);
    const userSrc = await page.locator(".cover img").getAttribute("src");

    await page.locator("#book-title").fill("Nope");
    await page.getByText("No chapter names found online.").waitFor({ timeout: 20_000 });
    assert.equal(await page.locator("#book-narrator").inputValue(), "Ada Narrator");
    assert.equal(await page.locator(".cover img").getAttribute("src"), userSrc);
    assert.deepEqual(await page.locator(".rows .name").allInnerTexts(), ["Chapter 1", "Chapter 2"]);
  } finally {
    await browser.close();
  }
});
