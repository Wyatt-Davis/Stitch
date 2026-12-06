import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import {
  alignLooseChapters,
  audibleListingUrl,
  lookupBook,
  NAMES_UNREACHABLE_LINE,
  NORMAL_SNAP,
  PAUSE_BREAKS_LINE,
  PAUSE_STATUS_LINE,
  pausePlacementCopy,
  RELAXED_SNAP,
  type RelayProduct,
  type RemoteChapter,
  type RemoteChapters,
} from "./lookup.ts";
import { pauseWindows, windowSeconds, type PausePoint, type PauseWindow } from "./pauses.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const BOOK = "Sample Book";
const AUTHOR = "Ada Author";

interface PauseSet {
  totalSeconds: number;
  fileDurations: number[];
  truthStarts: number[];
  pauses: PausePoint[];
}

interface NarrationFixture {
  edition: { runtimeLengthMs: number; chapters: RemoteChapter[] };
  clean_gap14: PauseSet;
  clean_gap18: PauseSet;
  busy_gap3: PauseSet;
}

const fixture = JSON.parse(readFileSync(new URL("../../attachments/clean-narration.json", import.meta.url), "utf8")) as NarrationFixture;

function remote(chapters: readonly RemoteChapter[], runtimeLengthMs: number): RemoteChapters {
  return { runtimeLengthMs, brandIntroDurationMs: 0, brandOutroDurationMs: 0, chapters: chapters.map((chapter) => ({ ...chapter })) };
}

function place(set: PauseSet, chapters: readonly RemoteChapter[], gate = NORMAL_SNAP, runtimeLengthMs = fixture.edition.runtimeLengthMs) {
  return alignLooseChapters({
    remote: remote(chapters, runtimeLengthMs),
    totalSeconds: set.totalSeconds,
    fileDurations: set.fileDurations,
    pauses: set.pauses,
    gate,
  });
}

function assertNearTruth(chapters: { startSeconds: number }[] | null, truth: readonly number[]) {
  assert.ok(chapters);
  assert.equal(chapters.length, truth.length);
  assert.equal(chapters[0].startSeconds, 0);
  chapters.forEach((chapter, index) => {
    assert.ok(Math.abs(chapter.startSeconds - truth[index]) <= 2, `${index}: ${chapter.startSeconds} vs ${truth[index]}`);
  });
}

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "node_modules" || name === "dist") continue;
      found.push(...sourceFiles(full));
      continue;
    }
    if (/\.(tsx|ts|css|html)$/.test(name) && !name.endsWith(".test.ts")) found.push(full);
  }
  return found;
}

function product(asin: string, runtimeSec: number, narrator: string): RelayProduct {
  return {
    asin,
    title: BOOK,
    authors: [AUTHOR],
    narrators: [narrator],
    runtimeMin: runtimeSec / 60,
  };
}

function listed(runtimeSec: number, titles: readonly string[], starts: readonly number[]): RemoteChapters {
  return {
    runtimeLengthMs: Math.round(runtimeSec * 1000),
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: titles.map((title, index) => ({
      title,
      startOffsetMs: Math.round(starts[index] * 1000),
      lengthMs: Math.round(((starts[index + 1] ?? runtimeSec) - starts[index]) * 1000),
    })),
  };
}

test("pause matching says it is searching online for chapter names", async () => {
  assert.equal(PAUSE_STATUS_LINE, "Searching online for chapter names");
  assert.equal(PAUSE_STATUS_LINE.endsWith("."), false);
  assert.equal(PAUSE_STATUS_LINE.includes("…"), false);
  let seen = "";
  await lookupBook({
    title: BOOK,
    author: AUTHOR,
    totalSeconds: 8000,
    fileDurations: Array.from({ length: 6 }, () => 8000 / 6),
    sources: true,
    onStatus: (text) => {
      seen = text ?? "";
    },
    detectPauses: async () => {
      assert.equal(seen, PAUSE_STATUS_LINE);
      return { pauses: [], decodedSeconds: 0 };
    },
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) return Response.json(listed(12000, ["Scene 1: North Hall", "Scene 2: South Hall"], [0, 6000]));
      return Response.json({
        products: url.searchParams.get("region") === "us" ? [product("B00SAMPLE1", 12000, "Narrator")] : [],
      });
    },
  });
  assert.equal(seen, PAUSE_STATUS_LINE);
  const app = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  assert.match(app, /\{lookupHint \|\| "Looking up chapter names…"/);
  const root = path.resolve(new URL("../../src", import.meta.url).pathname);
  const hits = sourceFiles(root).filter((file) => readFileSync(file, "utf8").includes("Matching chapters to pauses"));
  assert.deepEqual(hits, []);
});

