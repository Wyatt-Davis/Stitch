import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  chaptersByCount,
  COUNT_MATCH_BUDGET_MS,
  COUNT_MATCH_LINE,
  lookupBook,
  pausePlacementCopy,
  type RelayProduct,
  type RemoteChapter,
  type RemoteChapters,
} from "./lookup.ts";
import type { PausePoint } from "./pauses.ts";

const BOOK = "Sample Book";
const AUTHOR = "Ada Author";
const FILE_TITLES = [
  "Alpha",
  "Beta",
  "Gamma",
  "Delta",
  "Epsilon",
  "Zeta",
  "Eta",
  "Theta",
  "Iota",
  "Kappa",
];

interface PauseSet {
  totalSeconds: number;
  pauses: PausePoint[];
  truthStarts?: number[];
}

interface CountFixture {
  donor8: { runtimeLengthMs: number; chapters: RemoteChapter[] };
  unrelated4: { runtimeLengthMs: number; chapters: RemoteChapter[] };
  clean_gap14: PauseSet;
  clean_gap18: PauseSet;
  clean_gap25: PauseSet;
  busy_gap3: PauseSet;
  busy_17files: PauseSet;
  fix52_longfew: PauseSet;
}

const fixture = JSON.parse(readFileSync(new URL("../../attachments/count-match.json", import.meta.url), "utf8")) as CountFixture;

function remote(chapters: readonly RemoteChapter[], runtimeLengthMs: number): RemoteChapters {
  return {
    runtimeLengthMs,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: chapters.map((chapter) => ({ ...chapter })),
  };
}

function shift(chapters: readonly RemoteChapter[], deltaMs: number): RemoteChapter[] {
  return chapters.map((chapter) => ({ ...chapter, startOffsetMs: chapter.startOffsetMs + deltaMs }));
}

function descriptive(count: number, runtimeSec: number, shiftMs = 0): RemoteChapters {
  const step = runtimeSec / count;
  return {
    runtimeLengthMs: Math.round(runtimeSec * 1000),
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: Array.from({ length: count }, (_, index) => ({
      title: `Wing ${index + 1}: Hall ${String.fromCharCode(65 + (index % 26))}`,
      startOffsetMs: Math.round(index * step * 1000 + shiftMs),
      lengthMs: Math.max(6000, Math.round(step * 1000)),
    })),
  };
}

function genericList(count: number, runtimeSec: number, shiftMs = 0): RemoteChapters {
  const step = runtimeSec / count;
  return {
    runtimeLengthMs: Math.round(runtimeSec * 1000),
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: Array.from({ length: count }, (_, index) => ({
      title: `Chapter ${index + 1}`,
      startOffsetMs: Math.round(index * step * 1000 + shiftMs),
      lengthMs: Math.max(6000, Math.round(step * 1000)),
    })),
  };
}

function equalFiles(total: number, count = 10): number[] {
  return Array.from({ length: count }, () => total / count);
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

interface CatalogItem {
  asin: string;
  region: "us" | "uk" | "ca" | "au";
  runtimeSec: number;
  narrator: string;
  chapters: RemoteChapters;
}

function audibleFetch(items: readonly CatalogItem[], editions: readonly unknown[] = []) {
  return async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/alt")) return Response.json({ editions });
    if (url.hostname.includes("audnex")) {
      const item = items.find((candidate) => url.pathname.includes(candidate.asin));
      return Response.json(item?.chapters ?? remote([], 0));
    }
    const region = url.searchParams.get("region");
    return Response.json({
      products: items.filter((item) => item.region === region).map((item) => product(item.asin, item.runtimeSec, item.narrator)),
    });
  };
}

function assertBodyBreaks(rows: { title: string; startSeconds: number }[], truth: readonly number[]) {
  assert.equal(rows[0]?.title, "Opening Credits");
  assert.equal(rows[0]?.startSeconds, 0);
  assert.equal(rows[1]?.title.startsWith("Part 0"), true);
  assert.equal(rows[1]?.startSeconds, 31.9);
  assert.equal(rows.some((row) => row.title === "End Credits"), false);
  const breaks = rows.slice(2);
  assert.equal(breaks.length, truth.length - 1);
  breaks.forEach((row, index) => {
    assert.ok(Math.abs(row.startSeconds - truth[index + 1]) <= 2, `${row.title}: ${row.startSeconds} vs ${truth[index + 1]}`);
  });
}

