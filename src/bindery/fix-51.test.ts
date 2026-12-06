import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { SyncMp3Decoder } from "../../packages/engine/src/decode.ts";
import { chromium, type Page } from "playwright";
import {
  ALT_TIMEOUT_MS,
  FILE_CHAPTER_LINE,
  RECORDING_PAUSE_LINE,
  lookupBook,
  lookupListingDetail,
  snapScaledChapters,
  type RelayProduct,
  type RemoteChapters,
} from "./lookup.ts";
import { downsampleMono, monoMix, pausesFromDb, pauseWindows, readableFileTitles, rmsDb, windowSeconds } from "./pauses.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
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

test("pause scoring prefers the longest pause in the window", () => {
  const lead = { title: "Lead", startOffsetMs: 0, lengthMs: 1_000 };
  const picked = snapScaledChapters(
    [lead, { title: "A", startOffsetMs: 120_000, lengthMs: 10_000 }],
    4000,
    4000,
    [{ t: 100, d: 0.8 }, { t: 130, d: 4.1 }, { t: 160, d: 0.9 }],
  );
  assert.equal(picked?.[0].startSeconds, 0);
  assert.equal(picked?.[1].startSeconds, 130);

  const tie = snapScaledChapters(
    [lead, { title: "A", startOffsetMs: 108_000, lengthMs: 10_000 }],
    4000,
    4000,
    [{ t: 100, d: 2 }, { t: 110, d: 2 }],
  );
  assert.equal(tie?.[0].startSeconds, 0);
  assert.equal(tie?.[1].startSeconds, 110);

  const apart = snapScaledChapters(
    [lead, ...[100, 130, 220, 340, 460].map((sec, index) => ({ title: `C${index}`, startOffsetMs: sec * 1000, lengthMs: 10_000 }))],
    4000,
    4000,
    [
      { t: 100, d: 4 },
      { t: 112, d: 9 },
      { t: 160, d: 1 },
      { t: 220, d: 4 },
      { t: 340, d: 4 },
      { t: 460, d: 4 },
    ],
  );
  assert.ok(apart);
  assert.equal(apart[0].startSeconds, 0);
  assert.equal(apart[1].startSeconds, 112);
  assert.equal(apart[2].startSeconds, 160);
  assert.ok(apart[2].startSeconds - apart[1].startSeconds >= 20);

  const crowded = snapScaledChapters(
    [lead, ...[100, 110].map((sec, index) => ({ title: `C${index}`, startOffsetMs: sec * 1000, lengthMs: 10_000 }))],
    4000,
    4000,
    [{ t: 100, d: 3 }, { t: 110, d: 3 }],
  );
  assert.equal(crowded, null);
});

async function pausesIn(file: string) {
  const decoder = await SyncMp3Decoder.create();
  try {
    const decoded = decoder.decode(readFileSync(file));
    const mono = downsampleMono(monoMix(decoded.left, decoded.right), decoded.sampleRate || 44100);
    const levels = rmsDb(mono, 8000);
    return pausesFromDb(levels.db, levels.hop);
  } finally {
    decoder.free();
  }
}

test("the pause detector finds the tone gaps", async () => {
  const wide = await pausesIn("/workspace/attachments/pauses-64k-mono.mp3");
  const near = (time: number, duration: number) => wide.find((pause) => Math.abs(pause.t - time) <= 0.1 && Math.abs(pause.d - duration) <= 0.15);
  assert.ok(near(22.25, 2.5), JSON.stringify(wide));
  assert.ok(near(43.25, 1), JSON.stringify(wide));
  assert.equal(wide.length, 2, JSON.stringify(wide));

  const lsf = await pausesIn("/workspace/attachments/pauses-32k-22k-lsf.mp3");
  const nearLsf = (time: number) => lsf.find((pause) => Math.abs(pause.t - time) <= 0.15);
  assert.ok(nearLsf(22.25), JSON.stringify(lsf));
  assert.ok(nearLsf(43.25), JSON.stringify(lsf));
  assert.equal(lsf.length, 2, JSON.stringify(lsf));
});

test("generic file titles become Chapter N and real titles stay", () => {
  assert.deepEqual(readableFileTitles(["Buried Giant, The (01 of 17)", "Buried Giant, The (02 of 17)"]), ["Chapter 1", "Chapter 2"]);
  assert.deepEqual(readableFileTitles(["Prologue", "Day One - Evening"]), ["Prologue", "Day One - Evening"]);
  assert.deepEqual(readableFileTitles(["Remains - Track 01", "Remains - Track 02"]), ["Chapter 1", "Chapter 2"]);
});

