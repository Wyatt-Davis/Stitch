import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

function parts(count = 3): string[] {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix72-"));
  const base = path.join(dir, "base.mp3");
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", "1", "-c:a", "libmp3lame", "-q:a", "9", base,
  ], { stdio: "ignore" });
  const files: string[] = [];
  for (let n = 1; n <= count; n++) {
    const file = path.join(dir, `Part ${n}.mp3`);
    copyFileSync(base, file);
    files.push(file);
  }
  return files;
}

async function openWithBook(page: Page) {
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
  await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(parts());
  await page.locator(".row").nth(2).waitFor({ timeout: 60_000 });
  await page.locator("#book-title").fill("Undo Book");
  await page.locator("#book-author").fill("Undo Author");
}

const undo = (page: Page) => page.getByRole("button", { name: "Undo start over" });

test("the Apple Books line and Cleared text are gone from the source", () => {
  const app = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.equal(app.includes("Apple Books"), false);
  assert.equal(app.includes("How?"), false);
  assert.equal(/\bsetHow\b|\bhow: /.test(app), false);
  assert.equal(app.includes('className="steps"'), false);
  assert.equal(app.includes("Cleared. <button"), false);
  assert.equal(/\.hint-line|\.steps\b/.test(css), false);
  assert.match(app, /aria-label="Undo start over"/);
});

test("start over shows a centered Undo below the card that restores the book", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await openWithBook(page);
    assert.equal(await undo(page).count(), 0);
    await page.getByRole("button", { name: "Stitch home" }).click();
    await page.locator(".zone").waitFor();
    await undo(page).waitFor();
    assert.equal(await undo(page).innerText(), "Undo");
    assert.equal((await page.locator("main.card").innerText()).includes("Cleared"), false);
    assert.equal(await page.locator("main.card .undo-chip").count(), 0, "Undo must sit outside the card");
    const box = await page.evaluate(() => {
      const card = document.querySelector("main.card")!.getBoundingClientRect();
      const btn = document.querySelector(".undo-chip")!.getBoundingClientRect();
      return { gap: btn.top - card.bottom, center: btn.left + btn.width / 2 - (card.left + card.width / 2), h: btn.height };
    });
    assert.ok(box.gap >= 4 && box.gap <= 32, `gap below card ${box.gap}`);
    assert.ok(Math.abs(box.center) <= 1, `off center by ${box.center}`);
    assert.ok(box.h <= 40, `button height ${box.h}`);

    // Keyboard: Tab reaches it and Enter restores.
    await undo(page).focus();
    await page.keyboard.press("Enter");
    await page.locator(".row").nth(2).waitFor();
    assert.equal(await page.locator("#book-title").inputValue(), "Undo Book");
    assert.equal(await page.locator("#book-author").inputValue(), "Undo Author");
    assert.equal(await page.locator(".row").count(), 3);
    assert.equal(await undo(page).count(), 0);
  } finally {
    await browser.close();
  }
});

test("Undo is reachable with Tab", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage();
  try {
    await openWithBook(page);
    await page.getByRole("button", { name: "Stitch home" }).click();
    await undo(page).waitFor();
    let reached = false;
    for (let i = 0; i < 25 && !reached; i++) {
      await page.keyboard.press("Tab");
      reached = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") === "Undo start over");
    }
    assert.equal(reached, true);
    await page.keyboard.press(" ");
    await page.locator(".row").nth(2).waitFor();
  } finally {
    await browser.close();
  }
});

test("Undo fades and leaves on its own after about 6 seconds", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage();
  try {
    await openWithBook(page);
    await page.getByRole("button", { name: "Stitch home" }).click();
    await undo(page).waitFor();
    await page.waitForTimeout(4_500);
    assert.equal(await undo(page).count(), 1, "still there at 4.5 s");
    await page.locator(".cleared-undo.fading").waitFor({ timeout: 2_000 });
    await undo(page).waitFor({ state: "detached", timeout: 2_000 });
    assert.equal(await page.locator(".row").count(), 0);
    assert.equal(await page.locator(".zone").count(), 1);
  } finally {
    await browser.close();
  }
});

test("adding new files removes Undo right away", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage();
  try {
    await openWithBook(page);
    await page.getByRole("button", { name: "Stitch home" }).click();
    await undo(page).waitFor();
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(parts(2));
    await page.locator(".row").nth(1).waitFor({ timeout: 60_000 });
    assert.equal(await undo(page).count(), 0);
    assert.equal(await page.locator(".row").count(), 2);
  } finally {
    await browser.close();
  }
});