test("clean pause sets accept an 8-chapter donor, with and without credit rows", () => {
  assert.equal(COUNT_MATCH_LINE, "Chapter names found online.");
  const bare = fixture.donor8.chapters.filter((chapter) => !/credits$/i.test(chapter.title));
  for (const name of ["clean_gap14", "clean_gap18", "clean_gap25"] as const) {
    const set = fixture[name];
    const rows = chaptersByCount(fixture.donor8.chapters, set.pauses, set.totalSeconds);
    assert.ok(rows, name);
    assertBodyBreaks(rows, set.truthStarts ?? []);
    const plain = chaptersByCount(bare, set.pauses, set.totalSeconds);
    assert.ok(plain, name);
    assert.equal(plain.length, 8);
    assert.equal(plain[0]?.startSeconds, 0);
    assert.equal(plain[0]?.title.startsWith("Part 0"), true);
    plain.forEach((row, index) => {
      assert.ok(Math.abs(row.startSeconds - (set.truthStarts?.[index] ?? NaN)) <= 2, `${name} ${index}`);
    });
  }
});

test("the wrong chapter count, busy narration, and an unrelated list are rejected", () => {
  const clean = fixture.clean_gap14;
  assert.equal(chaptersByCount(descriptive(6, clean.totalSeconds).chapters, clean.pauses, clean.totalSeconds), null);
  assert.equal(chaptersByCount(descriptive(10, clean.totalSeconds).chapters, clean.pauses, clean.totalSeconds), null);
  for (const count of [6, 8, 10]) {
    assert.equal(chaptersByCount(descriptive(count, fixture.busy_gap3.totalSeconds).chapters, fixture.busy_gap3.pauses, fixture.busy_gap3.totalSeconds), null, `busy ${count}`);
  }
  for (const count of [8, 12, 17]) {
    assert.equal(
      chaptersByCount(descriptive(count, fixture.busy_17files.totalSeconds).chapters, fixture.busy_17files.pauses, fixture.busy_17files.totalSeconds),
      null,
      `files ${count}`,
    );
  }
  const few = fixture.fix52_longfew;
  assert.equal(chaptersByCount(fixture.unrelated4.chapters, few.pauses, few.totalSeconds), null);
});

test("a rejected count keeps the file-name fallback", async () => {
  const set = fixture.fix52_longfew;
  const found = await lookupBook({
    title: BOOK,
    author: AUTHOR,
    totalSeconds: set.totalSeconds,
    fileDurations: equalFiles(set.totalSeconds),
    fileTitles: FILE_TITLES,
    sources: true,
    detectPauses: async () => ({ pauses: set.pauses, decodedSeconds: 1 }),
    fetchImpl: audibleFetch([{
      asin: "B00UNREL04",
      region: "us",
      runtimeSec: fixture.unrelated4.runtimeLengthMs / 1000,
      narrator: "Narrator A",
      chapters: remote(fixture.unrelated4.chapters, fixture.unrelated4.runtimeLengthMs),
    }]),
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.countMatched, undefined);
  assert.equal(found.match?.origin, "files");
  assert.equal(found.match?.placedAtPauses, undefined);
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), FILE_TITLES);
  assert.equal(found.match?.chapters.some((chapter) => chapter.title === "One"), false);
});

