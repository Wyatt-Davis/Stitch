import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import {
  audibleListingUrl,
  audibleSearchLabel,
  FILE_CHAPTER_LINE,
  lookupBook,
  NAMES_UNREACHABLE_LINE,
  orderChapterCandidates,
  PAUSE_BREAKS_LINE,
  type AudibleRegion,
  type RelayProduct,
  type RemoteChapters,
} from "./lookup.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const SMITH = "0593209699";
const WEST_UK = "B008PTT3N8";
const WEST_CA = "B07BDQP3RF";
const WEST_AU = "B00FEZ3UAI";
const TOTAL = 29_580;
const REMAINS = [
  "Prologue: July 1956: Darlington Hall",
  "Chapter 1: Day One - Evening: Darlington Hall",
  "Chapter 2: Day Two - Morning",
  "Chapter 3: Day Two - Afternoon",
  "Chapter 4: Day Three",
  "Chapter 5: Day Four",
  "Chapter 6: Day Five",
  "Chapter 7: Day Six - Evening: Weymouth",
];
const BOOK = { title: "The Remains of the Day", author: "Kazuo Ishiguro" };

function product(asin: string, region: AudibleRegion, runtimeSec: number, narrator: string): RelayProduct {
  void region;
  return {
    asin,
    title: "The Remains of the Day",
    authors: ["Kazuo Ishiguro"],
    narrators: [narrator],
    runtimeMin: runtimeSec / 60,
  };
}

function remainsRelay(region: string | null): RelayProduct[] {
  if (region === "us") return [product(SMITH, "us", 33_812, "Nicholas Guy Smith")];
  if (region === "uk") return [product(WEST_UK, "uk", 25_512, "Dominic West")];
  if (region === "ca") return [product(WEST_CA, "ca", 25_511, "Dominic West")];
  if (region === "au") return [product(WEST_AU, "au", 25_512, "Dominic West")];
  return [];
}

function listed(runtimeSec: number, titles: readonly string[], starts?: readonly number[]): RemoteChapters {
  const step = runtimeSec / titles.length;
  return {
    runtimeLengthMs: Math.round(runtimeSec * 1000),
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: titles.map((title, index) => {
      const start = starts?.[index] ?? index * step;
      const end = starts?.[index + 1] ?? runtimeSec;
      return {
        title,
        startOffsetMs: Math.round(start * 1000),
        lengthMs: Math.max(6000, Math.round((end - start) * 1000)),
      };
    }),
  };
}

function westTitles(): string[] {
  return Array.from({ length: 8 }, (_, index) => `Chapter ${index + 1}`);
}

test("candidate order prefers a descriptive US edition, then store rank", () => {
  const ordered = orderChapterCandidates([
    { id: "ca", generic: true, narrated: false, region: "ca" as const, runtimeSec: 25_511 },
    { id: "uk", generic: true, narrated: false, region: "uk" as const, runtimeSec: 25_512 },
    { id: "au", generic: true, narrated: false, region: "au" as const, runtimeSec: 25_512 },
    { id: "us", generic: false, narrated: false, region: "us" as const, runtimeSec: 33_812 },
  ], TOTAL);
  assert.equal(ordered[0]?.id, "us");
  assert.deepEqual(ordered.slice(1).map((item) => item.id), ["uk", "au", "ca"]);
  const tied = orderChapterCandidates([
    { id: "au", generic: true, narrated: false, region: "au" as const, runtimeSec: 100 },
    { id: "ca", generic: true, narrated: false, region: "ca" as const, runtimeSec: 100 },
    { id: "us", generic: true, narrated: false, region: "us" as const, runtimeSec: 100 },
    { id: "uk", generic: true, narrated: false, region: "uk" as const, runtimeSec: 100 },
  ], 100);
  assert.deepEqual(tied.map((item) => item.id), ["us", "uk", "ca", "au"]);
});

