import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

function parts(): string[] {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix13-"));
  const base = path.join(dir, "base.mp3");
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", "1", "-c:a", "libmp3lame", "-q:a", "9", base,
  ], { stdio: "ignore" });
  const files: string[] = [];
  for (let n = 1; n <= 10; n++) {
    const file = path.join(dir, `Part ${n}.mp3`);
    copyFileSync(base, file);
    files.push(file);
  }
  return files;
}

async function openApp(width: number, height: number) {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width, height } });
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
  await page.evaluate(() => document.fonts.ready);
  return { browser, page };
}

async function layout(page: Page) {
  return page.evaluate(() => {
    const bindery = document.querySelector(".bindery");
    if (bindery) bindery.scrollTop = 0;
    const word = document.querySelector("h1.wordmark");
    const sub = document.querySelector(".subtitle");
    const card = document.querySelector(".card");
    if (!word || !sub || !card) throw new Error("missing layout");
    const wr = word.getBoundingClientRect();
    const sr = sub.getBoundingClientRect();
    const cr = card.getBoundingClientRect();
    const style = getComputedStyle(word);
    const names = [...document.querySelectorAll<HTMLElement>(".row .name")].slice(0, 10).map((el) => ({
      text: el.textContent ?? "",
      width: el.getBoundingClientRect().width,
      truncated: el.scrollWidth > el.clientWidth + 1,
    }));
    const idx = document.querySelector<HTMLElement>(".row .idx");
    const len = document.querySelector<HTMLElement>(".row .len");
    return {
      wordTop: wr.top,
      wordH: wr.height,
      lineRatio: parseFloat(style.lineHeight) / parseFloat(style.fontSize),
      gap: cr.top - sr.bottom,
      cardTop: cr.top,
      names,
      idx: idx ? { w: idx.getBoundingClientRect().width, h: idx.getBoundingClientRect().height } : null,
      lenFont: len ? getComputedStyle(len).fontSize : null,
    };
  });
}

function near(actual: number, expected: number, label: string) {
  assert.ok(Math.abs(actual - expected) <= 1, `${label}: ${actual} !~ ${expected}`);
}

test("short screens keep the wordmark and chapter names clear", { timeout: 90_000 }, async () => {
  const { browser, page } = await openApp(1280, 800);
  try {
    const desktop = await layout(page);
    near(desktop.wordTop, 68.6, "1280x800 wordmark");
    near(desktop.wordH, 73.7, "1280x800 wordmark height");
    near(desktop.gap, 68.6, "1280x800 gap");
    near(desktop.cardTop, 241, "1280x800 card");
    near(desktop.lineRatio, 1, "1280x800 line-height");
    assert.equal(desktop.names.length, 0);

    await page.setViewportSize({ width: 1920, height: 1080 });
    const wide = await layout(page);
    near(wide.wordTop, 136, "1920x1080 wordmark");
    near(wide.wordH, 79, "1920x1080 wordmark height");
    near(wide.gap, 136, "1920x1080 gap");
    near(wide.cardTop, 381, "1920x1080 card");
    near(wide.lineRatio, 1, "1920x1080 line-height");

    await page.setViewportSize({ width: 320, height: 568 });
    const narrowEmpty = await layout(page);
    assert.ok(narrowEmpty.wordTop >= 8, `empty 320 wordmark ${narrowEmpty.wordTop}`);
    assert.ok(narrowEmpty.gap >= 12, `empty 320 gap ${narrowEmpty.gap}`);

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(parts());
    await page.locator(".row").nth(9).waitFor({ timeout: 60_000 });
    await page.evaluate(() => document.fonts.ready);

    const desktopList = await layout(page);
    near(desktopList.wordTop, 32, "1280x800 list wordmark");
    near(desktopList.wordH, 73.7, "1280x800 list wordmark height");
    near(desktopList.gap, 32, "1280x800 list gap");
    near(desktopList.cardTop, 167.7, "1280x800 list card");
    near(desktopList.lineRatio, 1, "1280x800 list line-height");
    const first = desktopList.names[0];
    assert.ok(first);
    near(first.width, 333, "1280x800 name column");

    for (const [width, height] of [[320, 568], [390, 844], [1280, 500]] as const) {
      await page.setViewportSize({ width, height });
      const box = await layout(page);
      assert.ok(box.wordTop >= 8, `${width}x${height} wordmark top ${box.wordTop}`);
    }

    await page.setViewportSize({ width: 320, height: 568 });
    const narrow = await layout(page);
    assert.ok(narrow.gap >= 12, `320 gap ${narrow.gap}`);
    assert.equal(narrow.names.length, 10);
    assert.equal(narrow.idx?.w, 22);
    assert.equal(narrow.idx?.h, 22);
    assert.equal(narrow.lenFont, "13px");
    const part10 = narrow.names.find((name) => name.text === "Part 10");
    assert.ok(part10, "missing Part 10");
    for (const name of narrow.names) {
      assert.equal(name.truncated, false, name.text);
      assert.ok(name.width >= 120, `${name.text} column ${name.width}`);
    }
  } finally {
    await browser.close();
  }
});
