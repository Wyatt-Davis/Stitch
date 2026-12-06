import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { STITCH_URL } from "./phone.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

test("a blocked phone clipboard shows the link and never says Copied", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  try {
    const context = await browser.newContext({
      userAgent: IPHONE,
      viewport: { width: 320, height: 700 },
      screen: { width: 320, height: 700 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async () => {
            throw new DOMException("permission denied", "NotAllowedError");
          },
        },
      });
      document.execCommand = () => false;
    });
    await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "Stitch works on a computer" }).waitFor();
    await page.getByRole("button", { name: "Copy link" }).click();
    const link = page.getByText(STITCH_URL);
    await link.waitFor();
    assert.equal(await page.getByRole("button", { name: "Copied" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Copy link" }).count(), 1);
    const box = await link.evaluate((node) => {
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return {
        text: node.textContent,
        userSelect: style.userSelect,
        fontSize: parseFloat(style.fontSize),
        overflow: node.scrollWidth - node.clientWidth,
        right: rect.right,
      };
    });
    assert.equal(box.text, STITCH_URL);
    assert.equal(box.userSelect, "all");
    assert.ok(box.fontSize >= 14);
    assert.ok(box.overflow <= 1);
    assert.ok(box.right <= 320);
    await page.waitForTimeout(300);
    assert.equal(await page.getByRole("button", { name: "Copied" }).count(), 0);
    await context.close();
  } finally {
    await browser.close();
  }
});
