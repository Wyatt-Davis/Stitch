import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

test("the old chapter count line is gone and the status rows stay whole", () => {
  const app = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.equal(app.includes('className="list-foot"'), false);
  assert.equal(app.includes("formatSpan"), false);
  assert.match(app, /\+ Add more/);
  assert.match(app, /className="lookup-status"/);
  assert.match(app, /className="lookup-seg"/);
  assert.match(app, /className="lookup-stats"/);
  assert.match(app, /Chapter names found on/);
  assert.equal(app.includes("Convert to Numbered Chapters"), false);
  const ordered = app.slice(app.indexOf('className="reorder-hint"'), app.indexOf('className={phase === "making" ? "details'));
  assert.ok(ordered.includes('className="lookup-line"'));
  assert.equal(ordered.includes("lookup-stats"), false);
  assert.ok(app.indexOf('className="cover-col"') < app.indexOf('className="lookup-stats"'));
  assert.match(css, /\.lookup-line\s*\{[^}]*gap:\s*4px/s);
  assert.match(css, /\.lookup-line\s*\{[^}]*font-size:\s*13px/s);
  assert.match(css, /\.lookup-seg,\s*\.lookup-stats\s*\{\s*white-space:\s*nowrap;\s*\}/);
});

function parts(): string[] {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix26-"));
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

async function openList(page: Page) {
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
  await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(parts());
  await page.locator(".lookup-stats").waitFor();
  await page.locator(".row").nth(3).waitFor({ timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
}

function fillFound() {
  const line = document.querySelector<HTMLElement>(".lookup-line");
  const status = line?.querySelector<HTMLElement>(".lookup-status");
  const stats = document.querySelector<HTMLElement>(".lookup-stats");
  const toolbar = document.querySelector<HTMLElement>(".list-toolbar");
  if (!line || !status || !stats || !toolbar) throw new Error("missing status line");
  const before = line.getBoundingClientRect().height;
  status.innerHTML = '<svg class="lookup-mark check" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"></svg><span class="lookup-seg">Chapter names found on <a class="link" href="https://www.audible.com/pd/B00RDN62Z4" target="_blank" rel="noopener">Audible</a></span> <button type="button" class="link lookup-alt">(wrong chapter names?)</button>';
  stats.textContent = "19 chapters · 11h 48m · 340 MB";
  const card = document.querySelector<HTMLElement>(".card");
  const bindery = document.querySelector<HTMLElement>(".bindery");
  if (!card || !bindery) throw new Error("missing card");
  const after = line.getBoundingClientRect().height;
  const segs = [...line.querySelectorAll<HTMLElement>(".lookup-seg, .lookup-alt")];
  const rowsEl = document.querySelector<HTMLElement>(".rows");
  const cover = document.querySelector<HTMLElement>(".cover-wrap");
  const actions = toolbar.querySelector<HTMLElement>(".toolbar-actions");
  const statsBox = stats.getBoundingClientRect();
  const actionBox = actions?.getBoundingClientRect();
  return {
    cardWidth: card.getBoundingClientRect().width,
    before,
    after,
    statusHeight: status.getBoundingClientRect().height,
    lineSize: getComputedStyle(line).fontSize,
    lineColor: getComputedStyle(line).color,
    statsSize: getComputedStyle(stats).fontSize,
    nowrap: segs.every((el) => getComputedStyle(el).whiteSpace === "nowrap"),
    statsNowrap: getComputedStyle(stats).whiteSpace === "nowrap",
    segHeights: segs.map((el) => el.getBoundingClientRect().height),
    sameRow: segs.length >= 2 && Math.abs((segs[0].getBoundingClientRect().top + segs[0].getBoundingClientRect().height / 2) - (segs[1].getBoundingClientRect().top + segs[1].getBoundingClientRect().height / 2)) <= 2,
    statsFollows: rowsEl?.nextElementSibling === line && line.nextElementSibling !== stats,
    statsUnderCover: cover?.nextElementSibling === stats,
    statsBelowRows: !!rowsEl && statsBox.top >= rowsEl.getBoundingClientRect().bottom - 1,
    separateFromActions: !actionBox || Math.abs((statsBox.top + statsBox.height / 2) - (actionBox.top + actionBox.height / 2)) > 4,
    statsInLine: !!line.querySelector(".lookup-stats"),
    overflow: bindery.scrollWidth - bindery.clientWidth,
    foot: document.querySelector(".list-foot")?.textContent ?? "",
    statsText: stats.textContent ?? "",
    count: document.querySelectorAll(".list-foot .count").length,
  };
}

test("status rows hold their segments at a 560px card and a 375px phone", { timeout: 90_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await openList(page);
    const wide = await page.evaluate(fillFound);
    assert.equal(wide.cardWidth, 560);
    assert.equal(wide.count, 0);
    assert.equal(wide.foot.includes("chapter"), false);
    assert.match(wide.statsText, /19 chapters · 11h 48m · 340 MB/);
    assert.equal(wide.lineSize, "13px");
    assert.equal(wide.statsSize, "13px");
    assert.equal(wide.nowrap, true);
    assert.equal(wide.statsNowrap, true);
    assert.equal(wide.statsInLine, false);
    assert.equal(wide.statsUnderCover, true);
    assert.equal(wide.statsBelowRows, true);
    assert.equal(wide.separateFromActions, true);
    assert.ok(Math.abs(wide.after - wide.before) <= 1, `layout shift ${wide.before} -> ${wide.after}`);
    assert.equal(wide.sameRow, true);
    assert.ok(wide.statusHeight <= 22, `status height ${wide.statusHeight}`);
    for (const height of wide.segHeights) assert.ok(height <= 20, `segment height ${height}`);
    assert.ok(wide.overflow <= 1, `horizontal overflow ${wide.overflow}`);

    await page.setViewportSize({ width: 375, height: 812 });
    const phone = await page.evaluate(fillFound);
    assert.ok(phone.cardWidth < 560);
    assert.equal(phone.nowrap, true);
    assert.equal(phone.statsNowrap, true);
    assert.equal(phone.statsInLine, false);
    assert.equal(phone.count, 0);
    for (const height of phone.segHeights) assert.ok(height <= 20, `phone segment height ${height}`);
    assert.ok(phone.overflow <= 1, `phone overflow ${phone.overflow}`);
  } finally {
    await browser.close();
  }
});
