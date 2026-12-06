import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { memoryUsage } from "node:process";
import test from "node:test";
import { chromium, type Page } from "playwright";
import {
  alignLooseChapters,
  FILE_CHAPTER_LINE,
  NORMAL_SNAP,
  RECORDING_PAUSE_LINE,
  RELAXED_SNAP,
  type RemoteChapter,
  type RemoteChapters,
} from "./lookup.ts";
import {
  clearDetectedPauseCache,
  DECODE_CHUNK_SECONDS,
  detectPausesInFiles,
  THRESHOLD_WINDOW_SECONDS,
  type PausePoint,
} from "./pauses.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

interface PauseSet {
  totalSeconds: number;
  fileDurations?: number[];
  truthStarts: number[];
  pauses: PausePoint[];
}

const cleanNarration = JSON.parse(readFileSync(new URL("../../attachments/clean-narration.json", import.meta.url), "utf8")) as {
  edition: { runtimeLengthMs: number; chapters: RemoteChapter[] };
  clean_gap14: PauseSet;
  clean_gap18: PauseSet;
  busy_gap3: PauseSet;
};
const countMatch = JSON.parse(readFileSync(new URL("../../attachments/count-match.json", import.meta.url), "utf8")) as {
  clean_gap25: PauseSet;
};

function remote(chapters: readonly RemoteChapter[], runtimeLengthMs: number): RemoteChapters {
  return { runtimeLengthMs, brandIntroDurationMs: 0, brandOutroDurationMs: 0, chapters: chapters.map((chapter) => ({ ...chapter })) };
}

function filesOf(total: number, count = 10): number[] {
  return Array.from({ length: count }, () => total / count);
}

