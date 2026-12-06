import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

test("add and edit share the row above the list, and the stats sit under the last chapter", () => {
  const app = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(app, /className="list-toolbar"/);
  assert.match(app, /className="lookup-stats"/);
  assert.equal((app.match(/\+ Add more/g) ?? []).length, 1);
  assert.match(app, />Edit</);
  assert.match(app, />Delete All</);
  assert.match(app, /aria-label="Done editing"/);
  assert.match(app, /aria-label=\{`Remove chapter /);
  assert.match(app, /Removed\. <button type="button" className="text-btn" onClick=\{undoRemove\}>Undo<\/button>/);
  assert.equal(app.includes("Start over"), true);
  assert.equal(app.includes("RotateLeftIcon"), false);
  assert.equal(app.includes("start-over"), false);
  assert.match(app, /aria-label="Stitch home" disabled=\{phase === "making"\}/);
  assert.match(app, /<button type="button" className="undo-chip" aria-label="Undo start over" onClick=\{undoClear\}>/);
  assert.equal(app.includes("Cleared. <button"), false);
  assert.match(app, /const CLEAR_UNDO_MS = 6_000;/);
  assert.match(app, /setTimeout\(\(\) => commitPendingRemove\(\), 5_000\)/);
  assert.equal(app.includes("formatSpan"), false);
  assert.equal(app.includes('className="list-foot"'), false);
  const lineAt = app.indexOf('className="lookup-line"');
  const statsAt = app.indexOf('className="lookup-stats"');
  assert.ok(lineAt >= 0 && statsAt > lineAt);
  const lookup = app.slice(lineAt, statsAt);
  assert.equal(lookup.includes("lookup-stats"), false);
  const coverCol = app.slice(app.indexOf('className="cover-col"'), app.indexOf('className="fields"'));
  assert.ok(coverCol.indexOf("<CoverBox") < coverCol.indexOf('className="lookup-stats"'));
  assert.match(app, />Drag to reorder\.</);
  assert.match(css, /\.list-toolbar\s*\{[^}]*font-size:\s*13px/s);
  assert.match(css, /\.list-toolbar\s*\{[^}]*color:\s*var\(--muted\)/s);
  assert.match(css, /\.wordmark \.home\s*\{[^}]*cursor:\s*pointer/s);
  assert.match(css, /\.wordmark \.home:disabled\s*\{\s*cursor:\s*default;\s*\}/);
  assert.match(css, /\.reorder-hint\s*\{[^}]*font-size:\s*13px/s);
  assert.match(css, /\.list-toolbar \.text-btn\.danger[\s\S]*color:\s*var\(--danger\)/);
});

function parts(): string[] {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix29-"));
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

async function measure(page: Page) {
  return page.evaluate(() => {
    const card = document.querySelector<HTMLElement>(".card");
    const bindery = document.querySelector<HTMLElement>(".bindery");
    const stats = document.querySelector<HTMLElement>(".lookup-stats");
    const toolbar = document.querySelector<HTMLElement>(".list-toolbar");
    const hint = document.querySelector<HTMLElement>(".reorder-hint");
    const home = document.querySelector<HTMLElement>(".wordmark .home");
    const cover = document.querySelector<HTMLElement>(".cover-wrap");
    const rowsEl = document.querySelector<HTMLElement>(".rows");
    const line = document.querySelector<HTMLElement>(".lookup-line");
    const add = [...toolbar?.querySelectorAll<HTMLButtonElement>("button") ?? []].find((button) => button.textContent?.includes("+ Add more"));
    const edit = [...toolbar?.querySelectorAll<HTMLButtonElement>("button") ?? []].find((button) => button.textContent?.trim() === "Edit");
    if (!card || !bindery || !stats || !toolbar || !hint || !home || !rowsEl || !add || !edit || !cover) throw new Error("missing toolbar");
    const addBox = add.getBoundingClientRect();
    const editBox = edit.getBoundingClientRect();
    const hintBox = hint.getBoundingClientRect();
    const statsBox = stats.getBoundingClientRect();
    const text = card.innerText ?? "";
    return {
      summaries: text.match(/\d+ chapters?/g) ?? [],
      stats: (stats.innerText ?? "").replace(/\s+/g, " ").trim(),
      toolbarH: toolbar.getBoundingClientRect().height,
      hint: (hint.textContent ?? "").trim(),
      hintNext: toolbar.nextElementSibling === hint,
      addAboveHint: Math.abs(addBox.left - hintBox.left) <= 2 && addBox.bottom <= hintBox.top + 1,
      editRight: editBox.left > addBox.right && Math.abs((editBox.top + editBox.height / 2) - (addBox.top + addBox.height / 2)) <= 4,
      statsBelow: cover.nextElementSibling === stats && statsBox.top >= cover.getBoundingClientRect().bottom - 1,
      foot: document.querySelector(".list-foot")?.textContent ?? "",
      overflow: bindery.scrollWidth - bindery.clientWidth,
      cursor: getComputedStyle(home).cursor,
      word: document.querySelector<HTMLElement>("h1.wordmark")?.innerText ?? "",
      statsSize: getComputedStyle(stats).fontSize,
      hintSize: getComputedStyle(hint).fontSize,
    };
  });
}

test("start over and the stitch title clear the book, and undo puts it back", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    await page.locator("h1.wordmark").waitFor();
    await page.getByRole("button", { name: "Stitch home" }).click();
    assert.equal(await page.locator(".cleared-undo").count(), 0);
    assert.equal(await page.locator(".zone").count(), 1);

    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(parts());
    await page.locator(".lookup-stats").waitFor();
    await page.locator(".row").nth(3).waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill("Zzqxv No Such Book");
    await page.locator("#book-author").fill("Nono Writer");
    await page.getByRole("button", { name: "+ Add narrator" }).click();
    await page.locator("#book-narrator").fill("Narrator N");
    await page.evaluate(() => document.fonts.ready);

    const wide = await measure(page);
    assert.deepEqual(wide.summaries, [wide.summaries[0]]);
    assert.equal(wide.summaries.length, 1);
    assert.match(wide.stats, /^\d+ chapters\b/);
    assert.ok(wide.toolbarH <= 22, `toolbar height ${wide.toolbarH}`);
    assert.equal(wide.hint, "Drag to reorder.");
    assert.equal(wide.hintNext, true);
    assert.equal(wide.addAboveHint, true);
    assert.equal(wide.editRight, true);
    assert.equal(wide.statsBelow, true);
    assert.equal(wide.foot, "");
    assert.ok(wide.overflow <= 1, `overflow ${wide.overflow}`);
    assert.equal(wide.cursor, "pointer");
    assert.equal(wide.word, "Stitch");
    assert.equal(wide.statsSize, "13px");
    assert.equal(wide.hintSize, "13px");

    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("button", { name: "Delete All" }).click();
    await page.locator(".zone").waitFor();
    assert.match((await page.locator(".cleared-undo").innerText()).replace(/\s+/g, " ").trim(), /^Undo$/);
    assert.equal(await page.locator(".row").count(), 0);
    assert.equal(await page.locator(".lookup-stats").count(), 0);

    await page.locator(".cleared-undo").getByRole("button", { name: "Undo" }).click();
    await page.locator(".row").nth(3).waitFor();
    assert.equal(await page.locator("#book-title").inputValue(), "Zzqxv No Such Book");
    assert.equal(await page.locator("#book-author").inputValue(), "Nono Writer");
    assert.equal(await page.locator("#book-narrator").inputValue(), "Narrator N");
    assert.equal(await page.locator(".cleared-undo").count(), 0);
    assert.equal((await measure(page)).summaries.length, 1);

    await page.getByRole("button", { name: "Stitch home" }).click();
    await page.locator(".cleared-undo").waitFor();
    await page.locator(".zone").waitFor();
    assert.equal(await page.locator(".row").count(), 0);
    await page.waitForTimeout(6_200);
    assert.equal(await page.locator(".cleared-undo").count(), 0);
    assert.equal(await page.locator(".zone").count(), 1);
    assert.equal(await page.locator(".row").count(), 0);
    await page.getByRole("button", { name: "Stitch home" }).click();
    assert.equal(await page.locator(".cleared-undo").count(), 0);
  } finally {
    await browser.close();
  }
});
