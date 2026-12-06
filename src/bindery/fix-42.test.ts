import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

function mp3s(names: string[], seconds = 1): string[] {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix42-"));
  return names.map((name) => {
    const file = path.join(dir, name);
    execFileSync("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
      "-t", String(seconds), "-c:a", "libmp3lame", "-q:a", "9", file,
    ], { stdio: "ignore" });
    return file;
  });
}

async function open(page: Page, files: string[]) {
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
  await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(files);
  await page.locator(".row").nth(files.length - 1).waitFor({ timeout: 60_000 });
  await page.locator(".lookup-stats").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
}

async function names(page: Page): Promise<string[]> {
  return page.locator(".row .name").allInnerTexts();
}

async function mouseDrag(page: Page, fromIndex: number, toIndex: number) {
  const from = await page.locator(".row .handle").nth(fromIndex).boundingBox();
  const to = await page.locator(".row").nth(toIndex).boundingBox();
  assert.ok(from && to);
  const x = from.x + from.width / 2;
  const y0 = from.y + from.height / 2;
  const y1 = to.y - 16;
  await page.mouse.move(x, y0);
  await page.mouse.down();
  const steps = 16;
  for (let i = 1; i <= steps; i++) await page.mouse.move(x, y0 + ((y1 - y0) * i) / steps);
  await page.mouse.up();
}

async function touchDrag(page: Page, fromIndex: number, toIndex: number) {
  const from = await page.locator(".row .handle").nth(fromIndex).boundingBox();
  const to = await page.locator(".row").nth(toIndex).boundingBox();
  assert.ok(from && to);
  const x = Math.round(from.x + from.width / 2);
  const y0 = Math.round(from.y + from.height / 2);
  const y1 = Math.round(to.y - 16);
  const client = await page.context().newCDPSession(page);
  const point = (y: number) => [{ x, y, id: 1 }];
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(y0) });
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    await client.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: point(Math.round(y0 + ((y1 - y0) * i) / steps)),
    });
  }
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await client.detach();
}

test("the audible line keeps 16px around every state, and stats sit under the cover", { timeout: 180_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await open(page, mp3s(["Chapter 1.mp3", "Chapter 2.mp3", "Chapter 3.mp3", "Chapter 4.mp3"]));
    const stats = await page.evaluate(() => {
      const cover = document.querySelector<HTMLElement>(".cover-wrap");
      const block = document.querySelector<HTMLElement>(".lookup-stats");
      const grid = document.querySelector<HTMLElement>(".details-grid");
      const bindery = document.querySelector<HTMLElement>(".bindery");
      if (!cover || !block || !grid || !bindery) throw new Error("missing stats");
      const lines = [...block.querySelectorAll("span")].map((el) => (el.textContent ?? "").trim());
      const coverBox = cover.getBoundingClientRect();
      const blockBox = block.getBoundingClientRect();
      return {
        lines,
        sibling: cover.nextElementSibling === block,
        coverTop: coverBox.top,
        gridTop: grid.getBoundingClientRect().top,
        gapTop: blockBox.top - coverBox.bottom,
        marginTop: getComputedStyle(block).marginTop,
        lineGap: getComputedStyle(block).gap,
        size: getComputedStyle(block).fontSize,
        left: Math.abs(blockBox.left - coverBox.left),
        align: getComputedStyle(block).alignItems,
        overflow: bindery.scrollWidth - bindery.clientWidth,
      };
    });
    assert.equal(stats.lines.length, 3);
    assert.match(stats.lines.join(" · "), /^\d+ chapters · \d+m \d+s · .+/);
    assert.equal(stats.sibling, true);
    assert.ok(Math.abs(stats.coverTop - stats.gridTop) <= 1, `cover ${stats.coverTop} grid ${stats.gridTop}`);
    assert.equal(stats.marginTop, "8px");
    assert.ok(Math.abs(stats.gapTop - 8) <= 1, `cover gap ${stats.gapTop}`);
    assert.equal(stats.lineGap, "2px");
    assert.equal(stats.size, "13px");
    assert.ok(stats.left <= 1, `stats left offset ${stats.left}`);
    assert.equal(stats.align, "flex-start");
    assert.ok(stats.overflow <= 1, `overflow ${stats.overflow}`);

    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const phone = await page.evaluate(() => {
        const cover = document.querySelector<HTMLElement>(".cover-wrap");
        const block = document.querySelector<HTMLElement>(".lookup-stats");
        const bindery = document.querySelector<HTMLElement>(".bindery");
        if (!cover || !block || !bindery) throw new Error("missing stats");
        return {
          sibling: cover.nextElementSibling === block,
          under: block.getBoundingClientRect().top >= cover.getBoundingClientRect().bottom - 1,
          lines: block.querySelectorAll("span").length,
          overflow: bindery.scrollWidth - bindery.clientWidth,
        };
      });
      assert.equal(phone.sibling, true, `width ${width}`);
      assert.equal(phone.under, true, `width ${width}`);
      assert.equal(phone.lines, 3, `width ${width}`);
      assert.ok(phone.overflow <= 1, `width ${width} overflow ${phone.overflow}`);
    }

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", (route) => route.fulfill({ json: { products: [] } }));
    await page.route("**/api.audnex.us/**", (route) => route.fulfill({ json: {} }));
    await page.locator("#book-title").fill("Zzqxv No Such Book");
    await page.locator("#book-author").fill("Nono Writer");
    await page.getByText("No chapter names found online.").waitFor({ timeout: 20_000 });
    const failed = await page.locator(".lookup-line").evaluate((el) => {
      const style = getComputedStyle(el);
      return { top: style.marginTop, bottom: style.marginBottom };
    });
    assert.equal(failed.top, "16px");
    assert.equal(failed.bottom, "16px");

    await page.getByRole("button", { name: "Add a link" }).click();
    await page.locator(".lookup-form input").waitFor();
    const linked = await page.locator(".lookup-line").evaluate((el) => {
      const style = getComputedStyle(el);
      return { top: style.marginTop, bottom: style.marginBottom };
    });
    assert.equal(linked.top, "16px");
    assert.equal(linked.bottom, "16px");
  } finally {
    await browser.close();
  }
});

