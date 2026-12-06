import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

test("the book details block has 20px of padding and a centered cover", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(css, /\.details\s*\{[^}]*padding-top:\s*20px/s);
  assert.match(css, /\.details\s*\{[^}]*padding-bottom:\s*20px/s);
  assert.match(css, /\.details-grid\s*\{[^}]*align-items:\s*center/s);
  assert.equal(css.includes(".fields:has(> .field:last-child)"), false);
});

function parts(): string[] {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix30-"));
  const base = path.join(dir, "base.mp3");
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", "1", "-c:a", "libmp3lame", "-q:a", "9", base,
  ], { stdio: "ignore" });
  const files: string[] = [];
  for (let n = 1; n <= 4; n++) {
    const file = path.join(dir, `Part ${n}.mp3`);
    copyFileSync(base, file);
    files.push(file);
  }
  return files;
}

async function openDetails(page: Page) {
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
  await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(parts());
  await page.locator("#book-title").waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: "+ Add narrator" }).click();
  await page.locator("#book-narrator").waitFor();
  await page.evaluate(() => document.fonts.ready);
}

function measure() {
  const details = document.querySelector<HTMLElement>(".details");
  const grid = document.querySelector<HTMLElement>(".details-grid");
  const label = document.querySelector<HTMLElement>("label[for='book-title']");
  const narrator = document.querySelector<HTMLElement>("#book-narrator");
  const cover = document.querySelector<HTMLElement>(".cover-wrap");
  const fields = document.querySelector<HTMLElement>(".fields");
  const card = document.querySelector<HTMLElement>(".card");
  const bindery = document.querySelector<HTMLElement>(".bindery");
  if (!details || !grid || !label || !narrator || !cover || !fields || !card || !bindery) throw new Error("missing details");
  const detailsBox = details.getBoundingClientRect();
  const borderTop = parseFloat(getComputedStyle(details).borderTopWidth) || 0;
  const labelBox = label.getBoundingClientRect();
  const narratorBox = narrator.getBoundingClientRect();
  const coverBox = cover.getBoundingClientRect();
  const fieldsBox = fields.getBoundingClientRect();
  const next = details.nextElementSibling;
  const nextBox = next instanceof HTMLElement ? next.getBoundingClientRect() : null;
  const beforeTop = next instanceof HTMLElement ? parseFloat(getComputedStyle(next, "::before").top) : Number.NaN;
  const lineTop = nextBox && Number.isFinite(beforeTop) ? nextBox.top + beforeTop : nextBox?.top ?? detailsBox.bottom;
  return {
    cardWidth: card.getBoundingClientRect().width,
    align: getComputedStyle(grid).alignItems,
    padTop: getComputedStyle(details).paddingTop,
    padBottom: getComputedStyle(details).paddingBottom,
    topGap: labelBox.top - (detailsBox.top + borderTop),
    bottomGap: lineTop - narratorBox.bottom,
    coverTop: coverBox.top,
    gridTop: grid.getBoundingClientRect().top,
    coverCenter: coverBox.top + coverBox.height / 2,
    fieldsCenter: fieldsBox.top + fieldsBox.height / 2,
    overflow: bindery.scrollWidth - bindery.clientWidth,
  };
}

test("details padding and cover centering hold at 560px and 375px", { timeout: 90_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await openDetails(page);
    const wide = await page.evaluate(measure);
    assert.equal(wide.cardWidth, 560);
    assert.equal(wide.align, "center");
    assert.equal(wide.padTop, "20px");
    assert.equal(wide.padBottom, "20px");
    assert.ok(Math.abs(wide.topGap - 20) <= 1, `top gap ${wide.topGap}`);
    assert.ok(Math.abs(wide.bottomGap - 20) <= 1, `bottom gap ${wide.bottomGap}`);
    assert.ok(Math.abs(wide.coverTop - wide.gridTop) <= 1, `cover top ${wide.coverTop} grid ${wide.gridTop}`);
    assert.ok(wide.overflow <= 1, `overflow ${wide.overflow}`);

    await page.setViewportSize({ width: 375, height: 812 });
    const phone = await page.evaluate(measure);
    assert.ok(phone.cardWidth < 560, `phone card ${phone.cardWidth}`);
    assert.equal(phone.align, "center");
    assert.equal(phone.padTop, "20px");
    assert.equal(phone.padBottom, "20px");
    assert.ok(Math.abs(phone.topGap - 20) <= 1, `phone top gap ${phone.topGap}`);
    assert.ok(Math.abs(phone.bottomGap - 20) <= 1, `phone bottom gap ${phone.bottomGap}`);
    assert.ok(Math.abs(phone.coverTop - phone.gridTop) <= 1, `phone cover top ${phone.coverTop} grid ${phone.gridTop}`);
    assert.ok(phone.overflow <= 1, `phone overflow ${phone.overflow}`);
  } finally {
    await browser.close();
  }
});