function tier1Remote(): RemoteChapters {
  return {
    runtimeLengthMs: 60_000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: [{ title: "Only", startOffsetMs: 0, lengthMs: 60_000 }],
  };
}

test("an Audible tier-1 hit requests /alt and does not use it", async () => {
  const urls: string[] = [];
  const found = await lookupBook({
    title: "The Hobbit",
    author: "J.R.R. Tolkien",
    totalSeconds: 60,
    fileDurations: [60],
    sources: true,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      urls.push(url.pathname + url.search);
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [{
        source: "hoopla",
        id: "1",
        url: "https://www.hoopladigital.com/title/1",
        title: "The Hobbit",
        authors: ["J.R.R. Tolkien"],
        narrators: ["Rob Inglis"],
        chapters: [{ title: "Wrong", start: 0, duration: 60 }],
      }] });
      if (url.hostname.includes("audnex")) return Response.json(tier1Remote());
      return Response.json({
        products: [{
          asin: "B00HOBBIT1",
          title: "The Hobbit",
          authors: ["J.R.R. Tolkien"],
          narrators: ["Rob Inglis"],
          runtimeMin: 1,
        } satisfies RelayProduct],
      });
    },
  });
  assert.ok(urls.some((url) => url.includes("/alt?")));
  assert.equal(found.failure, null);
  assert.equal(found.match?.asin, "B00HOBBIT1");
  assert.equal(found.match?.origin, undefined);
  assert.equal(found.match?.chapters[0].title, "Only");
});

test("a Hoopla edition within tolerance supplies the chapters", async () => {
  const found = await lookupBook({
    title: "The Unconsoled",
    author: "Kazuo Ishiguro",
    totalSeconds: 180,
    fileDurations: [100, 80],
    sources: true,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) {
        return Response.json({
          editions: [{
            source: "hoopla",
            id: "12009368",
            url: "https://www.hoopladigital.com/title/12009368",
            title: "The Unconsoled",
            authors: ["Kazuo Ishiguro"],
            narrators: ["Simon Vance"],
            chapters: [
              { title: "Part 1 - One", start: 0, duration: 100 },
              { title: "Two", start: 100, duration: 80 },
            ],
          }],
        });
      }
      if (url.hostname.includes("audnex")) return new Response("missing", { status: 404 });
      return Response.json({ products: [] });
    },
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.origin, "hoopla");
  assert.equal(found.match?.sourceUrl, "https://www.hoopladigital.com/title/12009368");
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), ["Part 1 - One", "Two"]);
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.startSeconds), [0, 100]);
});

function remainsRemote(total: number): RemoteChapters {
  const runtime = 563 * 60;
  const titles = REMAINS;
  return {
    runtimeLengthMs: runtime * 1000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: titles.map((title, index) => ({
      title,
      startOffsetMs: Math.round(index * (runtime / titles.length) * 1000),
      lengthMs: Math.round((runtime / titles.length) * 1000),
    })),
    ...( { total } as object),
  };
}

test("another edition's chapters snap to pauses in the recording", async () => {
  const total = 29_580;
  const remote = remainsRemote(total);
  const runtime = remote.runtimeLengthMs / 1000;
  const planted = remote.chapters.map((chapter) => (chapter.startOffsetMs / 1000) * (total / runtime));
  const pauses = planted.map((t) => ({ t, d: 3 }));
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
      if (url.hostname.includes("audnex")) return Response.json(remote);
      const products: RelayProduct[] = url.searchParams.get("region") === "us"
        ? [{
          asin: "0593209699",
          title: "The Remains of the Day",
          authors: ["Kazuo Ishiguro"],
          narrators: ["Nicholas Guy Smith"],
          runtimeMin: 563,
        }]
        : [];
      return Response.json({ products });
    },
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.approximate, true);
  assert.equal(found.match?.placedAtPauses, true);
  assert.equal(found.match?.asin, "0593209699");
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), REMAINS);
  found.match?.chapters.forEach((chapter, index) => {
    assert.ok(Math.abs(chapter.startSeconds - planted[index]) <= 1, `${index} ${chapter.startSeconds}`);
  });
});

