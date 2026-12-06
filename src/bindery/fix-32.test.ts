import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

test("edit mode, chapter removal, and the wrong-link input are wired in source", () => {
  const app = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const toolbar = app.slice(app.indexOf('className="list-toolbar"'), app.indexOf('className="reorder-hint"'));
  assert.match(toolbar, /\+ Add more/);
  assert.match(toolbar, />Edit</);
  assert.equal(toolbar.includes("lookup-stats"), false);
  assert.equal(toolbar.includes("Start over"), false);
  const list = app.slice(app.indexOf('className="reorder-hint"'), app.indexOf('className="lookup-line"'));
  assert.equal(list.includes("lookup-stats"), false);
  const coverCol = app.slice(app.indexOf('className="cover-col"'), app.indexOf('className="fields"'));
  assert.match(coverCol, /className="lookup-stats"/);
  assert.ok(coverCol.indexOf("<CoverBox") < coverCol.indexOf('className="lookup-stats"'));
  assert.match(app, /aria-label="Done editing"/);
  assert.match(app, />Delete All</);
  assert.match(app, /aria-label=\{`Remove chapter /);
  assert.match(app, /Removed\. <button type="button" className="text-btn" onClick=\{undoRemove\}>Undo<\/button>/);
  assert.match(app, /setTimeout\(\(\) => commitPendingRemove\(\), 5_000\)/);
  assert.match(app, /\(wrong chapter names\?\)/);
  assert.match(app, /aria-label="Use this link"/);
  assert.match(app, /aria-label="Cancel"/);
  assert.match(app, /setLinkError\("Invalid link"\)/);
  assert.match(app, /function SmallCheck\(\)/);
  assert.match(app, /<svg className="icon-check"/);
  assert.equal(app.includes("✓"), false);
  assert.equal(app.includes("(use a different link)"), false);
  assert.equal(app.includes(">Use<"), false);
  assert.match(css, /\.lookup-line \.lookup-alt\s*\{[^}]*font-size:\s*0\.8em/s);
  assert.match(css, /\.lookup-line \.lookup-alt\s*\{[^}]*color:\s*var\(--muted\)/s);
  assert.match(css, /\.list-toolbar \.text-btn\.danger[\s\S]*color:\s*var\(--danger\)/);
  assert.match(app, /\[phase, title, author, narrator, structureKey, lookupNonce\]/);
});

function parts(count: number, chapterNames = false): string[] {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix32-"));
  const base = path.join(dir, "base.mp3");
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", "1", "-c:a", "libmp3lame", "-q:a", "9", base,
  ], { stdio: "ignore" });
  const files: string[] = [];
  for (let n = 1; n <= count; n++) {
    const file = path.join(dir, chapterNames ? `Chapter ${n}.mp3` : `Part ${n}.mp3`);
    copyFileSync(base, file);
    files.push(file);
  }
  return files;
}

async function openList(page: Page, count = 4, chapterNames = false) {
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
  await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(parts(count, chapterNames));
  await page.locator(".lookup-stats").waitFor();
  await page.locator(".row").nth(count - 1).waitFor({ timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
}

test("edit mode removes a chapter, reorders, and delete all still undoes", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await openList(page, 4);
    assert.equal(await page.locator(".row .remove").count(), 0);
    const statsBefore = (await page.locator(".lookup-stats").innerText()).replace(/\s+/g, " ").trim();
    assert.match(statsBefore, /^4 chapters\b/);

    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("button", { name: "Done editing" }).waitFor();
    const danger = await page.getByRole("button", { name: "Delete All" }).evaluate((el) => getComputedStyle(el).color);
    assert.equal(danger, "rgb(240, 154, 128)");
    assert.equal(await page.locator(".row .remove").count(), 4);
    assert.deepEqual(
      await page.locator(".row .remove").evaluateAll((els) => els.map((el) => el.getAttribute("aria-label"))),
      ["Remove chapter 1", "Remove chapter 2", "Remove chapter 3", "Remove chapter 4"],
    );
    for (const button of await page.locator(".row .remove").all()) {
      assert.equal(await button.locator("svg").count(), 1);
    }
    assert.equal(await page.locator(".row .handle").first().isDisabled(), false);

    const names = await page.locator(".rows .name").allInnerTexts();
    await page.locator(".row").first().locator(".handle").focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowDown");
    await page.waitForFunction((expected) => document.querySelector(".rows .name")?.textContent === expected, names[1]);
    await page.keyboard.press("Space");
    const moved = await page.locator(".rows .name").allInnerTexts();
    assert.deepEqual(moved, [names[1], names[0], names[2], names[3]]);

    await page.getByRole("button", { name: "Remove chapter 2" }).click();
    assert.match((await page.locator(".removed-undo").innerText()).replace(/\s+/g, " ").trim(), /^Removed\. Undo$/);
    const statsMid = (await page.locator(".lookup-stats").innerText()).replace(/\s+/g, " ").trim();
    assert.match(statsMid, /^3 chapters\b/);
    assert.notEqual(statsMid, statsBefore);
    await page.locator(".removed-undo").getByRole("button", { name: "Undo" }).click();
    assert.equal(await page.locator(".removed-undo").count(), 0);
    assert.equal((await page.locator(".lookup-stats").innerText()).replace(/\s+/g, " ").trim(), statsBefore);
    assert.equal(await page.locator(".row").count(), 4);

    await page.getByRole("button", { name: "Remove chapter 1" }).click();
    await page.locator(".removed-undo").waitFor();
    await page.waitForTimeout(5_200);
    assert.equal(await page.locator(".removed-undo").count(), 0);
    assert.equal(await page.locator(".row").count(), 3);

    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".row .remove").count(), 0);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("button", { name: "Done editing" }).click();
    assert.equal(await page.getByRole("button", { name: "Edit", exact: true }).count(), 1);

    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("button", { name: "Delete All" }).click();
    await page.locator(".zone").waitFor();
    assert.match((await page.locator(".cleared-undo").innerText()).replace(/\s+/g, " ").trim(), /^Undo$/);
    assert.equal(await page.locator(".lookup-stats").count(), 0);
    await page.locator(".cleared-undo").getByRole("button", { name: "Undo" }).click();
    await page.locator(".row").nth(2).waitFor();
    assert.equal(await page.locator(".lookup-stats").count(), 1);
  } finally {
    await browser.close();
  }
});

test("the last chapter clears like delete all", { timeout: 90_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await openList(page, 1);
    await page.locator("#book-title").fill("Kept Title");
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("button", { name: "Remove chapter 1" }).click();
    await page.locator(".zone").waitFor();
    assert.match((await page.locator(".cleared-undo").innerText()).replace(/\s+/g, " ").trim(), /^Undo$/);
    assert.equal(await page.locator(".removed-undo").count(), 0);
    assert.equal(await page.locator(".row").count(), 0);
    await page.locator(".cleared-undo").getByRole("button", { name: "Undo" }).click();
    await page.locator(".row").waitFor();
    assert.equal(await page.locator(".row").count(), 1);
    assert.equal(await page.locator("#book-title").inputValue(), "Kept Title");
  } finally {
    await browser.close();
  }
});

test("a bad link replaces the line inline and says Invalid link", { timeout: 90_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await openList(page, 2, true);
    await page.locator("#book-title").fill("Zzqxv No Such Book");
    await page.locator("#book-author").fill("Nono Writer");
    const add = page.getByRole("button", { name: "Add a link" });
    await add.waitFor({ timeout: 20_000 });
    const before = await page.locator(".lookup-status").boundingBox();
    const lineBefore = await page.locator(".lookup-line").boundingBox();
    assert.ok(before && lineBefore);
    await add.click();
    const input = page.locator(".lookup-form input");
    await input.waitFor();
    const box = await input.boundingBox();
    const lineAfter = await page.locator(".lookup-line").boundingBox();
    assert.ok(box && lineAfter);
    assert.ok(Math.abs(box.width - before.width) <= 1, `input ${box.width} line ${before.width}`);
    assert.ok(Math.abs(lineAfter.height - lineBefore.height) <= 1, `line ${lineBefore.height} -> ${lineAfter.height}`);
    assert.equal(await page.getByText("Failed to find chapter names on Audible.").count(), 0);
    assert.equal(await page.getByRole("button", { name: "Use this link" }).locator("svg").count(), 1);
    assert.equal(await page.getByRole("button", { name: "Cancel" }).locator("svg").count(), 1);

    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await input.fill("not a link");
    await input.press("Enter");
    await page.getByText("Invalid link", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await add.waitFor();
    assert.equal(await page.locator(".lookup-form").count(), 0);
    assert.equal(await page.getByRole("button", { name: "Delete All" }).count(), 1);

    await add.click();
    await input.fill("https://example.com/not-audible");
    await page.getByRole("button", { name: "Use this link" }).click();
    await page.getByText("Invalid link", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Cancel" }).click();
    await add.waitFor();
    assert.equal(await page.locator(".lookup-error").count(), 0);
  } finally {
    await browser.close();
  }
});