test("a breaks-only result uses the miss icon and keeps the retry line", () => {
  assert.equal(PAUSE_BREAKS_LINE, "No chapter names found online.");
  assert.equal(PAUSE_BREAKS_LINE.endsWith("."), true);
  assert.equal(NAMES_UNREACHABLE_LINE, "Couldn't reach the chapter name sources.");
  const app = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  const branchEnd = app.indexOf("lookup.match?.countMatched");
  const branch = app.slice(app.indexOf("lookup.match?.breaksOnly"), branchEnd > 0 ? branchEnd : app.indexOf("sourceCopy ?"));
  assert.match(branch, /<NoNamesLine/);
  assert.equal(branch.includes("<LookupCheck"), false);
  assert.equal(branch.includes("NAMES_UNREACHABLE_LINE"), false);
  assert.equal(branch.includes(">Try again<"), false);
  const names = app.slice(app.indexOf("function NoNamesLine"), app.indexOf("function LookupMiss"));
  assert.match(names, /<LookupX \/>/);
  assert.match(names, /NO_CHAPTER_NAMES_LINE/);
  assert.match(names, />Add a link</);
  const success = app.slice(app.indexOf("sourceCopy ?"), app.indexOf('lookup.match?.origin === "files"'));
  assert.match(success, /<LookupCheck \/>/);
  assert.equal(success.includes("LookupX"), false);
  assert.equal(app.includes("No chapter names found"), false);
});

test("clean narration gaps of about 1.45s pass the strict gate", () => {
  const placed = place(fixture.clean_gap14, fixture.edition.chapters, NORMAL_SNAP);
  assertNearTruth(placed, fixture.clean_gap14.truthStarts);
  assert.equal(placed?.some((chapter) => chapter.title === "Opening Credits"), false);
  assert.equal(placed?.some((chapter) => /Section Title/.test(chapter.title)), true);
});

test("clean narration gaps of about 1.85s pass the strict gate", () => {
  const placed = place(fixture.clean_gap18, fixture.edition.chapters, NORMAL_SNAP);
  assertNearTruth(placed, fixture.clean_gap18.truthStarts);
});

test("shifted and random breaks on clean narration are rejected", () => {
  for (const ms of [700_000, -1_500_000]) {
    const shifted = fixture.edition.chapters.map((chapter) => ({ ...chapter, startOffsetMs: chapter.startOffsetMs + ms }));
    assert.equal(place(fixture.clean_gap14, shifted, NORMAL_SNAP), null);
    assert.equal(place(fixture.clean_gap14, shifted, RELAXED_SNAP), null);
  }
  const runtime = fixture.edition.runtimeLengthMs / 1000;
  let seed = 1 >>> 0;
  const random = () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  for (let trial = 0; trial < 200; trial += 1) {
    const cuts = Array.from({ length: 7 }, () => random() * runtime).sort((a, b) => a - b);
    const chapters: RemoteChapter[] = [
      { title: "Part 0: Section Title A", startOffsetMs: 0, lengthMs: 60_000 },
      ...cuts.map((start, index) => ({
        title: `Part ${index + 1}: Section Title`,
        startOffsetMs: Math.round(start * 1000),
        lengthMs: 60_000,
      })),
    ];
    assert.equal(place(fixture.clean_gap14, chapters, NORMAL_SNAP), null, `strict trial ${trial}`);
    assert.equal(place(fixture.clean_gap14, chapters, RELAXED_SNAP), null, `relaxed trial ${trial}`);
  }
});