test("each store links to its own product page, never a search", () => {
  assert.equal(audibleListingUrl(WEST_CA, "ca", BOOK), `https://www.audible.ca/pd/${WEST_CA}?ipRedirectOverride=true`);
  assert.equal(audibleListingUrl(WEST_UK, "uk", BOOK), `https://www.audible.co.uk/pd/${WEST_UK}?ipRedirectOverride=true`);
  assert.equal(audibleListingUrl(WEST_AU, "au", BOOK), `https://www.audible.com.au/pd/${WEST_AU}?ipRedirectOverride=true`);
  assert.equal(audibleListingUrl(SMITH, "us", BOOK), `https://www.audible.com/pd/${SMITH}?ipRedirectOverride=true`);
  assert.equal(audibleListingUrl("12345", "us", BOOK), null);
  assert.equal(audibleSearchLabel(BOOK.title, BOOK.author), "The Remains of the Day by Kazuo Ishiguro (Audible search)");
  assert.equal(audibleListingUrl(WEST_CA, "ca"), `https://www.audible.ca/pd/${WEST_CA}?ipRedirectOverride=true`);
});

test("chapter fetches run in parallel and do not share an abort signal", async () => {
  const starts: number[] = [];
  const signals: AbortSignal[] = [];
  const found = await lookupBook({
    title: BOOK.title,
    author: BOOK.author,
    totalSeconds: TOTAL,
    fileDurations: Array.from({ length: 8 }, () => TOTAL / 8),
    sources: true,
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) {
        starts.push(performance.now());
        if (init?.signal) signals.push(init.signal);
        const asin = url.pathname.includes(SMITH)
          ? SMITH
          : url.pathname.includes(WEST_CA)
            ? WEST_CA
            : url.pathname.includes(WEST_AU)
              ? WEST_AU
              : WEST_UK;
        const runtime = asin === SMITH ? 33_812 : 25_511;
        const titles = asin === SMITH ? REMAINS : westTitles();
        return Response.json(listed(runtime, titles));
      }
      return Response.json({ products: remainsRelay(url.searchParams.get("region")) });
    },
  });
  assert.equal(starts.length, 4);
  assert.ok(Math.max(...starts) - Math.min(...starts) < 100, `spread ${Math.max(...starts) - Math.min(...starts)}`);
  assert.equal(new Set(signals).size, 4);
  assert.equal(signals.some((signal) => signal.aborted), false);
  assert.equal(found.match?.asin, SMITH);
});

test("a 9s Audnexus response is kept and is not aborted at 8s", { timeout: 20_000 }, async () => {
  const pauses = Array.from({ length: 8 }, (_, index) => ({ t: index * (TOTAL / 8), d: 3 }));
  let smithSignal: AbortSignal | undefined;
  const started = Date.now();
  const found = await lookupBook({
    title: BOOK.title,
    author: BOOK.author,
    totalSeconds: TOTAL,
    fileDurations: Array.from({ length: 10 }, () => TOTAL / 10),
    sources: true,
    detectPauses: async () => ({ pauses, decodedSeconds: 1 }),
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) {
        const smith = url.pathname.includes(SMITH);
        if (smith) {
          smithSignal = init?.signal ?? undefined;
          await new Promise((resolve) => setTimeout(resolve, 9000));
          assert.equal(smithSignal?.aborted, false);
        }
        const runtime = smith ? 33_812 : 25_511;
        return Response.json(listed(runtime, smith ? REMAINS : westTitles()));
      }
      return Response.json({ products: remainsRelay(url.searchParams.get("region")) });
    },
  });
  assert.ok(Date.now() - started >= 8000);
  assert.ok(Date.now() - started < 15000);
  assert.equal(found.failure, null);
  assert.equal(found.match?.asin, SMITH);
  assert.equal(found.match?.region, "us");
  assert.equal(found.match?.chapters[0]?.title, REMAINS[0]);
  assert.equal(found.match?.chapters[0]?.startSeconds, 0);
  assert.equal(audibleListingUrl(found.match?.asin ?? "", found.match?.region, BOOK), `https://www.audible.com/pd/${SMITH}?ipRedirectOverride=true`);
});

