import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { batchReplacesDropBox } from "./batch.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

test("the batch card stands in for the drop box, and holds the open batch book", () => {
  assert.equal(batchReplacesDropBox([], "empty", false), false);
  assert.equal(batchReplacesDropBox([{}], "empty", false), true);
  assert.equal(batchReplacesDropBox([{}, {}], "ready", true), true);
  assert.equal(batchReplacesDropBox([{}], "making", true), true);
  // A book loaded outside the batch keeps the main card.
  for (const phase of ["ready", "making", "done"]) assert.equal(batchReplacesDropBox([{}], phase, false), false);
});

test("opening a batch swaps the drop box card for the batch card in the same spot, and clearing brings it back", { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-80-"));
  for (const book of ["Book 1", "Book 2"]) {
    mkdirSync(path.join(dir, "Series", book), { recursive: true });
    execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "2", "-c:a", "libmp3lame", "-q:a", "9", path.join(dir, "Series", book, "01.mp3")], { stdio: "ignore" });
  }
  const browser = await chromium.launch({ executablePath: chrome });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    const zone = page.locator(".zone");
    await zone.waitFor();
    const dropCard = await page.locator("main.card").boundingBox();
    const lead = await page.locator(".zone .lead").innerText();
    const input = page.locator("input[data-batch]");
    await input.evaluate((el) => el.setAttribute("webkitdirectory", ""));
    await input.setInputFiles(path.join(dir, "Series"));
    const card = page.locator(".batch.card");
    await card.waitFor();
    assert.equal(await zone.count(), 0);
    assert.equal(await page.locator("main.card").count(), 0);
    const box = await card.boundingBox();
    assert.ok(dropCard && box);
    assert.ok(Math.abs(box.x - dropCard.x) < 1, `x ${box.x} vs ${dropCard.x}`);
    assert.ok(Math.abs(box.y - dropCard.y) < 1, `y ${box.y} vs ${dropCard.y}`);
    assert.ok(Math.abs(box.width - dropCard.width) < 1, `width ${box.width} vs ${dropCard.width}`);
    await page.getByRole("button", { name: "Clear batch" }).click();
    await zone.waitFor();
    assert.equal(await card.count(), 0);
    assert.equal(await page.locator(".zone .lead").innerText(), lead);
  } finally {
    await browser.close();
  }
});
