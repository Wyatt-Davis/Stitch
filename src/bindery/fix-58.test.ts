import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import {
  ANOTHER_EDITION_SUFFIX,
  audibleListingUrl,
  foldShortChapters,
  isGeneric,
  lookupBook,
  PAUSE_BREAKS_LINE,
  type RelayProduct,
  type RemoteChapter,
  type RemoteChapters,
} from "./lookup.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

/** Audnexus chapters for the descriptive tier-1 regression. Fixture only. */
const GIANT: RemoteChapter[] = [
  { title: "Opening Credits", startOffsetMs: 0, lengthMs: 12904 },
  { title: "Part I", startOffsetMs: 12904, lengthMs: 1901 },
  { title: "Chapter One", startOffsetMs: 14805, lengthMs: 3145617 },
  { title: "Chapter Two", startOffsetMs: 3160422, lengthMs: 2780218 },
  { title: "Chapter Three", startOffsetMs: 5940640, lengthMs: 4945061 },
  { title: "Chapter Four", startOffsetMs: 10885701, lengthMs: 1327206 },
  { title: "Chapter Five", startOffsetMs: 12212907, lengthMs: 4342967 },
  { title: "Part II", startOffsetMs: 16555874, lengthMs: 3000 },
  { title: "Chapter Six", startOffsetMs: 16558874, lengthMs: 4429689 },
  { title: "Chapter Seven", startOffsetMs: 20988563, lengthMs: 3149555 },
  { title: "Chapter Eight", startOffsetMs: 24138118, lengthMs: 2465448 },
  { title: "Part III", startOffsetMs: 26603566, lengthMs: 3000 },
  { title: "Gawain's First Reverie", startOffsetMs: 26606566, lengthMs: 1887940 },
  { title: "Chapter Ten", startOffsetMs: 28494506, lengthMs: 1092963 },
  { title: "Chapter Eleven", startOffsetMs: 29587469, lengthMs: 1601434 },
  { title: "Chapter Twelve", startOffsetMs: 31188903, lengthMs: 1153846 },
  { title: "Chapter Thirteen", startOffsetMs: 32342749, lengthMs: 1990461 },
  { title: "Gawain's Second Reverie", startOffsetMs: 34333210, lengthMs: 849014 },
  { title: "Part IV", startOffsetMs: 35182224, lengthMs: 3000 },
  { title: "Chapter Fifteen", startOffsetMs: 35185224, lengthMs: 4658313 },
  { title: "Chapter Sixteen", startOffsetMs: 39843537, lengthMs: 340822 },
  { title: "Chapter Seventeen", startOffsetMs: 40184359, lengthMs: 2302000 },
  { title: "End Credits", startOffsetMs: 42486359, lengthMs: 34624 },
];

const GIANT_RUNTIME_MS = 42_520_983;
const GIANT_ASIN = "B00RDN62Z4";

function product(asin: string, region: "us" | "uk", runtimeSec: number, narrator: string): RelayProduct {
  void region;
  return {
    asin,
    title: "Sample Book",
    authors: ["Ada Author"],
    narrators: [narrator],
    runtimeMin: runtimeSec / 60,
  };
}

function listed(runtimeSec: number, titles: readonly string[], starts: readonly number[]): RemoteChapters {
  return {
    runtimeLengthMs: Math.round(runtimeSec * 1000),
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: titles.map((title, index) => {
      const start = starts[index] ?? 0;
      const end = starts[index + 1] ?? runtimeSec;
      return {
        title,
        startOffsetMs: Math.round(start * 1000),
        lengthMs: Math.max(6000, Math.round((end - start) * 1000)),
      };
    }),
  };
}

function filesFrom(starts: readonly number[], total: number): number[] {
  const durations: number[] = [];
  for (let index = 0; index < starts.length; index += 1) {
    const end = index + 1 < starts.length ? starts[index + 1] : total;
    durations.push(end - starts[index]);
  }
  return durations;
}