test("one Audnexus 503 is retried and a permanent failure is not presented as found", async () => {
  const pauses = Array.from({ length: 8 }, (_, index) => ({ t: index * (TOTAL / 8), d: 3 }));
  const smithHits: number[] = [];
  const recovered = await lookupBook({
    title: BOOK.title,
    author: BOOK.author,
    totalSeconds: TOTAL,
    fileDurations: Array.from({ length: 10 }, () => TOTAL / 10),
    sources: true,
    detectPauses: async () => ({ pauses, decodedSeconds: 1 }),
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) {
        if (url.pathname.includes(SMITH)) {
          smithHits.push(Date.now());
          if (smithHits.length === 1) return new Response("no", { status: 503 });
          return Response.json(listed(33_812, REMAINS));
        }
        return Response.json(listed(25_511, westTitles()));
      }
      return Response.json({ products: remainsRelay(url.searchParams.get("region")) });
    },
  });
  assert.equal(smithHits.length, 2);
  assert.ok(smithHits[1] - smithHits[0] >= 900);
  assert.equal(recovered.match?.asin, SMITH);
  assert.deepEqual(recovered.match?.chapters.map((chapter) => chapter.title), REMAINS);

  const failedHits: number[] = [];
  const failed = await lookupBook({
    title: BOOK.title,
    author: BOOK.author,
    totalSeconds: TOTAL,
    fileDurations: Array.from({ length: 10 }, () => TOTAL / 10),
    sources: true,
    detectPauses: async () => ({ pauses, decodedSeconds: 1 }),
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) {
        if (url.pathname.includes(SMITH)) {
          failedHits.push(Date.now());
          return new Response("no", { status: 503 });
        }
        return Response.json(listed(25_511, westTitles()));
      }
      return Response.json({ products: remainsRelay(url.searchParams.get("region")) });
    },
  });
  assert.equal(failedHits.length, 2);
  assert.equal(failed.match?.breaksOnly, true);
  assert.equal(failed.match?.namesUnreachable, true);
  assert.equal(failed.match?.asin, "");
  assert.deepEqual(failed.match?.chapters.map((chapter) => chapter.title), westTitles());
  assert.match(PAUSE_BREAKS_LINE, /No chapter names found online/);
  assert.match(NAMES_UNREACHABLE_LINE, /Couldn't reach the chapter name sources/);
  assert.equal(PAUSE_BREAKS_LINE.includes("Chapter names found on"), false);
});

test("only generic editions keep the pause breaks and do not claim names were found", async () => {
  const pauses = Array.from({ length: 8 }, (_, index) => ({ t: index * (TOTAL / 8), d: 3 }));
  const found = await lookupBook({
    title: BOOK.title,
    author: BOOK.author,
    totalSeconds: TOTAL,
    fileDurations: Array.from({ length: 10 }, () => TOTAL / 10),
    sources: true,
    detectPauses: async () => ({ pauses, decodedSeconds: 1 }),
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) return Response.json(listed(25_511, westTitles()));
      const region = url.searchParams.get("region");
      const products = region === "ca" ? remainsRelay("ca") : region === "uk" ? remainsRelay("uk") : region === "au" ? remainsRelay("au") : [];
      return Response.json({ products });
    },
  });
  assert.equal(found.match?.breaksOnly, true);
  assert.equal(found.match?.namesUnreachable, false);
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), westTitles());
  assert.equal(found.match?.chapters[0]?.startSeconds, 0);
  assert.ok(Math.abs((found.match?.chapters[1]?.startSeconds ?? 0) - TOTAL / 8) <= 1);
  assert.equal(found.match?.asin, "");
  assert.equal(PAUSE_BREAKS_LINE, "No chapter names found online.");
});