test("busy narration still passes and an unrelated edition still does not", () => {
  const busy = fixture.busy_gap3;
  const runtime = fixture.edition.runtimeLengthMs / 1000;
  const truth = [0, ...busy.truthStarts];
  const trueChapters = truth.map((start, index) => ({
    title: `Part ${index}: Section Title ${String.fromCharCode(65 + index)}`,
    startOffsetMs: Math.round((start * runtime / busy.totalSeconds) * 1000),
    lengthMs: 60_000,
  }));
  const truePlacement = place(busy, trueChapters, NORMAL_SNAP);
  assert.ok(truePlacement);
  assert.equal(truePlacement.length, 8);
  assert.equal(truePlacement[0].startSeconds, 0);
  const asToday = place(busy, fixture.edition.chapters, NORMAL_SNAP);
  assert.ok(asToday);
  assert.equal(asToday[0].startSeconds, 0);

  const total = 12_000;
  const times = [0, 5, 10, 3610];
  const unrelated = times.map((start, index) => ({
    title: `Wing ${index + 1}: Hall`,
    startOffsetMs: Math.round(start * 1000),
    lengthMs: Math.round(((times[index + 1] ?? total) - start) * 1000),
  }));
  const pauses: PausePoint[] = [];
  let at = 8;
  let index = 0;
  while (at < total - 5) {
    pauses.push({ t: at, d: 0.8 + (index % 7) * 0.08 });
    at += 12 + (index % 9);
    index += 1;
  }
  const speech = { totalSeconds: total, fileDurations: [4000, 4000, 4000], truthStarts: [], pauses };
  assert.equal(place(speech, unrelated, NORMAL_SNAP, total * 1000), null);
  assert.equal(place(speech, unrelated, RELAXED_SNAP, total * 1000), null);
});

test("pauses are decoded once and a later candidate is still tried", async () => {
  const total = 8000;
  const files = Array.from({ length: 6 }, () => total / 6);
  const descriptiveStarts = [0, 300, 900, 1600, 2500, 3300, 4700, 5400];
  const failUk = [0, 400, 1100, 3100];
  const matchAudio = [0, 2000, 4000, 6000];
  const scale = (runtime: number, audio: readonly number[]) => audio.map((start) => start * runtime / total);
  const catalog = {
    descriptive: { asin: "B00DESCR01", region: "us", runtime: 12_000, titles: descriptiveStarts.map((_, index) => `Scene ${index + 1}: North Hall`), starts: scale(12_000, descriptiveStarts) },
    uk: { asin: "B00GENRIC1", region: "uk", runtime: 9600, titles: failUk.map((_, index) => `Chapter ${index + 1}`), starts: scale(9600, failUk) },
    ca: { asin: "B00GENRIC2", region: "ca", runtime: 10_800, titles: matchAudio.map((_, index) => `Chapter ${index + 1}`), starts: scale(10_800, matchAudio) },
    au: { asin: "B00GENRIC3", region: "au", runtime: 15_000, titles: matchAudio.map((_, index) => `Chapter ${index + 1}`), starts: scale(15_000, matchAudio) },
  };
  const all = [catalog.descriptive, catalog.uk, catalog.ca, catalog.au];
  const predicted = all.flatMap((item) => {
    const chapters = listed(item.runtime, item.titles, item.starts).chapters;
    return chapters.map((chapter) => (chapter.startOffsetMs / 1000) * (total / item.runtime));
  });
  const fetchImpl = async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
    if (url.hostname.includes("audnex")) {
      const item = all.find((candidate) => url.pathname.includes(candidate.asin)) ?? catalog.descriptive;
      return Response.json(listed(item.runtime, item.titles, item.starts));
    }
    const region = url.searchParams.get("region");
    const item = all.find((candidate) => candidate.region === region);
    return Response.json({ products: item ? [product(item.asin, item.runtime, "Narrator")] : [] });
  };
  const calls: PauseWindow[][] = [];
  const dull = Array.from({ length: 20 }, (_, index) => ({ t: 200 + index * 400, d: 0.85 }));
  const missed = await lookupBook({
    title: BOOK,
    author: AUTHOR,
    totalSeconds: total,
    fileDurations: files,
    sources: true,
    detectPauses: async (windows) => {
      calls.push(windows.map((window) => ({ start: window.start, end: window.end })));
      return { pauses: dull, decodedSeconds: 1 };
    },
    fetchImpl,
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], pauseWindows(predicted, total, 0.025));
  assert.ok(windowSeconds(calls[0]) > windowSeconds(pauseWindows(predicted, total, 0.015)));
  for (const start of predicted) {
    assert.ok(calls[0].some((window) => start >= window.start - 1e-6 && start <= window.end + 1e-6), String(start));
  }
  for (const window of calls[1]) {
    const repeated = calls[0].some((span) => window.start >= span.start - 1e-6 && window.end <= span.end + 1e-6);
    assert.equal(repeated, false);
  }
  assert.equal(missed.match?.origin, "files");
  assert.equal(missed.match?.placedAtPauses, undefined);

  let lateCalls = 0;
  const matched = await lookupBook({
    title: BOOK,
    author: AUTHOR,
    totalSeconds: total,
    fileDurations: files,
    sources: true,
    detectPauses: async () => {
      lateCalls += 1;
      return { pauses: matchAudio.slice(1).map((t) => ({ t, d: 4 })), decodedSeconds: 1 };
    },
    fetchImpl,
  });
  assert.equal(lateCalls, 1);
  assert.equal(matched.match?.breaksOnly, true);
  assert.equal(matched.match?.placedAtPauses, true);
  assert.equal(matched.match?.asin, "");
  assert.deepEqual(matched.match?.chapters.map((chapter) => chapter.startSeconds), matchAudio);
});

