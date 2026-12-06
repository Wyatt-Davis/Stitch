import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import { retimeChapters } from "./lookup.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

function mp3(dir: string, name: string, seconds: number, tags: Record<string, string>): string {
  const file = path.join(dir, name);
  const meta = Object.entries(tags).flatMap(([key, value]) => ["-metadata", `${key}=${value}`]);
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", String(seconds), "-c:a", "libmp3lame", "-q:a", "9", ...meta, "-id3v2_version", "3", file,
  ], { stdio: "ignore" });
  return file;
}

test("reordered files carry their found chapters and names with them", () => {
  const chapters = [
    { title: "A", startSeconds: 0 },
    { title: "B", startSeconds: 60 },
    { title: "C", startSeconds: 100 },
    { title: "D", startSeconds: 250 },
  ];
  const moved = retimeChapters(chapters, ["One", "Two", "Three", "Four"], [100, 100, 100], [1, 0, 2]);
  assert.deepEqual(moved.titles, ["Three", "One", "Two", "Four"]);
  assert.deepEqual(moved.chapters.map((chapter) => chapter.startSeconds), [0, 100, 160, 250]);
  const same = retimeChapters(chapters, ["One", "Two", "Three", "Four"], [100, 100, 100], [0, 1, 2]);
  assert.deepEqual(same.chapters.map((chapter) => chapter.startSeconds), [0, 60, 100, 250]);
});

async function rowTitles(page: Page): Promise<string[]> {
  return page.locator(".rows .handle").evaluateAll((nodes) => nodes.map((node) => (node.getAttribute("aria-label") ?? "").replace(/^Reorder /, "")));
}

test("found chapter names survive a reorder without a new search; Undo shows only when it can act", { timeout: 240_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix76-"));
  let searches = 0;
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/alt")) {
        await route.fulfill({ json: { editions: [] } });
        return;
      }
      searches += 1;
      if (url.searchParams.get("region") !== "us") {
        await route.fulfill({ json: { products: [] } });
        return;
      }
      await route.fulfill({
        json: { products: [{ asin: "B00RDN62Z4", title: "The Buried Giant", authors: ["Kazuo Ishiguro"], narrators: ["David Horovitch"], runtimeMin: 0.3 }] },
      });
    });
    await page.route("**/api.audnex.us/**", async (route) => {
      await route.fulfill({
        json: {
          runtimeLengthMs: 18_000,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters: [
            { title: "The Saxon Road", startOffsetMs: 0, lengthMs: 6_000 },
            { title: "The Hollow Hill", startOffsetMs: 6_000, lengthMs: 6_000 },
            { title: "The Ferryman", startOffsetMs: 12_000, lengthMs: 6_000 },
          ],
        },
      });
    });
    await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    await page.locator("h1.wordmark").waitFor();
    const tags = { album: "The Buried Giant", artist: "Kazuo Ishiguro" };
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([
      mp3(dir, "Part 1.mp3", 6, { ...tags, title: "Part 1", track: "1" }),
      mp3(dir, "Part 2.mp3", 6, { ...tags, title: "Part 2", track: "2" }),
      mp3(dir, "Part 3.mp3", 6, { ...tags, title: "Part 3", track: "3" }),
    ]);
    await page.locator(".lookup-line", { hasText: "Chapter names found on" }).waitFor({ timeout: 60_000 });
    assert.deepEqual(await rowTitles(page), ["The Saxon Road", "The Hollow Hill", "The Ferryman"]);
    assert.equal(await page.getByRole("button", { name: "Undo", exact: true }).count(), 0, "nothing to undo yet");

    const seg = page.locator(".lookup-status > .lookup-seg").first();
    const alt = page.locator(".lookup-status > .lookup-alt").first();
    const baseline = async (locator: typeof seg) => locator.evaluate((node) => {
      const probe = document.createElement("span");
      probe.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
      node.appendChild(probe);
      const y = probe.getBoundingClientRect().top;
      probe.remove();
      return y;
    });
    assert.ok(Math.abs((await baseline(seg)) - (await baseline(alt))) <= 0.5, "the wrong-names link sits on the sentence baseline");

    const before = searches;
    const handle = page.getByRole("button", { name: "Reorder The Saxon Road" });
    await handle.focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Space");
    await page.waitForTimeout(3_000);
    assert.equal(searches, before, "a reorder never searches again");
    assert.deepEqual(await rowTitles(page), ["The Hollow Hill", "The Saxon Road", "The Ferryman"]);
    assert.equal(await page.locator(".lookup-line", { hasText: "Chapter names found on" }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "Undo", exact: true }).count(), 1, "a move can be undone");

    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await page.waitForTimeout(1_500);
    assert.deepEqual(await rowTitles(page), ["The Saxon Road", "The Hollow Hill", "The Ferryman"]);
    assert.equal(searches, before, "undoing a reorder never searches again");
    assert.equal(await page.getByRole("button", { name: "Undo", exact: true }).count(), 0, "Undo leaves once nothing is left to undo");

    await page.locator("#book-author").fill("Kazuo Ishiguro ");
    await page.locator("#book-author").fill("K. Ishiguro");
    await page.waitForTimeout(3_000);
    assert.ok(searches > before, "changing the author searches again");
  } finally {
    await browser.close();
  }
});