test("a descriptive edition with looser pacing beats a generic edition on the normal gate", async () => {
  const spacing = TOTAL / 8;
  const shift = TOTAL * 0.02;
  const smithRuntime = 33_812;
  const westRuntime = 25_511;
  const smithStarts = REMAINS.map((_, index) => (index === 0 ? 0 : (index * spacing + shift) * (smithRuntime / TOTAL)));
  const westStarts = westTitles().map((_, index) => (index === 0 ? 0 : index * spacing * (westRuntime / TOTAL)));
  const pauses: { t: number; d: number }[] = [];
  for (let index = 1; index < 8; index += 1) {
    const at = index * spacing;
    pauses.push({ t: at, d: 3 });
    pauses.push({ t: at + shift, d: 1.6 });
    for (let extra = 0; extra < 6; extra += 1) pauses.push({ t: at + shift + 10 + extra * 5, d: 1.1 });
  }
  const found = await lookupBook({
    title: BOOK.title,
    author: BOOK.author,
    totalSeconds: TOTAL,
    fileDurations: Array.from({ length: 10 }, () => TOTAL / 10),
    sources: true,
    detectPauses: async () => ({ pauses, decodedSeconds: 1 }),
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) {
        if (url.pathname.includes(SMITH)) return Response.json(listed(smithRuntime, REMAINS, smithStarts));
        return Response.json(listed(westRuntime, westTitles(), westStarts));
      }
      const region = url.searchParams.get("region");
      const products = region === "us" ? remainsRelay("us") : region === "ca" ? remainsRelay("ca") : [];
      return Response.json({ products });
    },
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.asin, SMITH);
  assert.equal(found.match?.breaksOnly, undefined);
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), REMAINS);
  assert.equal(found.match?.narrator, "Nicholas Guy Smith");
});

test("descriptive names are attempted before a closer generic count match", async () => {
  const files = Array.from({ length: 8 }, () => TOTAL / 8);
  const found = await lookupBook({
    title: BOOK.title,
    author: BOOK.author,
    totalSeconds: TOTAL,
    fileDurations: files,
    sources: true,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) {
        const smith = url.pathname.includes(SMITH);
        return Response.json(listed(smith ? 33_812 : 25_511, smith ? REMAINS : westTitles()));
      }
      return Response.json({ products: remainsRelay(url.searchParams.get("region")) });
    },
  });
  assert.equal(found.match?.asin, SMITH);
  assert.equal(found.match?.chapters[0]?.title, REMAINS[0]);
  assert.notEqual(found.match?.asin, WEST_CA);
});

test("Buried Giant, a misaligned Dune, and a file-name fallback stay put", async () => {
  const titles = Array.from({ length: 19 }, (_, index) => `Chapter ${index + 1}: Scene`);
  const buried = await lookupBook({
    title: "The Buried Giant",
    author: "Kazuo Ishiguro",
    totalSeconds: 19 * 60,
    fileDurations: Array.from({ length: 19 }, () => 60),
    sources: true,
    detectPauses: async () => ({ pauses: [], decodedSeconds: 0 }),
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) {
        return Response.json(listed(19 * 60, titles));
      }
      return Response.json({
        products: [{
          asin: "B00RDN62Z4",
          title: "The Buried Giant",
          authors: ["Kazuo Ishiguro"],
          narrators: ["David Horovitch"],
          runtimeMin: 19,
        } satisfies RelayProduct],
      });
    },
  });
  assert.equal(buried.match?.chapters.length, 19);
  assert.equal(audibleListingUrl(buried.match?.asin ?? "", buried.match?.region), "https://www.audible.com/pd/B00RDN62Z4?ipRedirectOverride=true");

  const dune = await lookupBook({
    title: "Dune",
    author: "Frank Herbert",
    totalSeconds: 22 * 60,
    fileDurations: [440, 440, 440],
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) {
        return Response.json(listed(1262 * 60, westTitles()));
      }
      if (url.searchParams.get("region") !== "us") return Response.json({ products: [] });
      return Response.json({
        products: [{ asin: "B002V1OF70", title: "Dune", authors: ["Frank Herbert"], narrators: ["Scott Brick"], runtimeMin: 1262 }],
      });
    },
  });
  assert.equal(dune.failure, "misaligned");
  assert.equal(dune.book?.asin, "B002V1OF70");
  assert.equal(audibleListingUrl(dune.book?.asin ?? "", dune.book?.region, { title: "Dune", author: "Frank Herbert" }), "https://www.audible.com/pd/B002V1OF70?ipRedirectOverride=true");

  const named = await lookupBook({
    title: "Long Book",
    author: "Ada Author",
    totalSeconds: 3 * 3600,
    fileDurations: [3600, 3600, 3600],
    fileTitles: ["Opening", "The Hall", "The Coast"],
    sources: true,
    detectPauses: async () => ({ pauses: [], decodedSeconds: 1 }),
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) return new Response("missing", { status: 404 });
      return Response.json({ products: [] });
    },
  });
  assert.equal(named.match?.origin, "files");
  assert.equal(FILE_CHAPTER_LINE, "No chapter names found online.");
});

