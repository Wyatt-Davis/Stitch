import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const LONG = "This file is cut off. Check that it plays through. The rest of this warning is long enough to wrap onto a second line.";

function mp3(file: string, seconds: number) {
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", String(seconds), "-c:a", "libmp3lame", "-q:a", "9", file,
  ], { stdio: "ignore" });
}

test("warning text stays inside every row at 320, 390, 960, 1280, and 200% zoom", { timeout: 180_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix48-"));
  const whole = path.join(dir, "01.mp3");
  mp3(whole, 2);
  const cut = path.join(dir, "bonus material with an extremely long file name that keeps going.mp3");
  writeFileSync(cut, readFileSync(whole).subarray(0, Math.max(64, readFileSync(whole).length - 80)));
  writeFileSync(path.join(dir, "03 empty.mp3"), Buffer.alloc(0));
  writeFileSync(path.join(dir, "04 not an mp3.mp3"), Buffer.from("this is not audio"));
  writeFileSync(path.join(dir, "05 unreadable.mp3"), Buffer.from("ID3junk"));
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    await page.locator("h1.wordmark").waitFor();
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([
      whole,
      cut,
      path.join(dir, "03 empty.mp3"),
      path.join(dir, "04 not an mp3.mp3"),
      path.join(dir, "05 unreadable.mp3"),
    ]);
    await page.locator(".cut-line").waitFor({ timeout: 60_000 });
    await page.locator(".row.bad").first().waitFor();

    const spill = () => page.evaluate(() => {
      const bad: string[] = [];
      [...document.querySelectorAll<HTMLElement>(".row")].forEach((row, index) => {
        const bottom = row.getBoundingClientRect().bottom;
        let max = bottom;
        for (const el of row.querySelectorAll<HTMLElement>("*")) {
          max = Math.max(max, el.getBoundingClientRect().bottom);
        }
        if (max > bottom + 0.5) bad.push(`${index}:${row.className}:${(max - bottom).toFixed(1)}`);
      });
      return bad;
    });

    const setNote = (text: string) => page.evaluate((value) => {
      for (const line of document.querySelectorAll<HTMLElement>(".cut-line")) {
        const span = line.querySelector("span");
        if (span) span.textContent = value;
        else line.textContent = value;
        line.title = value;
      }
    }, text);

    for (const text of ["Cut off.", LONG]) {
      await setNote(text);
      for (const width of [320, 390, 960, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        assert.deepEqual(await spill(), [], `${text.slice(0, 12)} @ ${width}`);
      }
    }

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => { document.documentElement.style.zoom = "2"; });
    assert.deepEqual(await spill(), [], "200% zoom");
    await page.evaluate(() => { document.documentElement.style.zoom = "1"; });

    await page.setViewportSize({ width: 320, height: 800 });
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
  } finally {
    await browser.close();
  }
});

test("the didn't-line-up mark stays on the first line, and the slow note clears the divider", { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix48b-"));
  const file = path.join(dir, "01.mp3");
  mp3(file, 2);
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    await page.locator("h1.wordmark").waitFor();
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(file);
    await page.locator(".card > .btn").waitFor({ timeout: 60_000 });
    await page.evaluate(() => {
      const line = document.querySelector<HTMLElement>(".lookup-line");
      if (!line) throw new Error("missing lookup line");
      line.innerHTML = '<div class="lookup-status"><svg class="lookup-mark miss" width="14" height="14" viewBox="0 0 14 14"></svg><span class="lookup-copy">Found the book, but its chapters didn\'t line up with your files. <button type="button" class="link">Add a link</button> to your edition.</span></div>';
      const btn = document.querySelector<HTMLElement>(".card > .btn");
      if (!btn) throw new Error("missing stitch");
      const notes = document.createElement("div");
      notes.className = "notes";
      notes.innerHTML = "<p>This may take a while on this computer.</p>";
      btn.before(notes);
    });

    for (const width of [960, 1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const placed = await page.evaluate(() => {
        const mark = document.querySelector<HTMLElement>(".lookup-mark");
        const copy = document.querySelector<HTMLElement>(".lookup-copy");
        if (!mark || !copy) throw new Error("missing lookup");
        const markBox = mark.getBoundingClientRect();
        const copyBox = copy.getBoundingClientRect();
        return {
          top: Math.abs(markBox.top - copyBox.top),
          beside: markBox.right < copyBox.left,
        };
      });
      assert.ok(placed.top <= 4, `${width} mark top ${placed.top}`);
      assert.equal(placed.beside, true, `${width} mark is not beside the copy`);
    }

    const gap = await page.evaluate(() => {
      const note = document.querySelector<HTMLElement>(".notes p");
      const btn = document.querySelector<HTMLElement>(".card > .btn");
      if (!note || !btn) throw new Error("missing note");
      const line = btn.getBoundingClientRect().top + parseFloat(getComputedStyle(btn, "::before").top);
      return line - note.getBoundingClientRect().bottom;
    });
    assert.ok(Math.abs(gap - 16) <= 1, `note gap ${gap}`);
  } finally {
    await browser.close();
  }
});