test("isGeneric flags placeholder rows and leaves a named contents list alone", () => {
  for (const title of ["Chapter 1", "Chapter One", "Part 3", "12", "Track 04"]) {
    assert.equal(isGeneric([title]), true, title);
    assert.equal(isGeneric(["Opening Credits", title, "End Credits"]), true, title);
  }
  assert.equal(isGeneric(["Opening Credits", "Chapter 1", "Chapter One", "Part 3", "Track 04", "End Credits"]), true);
  assert.equal(isGeneric(["Intro", "Chapter 1", "Outro"]), true);
  assert.equal(isGeneric(["Prologue", "Chapter 1: Darlington Hall"]), false);
  assert.equal(isGeneric(["Prologue / Chapter 1: Darlington Hall"]), false);
  assert.equal(isGeneric(["Chapter One", "Chapter Two", "Gawain's First Reverie"]), false);
  assert.equal(isGeneric(["Chapter 1", "Chapter 2", "Chapter 3", "Chapter 4", "The Hall"]), true);
  assert.equal(isGeneric(foldShortChapters(GIANT).map((chapter) => chapter.title)), false);
  assert.equal(isGeneric([]), false);
  assert.equal(isGeneric(["Opening Credits", "End Credits"]), false);
});

test("a generic edition whose runtime is slightly off keeps its own titles", async () => {
  const count = 17;
  const total = count * 120;
  const runtime = total * 1.004;
  const titles = Array.from({ length: count }, (_, index) => `Chapter ${index + 1}`);
  const starts = titles.map((_, index) => index * (runtime / count));
  const found = await lookupBook({
    title: "Sample Book",
    author: "Ada Author",
    totalSeconds: total,
    fileDurations: Array.from({ length: count }, () => total / count),
    sources: true,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) return Response.json(listed(runtime, titles, starts));
      const products = url.searchParams.get("region") === "uk"
        ? [product("B00GENERIC1", "uk", runtime, "Narrator")]
        : [];
      return Response.json({ products });
    },
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.breaksOnly, undefined);
  assert.equal(found.match?.borrowedNames, undefined);
  assert.equal(found.match?.adjusted, true);
  assert.equal(found.match?.asin, "B00GENERIC1");
  assert.equal(found.match?.listed, true);
  assert.equal(found.match?.narrator, "Narrator");
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), titles);
  assert.equal(found.match?.chapters[0]?.startSeconds, 0);
  assert.ok(Math.abs((found.match?.chapters[1]?.startSeconds ?? 0) - total / count) <= 0.01);
  assert.equal(PAUSE_BREAKS_LINE, "No chapter names found online.");
  assert.equal(PAUSE_BREAKS_LINE.includes("Chapter names found"), false);
});

test("a generic same edition takes descriptive names and does not link the generic listing", async () => {
  const count = 17;
  const total = 8 + count * 100;
  const usTitles = ["Opening Credits", ...Array.from({ length: count }, (_, index) => `Chapter ${index + 1}`)];
  const usStarts = [0, ...Array.from({ length: count }, (_, index) => 8 + index * 100)];
  const ukTitles = Array.from({ length: count }, (_, index) => `Scene ${index + 1}: The Hall`);
  const ukStarts = ukTitles.map((_, index) => index * 50);
  const found = await lookupBook({
    title: "Sample Book",
    author: "Ada Author",
    narrator: "Narrator A",
    totalSeconds: total,
    fileDurations: filesFrom(usStarts, total),
    sources: true,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) {
        const uk = url.pathname.includes("B00DESCRIP");
        return Response.json(listed(total, uk ? ukTitles : usTitles, uk ? ukStarts : usStarts));
      }
      const region = url.searchParams.get("region");
      const products = region === "us"
        ? [product("B00GENERIC1", "us", total, "Narrator A")]
        : region === "uk"
          ? [product("B00DESCRIP1", "uk", total, "Narrator B")]
          : [];
      return Response.json({ products });
    },
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.breaksOnly, undefined);
  assert.equal(found.match?.borrowedNames, true);
  assert.equal(found.match?.adjusted, undefined);
  assert.equal(found.match?.asin, "B00DESCRIP1");
  assert.equal(found.match?.region, "uk");
  assert.equal(found.match?.narrator, "Narrator B");
  assert.equal(found.match?.timingNarrator, "Narrator A");
  assert.equal(found.match?.chapters[0]?.title, "Opening Credits");
  assert.deepEqual(found.match?.chapters.slice(1).map((chapter) => chapter.title), ukTitles);
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.startSeconds), usStarts);
  const href = audibleListingUrl(found.match?.asin ?? "", found.match?.region ?? "us", { title: "Sample Book", author: "Ada Author" });
  assert.equal(href, null);
  assert.equal(ANOTHER_EDITION_SUFFIX, "(from another edition).");
});