function mp3(dir: string, name: string): string {
  const file = path.join(dir, name);
  execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "6", "-c:a", "libmp3lame", "-q:a", "9", file], { stdio: "ignore" });
  return file;
}

async function open(page: Page) {
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
}

test("rendered Audible links stay on the US store", { timeout: 180_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix57-"));
  const mode: { kind: "us" | "ca" } = { kind: "us" };
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/alt")) {
        await route.fulfill({ json: { editions: [] } });
        return;
      }
      const region = url.searchParams.get("region");
      const products = mode.kind === "us"
        ? (region === "us" ? remainsRelay("us").map((item) => ({ ...item, runtimeMin: 0.2 })) : [])
        : (region === "ca" ? remainsRelay("ca").map((item) => ({ ...item, runtimeMin: 0.2 })) : []);
      await route.fulfill({ json: { products } });
    });
    await page.route("**/api.audnex.us/**", async (route) => {
      const smith = route.request().url().includes(SMITH);
      await route.fulfill({
        json: listed(12, smith || mode.kind === "us" ? [REMAINS[0], REMAINS[7]] : ["Day One at the Hall", "Day Two in the Garden"]),
      });
    });
    const hrefs = () => page.locator("a").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href") ?? ""));
    const foreign = (links: string[]) => links.filter((href) => /audible\.ca|audible\.co\.uk|audible\.com\.au/.test(href));

    await open(page);
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([mp3(dir, "01.mp3"), mp3(dir, "02.mp3")]);
    await page.locator("#book-title").waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill(BOOK.title);
    await page.locator("#book-author").fill(BOOK.author);
    const audible = page.locator(".lookup-line a.link", { hasText: "Audible" });
    await audible.waitFor({ timeout: 20_000 });
    assert.equal(await audible.getAttribute("href"), `https://www.audible.com/pd/${SMITH}?ipRedirectOverride=true`);
    assert.equal(await audible.getAttribute("title"), "The Remains of the Day, narrated by Nicholas Guy Smith (opens Audible)");
    assert.equal(await audible.getAttribute("aria-label"), "The Remains of the Day, narrated by Nicholas Guy Smith (opens Audible)");
    assert.deepEqual(foreign(await hrefs()), []);

    mode.kind = "ca";
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([mp3(dir, "03.mp3"), mp3(dir, "04.mp3")]);
    await page.locator("#book-title").waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill(BOOK.title);
    await page.locator("#book-author").fill(BOOK.author);
    const listing = page.locator(".lookup-line a.link").first();
    await listing.waitFor({ timeout: 20_000 });
    const href = await listing.getAttribute("href");
    assert.match(href ?? "", /^https:\/\/www\.audible\.ca\/pd\/[A-Z0-9]{10}\?ipRedirectOverride=true$/);
    assert.match((await listing.getAttribute("title")) ?? "", /\(opens Audible\)$/);
    assert.equal((await hrefs()).some((link) => link.includes("/search")), false);
  } finally {
    await browser.close();
  }
});
