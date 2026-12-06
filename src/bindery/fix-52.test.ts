import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import { SyncMp3Decoder } from "../../packages/engine/src/decode.ts";
import {
  audibleListingUrl,
  FILE_CHAPTER_LINE,
  lookupBook,
  pausePlacementCopy,
  type RelayProduct,
  type RemoteChapters,
} from "./lookup.ts";
import { downsampleMono, monoMix, pausesFromDb, rmsDb } from "./pauses.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const SMITH = "0593209699";
const WEST = "B07BDQP3RF";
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

function remainsProducts(region: string | null): RelayProduct[] {
  if (region === "us") {
    return [{
      asin: SMITH,
      title: "The Remains of the Day",
      authors: ["Kazuo Ishiguro"],
      narrators: ["Nicholas Guy Smith"],
      runtimeMin: 563,
    }];
  }
  if (region === "ca") {
    return [{
      asin: WEST,
      title: "The Remains of the Day",
      authors: ["Kazuo Ishiguro"],
      narrators: ["Dominic West"],
      runtimeMin: 425,
    }];
  }
  return [];
}

test("a descriptive edition is chosen over a closer generic one", async () => {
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
        const asin = url.pathname.includes(WEST) ? WEST : SMITH;
        const runtime = asin === WEST ? 425 * 60 : 563 * 60;
        const titles = asin === WEST ? Array.from({ length: 8 }, (_, index) => `Chapter ${index + 1}`) : REMAINS;
        return Response.json(evenRemote(runtime, titles));
      }
      return Response.json({ products: remainsProducts(url.searchParams.get("region")) });
    },
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.asin, SMITH);
  assert.equal(found.match?.region, "us");
  assert.equal(found.match?.chapters[0].startSeconds, 0);
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), REMAINS);
  assert.equal(audibleListingUrl(found.match?.asin ?? "", found.match?.region), `https://www.audible.com/pd/${SMITH}?ipRedirectOverride=true`);
  const copy = pausePlacementCopy(found.match!);
  assert.equal(copy.platform, "Audible");
  assert.equal(copy.href, `https://www.audible.com/pd/${SMITH}?ipRedirectOverride=true`);
  assert.equal(copy.platform.includes("http"), false);
});

test("a generic timing that disagrees with the other edition is not kept", async () => {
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
        if (url.pathname.includes(WEST)) return Response.json(evenRemote(425 * 60, Array.from({ length: 8 }, (_, index) => `Chapter ${index + 1}`)));
        return Response.json({
          runtimeLengthMs: 563 * 60 * 1000,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters: REMAINS.map((title, index) => ({
            title,
            startOffsetMs: index * 10_000,
            lengthMs: 10_000,
          })),
        } satisfies RemoteChapters);
      }
      return Response.json({ products: remainsProducts(url.searchParams.get("region")) });
    },
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.timingNarrator, undefined);
  assert.equal(found.match?.borrowedNames, undefined);
  assert.equal(found.match?.countMatched, undefined);
  assert.equal(found.match?.placedAtPauses, undefined);
  assert.equal(found.match?.origin, "files");
  assert.equal(found.match?.chapters.some((chapter) => chapter.title.startsWith("Prologue")), false);
});

function crowd(at: number, best: number, typical: number): { t: number; d: number }[] {
  const pauses = [{ t: at, d: best }];
  for (let index = 0; index < 8; index += 1) pauses.push({ t: at + 4 + index * 3, d: typical });
  return pauses;
}

test("weak pauses fall back to file names and a real break is kept", async () => {
  const total = 8000;
  const remote = evenRemote(total, ["Part 1", "Part 2", "Part 3", "Part 4"]);
  const run = (best: number, typical: number) => lookupBook({
    title: "Long Book",
    author: "Ada Author",
    totalSeconds: total,
    fileDurations: [total / 3, total / 3, total / 3],
    fileTitles: ["Part 01", "Part 02", "Part 03"],
    sources: true,
    detectPauses: async () => ({
      pauses: [13, total / 4, total / 2, (3 * total) / 4].flatMap((at, index) => (index === 0 ? [{ t: 13, d: 8 }] : crowd(at, best, typical))),
      decodedSeconds: 1,
    }),
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) return Response.json(remote);
      return Response.json({
        products: [{
          asin: "B00LONGBOOK",
          title: "Long Book",
          authors: ["Ada Author"],
          narrators: ["Narrator"],
          runtimeMin: Math.round(total / 60),
        } satisfies RelayProduct],
      });
    },
  });
  const weak = await run(1.3, 1);
  assert.equal(weak.match?.origin, "files");
  assert.equal(weak.match?.offerBreaks, true);
  assert.equal(weak.match?.placedAtPauses, undefined);
  const strong = await run(3, 1.25);
  assert.equal(strong.match?.placedAtPauses, true);
  assert.equal(strong.match?.chapters[0].startSeconds, 0);
  assert.ok(Math.abs((strong.match?.chapters[1].startSeconds ?? 0) - total / 4) <= 1);
});

test("non-US Audible links opt out of the home-page redirect", () => {
  assert.equal(audibleListingUrl("B07BDQP3RF", "ca", { title: "The Remains of the Day", author: "Kazuo Ishiguro" }), "https://www.audible.ca/pd/B07BDQP3RF?ipRedirectOverride=true");
  assert.equal(audibleListingUrl(SMITH, "us"), `https://www.audible.com/pd/${SMITH}?ipRedirectOverride=true`);
  const missing = pausePlacementCopy({
    asin: "",
    title: "Long Book",
    narrator: "Narrator",
    runtimeLengthMs: 1,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    shifted: false,
    fileCount: 1,
    chapters: [{ title: "Chapter 1", startSeconds: 0 }],
    region: "us",
    placedAtPauses: true,
    origin: "audible",
  });
  assert.equal(missing.href, null);
  assert.equal(missing.platform, "Audible");
  assert.equal(missing.platform.includes("http"), false);
  const app = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  assert.match(app, /sourceCopy\.href \?/);
  assert.equal(app.includes("another edition"), false);
  assert.equal(app.includes("matched to pauses"), false);
});