test("a timing-gate match never reaches count matching", async () => {
  const set = fixture.busy_gap3;
  let calls = 0;
  const found = await lookupBook({
    title: BOOK,
    author: AUTHOR,
    totalSeconds: set.totalSeconds,
    fileDurations: equalFiles(set.totalSeconds),
    fileTitles: FILE_TITLES,
    sources: true,
    detectPauses: async () => {
      calls += 1;
      return { pauses: set.pauses, decodedSeconds: 1 };
    },
    fetchImpl: audibleFetch([{
      asin: "B00COUNT01",
      region: "us",
      runtimeSec: fixture.donor8.runtimeLengthMs / 1000,
      narrator: "Narrator A",
      chapters: remote(fixture.donor8.chapters, fixture.donor8.runtimeLengthMs),
    }]),
  });
  assert.equal(calls, 1);
  assert.equal(found.match?.countMatched, undefined);
  assert.equal(found.match?.placedAtPauses, true);
  assert.equal(found.match?.breaksOnly, undefined);
  assert.equal(found.match?.borrowedNames, undefined);
  assert.equal(found.match?.asin, "B00COUNT01");
  assert.equal(found.match?.chapters.some((chapter) => chapter.title === "Opening Credits"), false);
  assert.equal(found.match?.chapters[0]?.title.startsWith("Part 0"), true);
  assert.equal(found.match?.chapters[0]?.startSeconds, 0);
  const part6 = found.match?.chapters.find((chapter) => chapter.title.startsWith("Part 6"));
  assert.ok(part6);
  assert.ok(Math.abs(part6.startSeconds - 24153.3) < 1, String(part6.startSeconds));
  const copy = pausePlacementCopy(found.match!, AUTHOR);
  assert.equal(copy.platform, "Audible");
  assert.equal(copy.href, "https://www.audible.com/pd/B00COUNT01?ipRedirectOverride=true");
});

test("generic donors are never used for count matching", async () => {
  const set = fixture.clean_gap14;
  const found = await lookupBook({
    title: BOOK,
    author: AUTHOR,
    totalSeconds: set.totalSeconds,
    fileDurations: equalFiles(set.totalSeconds),
    fileTitles: FILE_TITLES,
    sources: true,
    detectPauses: async () => ({ pauses: set.pauses, decodedSeconds: 1 }),
    fetchImpl: audibleFetch([{
      asin: "B00GENRIC1",
      region: "us",
      runtimeSec: set.totalSeconds,
      narrator: "Narrator A",
      chapters: genericList(8, set.totalSeconds, 12_000_000),
    }]),
  });
  assert.equal(found.match?.countMatched, undefined);
  assert.equal(found.match?.origin, "files");
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), FILE_TITLES);
});

test("a shifted edition is placed by chapter count and links the donor", async () => {
  const set = fixture.clean_gap14;
  let calls = 0;
  const shifted = remote(shift(fixture.donor8.chapters, 12_000_000), fixture.donor8.runtimeLengthMs);
  const found = await lookupBook({
    title: BOOK,
    author: AUTHOR,
    totalSeconds: set.totalSeconds,
    fileDurations: equalFiles(set.totalSeconds),
    fileTitles: FILE_TITLES,
    sources: true,
    detectPauses: async () => {
      calls += 1;
      return { pauses: set.pauses, decodedSeconds: 1 };
    },
    fetchImpl: audibleFetch([{
      asin: "B00COUNT01",
      region: "us",
      runtimeSec: fixture.donor8.runtimeLengthMs / 1000,
      narrator: "Narrator A",
      chapters: shifted,
    }]),
  });
  assert.equal(calls, 2);
  assert.equal(found.failure, null);
  assert.equal(found.match?.countMatched, true);
  assert.equal(found.match?.approximate, true);
  assert.equal(found.match?.placedAtPauses, true);
  assert.equal(found.match?.borrowedNames, undefined);
  assert.equal(found.match?.origin, "audible");
  assert.equal(found.match?.listed, true);
  assert.equal(found.match?.asin, "B00COUNT01");
  assert.equal(found.match?.region, "us");
  assert.equal(found.match?.narrator, "Narrator A");
  assert.ok(found.match);
  assertBodyBreaks(found.match.chapters, set.truthStarts ?? []);
  const copy = pausePlacementCopy(found.match, AUTHOR);
  assert.equal(copy.href, "https://www.audible.com/pd/B00COUNT01?ipRedirectOverride=true");
  assert.equal(copy.label, "Sample Book, narrated by Narrator A (opens Audible)");
});

