import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import {
  audibleListingUrl,
  hooplaListingUrl,
  lookupBook,
  musicBrainzListingUrl,
  pausePlacementCopy,
  type RelayProduct,
  type RemoteChapters,
} from "./lookup.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const SMITH = "0593209699";
const WEST = "B07BDQP3RF";
const REMAINS = [
  "Prologue",
  "Day One",
  "Day Two",
  "Day Three",
  "Day Four",
  "Day Five",
  "Day Six",
  "Weymouth",
];

function evenRemote(runtimeSec: number, titles: readonly string[]): RemoteChapters {
  return {
    runtimeLengthMs: Math.round(runtimeSec * 1000),
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: titles.map((title, index) => ({
      title,
      startOffsetMs: Math.round(index * (runtimeSec / titles.length) * 1000),
      lengthMs: Math.round((runtimeSec / titles.length) * 1000),
    })),
  };
}

test("Audible links always opt out of the geo redirect and invalid ASINs are not links", () => {
  assert.equal(audibleListingUrl(SMITH, "us"), `https://www.audible.com/pd/${SMITH}?ipRedirectOverride=true`);
  assert.equal(audibleListingUrl(WEST, "ca", { title: "The Remains of the Day", author: "Kazuo Ishiguro" }), `https://www.audible.ca/pd/${WEST}?ipRedirectOverride=true`);
  const book = { title: "The Remains of the Day", author: "Kazuo Ishiguro" };
  for (const asin of ["", "123", "abc def"]) {
    const href = audibleListingUrl(asin, "us", book);
    assert.equal(href, null);
  }
  assert.equal(hooplaListingUrl("12009368"), "https://www.hoopladigital.com/audiobook/12009368");
  assert.equal(hooplaListingUrl("https://www.hoopladigital.com/title/12009368"), "https://www.hoopladigital.com/audiobook/12009368");
  assert.equal(musicBrainzListingUrl("2f5f0b3a"), null);
  assert.equal(musicBrainzListingUrl("not-a-uuid"), null);
  assert.equal(
    musicBrainzListingUrl("2f5f0b3a-4c1e-4b2a-8d3e-111111111111"),
    "https://musicbrainz.org/release/2f5f0b3a-4c1e-4b2a-8d3e-111111111111",
  );
});

test("borrowed names link the edition that supplied them, and a failed fetch is not a product link", async () => {
  const total = 29_580;
  const pauses = Array.from({ length: 8 }, (_, index) => ({ t: index * (total / 8), d: 3 }));
  const found = await lookupBook({
    title: "The Remains of the Day",
    author: "Kazuo Ishiguro",
    totalSeconds: total,
    fileDurations: Array.from({ length: 10 }, () => total / 10),
    sources: true,
    detectPauses: async () => ({ pauses, decodedSeconds: 1 }),
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) {
        if (url.pathname.includes(WEST)) return new Response("no", { status: 500 });
        return Response.json(evenRemote(563 * 60, REMAINS));
      }
      const region = url.searchParams.get("region");
      const products: RelayProduct[] = region === "us"
        ? [{ asin: SMITH, title: "The Remains of the Day", authors: ["Kazuo Ishiguro"], narrators: ["Nicholas Guy Smith"], runtimeMin: 563 }]
        : region === "ca"
          ? [{ asin: WEST, title: "The Remains of the Day", authors: ["Kazuo Ishiguro"], narrators: ["Dominic West"], runtimeMin: 425 }]
          : [];
      return Response.json({ products });
    },
  });
  assert.equal(found.match?.asin, SMITH);
  assert.equal(found.match?.narrator, "Nicholas Guy Smith");
  assert.equal(found.match?.listed, true);
  const copy = pausePlacementCopy(found.match!, "Kazuo Ishiguro");
  assert.equal(copy.href, `https://www.audible.com/pd/${SMITH}?ipRedirectOverride=true`);
  assert.equal(copy.label, "The Remains of the Day, narrated by Nicholas Guy Smith (opens Audible)");
  assert.equal(copy.href?.includes(WEST), false);

  const failed = await lookupBook({
    title: "The Remains of the Day",
    author: "Kazuo Ishiguro",
    totalSeconds: 120,
    fileDurations: [60, 60],
    fetchImpl: async (input) => {
      const url = String(input);
      if (url.includes("audnex")) return new Response("no", { status: 500 });
      return Response.json({
        products: [{ asin: SMITH, title: "The Remains of the Day", authors: ["Kazuo Ishiguro"], narrators: ["Nicholas Guy Smith"], runtimeMin: 2 }],
      });
    },
  });
  assert.equal(failed.match, null);
  const blocked = pausePlacementCopy({
    asin: SMITH,
    title: "The Remains of the Day",
    narrator: "Nicholas Guy Smith",
    runtimeLengthMs: 1,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    shifted: false,
    fileCount: 1,
    chapters: [{ title: "Prologue", startSeconds: 0 }],
    region: "us",
    origin: "audible",
    placedAtPauses: true,
    listed: false,
  }, "Kazuo Ishiguro");
  assert.equal(blocked.href, null);
  assert.equal(blocked.label, null);
});