test("an unknown long book uses file names instead of a miss", async () => {
  const total = 2 * 3600 + 28 * 60;
  const found = await lookupBook({
    title: "Long Book",
    author: "Ada Author",
    totalSeconds: total,
    fileDurations: [total / 3, total / 3, total / 3],
    fileTitles: ["Part 01", "Part 02", "Part 03"],
    sources: true,
    detectPauses: async () => ({ pauses: [], decodedSeconds: 0 }),
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      return Response.json({ products: [] });
    },
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.origin, "files");
  assert.equal(found.match?.offerBreaks, true);
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), ["Chapter 1", "Chapter 2", "Chapter 3"]);
  assert.equal(FILE_CHAPTER_LINE, "No chapter names found online.");
});

test("an Audible tier-1 hit still beats other sources", async () => {
  const titles = Array.from({ length: 19 }, (_, index) => `Chapter ${index + 1}: Scene`);
  const found = await lookupBook({
    title: "The Buried Giant",
    author: "Kazuo Ishiguro",
    totalSeconds: 19 * 60,
    fileDurations: Array.from({ length: 19 }, () => 60),
    sources: true,
    detectPauses: async () => ({ pauses: [], decodedSeconds: 0 }),
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) {
        return Response.json({
          editions: [{
            source: "hoopla",
            id: "1",
            url: "https://www.hoopladigital.com/title/1",
            title: "The Buried Giant",
            authors: ["Kazuo Ishiguro"],
            narrators: ["David Horovitch"],
            chapters: [{ title: "Wrong", start: 0, duration: 19 * 60 }],
          }],
        });
      }
      if (url.hostname.includes("audnex")) return Response.json(evenRemote(19 * 60, titles));
      return Response.json({
        products: [{
          asin: "B00BURIED1",
          title: "The Buried Giant",
          authors: ["Kazuo Ishiguro"],
          narrators: ["David Horovitch"],
          runtimeMin: 19,
        } satisfies RelayProduct],
      });
    },
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.asin, "B00BURIED1");
  assert.equal(found.match?.origin, undefined);
  assert.equal(found.match?.chapters.length, 19);
  assert.equal(found.match?.chapters[0].title, titles[0]);
});

test("the pause fixtures still mark both gaps", async () => {
  const decoder = await SyncMp3Decoder.create();
  try {
    for (const [file, slack] of [
      ["/workspace/attachments/pauses-64k-mono.mp3", 0.1],
      ["/workspace/attachments/pauses-32k-22k-lsf.mp3", 0.15],
    ] as const) {
      const decoded = decoder.decode(readFileSync(file));
      const mono = downsampleMono(monoMix(decoded.left, decoded.right), decoded.sampleRate || 44100);
      const levels = rmsDb(mono, 8000);
      decoder.resetSync();
      const pauses = pausesFromDb(levels.db, levels.hop);
      const near = (time: number, duration: number) => pauses.find((pause) => Math.abs(pause.t - time) <= slack && Math.abs(pause.d - duration) <= slack + 0.05);
      assert.ok(near(22.25, 2.5), JSON.stringify(pauses));
      assert.ok(near(43.25, 1), JSON.stringify(pauses));
    }
  } finally {
    decoder.free();
  }
});

function toneFile(dir: string, name: string, gaps: readonly number[]): string {
  const file = path.join(dir, name);
  const enable = gaps.map((start) => `between(t,${start},${start + 3})`).join("+");
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=8000:duration=2960",
    "-af", `volume=0:enable='${enable}'`,
    "-c:a", "libmp3lame", "-b:a", "24k", file,
  ], { stdio: "ignore" });
  return file;
}

async function open(page: Page) {
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
}

test("a book Audible doesn't have offers a pause scan", { timeout: 240_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix52-"));
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", (route) => route.fulfill({ json: { products: [], editions: [] } }));
    await page.route("**/api.audnex.us/**", (route) => route.fulfill({ json: {} }));
    await open(page);
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([
      toneFile(dir, "Part 01.mp3", [1200, 2400]),
      toneFile(dir, "Part 02.mp3", [640, 1840]),
      toneFile(dir, "Part 03.mp3", [80, 1280, 2480]),
    ]);
    await page.locator("#book-title").waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill("Long Book");
    await page.locator("#book-author").fill("Ada Author");
    await page.getByText(FILE_CHAPTER_LINE).waitFor({ timeout: 20_000 });
    assert.deepEqual(await page.locator(".rows .name").allInnerTexts(), ["Chapter 1", "Chapter 2", "Chapter 3"]);
    const breaks = page.getByRole("button", { name: "Split at silences" });
    assert.equal(await breaks.count(), 1);
    assert.equal(await page.getByRole("button", { name: "Add a link" }).count(), 1);
    await breaks.click();
    await page.getByText("Chapters split at long silences in the audio.").waitFor({ timeout: 180_000 });
    const names = await page.locator(".rows .name").allInnerTexts();
    assert.equal(names.length, 8, names.join(", "));
    const lengths = await page.locator(".rows .len").allInnerTexts();
    lengths.slice(0, 7).forEach((length, index) => {
      const [min, sec] = length.split(":").map(Number);
      const seconds = min * 60 + sec;
      assert.ok(Math.abs(seconds - 1200) <= 5, `${index} ${length}`);
    });
  } finally {
    await browser.close();
  }
});