test("a stubbed clean narration returns the descriptive names and the right Audible link", async () => {
  const total = fixture.clean_gap14.totalSeconds;
  const runtime = fixture.edition.runtimeLengthMs / 1000;
  const genericRuntime = 25_512;
  const genericTitles = Array.from({ length: 8 }, (_, index) => `Chapter ${index + 1}`);
  const body = fixture.edition.chapters.filter((chapter) => !/credits$/i.test(chapter.title));
  const genericStarts = body.map((chapter) => (chapter.startOffsetMs / fixture.edition.runtimeLengthMs) * genericRuntime);
  const run = async (descriptive: { asin: string; region: string }) => {
    let calls = 0;
    const seen: string[] = [];
    const found = await lookupBook({
      title: BOOK,
      author: AUTHOR,
      totalSeconds: total,
      fileDurations: fixture.clean_gap14.fileDurations,
      sources: true,
      onStatus: (text) => {
        if (text) seen.push(text);
      },
      detectPauses: async () => {
        calls += 1;
        return { pauses: fixture.clean_gap14.pauses, decodedSeconds: 1 };
      },
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
        if (url.hostname.includes("audnex")) {
          if (url.pathname.includes(descriptive.asin)) return Response.json(remote(fixture.edition.chapters, fixture.edition.runtimeLengthMs));
          return Response.json(listed(genericRuntime, genericTitles, genericStarts));
        }
        const region = url.searchParams.get("region");
        const generics = [
          { asin: "B00GENRIC1", region: "uk" },
          { asin: "B00GENRIC2", region: "ca" },
          { asin: "B00GENRIC3", region: "au" },
        ].filter((item) => item.region !== descriptive.region);
        const products: RelayProduct[] = [];
        if (region === descriptive.region) products.push(product(descriptive.asin, runtime, "Narrator A"));
        const generic = generics.find((item) => item.region === region);
        if (generic) products.push(product(generic.asin, genericRuntime, "Narrator B"));
        if (descriptive.region !== "us" && region === "us") products.push(product("B00GENRIC4", genericRuntime, "Narrator C"));
        return Response.json({ products });
      },
    });
    assert.equal(calls, 1);
    assert.ok(seen.includes(PAUSE_STATUS_LINE));
    assert.equal(found.failure, null);
    assert.equal(found.match?.breaksOnly, undefined);
    assert.equal(found.match?.borrowedNames, undefined);
    assert.equal(found.match?.placedAtPauses, true);
    assert.equal(found.match?.asin, descriptive.asin);
    assert.equal(found.match?.region, descriptive.region);
    assertNearTruth(found.match?.chapters ?? null, fixture.clean_gap14.truthStarts);
    const body = fixture.edition.chapters.map((chapter) => chapter.title).filter((title) => !/credits$/i.test(title));
    assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), body);
    return found;
  };
  const us = await run({ asin: "B00SAMPLE1", region: "us" });
  const usCopy = pausePlacementCopy(us.match!, AUTHOR);
  assert.equal(usCopy.platform, "Audible");
  assert.equal(usCopy.href, "https://www.audible.com/pd/B00SAMPLE1?ipRedirectOverride=true");
  assert.equal(`Chapter names found on ${usCopy.platform}.`, "Chapter names found on Audible.");
  const uk = await run({ asin: "B00UKBOOK1", region: "uk" });
  const ukCopy = pausePlacementCopy(uk.match!, AUTHOR);
  assert.equal(ukCopy.platform, "Audible");
  assert.equal(ukCopy.href, audibleListingUrl("B00UKBOOK1", "uk", { title: BOOK, author: AUTHOR }));
  assert.equal(ukCopy.href, "https://www.audible.co.uk/pd/B00UKBOOK1?ipRedirectOverride=true");
});

