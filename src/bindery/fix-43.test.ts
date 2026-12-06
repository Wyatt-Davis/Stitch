import assert from "node:assert/strict";
import test from "node:test";
import { chromium, type BrowserContext, type Page } from "playwright";
import { detectPhone, STITCH_URL, type PhoneSignals } from "./phone.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36";
const IPAD = "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const DESKTOP = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36";

function signals(partial: Partial<PhoneSignals> & Pick<PhoneSignals, "userAgent">): PhoneSignals {
  return {
    mobile: false,
    coarse: false,
    hoverNone: false,
    screenWidth: 1440,
    ...partial,
  };
}

test("phone detection blocks phones, not a narrow desktop or an iPad", () => {
  assert.equal(detectPhone(signals({ userAgent: IPHONE })), true);
  assert.equal(detectPhone(signals({ userAgent: ANDROID })), true);
  assert.equal(detectPhone(signals({ userAgent: "Mozilla/5.0 (Windows Phone 10.0; Android 6.0.1) Mobile" })), true);
  assert.equal(detectPhone(signals({ userAgent: DESKTOP, mobile: true })), true);
  assert.equal(detectPhone(signals({ userAgent: DESKTOP, screenWidth: 400 })), false);
  assert.equal(detectPhone(signals({ userAgent: DESKTOP, coarse: true, hoverNone: true, screenWidth: 400 })), true);
  assert.equal(detectPhone(signals({ userAgent: DESKTOP, coarse: true, hoverNone: true, screenWidth: 800 })), false);
  assert.equal(detectPhone(signals({ userAgent: DESKTOP, coarse: true, hoverNone: false, screenWidth: 400 })), false);
  assert.equal(detectPhone(signals({ userAgent: IPAD, mobile: true, coarse: true, hoverNone: true, screenWidth: 400 })), false);
  assert.equal(detectPhone(signals({ userAgent: "Mozilla/5.0 (Linux; Android 13; SM-T870) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36", screenWidth: 1280 })), false);
});

const ENGINE = /\/src\/bindery\/app\.tsx|\/@bindery\/engine|packages\/engine|ffmpeg-core|ffmpeg\/core|stitch-relay|audnex\.us|worker\.ts/;

async function watch(page: Page): Promise<string[]> {
  const urls: string[] = [];
  page.on("request", (request) => urls.push(request.url()));
  return urls;
}

async function openPhone(context: BrowserContext): Promise<{ page: Page; urls: string[] }> {
  const page = await context.newPage();
  await page.addInitScript(() => {
    const writes: string[] = [];
    (window as unknown as { __writes: string[] }).__writes = writes;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          writes.push(text);
        },
      },
    });
  });
  const urls = await watch(page);
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Stitch works on a computer" }).waitFor();
  return { page, urls };
}

async function assertBlocked(page: Page, urls: string[]) {
  assert.equal(await page.locator(".bindery").count(), 0);
  assert.equal(await page.locator('input[type="file"]').count(), 0);
  assert.equal(await page.getByText("Drop MP3s").count(), 0);
  assert.equal(await page.locator("h1.wordmark").innerText(), "Stitch");
  assert.match(await page.locator(".phone-gate p").innerText(), /Open this page on a Mac or PC to make your audiobook\./);
  await page.waitForTimeout(400);
  const hit = urls.filter((url) => ENGINE.test(url));
  assert.deepEqual(hit, [], hit.join("\n"));
}

test("iPhone and Android Chrome show the computer screen and copy the link", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  try {
    for (const [name, userAgent, viewport] of [
      ["iphone", IPHONE, { width: 390, height: 844 }],
      ["android", ANDROID, { width: 412, height: 915 }],
    ] as const) {
      const context = await browser.newContext({
        userAgent,
        viewport,
        screen: { width: viewport.width, height: viewport.height },
        isMobile: true,
        hasTouch: true,
      });
      const { page, urls } = await openPhone(context);
      await assertBlocked(page, urls);
      await page.getByRole("button", { name: "Copy link" }).click();
      await page.getByRole("button", { name: "Copied" }).waitFor();
      const wrote = await page.evaluate(() => (window as unknown as { __writes: string[] }).__writes);
      assert.deepEqual(wrote, [STITCH_URL], name);
      await page.waitForTimeout(1500);
      assert.equal(await page.getByRole("button", { name: "Copied" }).count(), 1, name);
      await page.getByRole("button", { name: "Copy link" }).waitFor({ timeout: 2000 });
      await context.close();
    }
  } finally {
    await browser.close();
  }
});

test("a desktop window at 400px and an iPad still get the app", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  try {
    const narrow = await browser.newPage({ viewport: { width: 400, height: 800 } });
    await narrow.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    await narrow.locator("h1.wordmark").waitFor();
    await narrow.locator(".bindery").waitFor();
    await narrow.getByText("Drop MP3s, cover art, or folders").waitFor();
    assert.equal(await narrow.getByRole("heading", { name: "Stitch works on a computer" }).count(), 0);
    assert.ok(await narrow.locator('input[type="file"]').count() > 0);

    const context = await browser.newContext({
      userAgent: IPAD,
      viewport: { width: 820, height: 1180 },
      screen: { width: 1024, height: 1366 },
      hasTouch: true,
      isMobile: false,
    });
    const ipad = await context.newPage();
    await ipad.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    await ipad.locator(".bindery").waitFor();
    await ipad.getByText("Drop MP3s, cover art, or folders").waitFor();
    assert.equal(await ipad.getByRole("heading", { name: "Stitch works on a computer" }).count(), 0);
    await context.close();
  } finally {
    await browser.close();
  }
});