test("a descriptive edition whose chapter count is too far off is not used", async () => {
  const count = 17;
  const total = count * 100;
  const usTitles = Array.from({ length: count }, (_, index) => `Chapter ${index + 1}`);
  const usStarts = usTitles.map((_, index) => index * 100);
  const ukTitles = Array.from({ length: count + 3 }, (_, index) => `Scene ${index + 1}: The Hall`);
  const ukStarts = ukTitles.map((_, index) => index * 40);
  const found = await lookupBook({
    title: "Sample Book",
    author: "Ada Author",
    narrator: "Narrator A",
    totalSeconds: total,
    fileDurations: filesFrom(usStarts, total),
    sources: true,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) {
        const uk = url.pathname.includes("B00DESCRIP");
        return Response.json(listed(total, uk ? ukTitles : usTitles, uk ? ukStarts : usStarts));
      }
      const region = url.searchParams.get("region");
      const products = region === "us"
        ? [product("B00GENERIC1", "us", total, "Narrator A")]
        : region === "uk"
          ? [product("B00DESCRIP1", "uk", total, "Narrator B")]
          : [];
      return Response.json({ products });
    },
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.breaksOnly, undefined);
  assert.equal(found.match?.borrowedNames, undefined);
  assert.equal(found.match?.adjusted, undefined);
  assert.equal(found.match?.asin, "B00GENERIC1");
  assert.equal(found.match?.listed, true);
  assert.equal(found.match?.narrator, "Narrator A");
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), usTitles);
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.startSeconds), usStarts);
});

test("a descriptive tier-1 edition is unchanged", async () => {
  const totalSeconds = 708.7 * 60;
  const folded = foldShortChapters(GIANT);
  const starts = folded.map((chapter) => chapter.startOffsetMs / 1000).filter((_, index, all) => index !== 1 && index !== all.length - 1);
  const fileDurations: number[] = [];
  for (let index = 0; index < starts.length; index += 1) {
    const end = index + 1 < starts.length ? starts[index + 1] : totalSeconds;
    fileDurations.push(end - starts[index]);
  }
  const fetched: string[] = [];
  const found = await lookupBook({
    title: "The Buried Giant",
    author: "Kazuo Ishiguro",
    narrator: "David Horovitch",
    totalSeconds,
    fileDurations,
    sources: true,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) {
        const asin = decodeURIComponent(url.pathname.split("/").filter(Boolean)[1] ?? "");
        fetched.push(asin);
        return Response.json({
          runtimeLengthMs: GIANT_RUNTIME_MS,
          brandIntroDurationMs: 1904,
          brandOutroDurationMs: 4969,
          chapters: GIANT,
        } satisfies RemoteChapters);
      }
      const region = url.searchParams.get("region");
      const products: RelayProduct[] = region === "us"
        ? [{
          asin: GIANT_ASIN,
          title: "The Buried Giant",
          authors: ["Kazuo Ishiguro"],
          narrators: ["David Horovitch"],
          runtimeMin: 708,
        }]
        : region === "uk"
          ? [{
            asin: "B00SNO0N4S",
            title: "The Buried Giant",
            authors: ["Kazuo Ishiguro"],
            narrators: ["David Horovitch"],
            runtimeMin: 708,
          }]
          : [];
      return Response.json({ products });
    },
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.adjusted, undefined);
  assert.equal(found.match?.borrowedNames, undefined);
  assert.equal(found.match?.breaksOnly, undefined);
  assert.equal(found.match?.asin, GIANT_ASIN);
  assert.equal(found.match?.region, "us");
  assert.equal(found.match?.chapters.length, 19);
  assert.equal(found.match?.chapters[0]?.title, "Opening Credits");
  assert.equal(found.match?.chapters.some((chapter) => chapter.title === "Gawain's First Reverie"), true);
  assert.deepEqual(fetched, [GIANT_ASIN]);
  assert.equal(
    audibleListingUrl(found.match?.asin ?? "", found.match?.region ?? "us"),
    `https://www.audible.com/pd/${GIANT_ASIN}?ipRedirectOverride=true`,
  );
});

