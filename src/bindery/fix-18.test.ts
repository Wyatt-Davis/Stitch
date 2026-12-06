import assert from "node:assert/strict";
import test from "node:test";
import { chromium, type Page } from "playwright";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

async function openLicenses(width: number) {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("button", { name: "Licenses", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  return { browser, page, dialog };
}

async function overflow(page: Page) {
  return page.evaluate(() => {
    const dialog = document.querySelector("[role=dialog]");
    if (!(dialog instanceof HTMLElement)) return ["missing dialog"];
    const bad: string[] = [];
    const nodes = [dialog, ...dialog.querySelectorAll("*")];
    for (const node of nodes) {
      if (!(node instanceof HTMLElement)) continue;
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") continue;
      if (node.clientWidth === 0) continue;
      if (node.scrollWidth > node.clientWidth + 1) {
        const label = typeof node.className === "string" ? node.className : node.tagName;
        bad.push(`${node.tagName}.${label}: ${node.scrollWidth}>${node.clientWidth}`);
      }
    }
    return bad;
  });
}

test("license components start collapsed and their text stays inside the box", { timeout: 60_000 }, async () => {
  const { browser, page, dialog } = await openLicenses(1280);
  try {
    const cards = dialog.locator(".license-card");
    const count = await cards.count();
    assert.ok(count >= 8);
    const details = dialog.locator("details");
    assert.equal(await details.count(), count);
    for (let i = 0; i < count; i += 1) {
      assert.equal(await details.nth(i).evaluate((el) => (el as HTMLDetailsElement).open), false, `card ${i}`);
      assert.equal(await details.nth(i).locator("summary").innerText(), "Details ▸");
    }
    const first = cards.first();
    const before = await first.innerText();
    assert.doesNotMatch(before, /GNU GENERAL PUBLIC LICENSE/);
    assert.doesNotMatch(before, /You can rebuild and replace these files/);
    await first.locator("summary").click();
    const shown = await first.innerText();
    assert.match(shown, /GNU GENERAL PUBLIC LICENSE/);
    assert.match(shown, /You can rebuild and replace these files/);
    assert.match(shown, /complete source and build scripts/);
    assert.match(shown, /ffmpeg-core\.wasm/);
    for (let i = 1; i < count; i += 1) {
      assert.equal(await details.nth(i).evaluate((el) => (el as HTMLDetailsElement).open), false);
    }
    assert.deepEqual(await overflow(page), [], "1280 open");
    await page.setViewportSize({ width: 320, height: 900 });
    assert.deepEqual(await overflow(page), [], "320 open");
    const second = cards.nth(1);
    await second.locator("summary").click();
    assert.match(await second.innerText(), /GNU LESSER GENERAL PUBLIC LICENSE/);
    assert.deepEqual(await overflow(page), [], "320 both open");
  } finally {
    await browser.close();
  }
});