function mp3(dir: string, name: string, seconds = 1, meta: Record<string, string> = {}): string {
  const file = path.join(dir, name);
  const args = ["-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", String(seconds), "-c:a", "libmp3lame", "-q:a", "9"];
  for (const [key, value] of Object.entries(meta)) args.push("-metadata", `${key}=${value}`);
  args.push(file);
  execFileSync("ffmpeg", args, { stdio: "ignore" });
  return file;
}

function png(dir: string): string {
  const file = path.join(dir, "cover.png");
  execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=red:s=32x32", "-frames:v", "1", file], { stdio: "ignore" });
  return file;
}

async function open(page: Page) {
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
}

async function names(page: Page): Promise<string[]> {
  return page.locator(".rows .name").evaluateAll((nodes) => nodes.map((node) => (node.textContent ?? "").trim()));
}

function undoButton(page: Page) {
  return page.locator(".toolbar-actions").getByRole("button", { name: "Undo", exact: true });
}

async function history(page: Page): Promise<number> {
  const raw = await page.locator(".toolbar-actions").getAttribute("data-history");
  return Number(raw ?? "0");
}

test("undo walks user edits back and leaves automatic lookup alone", { timeout: 180_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix55-"));
  try {
    await open(page);
    assert.equal(await undoButton(page).count(), 0);

    const files = [mp3(dir, "Alpha Talk.mp3"), mp3(dir, "Beta Talk.mp3"), mp3(dir, "Gamma Talk.mp3")];
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(files);
    await page.locator(".row").nth(2).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(400);
    assert.equal(await undoButton(page).count(), 0, "adding files must not show Undo");
    const original = await names(page);
    assert.equal(original.length, 3);

    await page.locator(".row").nth(0).locator(".handle").dragTo(page.locator(".row").nth(2));
    await page.waitForTimeout(200);
    const moved = await names(page);
    assert.notDeepEqual(moved, original);
    assert.equal(await undoButton(page).count(), 1);
    await undoButton(page).click();
    assert.deepEqual(await names(page), original);
    assert.equal(await undoButton(page).count(), 0);

    const chapter = page.locator(".row").nth(1).locator(".name");
    await chapter.click();
    await page.locator(".name-input").fill("Foo");
    await page.locator(".name-input").press("Enter");
    assert.equal((await names(page))[1], "Foo");
    assert.equal(await history(page), 1);

    await page.locator(".row").nth(0).locator(".handle").dragTo(page.locator(".row").nth(2));
    await page.waitForTimeout(200);
    const reordered = await names(page);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.locator(".row").nth(0).locator(".remove").click();
    assert.equal(await page.locator(".row").count(), 2);
    assert.equal(await history(page), 3);

    await undoButton(page).click();
    assert.equal(await page.locator(".row").count(), 3);
    assert.deepEqual(await names(page), reordered);
    await undoButton(page).click();
    const renamed = original.slice();
    renamed[1] = "Foo";
    assert.deepEqual(await names(page), renamed);
    await undoButton(page).click();
    assert.deepEqual(await names(page), original);
    assert.equal(await undoButton(page).count(), 0);
    if (await page.getByRole("button", { name: "Done editing" }).count()) {
      await page.getByRole("button", { name: "Done editing" }).click();
    }

    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const beforeRemove = await history(page);
    await page.locator(".row").nth(2).locator(".remove").click();
    assert.equal(await history(page), beforeRemove + 1);
    await page.locator(".removed-undo").getByRole("button", { name: "Undo" }).click();
    assert.equal(await page.locator(".row").count(), 3);
    assert.equal(await history(page), beforeRemove);
    assert.equal(await page.locator(".removed-undo").count(), 0);

    const titleBox = page.locator("#book-title");
    const authorBox = page.locator("#book-author");
    const titleBefore = await titleBox.inputValue();
    const authorBefore = await authorBox.inputValue();
    await titleBox.fill("New Title");
    await authorBox.fill("New Author");
    await page.locator('input[type="file"][accept^="image"]').setInputFiles(png(dir));
    await page.locator(".cover img").waitFor({ timeout: 20_000 });
    assert.equal(await history(page), 3);
    await undoButton(page).click();
    assert.equal(await page.locator(".cover img").count(), 0);
    await undoButton(page).click();
    assert.equal(await authorBox.inputValue(), authorBefore);
    await undoButton(page).click();
    assert.equal(await titleBox.inputValue(), titleBefore);
    assert.equal(await undoButton(page).count(), 0);

    await titleBox.fill("Keep Me");
    await authorBox.fill("Keep Author");
    await page.locator('input[type="file"][accept^="image"]').setInputFiles(png(dir));
    await page.locator(".cover img").waitFor({ timeout: 20_000 });
    if (await page.getByRole("button", { name: "Edit", exact: true }).count()) {
      await page.getByRole("button", { name: "Edit", exact: true }).click();
    }
    await page.getByRole("button", { name: "Delete All" }).click();
    await page.locator(".zone").waitFor();
    await page.locator(".cleared-undo").getByRole("button", { name: "Undo" }).click();
    await page.locator(".row").nth(2).waitFor();
    assert.equal(await titleBox.inputValue(), "Keep Me");
    assert.equal(await authorBox.inputValue(), "Keep Author");
    assert.equal(await page.locator(".cover img").count(), 1);
    assert.equal(await page.locator(".cleared-undo").count(), 0);

    await page.locator(".row").nth(0).locator(".handle").dragTo(page.locator(".row").nth(2));
    await page.waitForTimeout(200);
    const shifted = await names(page);
    await titleBox.click();
    await page.keyboard.type("X");
    await page.keyboard.press("Control+z");
    assert.deepEqual(await names(page), shifted, "Cmd/Ctrl+Z inside the title field must not undo the list");
    await page.locator("h2.section-head").click();
    await page.keyboard.press("Control+z");
    assert.equal(await titleBox.inputValue(), "Keep Me");
    await page.keyboard.press("Control+z");
    assert.deepEqual(await names(page), original);

    await page.locator(".row").nth(0).locator(".handle").dragTo(page.locator(".row").nth(1));
    await page.waitForTimeout(150);
    assert.equal(await undoButton(page).count(), 1);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator("h1.wordmark").waitFor();
    assert.equal(await undoButton(page).count(), 0);
  } finally {
    await browser.close();
  }
});