test("a far edition can donate names when a closer generic edition does not snap", async () => {
  const set = fixture.clean_gap14;
  const farRuntime = set.totalSeconds * 5;
  const found = await lookupBook({
    title: BOOK,
    author: AUTHOR,
    totalSeconds: set.totalSeconds,
    fileDurations: equalFiles(set.totalSeconds),
    sources: true,
    detectPauses: async () => ({ pauses: set.pauses, decodedSeconds: 1 }),
    fetchImpl: audibleFetch([
      {
        asin: "B00GENRIC1",
        region: "us",
        runtimeSec: set.totalSeconds,
        narrator: "Narrator A",
        chapters: genericList(8, set.totalSeconds, 12_000_000),
      },
      {
        asin: "B00FAR0001",
        region: "uk",
        runtimeSec: farRuntime,
        narrator: "Narrator B",
        chapters: remote(fixture.donor8.chapters, Math.round(farRuntime * 1000)),
      },
    ]),
  });
  assert.equal(found.match?.countMatched, true);
  assert.equal(found.match?.asin, "B00FAR0001");
  assert.equal(found.match?.region, "uk");
  assert.equal(found.match?.chapters[0]?.title, "Opening Credits");
  const copy = pausePlacementCopy(found.match!, AUTHOR);
  assert.equal(copy.href, "https://www.audible.co.uk/pd/B00FAR0001?ipRedirectOverride=true");
  assert.equal(copy.label, "Sample Book, narrated by Narrator B (opens Audible)");
});

test("a closer wrong-count edition is skipped for a later edition with the right count", async () => {
  const set = fixture.clean_gap14;
  const found = await lookupBook({
    title: BOOK,
    author: AUTHOR,
    totalSeconds: set.totalSeconds,
    fileDurations: equalFiles(set.totalSeconds),
    sources: true,
    detectPauses: async () => ({ pauses: set.pauses, decodedSeconds: 1 }),
    fetchImpl: audibleFetch([
      {
        asin: "B00SIXCH01",
        region: "us",
        runtimeSec: set.totalSeconds * 1.02,
        narrator: "Narrator A",
        chapters: descriptive(6, set.totalSeconds * 1.02, 12_000_000),
      },
      {
        asin: "B00EIGHTUK",
        region: "uk",
        runtimeSec: set.totalSeconds * 1.5,
        narrator: "Narrator B",
        chapters: remote(shift(fixture.donor8.chapters, 12_000_000), Math.round(set.totalSeconds * 1.5 * 1000)),
      },
    ]),
  });
  assert.equal(found.match?.countMatched, true);
  assert.equal(found.match?.asin, "B00EIGHTUK");
  assert.equal(found.match?.region, "uk");
  assert.equal(found.match?.narrator, "Narrator B");
  assert.equal(found.match?.chapters[1]?.startSeconds, 31.9);
  const copy = pausePlacementCopy(found.match!, AUTHOR);
  assert.equal(copy.href, "https://www.audible.co.uk/pd/B00EIGHTUK?ipRedirectOverride=true");
  assert.equal(copy.label, "Sample Book, narrated by Narrator B (opens Audible)");
});

test("a hoopla edition can donate names and keeps its audiobook link", async () => {
  const set = fixture.clean_gap14;
  const runtime = set.totalSeconds * 5;
  const step = runtime / fixture.donor8.chapters.length;
  const found = await lookupBook({
    title: BOOK,
    author: AUTHOR,
    totalSeconds: set.totalSeconds,
    fileDurations: equalFiles(set.totalSeconds),
    sources: true,
    detectPauses: async () => ({ pauses: set.pauses, decodedSeconds: 1 }),
    fetchImpl: audibleFetch([], [{
      source: "hoopla",
      id: "8675309",
      url: "https://www.hoopladigital.com/audiobook/8675309",
      title: BOOK,
      authors: [AUTHOR],
      narrators: ["Hoopla Voice"],
      chapters: fixture.donor8.chapters.map((chapter, index) => ({
        title: chapter.title,
        start: index * step,
        duration: step,
      })),
    }]),
  });
  assert.equal(found.match?.countMatched, true);
  assert.equal(found.match?.origin, "hoopla");
  assert.equal(found.match?.asin, "");
  assert.equal(found.match?.narrator, "Hoopla Voice");
  assert.equal(found.match?.chapters[0]?.title, "Opening Credits");
  assert.equal(found.match?.chapters[1]?.startSeconds, 31.9);
  const copy = pausePlacementCopy(found.match!, AUTHOR);
  assert.equal(copy.platform, "Hoopla");
  assert.equal(copy.href, "https://www.hoopladigital.com/audiobook/8675309");
  assert.equal(copy.label, "Sample Book, narrated by Hoopla Voice (opens Hoopla)");
});

