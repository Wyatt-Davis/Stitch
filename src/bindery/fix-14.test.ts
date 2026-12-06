import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

function mp3s(count: number, embedCover: boolean): { files: string[]; cover: string } {
  const dir = mkdtempSync(path.join(tmpdir(), embedCover ? "happy-path-" : "stitch-fix14-"));
  const cover = path.join(dir, "cover.jpg");
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "color=c=red:s=80x80", "-frames:v", "1", cover,
  ], { stdio: "ignore" });
  const base = path.join(dir, "base.mp3");
  const args = [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    ...(embedCover ? ["-i", cover] : []),
    "-t", "0.4", "-c:a", "libmp3lame", "-q:a", "9",
    ...(embedCover ? ["-map", "0:a", "-map", "1:v", "-id3v2_version", "3", "-metadata:s:v", "title=Album cover", "-metadata:s:v", "comment=Cover (front)"] : []),
    base,
  ];
  execFileSync("ffmpeg", args, { stdio: "ignore" });
  const files: string[] = [];
  for (let n = 1; n <= count; n++) {
    const file = path.join(dir, `Chapter ${n}.mp3`);
    copyFileSync(base, file);
    files.push(file);
  }
  return { files, cover };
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

async function addMp3s(page: Page, files: string[]) {
  await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(files);
  await page.locator(".row").nth(files.length - 1).waitFor({ timeout: 60_000 });
}

test("removing row 2 of 5 with the keyboard focuses the new row 2", { timeout: 60_000 }, async () => {
  const { browser, page, errors } = await openApp();
  try {
    const { files } = mp3s(5, false);
    await addMp3s(page, files);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.locator(".row").nth(1).locator(".remove").focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelectorAll(".row").length === 4);
    const place = await page.evaluate(() => {
      const active = document.activeElement;
      const row = active?.closest(".row");
      const rows = [...document.querySelectorAll(".row")];
      return {
        index: row ? rows.indexOf(row) : -1,
        rows: rows.length,
        label: active?.getAttribute("aria-label"),
      };
    });
    assert.equal(place.rows, 4);
    assert.equal(place.index, 1);
    assert.equal(place.label, "Remove chapter 2");
    assert.equal(errors.length, 0);
  } finally {
    await browser.close();
  }
});

test("removing every happy-path chapter clears the embedded cover and focuses the drop zone", { timeout: 60_000 }, async () => {
  const { browser, page, errors } = await openApp();
  try {
    const { files } = mp3s(5, true);
    await addMp3s(page, files);
    await page.locator(".cover img").waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    for (let n = 0; n < 5; n++) {
      await page.locator(".row").first().locator(".remove").focus();
      await page.keyboard.press("Enter");
    }
    await page.locator(".zone").waitFor();
    await page.waitForFunction(() => document.activeElement?.classList.contains("zone"));
    assert.equal(await page.locator(".cover-added").count(), 0);
    assert.equal(await page.getByText("Cover added. Add the MP3s.").count(), 0);
    assert.equal(await page.locator(".zone img").count(), 0);
    assert.equal(errors.length, 0);
  } finally {
    await browser.close();
  }
});

test("removing the last chapter clears the book the way delete all does, and undo restores a picked cover", { timeout: 60_000 }, async () => {
  const { browser, page, errors } = await openApp();
  try {
    const { files, cover } = mp3s(3, false);
    await addMp3s(page, files);
    await page.locator('input[type="file"]:not([multiple])').setInputFiles(cover);
    await page.locator(".cover img").waitFor({ timeout: 60_000 });
    const src = await page.locator(".cover img").getAttribute("src");
    assert.ok(src);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    for (let n = 0; n < 3; n++) {
      await page.locator(".row").first().locator(".remove").click();
    }
    await page.locator(".zone").waitFor();
    assert.match((await page.locator(".cleared-undo").innerText()).replace(/\s+/g, " ").trim(), /^Undo$/);
    assert.equal(await page.locator(".cover-added img").count(), 0);
    await page.locator(".cleared-undo").getByRole("button", { name: "Undo" }).click();
    await page.locator(".cover img").waitFor();
    assert.equal(await page.locator(".row").count(), 1);
    assert.equal(await page.locator(".cover img").getAttribute("src"), src);
    assert.equal(errors.length, 0);
  } finally {
    await browser.close();
  }
});