test("undo survives an in-flight lookup, hides while stitching, and stays on one line at 320px", { timeout: 180_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix55b-"));
  const gate: { open: (() => void) | null } = { open: null };
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/alt")) {
        await route.fulfill({ json: { editions: [] } });
        return;
      }
      const products = url.searchParams.get("region") === "us"
        ? [{ asin: "B00RDN62Z4", title: "The Buried Giant", authors: ["Kazuo Ishiguro"], narrators: ["David Horovitch"], runtimeMin: 0.2 }]
        : [];
      await route.fulfill({ json: { products } });
    });
    await page.route("**/api.audnex.us/**", async (route) => {
      await new Promise<void>((resolve) => {
        gate.open = resolve;
        setTimeout(resolve, 1200);
      });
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
    await open(page);
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([
      mp3(dir, "Chapter 1.mp3", 6),
      mp3(dir, "Chapter 2.mp3", 6),
    ]);
    await page.locator("#book-title").waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill("The Buried Giant");
    await page.locator("#book-author").fill("Kazuo Ishiguro");
    await page.locator(".lookup-line").getByText("Chapter names found on").waitFor({ timeout: 20_000 });
    await page.locator("#book-title").fill("The Buried Giant Restored");
    const pending = gate.open;
    await undoButton(page).click();
    assert.equal(await page.locator("#book-title").inputValue(), "The Buried Giant");
    if (pending) pending();
    await page.waitForTimeout(1500);
    assert.equal(await page.locator("#book-title").inputValue(), "The Buried Giant");

    await page.locator(".row").nth(0).locator(".handle").dragTo(page.locator(".row").nth(1));
    await undoButton(page).waitFor();
    await page.getByRole("button", { name: "Stitch It" }).click();
    await page.locator("main.card[aria-busy='true']").waitFor({ timeout: 15_000 });
    assert.equal(await undoButton(page).count(), 0);
  } finally {
    if (gate.open) gate.open();
    await browser.close();
  }
});