test("mouse and touch drag row 3 above row 1", { timeout: 180_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  try {
    await open(page, mp3s(["01 Alpha.mp3", "02 Beta.mp3", "03 Gamma.mp3"]));
    const before = await names(page);
    await mouseDrag(page, 2, 0);
    assert.deepEqual(await names(page), [before[2], before[0], before[1]]);

    const mid = await names(page);
    await touchDrag(page, 2, 0);
    assert.deepEqual(await names(page), [mid[2], mid[0], mid[1]]);
  } finally {
    await browser.close();
  }
});

test("dragging audible names reorders the files they belong to", { timeout: 180_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const chapters = {
    runtimeLengthMs: 18_000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: [
      { title: "Opening Bell", startOffsetMs: 0, lengthMs: 6_000 },
      { title: "Middle Bell", startOffsetMs: 6_000, lengthMs: 6_000 },
      { title: "Closing Bell", startOffsetMs: 12_000, lengthMs: 6_000 },
    ],
  };
  let chapterFetches = 0;
  await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
    await route.fulfill({
      json: {
        products: [{
          asin: "B00RDN62Z4",
          title: "The Buried Giant",
          authors: ["Kazuo Ishiguro"],
          narrators: ["David Horovitch"],
          runtimeMin: 1,
        }],
      },
    });
  });
  await page.route("**/api.audnex.us/**", async (route) => {
    const url = route.request().url();
    if (url.includes("/chapters")) {
      chapterFetches += 1;
      await route.fulfill({ json: chapters });
    } else {
      await route.fulfill({ json: { image: null } });
    }
  });
  try {
    await open(page, mp3s(["Chapter 1.mp3", "Chapter 2.mp3", "Chapter 3.mp3"], 6));
    await page.locator("#book-title").fill("The Buried Giant");
    await page.locator("#book-author").fill("Kazuo Ishiguro");
    await page.locator(".name", { hasText: "Opening Bell" }).waitFor({ timeout: 20_000 });
    const found = await page.locator(".lookup-line").evaluate((el) => {
      const style = getComputedStyle(el);
      return { top: style.marginTop, bottom: style.marginBottom, text: el.textContent ?? "" };
    });
    assert.equal(found.top, "16px");
    assert.equal(found.bottom, "16px");
    assert.match(found.text, /Chapter names found on/);
    const fetchedBefore = chapterFetches;
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await mouseDrag(page, 2, 0);
    await page.waitForTimeout(400);
    assert.deepEqual(await names(page), ["Closing Bell", "Opening Bell", "Middle Bell"]);
    assert.ok(chapterFetches >= fetchedBefore, "file-order check did not run");
  } finally {
    await browser.close();
  }
});
