import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import { audibleListingUrl } from "./lookup.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const BURIED = "https://www.audible.com/pd/B00RDN62Z4?ipRedirectOverride=true";

function mp3(dir: string, name: string, seconds: number): string {
  const file = path.join(dir, name);
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", String(seconds), "-c:a", "libmp3lame", "-q:a", "9", file,
  ], { stdio: "ignore" });
  return file;
}

test("an invalid ASIN is never a link, not even a search", () => {
  const book = { title: "Dune", author: "Frank Herbert" };
  assert.equal(audibleListingUrl("12345", "us", book), null);
  assert.equal(audibleListingUrl("B00RDN62Z4", "us", book), BURIED);
  assert.equal(audibleListingUrl("12345", "us", { title: "", author: "" }), null);
  assert.equal(audibleListingUrl("12345", "us", { title: "   ", author: " " }), null);
  assert.equal(audibleListingUrl("", "us"), null);
});

async function open(page: Page) {
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
}

function assertNoEmptySearch(hrefs: string[]) {
  for (const href of hrefs) {
    assert.equal(href.includes("keywords=&"), false, href);
    assert.equal(href.endsWith("keywords="), false, href);
    assert.equal(href.includes("/search"), false, href);
  }
}

test("same-edition and misaligned Audible links never point at a search page", { timeout: 180_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix56-"));
  const mode: { kind: "short" | "long" | "blank" | "valid" } = { kind: "short" };
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/alt")) {
        await route.fulfill({ json: { editions: [] } });
        return;
      }
      if (url.searchParams.get("region") !== "us") {
        await route.fulfill({ json: { products: [] } });
        return;
      }
      const asin = mode.kind === "valid" ? "B00RDN62Z4" : "12345";
      const title = mode.kind === "blank" ? "" : mode.kind === "valid" ? "The Buried Giant" : "Dune";
      const runtimeMin = mode.kind === "long" ? 1262 : 0.2;
      await route.fulfill({
        json: {
          products: [{
            asin,
            title,
            authors: ["Frank Herbert"],
            narrators: mode.kind === "valid" ? ["David Horovitch"] : ["Scott Brick"],
            runtimeMin,
          }],
        },
      });
    });
    await page.route("**/api.audnex.us/**", async (route) => {
      if (mode.kind === "long") {
        await route.fulfill({
          json: {
            runtimeLengthMs: 1262 * 60 * 1000,
            brandIntroDurationMs: 0,
            brandOutroDurationMs: 0,
            chapters: Array.from({ length: 8 }, (_, index) => ({
              title: `Chapter ${index + 1}`,
              startOffsetMs: index * 60_000,
              lengthMs: 60_000,
            })),
          },
        });
        return;
      }
      await route.fulfill({
        json: {
          runtimeLengthMs: 12_000,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters: [
            { title: "The Saxon Road", startOffsetMs: 0, lengthMs: 6_000 },
            { title: "The Hollow Hill", startOffsetMs: 6_000, lengthMs: 6_000 },
          ],
        },
      });
    });

    const hrefs = () => page.locator("a").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href") ?? ""));

    mode.kind = "valid";
    await open(page);
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([
      mp3(dir, "Chapter 1.mp3", 6),
      mp3(dir, "Chapter 2.mp3", 6),
    ]);
    await page.locator("#book-title").waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill("The Buried Giant");
    await page.locator("#book-author").fill("Kazuo Ishiguro");
    const valid = page.locator(".lookup-line a.link", { hasText: "Audible" });
    await valid.waitFor({ timeout: 20_000 });
    assert.equal(await valid.getAttribute("href"), BURIED);
    assertNoEmptySearch(await hrefs());

    mode.kind = "short";
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([
      mp3(dir, "Short 1.mp3", 6),
      mp3(dir, "Short 2.mp3", 6),
    ]);
    await page.locator("#book-title").waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill("Dune");
    await page.locator("#book-author").fill("Frank Herbert");
    await page.locator(".lookup-line").getByText("Chapter names found on").waitFor({ timeout: 20_000 });
    assert.equal(await page.locator(".lookup-line a.link", { hasText: "Audible" }).count(), 0);
    assertNoEmptySearch(await hrefs());

    mode.kind = "blank";
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([
      mp3(dir, "Blank 1.mp3", 6),
      mp3(dir, "Blank 2.mp3", 6),
    ]);
    await page.locator("#book-title").waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill("Dune");
    await page.locator("#book-author").fill("Frank Herbert");
    await page.locator(".lookup-line").getByText("Chapter names found on").waitFor({ timeout: 20_000 });
    await page.locator(".name").first().click();
    await page.locator(".name-input").fill("Renamed");
    await page.locator(".name-input").press("Enter");
    await page.locator(".name", { hasText: "Renamed" }).waitFor();
    await page.locator("#book-title").fill("");
    await page.locator("#book-author").fill("");
    await page.locator(".lookup-line").getByText("Chapter names found on Audible.").waitFor({ timeout: 10_000 });
    assert.equal(await page.locator(".lookup-line a", { hasText: "Audible" }).count(), 0);
    assert.match((await page.locator(".lookup-line").innerText()).replace(/\s+/g, " "), /Chapter names found on Audible\./);
    assertNoEmptySearch(await hrefs());

    mode.kind = "long";
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([
      mp3(dir, "01.mp3", 2),
      mp3(dir, "02.mp3", 2),
      mp3(dir, "03.mp3", 2),
    ]);
    await page.locator("#book-title").waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill("Dune");
    await page.locator("#book-author").fill("Frank Herbert");
    await page.locator(".lookup-copy").getByText("but its chapters didn't line up").waitFor({ timeout: 20_000 });
    assert.equal(await page.locator(".lookup-copy a.link", { hasText: "the book" }).count(), 0);
    assertNoEmptySearch(await hrefs());
  } finally {
    await browser.close();
  }
});