test("app code has no title, author, narrator, or ASIN literals", () => {
  const source = ["lookup.ts", "app.tsx"].map((name) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8")).join("\n");
  assert.equal(/\bB0[0-9A-Z]{8,9}\b/.test(source), false);
  assert.equal(/\b\d{9}[\dX]\b/.test(source), false);
  for (const literal of ["Buried Giant", "Ishiguro", "Remains of the Day", "Dune", "Frank Herbert", "Kazuo", "Dominic West", "Horovitch", "Nicholas Guy", "Gawain", "Tantor"]) {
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

test("a generic exact listing renders the found line and a descriptive listing keeps the check", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix60-"));
  const mode: { kind: "generic" | "found" } = { kind: "generic" };
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/alt")) {
        await route.fulfill({ json: { editions: [] } });
        return;
      }
      const products = url.searchParams.get("region") === "us" ? [product(mode.kind === "generic" ? "B00GENRIC1" : "B00SAMPLE1", 12, "Narrator")] : [];
      await route.fulfill({ json: { products } });
    });
    await page.route("**/api.audnex.us/**", async (route) => {
      const titles = mode.kind === "generic" ? ["Chapter 1", "Chapter 2"] : ["The North Road", "The South Road"];
      await route.fulfill({ json: listed(12, titles, [0, 6]) });
    });
    await open(page);
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([
      mp3(dir, "Chapter 1.mp3", 6),
      mp3(dir, "Chapter 2.mp3", 6),
    ]);
    await page.locator("#book-title").fill(BOOK);
    await page.locator("#book-author").fill(AUTHOR);
    await page.locator(".lookup-line").getByText("Chapter names found on Audible.").waitFor({ timeout: 20_000 });
    assert.equal(await page.locator(".lookup-line .lookup-mark.check").count(), 1);
    assert.equal(await page.locator(".lookup-line .lookup-mark.miss").count(), 0);
    const generic = (await page.locator(".lookup-line").innerText()).replace(/\s+/g, " ");
    assert.match(generic, /Chapter names found on Audible\./);
    assert.equal(generic.includes("No chapter names found online"), false);
    assert.equal(generic.includes("(timing may be approximate)"), false);
    const genericHref = await page.locator(".lookup-line a.link", { hasText: "Audible" }).getAttribute("href");
    assert.match(genericHref ?? "", /\/pd\/B00GENRIC1/);

    mode.kind = "found";
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([
      mp3(dir, "Chapter 1.mp3", 6),
      mp3(dir, "Chapter 2.mp3", 6),
    ]);
    await page.locator("#book-title").fill(BOOK);
    await page.locator("#book-author").fill(AUTHOR);
    await page.locator(".lookup-line").getByText("Chapter names found on").waitFor({ timeout: 20_000 });
    assert.equal(await page.locator(".lookup-line .lookup-mark.check").count(), 1);
    assert.equal(await page.locator(".lookup-line .lookup-mark.miss").count(), 0);
    const found = (await page.locator(".lookup-line").innerText()).replace(/\s+/g, " ");
    assert.match(found, /Chapter names found on Audible\./);
  } finally {
    await browser.close();
  }
});