test("a whole-recording decode past 60s skips count matching, and a user abort does not", async () => {
  assert.equal(COUNT_MATCH_BUDGET_MS, 60_000);
  const set = fixture.clean_gap14;
  const item: CatalogItem = {
    asin: "B00COUNT01",
    region: "us",
    runtimeSec: fixture.donor8.runtimeLengthMs / 1000,
    narrator: "Narrator A",
    chapters: remote(shift(fixture.donor8.chapters, 12_000_000), fixture.donor8.runtimeLengthMs),
  };
  const realNow = Date.now;
  let extra = 0;
  Date.now = () => realNow() + extra;
  let calls = 0;
  try {
    const skipped = await lookupBook({
      title: BOOK,
      author: AUTHOR,
      totalSeconds: set.totalSeconds,
      fileDurations: equalFiles(set.totalSeconds),
      fileTitles: FILE_TITLES,
      sources: true,
      detectPauses: async () => {
        calls += 1;
        if (calls >= 2) extra = 61_000;
        return { pauses: set.pauses, decodedSeconds: 1 };
      },
      fetchImpl: audibleFetch([item]),
    });
    assert.equal(calls, 2);
    assert.equal(skipped.match?.countMatched, undefined);
    assert.equal(skipped.match?.origin, "files");
    assert.deepEqual(skipped.match?.chapters.map((chapter) => chapter.title), FILE_TITLES);
  } finally {
    Date.now = realNow;
  }

  const ctrl = new AbortController();
  let abortCalls = 0;
  const aborted = await lookupBook({
    title: BOOK,
    author: AUTHOR,
    totalSeconds: set.totalSeconds,
    fileDurations: equalFiles(set.totalSeconds),
    fileTitles: FILE_TITLES,
    sources: true,
    signal: ctrl.signal,
    detectPauses: async (_windows, signal) => {
      abortCalls += 1;
      if (abortCalls >= 2) {
        ctrl.abort();
        if (signal.aborted) throw new Error("aborted");
      }
      return { pauses: set.pauses, decodedSeconds: 1 };
    },
    fetchImpl: audibleFetch([item]),
  });
  assert.equal(abortCalls, 2);
  assert.equal(aborted.match, null);
  assert.equal(aborted.failure, "offline");
});

test("the count-match line uses the check icon and links the word online", () => {
  const app = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  const lookup = readFileSync(new URL("./lookup.ts", import.meta.url), "utf8");
  assert.equal(app.includes("another edition"), false);
  assert.equal(app.includes("matched by chapter count"), false);
  assert.equal(app.includes("matched to pauses"), false);
  assert.equal(lookup.includes(COUNT_MATCH_LINE), true);
  const branch = app.slice(app.indexOf("lookup.match?.countMatched"), app.indexOf(") : sourceCopy ?"));
  assert.match(branch, /<LookupCheck \/>/);
  assert.equal(branch.includes("LookupX"), false);
  assert.match(branch, /<CountMatchText /);
  assert.match(branch, /\(wrong chapter names\?\)/);
  const fn = app.slice(app.indexOf("function CountMatchText"), app.indexOf("function LookupCheck"));
  assert.match(fn, /COUNT_MATCH_LINE/);
  assert.match(fn, /indexOf\("online"\)/);
  assert.match(fn, /target="_blank"/);
  assert.match(fn, /rel="noopener noreferrer"/);
  assert.match(fn, /title=\{label/);
  assert.match(fn, /aria-label=\{label/);
  assert.equal(fn.includes(">Audible<"), false);
});

test("app code has no title, author, narrator, or ASIN literals", () => {
  const source = ["lookup.ts", "app.tsx"].map((name) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8")).join("\n");
  assert.equal(/\bB0[0-9A-Z]{8}\b/.test(source), false);
  assert.equal(/\b\d{9}[\dX]\b/.test(source), false);
  for (const literal of ["Buried Giant", "Ishiguro", "Remains of the Day", "Dune", "Frank Herbert", "Kazuo", "Dominic West", "Horovitch", "Nicholas Guy", "Gawain"]) {
    assert.equal(source.includes(literal), false, literal);
  }
});