test("no pauses in the windows falls back to file names", async () => {
  const total = 29_580;
  const found = await lookupBook({
    title: "The Remains of the Day",
    author: "Kazuo Ishiguro",
    totalSeconds: total,
    fileDurations: Array.from({ length: 10 }, () => total / 10),
    sources: true,
    detectPauses: async () => ({ pauses: [], decodedSeconds: 1 }),
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) return Response.json(remainsRemote(total));
      const products: RelayProduct[] = url.searchParams.get("region") === "us"
        ? [{
          asin: "0593209699",
          title: "The Remains of the Day",
          authors: ["Kazuo Ishiguro"],
          narrators: ["Nicholas Guy Smith"],
          runtimeMin: 563,
        }]
        : [];
      return Response.json({ products });
    },
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.origin, "files");
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), Array.from({ length: 10 }, (_, index) => `Chapter ${index + 1}`));
  assert.equal(FILE_CHAPTER_LINE, "No chapter names found online.");
});

test("a failed /alt does not turn a good Audible hit offline, and a hang gives up", async () => {
  const fine = await lookupBook({
    title: "The Hobbit",
    author: "J.R.R. Tolkien",
    totalSeconds: 60,
    fileDurations: [60],
    sources: true,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return new Response("down", { status: 502 });
      if (url.hostname.includes("audnex")) return Response.json(tier1Remote());
      return Response.json({
        products: [{
          asin: "B00HOBBIT1",
          title: "The Hobbit",
          authors: ["J.R.R. Tolkien"],
          narrators: ["Rob Inglis"],
          runtimeMin: 1,
        } satisfies RelayProduct],
      });
    },
  });
  assert.equal(fine.failure, null);
  assert.equal(fine.match?.asin, "B00HOBBIT1");

  assert.equal(ALT_TIMEOUT_MS, 9000);
  const started = Date.now();
  const hung = await lookupBook({
    title: "The Hobbit",
    author: "J.R.R. Tolkien",
    totalSeconds: 180,
    fileDurations: [60, 60, 60],
    sources: true,
    altTimeoutMs: 40,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return new Promise(() => undefined);
      return Response.json({ products: [] });
    },
  });
  assert.ok(Date.now() - started < 3000, `hung ${Date.now() - started}`);
  assert.equal(hung.failure, "none");
});

test("pause windows on an 8-hour book stay under half the audio and abort", async () => {
  const total = 8 * 3600;
  const runtime = 500 * 60;
  const remote: RemoteChapters = {
    runtimeLengthMs: runtime * 1000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: Array.from({ length: 8 }, (_, index) => ({
      title: `Chapter ${index + 1}`,
      startOffsetMs: Math.round(index * (runtime / 8) * 1000),
      lengthMs: Math.round((runtime / 8) * 1000),
    })),
  };
  let decoded = 0;
  await lookupBook({
    title: "Long Book",
    author: "Ada Author",
    totalSeconds: total,
    fileDurations: Array.from({ length: 10 }, () => total / 10),
    sources: true,
    detectPauses: async (windows) => {
      decoded += windowSeconds(windows);
      return { pauses: [], decodedSeconds: windowSeconds(windows) };
    },
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) return Response.json(remote);
      const products: RelayProduct[] = [{
        asin: "B00LONGBOOK",
        title: "Long Book",
        authors: ["Ada Author"],
        narrators: ["Narrator"],
        runtimeMin: 500,
      }];
      return Response.json({ products });
    },
  });
  assert.ok(decoded > 0 && decoded <= total * 0.40, `decoded ${decoded}`);
  assert.ok(windowSeconds(pauseWindows([0, 3600], total)) <= total);

  const ctrl = new AbortController();
  const aborted = await lookupBook({
    title: "Long Book",
    author: "Ada Author",
    totalSeconds: total,
    fileDurations: Array.from({ length: 10 }, () => total / 10),
    sources: true,
    signal: ctrl.signal,
    detectPauses: (_windows, signal) => new Promise((_resolve, reject) => {
      const timer = setTimeout(() => ctrl.abort(), 20);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new Error("aborted"));
      });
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
          runtimeMin: 500,
        } satisfies RelayProduct],
      });
    },
  });
  assert.equal(aborted.match, null);
});

