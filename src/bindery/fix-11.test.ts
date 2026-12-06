import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

function mp3(seconds: number): string {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix11-"));
  const file = path.join(dir, "Chapter 1.mp3");
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", String(seconds), "-c:a", "libmp3lame", "-q:a", "9", file,
  ], { stdio: "ignore" });
  return file;
}

async function openApp() {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
  return { browser, page, errors };
}

async function chooseMp3(page: Page, file: string) {
  await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(file);
  await page.locator("#book-title").waitFor({ timeout: 60_000 });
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

test("book details lock while stitching and cancel clears the temp file", { timeout: 120_000 }, async () => {
  const file = mp3(45);
  const { browser, page, errors } = await openApp();
  try {
    await chooseMp3(page, file);
    await page.locator("#book-title").fill("Original Title");
    await page.locator("#book-author").fill("Ada Author");
    await page.getByRole("button", { name: "Stitch It" }).click();
    await page.waitForFunction(`(() => {
      const el = document.querySelector("#book-title");
      return el instanceof HTMLInputElement && el.disabled;
    })()`, { timeout: 60_000 });
    assert.equal(await page.locator("#book-author").isDisabled(), true);
    assert.equal(await page.getByRole("button", { name: "+ Add narrator" }).isDisabled(), true);
    assert.equal(await page.getByRole("button", { name: "Add cover" }).isDisabled(), true);
    await page.waitForFunction(`(async () => {
      try {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle("bindery-tmp");
        for await (const [name] of dir.entries()) {
          if (String(name).endsWith(".payload")) return true;
        }
      } catch (e) {}
      return false;
    })()`, { timeout: 60_000 });
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.waitForFunction(`(() => {
      const el = document.querySelector("#book-title");
      return el instanceof HTMLInputElement && !el.disabled;
    })()`, { timeout: 60_000 });
    assert.equal(await page.locator("#book-author").isDisabled(), false);
    assert.equal(await page.getByRole("button", { name: "+ Add narrator" }).isDisabled(), false);
    assert.equal(await page.getByRole("button", { name: "Add cover" }).isDisabled(), false);
    assert.deepEqual(await tmpNames(page), []);
    await page.getByRole("button", { name: "+ Add narrator" }).click();
    await page.locator("#book-narrator").fill("Nora Narrator");
    await page.getByRole("button", { name: "Stitch It" }).click();
    await page.waitForFunction(`(() => {
      const el = document.querySelector("#book-narrator");
      return el instanceof HTMLInputElement && el.disabled;
    })()`, { timeout: 60_000 });
    assert.equal(await page.locator("#book-title").isDisabled(), true);
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.waitForFunction(`(() => {
      const el = document.querySelector("#book-narrator");
      return el instanceof HTMLInputElement && !el.disabled;
    })()`, { timeout: 60_000 });
    assert.deepEqual(await tmpNames(page), []);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test("the done screen title matches the title written into the file", { timeout: 180_000 }, async () => {
  const file = mp3(2);
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix11-out-"));
  const { browser, page, errors } = await openApp();
  const logs: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") logs.push(msg.text());
  });
  try {
    await chooseMp3(page, file);
    await page.locator("#book-title").fill("Original Title");
    await page.locator("#book-author").fill("Ada Author");
    await page.getByRole("button", { name: "Stitch It" }).click();
    await page.waitForFunction(`(() => {
      const el = document.querySelector("#book-title");
      return el instanceof HTMLInputElement && el.disabled;
    })()`, { timeout: 60_000 });
    assert.equal(await page.locator("#book-title").isDisabled(), true);
    await page.evaluate(`(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      const title = document.querySelector("#book-title");
      set.call(title, "Edited While Making");
      title.dispatchEvent(new Event("input", { bubbles: true }));
      const author = document.querySelector("#book-author");
      set.call(author, "Edited Author");
      author.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    assert.equal(await page.locator("#book-title").inputValue(), "Edited While Making");
    assert.equal(await page.locator("#book-author").inputValue(), "Edited Author");
    try {
      await page.getByRole("heading", { name: "Ready" }).waitFor({ timeout: 180_000 });
    } catch (err) {
      throw new Error(`${(await page.locator("body").innerText()).slice(0, 1500)}\n${logs.join("\n")}\n${errors.join("\n")}\n${String(err)}`);
    }
    assert.equal(await page.locator(".summary-title").innerText(), "Original Title");
    assert.match(await page.locator(".summary-meta").first().innerText(), /^Ada Author · [\d.]+ (?:B|KB|MB|GB) · \d+ chapters?$/);
    assert.equal(await page.locator("#book-title").count(), 0);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download" }).click(),
    ]);
    const saved = path.join(dir, "book.m4b");
    await download.saveAs(saved);
    const bytes = readFileSync(saved);
    const title = ilstText(bytes, Buffer.from([0xa9, 0x6e, 0x61, 0x6d]));
    const author = ilstText(bytes, Buffer.from([0xa9, 0x41, 0x52, 0x54]));
    assert.equal(title, "Original Title");
    assert.equal(author, "Ada Author");
    assert.equal(await page.locator(".summary-title").innerText(), title);
    assert.equal(download.suggestedFilename(), "Original Title - Ada Author.m4b");
    assert.equal(await page.locator(".filemeta").count(), 0);
    assert.doesNotMatch(await page.locator(".summary").innerText(), /Edited While Making|Edited Author/);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