test("app code has no title, author, or ASIN literals", () => {
  const source = ["lookup.ts", "app.tsx"]
    .map((name) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8"))
    .join("\n");
  assert.equal(/\bB0[0-9A-Z]{8}\b/.test(source), false);
  assert.equal(/\b\d{9}[\dX]\b/.test(source), false);
  for (const literal of [
    "Buried Giant",
    "Ishiguro",
    "Remains of the Day",
    "Dune",
    "Frank Herbert",
    "Kazuo",
    "Dominic West",
    "Horovitch",
    "Nicholas Guy",
    "Gawain",
  ]) {
    assert.equal(source.includes(literal), false, literal);
  }
});

function mp3(dir: string, name: string, seconds: number): string {
  const file = path.join(dir, name);
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", String(seconds), "-c:a", "libmp3lame", "-q:a", "9", file,
  ], { stdio: "ignore" });
  return file;
}

async function open(page: Page) {
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
}

test("a generic exact edition says the names were found", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix58-"));
  const mode: { kind: "honest" | "borrowed" } = { kind: "honest" };
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/alt")) {
        await route.fulfill({ json: { editions: [] } });
        return;
      }
      const region = url.searchParams.get("region");
      const products = mode.kind === "honest"
        ? (region === "us" ? [product("B00GENERIC", "us", 12, "Narrator")] : [])
        : region === "us"
          ? [product("B00GENERIC1", "us", 12, "Narrator A")]
          : region === "uk"
            ? [product("B00DESCRIP1", "uk", 12, "Narrator B")]
            : [];
      await route.fulfill({ json: { products } });
    });
    await page.route("**/api.audnex.us/**", async (route) => {
      const uk = route.request().url().includes("B00DESCRIP");
      const titles = mode.kind === "honest" || !uk
        ? ["Chapter 1", "Chapter 2"]
        : ["The Saxon Road", "The Hollow Hill"];
      await route.fulfill({
        json: listed(12, titles, [0, 6]),
      });
    });
    await open(page);
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([
      mp3(dir, "Chapter 1.mp3", 6),
      mp3(dir, "Chapter 2.mp3", 6),
    ]);
    await page.locator("#book-title").waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill("Sample Book");
    await page.locator("#book-author").fill("Ada Author");
    await page.locator(".lookup-line").getByText("Chapter names found on Audible.").waitFor({ timeout: 20_000 });
    const honest = (await page.locator(".lookup-line").innerText()).replace(/\s+/g, " ");
    assert.match(honest, /Chapter names found on Audible\./);
    assert.equal(honest.includes("No chapter names found online"), false);
    assert.equal(honest.includes("(timing may be approximate)"), false);
    const honestLink = await page.locator(".lookup-line a.link", { hasText: "Audible" }).getAttribute("href");
    assert.equal(honestLink, "https://www.audible.com/pd/B00GENERIC?ipRedirectOverride=true");
    await page.locator("#book-narrator").waitFor();
    assert.equal(await page.locator("#book-narrator").inputValue(), "Narrator");

    mode.kind = "borrowed";
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([
      mp3(dir, "Part 1.mp3", 6),
      mp3(dir, "Part 2.mp3", 6),
    ]);
    await page.locator("#book-title").waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill("Sample Book");
    await page.locator("#book-author").fill("Ada Author");
    await page.locator(".lookup-line").getByText("(from another edition).").waitFor({ timeout: 20_000 });
    const borrowed = (await page.locator(".lookup-line").innerText()).replace(/\s+/g, " ");
    assert.match(borrowed, /Chapter names found on Audible \(from another edition\)\./);
    assert.equal(borrowed.includes("different edition, timing adjusted"), false);
    assert.equal(await page.locator(".lookup-line a.link", { hasText: "Audible" }).count(), 0);
    await page.locator(".name", { hasText: "The Saxon Road" }).waitFor({ timeout: 10_000 });
  } finally {
    await browser.close();
  }
});