test("the toolbar stays one line at 320px with Undo", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix55c-"));
  try {
    await open(page);
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([
      mp3(dir, "Alpha Talk.mp3"),
      mp3(dir, "Beta Talk.mp3"),
    ]);
    await page.locator(".row").nth(1).waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill("Narrow");
    await undoButton(page).waitFor();
    const line = async (labels: string[]) => page.evaluate((wanted) => {
      const toolbar = document.querySelector<HTMLElement>(".list-toolbar");
      if (!toolbar) return { height: 0, tops: [] as number[], same: false };
      const buttons = [...toolbar.querySelectorAll<HTMLElement>("button")];
      const picked = wanted.map((label) => buttons.find((button) => (button.textContent ?? "").trim() === label || button.getAttribute("aria-label") === label));
      const tops = picked.map((button) => button?.getBoundingClientRect().top ?? -1);
      const height = toolbar.getBoundingClientRect().height;
      return { height, tops, same: tops.every((top) => top >= 0 && Math.abs(top - tops[0]) <= 1) };
    }, labels);
    const editLine = await line(["Undo", "Edit"]);
    assert.equal(editLine.same, true, `Undo and Edit wrapped ${JSON.stringify(editLine)}`);
    assert.ok(editLine.height <= 22, `toolbar height ${editLine.height}`);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const deleteLine = await line(["Undo", "Delete All", "Done editing"]);
    assert.equal(deleteLine.same, true, `edit mode wrapped ${JSON.stringify(deleteLine)}`);
    assert.ok(deleteLine.height <= 22, `edit toolbar height ${deleteLine.height}`);
  } finally {
    await browser.close();
  }
});

test("chapter links open in a new tab with a verified Audible tooltip", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix55d-"));
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/alt")) {
        await route.fulfill({ json: { editions: [] } });
        return;
      }
      await route.fulfill({
        json: {
          products: [{
            asin: "B00RDN62Z4",
            title: "The Buried Giant",
            authors: ["Kazuo Ishiguro"],
            narrators: ["David Horovitch"],
            runtimeMin: 0.2,
          }],
        },
      });
    });
    await page.route("**/api.audnex.us/**", (route) => route.fulfill({
      json: {
        runtimeLengthMs: 12_000,
        brandIntroDurationMs: 0,
        brandOutroDurationMs: 0,
        chapters: [
          { title: "The Saxon Road", startOffsetMs: 0, lengthMs: 6_000 },
          { title: "The Hollow Hill", startOffsetMs: 6_000, lengthMs: 6_000 },
        ],
      },
    }));
    await open(page);
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([
      mp3(dir, "Chapter 1.mp3", 6),
      mp3(dir, "Chapter 2.mp3", 6),
    ]);
    await page.locator("#book-title").waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill("The Buried Giant");
    await page.locator("#book-author").fill("Kazuo Ishiguro");
    const link = page.locator(".lookup-line a.link", { hasText: "Audible" });
    await link.waitFor({ timeout: 20_000 });
    const href = await link.getAttribute("href") ?? "";
    assert.match(href, /ipRedirectOverride=true/);
    assert.equal(await link.getAttribute("title"), "The Buried Giant, narrated by David Horovitch (opens Audible)");
    assert.equal(await link.getAttribute("aria-label"), "The Buried Giant, narrated by David Horovitch (opens Audible)");
    const blanks = await page.locator('a[target="_blank"]').evaluateAll((nodes) => nodes.map((node) => ({
      rel: node.getAttribute("rel") ?? "",
      href: node.getAttribute("href") ?? "",
    })));
    assert.ok(blanks.length > 0);
    for (const item of blanks) {
      assert.match(item.rel, /noopener/);
      assert.match(item.rel, /noreferrer/);
      if (item.href.includes("audible.")) assert.match(item.href, /ipRedirectOverride=true/);
    }
  } finally {
    await browser.close();
  }
});