function place(set: PauseSet, chapters: readonly RemoteChapter[], gate = NORMAL_SNAP, runtimeLengthMs = cleanNarration.edition.runtimeLengthMs) {
  return alignLooseChapters({
    remote: remote(chapters, runtimeLengthMs),
    totalSeconds: set.totalSeconds,
    fileDurations: set.fileDurations ?? filesOf(set.totalSeconds),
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

function mulberry(seed0: number) {
  let seed = seed0 >>> 0;
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function randomChapters(total: number, random: () => number): RemoteChapter[] {
  const cuts = Array.from({ length: 7 }, () => random() * total).sort((a, b) => a - b);
  return [
    { title: "Part 0: Section Title A", startOffsetMs: 0, lengthMs: 60_000 },
    ...cuts.map((start, index) => ({
      title: `Part ${index + 1}: Section Title`,
      startOffsetMs: Math.round(start * 1000),
      lengthMs: 60_000,
    })),
  ];
}

test("busy narration rejects most random placements", () => {
  const busy = cleanNarration.busy_gap3;
  const count = (gate: typeof NORMAL_SNAP) => {
    const random = mulberry(1);
    let accepted = 0;
    for (let trial = 0; trial < 200; trial += 1) {
      const chapters = randomChapters(busy.totalSeconds, random);
      if (place(busy, chapters, gate, Math.round(busy.totalSeconds * 1000))) accepted += 1;
    }
    return accepted;
  };
  const strict = count(NORMAL_SNAP);
  const relaxed = count(RELAXED_SNAP);
  assert.ok(strict / 200 <= 0.05, `strict ${strict}/200`);
  assert.ok(relaxed / 200 <= 0.1, `relaxed ${relaxed}/200`);
});

test("busy narration keeps its true placement", () => {
  const busy = cleanNarration.busy_gap3;
  const runtime = cleanNarration.edition.runtimeLengthMs / 1000;
  const truth = [0, ...busy.truthStarts];
  const trueChapters = truth.map((start, index) => ({
    title: `Part ${index}: Section Title ${String.fromCharCode(65 + index)}`,
    startOffsetMs: Math.round((start * runtime / busy.totalSeconds) * 1000),
    lengthMs: 60_000,
  }));
  const placed = place(busy, trueChapters, NORMAL_SNAP);
  assert.ok(placed);
  assert.equal(placed.length, 8);
  assert.equal(placed[0].startSeconds, 0);
  assert.ok(place(busy, cleanNarration.edition.chapters, NORMAL_SNAP));
});

test("clean narration still places on the timing gate", () => {
  assertNearTruth(place(cleanNarration.clean_gap14, cleanNarration.edition.chapters, NORMAL_SNAP), cleanNarration.clean_gap14.truthStarts);
  assertNearTruth(place(cleanNarration.clean_gap18, cleanNarration.edition.chapters, NORMAL_SNAP), cleanNarration.clean_gap18.truthStarts);
  const gap25 = countMatch.clean_gap25;
  assertNearTruth(place(gap25, cleanNarration.edition.chapters, NORMAL_SNAP), gap25.truthStarts);
  assert.equal(place(cleanNarration.clean_gap14, cleanNarration.edition.chapters)?.some((chapter) => chapter.title === "Opening Credits"), false);
});

test("a constant shift larger than the span is rejected", () => {
  for (const [set, gate] of [
    [cleanNarration.clean_gap14, NORMAL_SNAP],
    [cleanNarration.clean_gap14, RELAXED_SNAP],
    [cleanNarration.busy_gap3, NORMAL_SNAP],
    [cleanNarration.busy_gap3, RELAXED_SNAP],
  ] as const) {
    const span = Math.max(60, set.totalSeconds * gate.spanRatio);
    const runtime = cleanNarration.edition.runtimeLengthMs / 1000;
    const shifted = cleanNarration.edition.chapters.map((chapter) => ({
      ...chapter,
      startOffsetMs: chapter.startOffsetMs + Math.round((span + 30) * (runtime / set.totalSeconds) * 1000),
    }));
    assert.equal(place(set, shifted, gate), null);
  }
});

test("a linear drift of 60s is still accepted", () => {
  const cases = [cleanNarration.clean_gap14, cleanNarration.clean_gap18, cleanNarration.busy_gap3];
  for (const set of cases) {
    const truth = set === cleanNarration.busy_gap3 ? [0, ...set.truthStarts] : set.truthStarts;
    const drifted = truth.map((start, index) => ({
      title: `Part ${index}: Section Title ${String.fromCharCode(65 + index)}`,
      startOffsetMs: Math.round((start + 60 * (start / set.totalSeconds)) * 1000),
      lengthMs: 60_000,
    }));
    const placed = alignLooseChapters({
      remote: remote(drifted, Math.round(set.totalSeconds * 1000)),
      totalSeconds: set.totalSeconds,
      fileDurations: set.fileDurations ?? filesOf(set.totalSeconds),
      pauses: set.pauses,
      gate: NORMAL_SNAP,
    });
    assert.ok(placed, "drift");
    assert.equal(placed[0].startSeconds, 0);
  }
});

function tone(dir: string, name: string, seconds: number, gaps: readonly (readonly [number, number])[]): string {
  const file = path.join(dir, name);
  const enable = gaps.length > 0 ? gaps.map(([start, end]) => `between(t,${start},${end})`).join("+") : "0";
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", `sine=frequency=220:sample_rate=8000:duration=${seconds}`,
    "-af", `volume=0:enable='${enable}'`,
    "-c:a", "libmp3lame", "-b:a", "24k", file,
  ], { stdio: "ignore" });
  return file;
}

function blobFile(file: string, duration: number) {
  const bytes = readFileSync(file);
  const blob = new File([bytes], path.basename(file), { type: "audio/mpeg" });
  return { file: blob, duration, audioOffset: 0, audioEnd: blob.size };
}

function pausesMatch(left: readonly PausePoint[], right: readonly PausePoint[]) {
  assert.equal(left.length, right.length);
  left.forEach((pause, index) => {
    const other = right[index];
    assert.ok(Math.abs(pause.t - other.t) <= 0.05, `${index} t ${pause.t} vs ${other.t}`);
    assert.ok(Math.abs(pause.d - other.d) <= 0.05, `${index} d ${pause.d} vs ${other.d}`);
  });
}

test("a 120s scan matches a 600s scan on clean and busy audio", async () => {
  assert.ok(DECODE_CHUNK_SECONDS <= 120);
  assert.equal(THRESHOLD_WINDOW_SECONDS, 600);
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix62-scan-"));
  const busyGaps: [number, number][] = [];
  for (let at = 15; at < 700; at += 18) busyGaps.push([at, at + 2]);
  busyGaps.push([119.2, 120.6], [599.4, 601.1]);
  const cleanGaps: [number, number][] = [[40, 41.4], [180, 181.5], [400, 401.4], [650, 651.5]];
  for (const [name, gaps] of [["busy.mp3", busyGaps], ["clean.mp3", cleanGaps]] as const) {
    const audio = blobFile(tone(dir, name, 720, gaps), 720);
    clearDetectedPauseCache();
    const fine = await detectPausesInFiles({ files: [audio], windows: [{ start: 0, end: 720 }], chunkSeconds: 120 });
    clearDetectedPauseCache();
    const coarse = await detectPausesInFiles({ files: [audio], windows: [{ start: 0, end: 720 }], chunkSeconds: 600 });
    pausesMatch(fine.pauses, coarse.pauses);
    assert.ok(fine.pauses.length > 0, name);
  }
});

test("a 2.5 hour scan stays under 800 MB and is reused", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix62-mem-"));
  const seconds = 3000;
  const files = [0, 1, 2].map((index) => blobFile(tone(dir, `part-${index}.mp3`, seconds, []), seconds));
  const total = seconds * 3;
  let peak = 0;
  const timer = setInterval(() => {
    const usage = memoryUsage();
    peak = Math.max(peak, usage.heapUsed + usage.external + usage.arrayBuffers);
  }, 20);
  try {
    clearDetectedPauseCache();
    const first = await detectPausesInFiles({
      files,
      windows: [{ start: 0, end: total }],
      chunkSeconds: DECODE_CHUNK_SECONDS,
    });
    const second = await detectPausesInFiles({ files, windows: [{ start: 0, end: total }] });
    assert.equal(second.decodedSeconds, 0);
    assert.equal(second.pauses.length, first.pauses.length);
    assert.ok(peak < 800 * 1024 * 1024, `peak ${peak}`);
  } finally {
    clearInterval(timer);
    clearDetectedPauseCache();
  }
});

async function open(page: Page) {
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
}

test("lookup then find chapter breaks reuses the scan", { timeout: 180_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix62-ui-"));
  const seconds = 3000;
  const paths = [0, 1, 2].map((index) => tone(dir, `Part 0${index + 1}.mp3`, seconds, []));
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  let peak = 0;
  try {
    const client = await page.context().newCDPSession(page);
    await client.send("Performance.enable");
    const poll = setInterval(() => {
      void client.send("Performance.getMetrics").then((result) => {
        const heap = result.metrics.find((metric) => metric.name === "JSHeapUsedSize")?.value ?? 0;
        peak = Math.max(peak, heap);
      }).catch(() => {});
    }, 200);
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/alt")) {
        await route.fulfill({ json: { editions: [] } });
        return;
      }
      const products = url.searchParams.get("region") === "us" ? [{
        asin: "B00SAMPLE1",
        title: "Long Book",
        authors: ["Ada Author"],
        narrators: ["Narrator"],
        runtimeMin: (seconds * 3) / 60,
      }] : [];
      await route.fulfill({ json: { products } });
    });
    await page.route("**/api.audnex.us/**", async (route) => {
      await route.fulfill({
        json: {
          runtimeLengthMs: seconds * 3 * 1000,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters: [
            { title: "North Hall", startOffsetMs: 0, lengthMs: 500_000 },
            { title: "South Hall", startOffsetMs: 500_000, lengthMs: 700_000 },
            { title: "East Hall", startOffsetMs: 1_200_000, lengthMs: 800_000 },
            { title: "West Hall", startOffsetMs: 2_000_000, lengthMs: 2_500_000 },
            { title: "Inner Court", startOffsetMs: 4_500_000, lengthMs: 3_000_000 },
            { title: "Outer Court", startOffsetMs: 7_500_000, lengthMs: 1_500_000 },
          ],
        },
      });
    });
    await open(page);
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(paths);
    await page.locator("#book-title").waitFor({ timeout: 60_000 });
    await page.locator("#book-title").fill("Long Book");
    await page.locator("#book-author").fill("Ada Author");
    await page.getByText(FILE_CHAPTER_LINE).waitFor({ timeout: 90_000 });
    const breaks = page.getByRole("button", { name: "Split at silences" });
    assert.equal(await breaks.count(), 1);
    const started = Date.now();
    await breaks.click();
    await page.getByText(RECORDING_PAUSE_LINE).waitFor({ timeout: 30_000 });
    assert.ok(Date.now() - started < 15_000, "find chapter breaks decoded again");
    clearInterval(poll);
    await new Promise((resolve) => setTimeout(resolve, 300));
    let measured = peak;
    try {
      const sample = await page.evaluate(async () => {
        const memory = (performance as { measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }> }).measureUserAgentSpecificMemory;
        if (!memory) return 0;
        const result = await memory();
        return result.bytes;
      });
      measured = Math.max(measured, sample);
    } catch {
      measured = peak;
    }
    assert.ok(measured > 0, "no heap measurement");
    assert.ok(measured < 800 * 1024 * 1024, `peak ${measured}`);
  } finally {
    await browser.close();
  }
});

test("app code has no title, author, narrator, or ASIN literals", () => {
  const source = ["lookup.ts", "app.tsx", "pauses.ts"].map((name) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8")).join("\n");
  assert.equal(/\bB0[0-9A-Z]{8}\b/.test(source), false);
  assert.equal(/\b\d{9}[\dX]\b/.test(source), false);
  for (const literal of ["Buried Giant", "Ishiguro", "Remains of the Day", "Dune", "Frank Herbert", "Kazuo", "Dominic West", "Horovitch", "Nicholas Guy", "Gawain"]) {
    assert.equal(source.includes(literal), false, literal);
  }
});