test("a long single file offers chapter breaks and a hoopla link is accepted", async () => {
  const offered = await lookupBook({
    title: "Long Book",
    author: "Ada Author",
    totalSeconds: 8000,
    fileDurations: [8000],
    sources: true,
    detectPauses: async () => ({ pauses: [], decodedSeconds: 1 }),
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) {
        return Response.json({
          runtimeLengthMs: 8400 * 1000,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters: Array.from({ length: 4 }, (_, index) => ({
            title: `Part ${index + 1}`,
            startOffsetMs: index * 2100 * 1000,
            lengthMs: 2100 * 1000,
          })),
        } satisfies RemoteChapters);
      }
      return Response.json({
        products: [{
          asin: "B00LONGBOOK",
          title: "Long Book",
          authors: ["Ada Author"],
          narrators: ["Narrator"],
          runtimeMin: 140,
        } satisfies RelayProduct],
      });
    },
  });
  assert.equal(offered.match?.origin, "files");
  assert.equal(offered.match?.offerBreaks, true);

  const urls: string[] = [];
  const pasted = await lookupListingDetail({
    input: "https://www.hoopladigital.com/title/12009368",
    bookTitle: "The Unconsoled",
    author: "Kazuo Ishiguro",
    totalSeconds: 180,
    fileDurations: [100, 80],
    fetchImpl: async (input) => {
      urls.push(String(input));
      return Response.json({
        editions: [{
          source: "hoopla",
          id: "12009368",
          url: "https://www.hoopladigital.com/title/12009368",
          title: "The Unconsoled",
          authors: ["Kazuo Ishiguro"],
          narrators: ["Simon Vance"],
          chapters: [
            { title: "Part 1 - One", start: 0, duration: 100 },
            { title: "Two", start: 100, duration: 80 },
          ],
        }],
      });
    },
  });
  assert.equal(pasted.ok, true);
  if (pasted.ok) assert.equal(pasted.match.origin, "hoopla");
  assert.equal(urls.length, 1);
  assert.equal(urls[0].includes("/alt?"), true);

  const other = await lookupListingDetail({
    input: "https://libro.fm/audiobooks/1",
    bookTitle: "The Unconsoled",
    author: "Kazuo Ishiguro",
    totalSeconds: 180,
    fileDurations: [180],
    fetchImpl: async () => Response.json({}),
  });
  assert.equal(other.ok, false);
  if (!other.ok) assert.equal(other.failure, "invalid");
});

function mp3(dir: string, name: string, seconds = 2): string {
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

test("source links open in a new tab and chapter breaks stay unclicked", { timeout: 120_000 }, async () => {
  const app = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  assert.match(app, /Split at silences/);
  assert.match(app, /findChapterBreaks\(\)/);
  assert.equal(RECORDING_PAUSE_LINE, "Chapters split at long silences in the audio.");
  assert.match(app, /RECORDING_PAUSE_LINE/);

  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix51-"));
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/alt")) {
        await route.fulfill({
          json: {
            editions: [{
              source: "hoopla",
              id: "12009368",
              url: "https://www.hoopladigital.com/title/12009368",
              title: "The Unconsoled",
              authors: ["Kazuo Ishiguro"],
              narrators: ["Simon Vance"],
              chapters: [
                { title: "Part 1 - One", start: 0, duration: 6 },
                { title: "Two", start: 6, duration: 6 },
              ],
            }],
          },
        });
        return;
      }
      await route.fulfill({ json: { products: [] } });
    });
    await open(page);
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([mp3(dir, "01.mp3", 6), mp3(dir, "02.mp3", 6)]);
    await page.locator("#book-title").waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill("The Unconsoled");
    await page.locator("#book-author").fill("Kazuo Ishiguro");
    const link = page.locator(".lookup-line a.link", { hasText: "Hoopla" });
    await link.waitFor({ timeout: 20_000 });
    assert.equal(await link.getAttribute("href"), "https://www.hoopladigital.com/audiobook/12009368");
    assert.equal(await link.getAttribute("target"), "_blank");
    const rel = await link.getAttribute("rel") ?? "";
    assert.match(rel, /noopener/);
    assert.match(rel, /noreferrer/);
    assert.match(await page.locator(".lookup-line").innerText(), /Chapter names found on Hoopla\./);
    assert.equal(await page.getByText("another edition").count(), 0);
    assert.equal(await page.getByText("matched to pauses").count(), 0);
    assert.equal(await page.getByRole("button", { name: "Split at silences" }).count(), 0);
    assert.equal(await page.getByText("Chapters split at long silences in the audio.").count(), 0);
    assert.equal(await page.getByRole("button", { name: "(wrong chapter names?)" }).count(), 1);
  } finally {
    await browser.close();
  }
});
