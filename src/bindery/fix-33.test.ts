import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  LISTING_ERROR,
  alignLooseChapters,
  lookupBook,
  lookupChapters,
  lookupListing,
  lookupListingDetail,
  normalizeBookTitle,
  numberedTitles,
  type LookupBookOptions,
  type RelayProduct,
  type RemoteChapter,
  type RemoteChapters,
} from "./lookup.ts";

const REMAINS_ASIN = "0593209699";

function product(over: Partial<RelayProduct> = {}): RelayProduct {
  return {
    asin: REMAINS_ASIN,
    title: "The Remains of the Day (Unabridged)",
    authors: ["Ishiguro, Kazuo"],
    narrators: ["Nicholas Guy Smith"],
    runtimeMin: 563,
    ...over,
  };
}

function chapter(title: string, startSeconds: number, lengthSeconds: number): RemoteChapter {
  return { title, startOffsetMs: startSeconds * 1000, lengthMs: lengthSeconds * 1000 };
}

function remainsRemote(): RemoteChapters {
  return {
    runtimeLengthMs: 563 * 60 * 1000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: [
      chapter("Opening Credits", 0, 15),
      chapter("Prologue: July 1956: Darlington Hall", 15, 3000),
      chapter("Part", 3015, 1),
      chapter("Chapter 1: Day One - Evening: Darlington Hall", 3016, 4000),
      chapter("Chapter 2: Day Two - Morning", 7016, 4000),
      chapter("Chapter 3: Day Two - Afternoon", 11016, 4000),
      chapter("Chapter 4: Day Three", 15016, 4000),
      chapter("Chapter 5: Day Four", 19016, 4000),
      chapter("Chapter 6: Day Five", 23016, 4000),
      chapter("Chapter 7: Day Six - Evening: Weymouth", 27016, 4000),
      chapter("End Credits", 31016, 20),
    ],
  };
}

function mockFetch(opts: {
  products?: (url: URL) => RelayProduct[] | null;
  remote?: (asin: string) => RemoteChapters | "missing" | "error";
  status?: number;
  hang?: boolean;
  throwError?: boolean;
}) {
  const regions: string[] = [];
  const queries: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    if (opts.hang) return new Promise<Response>(() => undefined);
    if (opts.throwError) throw new Error("down");
    const url = new URL(String(input));
    if (url.hostname.includes("audnex")) {
      const asin = decodeURIComponent(url.pathname.split("/").filter(Boolean)[1] ?? "");
      const remote = opts.remote?.(asin) ?? "missing";
      if (remote === "error") throw new Error("audnex");
      if (remote === "missing") return new Response("missing", { status: 404 });
      return Response.json(remote);
    }
    if (opts.status) return new Response("no", { status: opts.status });
    regions.push(url.searchParams.get("region") ?? "");
    const q = url.searchParams.get("q") ?? "";
    queries.push(q);
    const products = opts.products?.(url) ?? [];
    return Response.json({ products });
  };
  return { fetchImpl, regions, queries };
}

test("title normalization drops articles, subtitles, unabridged, and Book N", () => {
  assert.equal(normalizeBookTitle("The Remains of the Day (Unabridged)"), "remains of the day");
  assert.equal(normalizeBookTitle("The Remains of the Day: A Novel"), "remains of the day");
  assert.equal(normalizeBookTitle("Remains of the Day - A Novel"), "remains of the day");
  assert.equal(normalizeBookTitle("A Remains of the Day Book 2"), "remains of the day");
  assert.equal(normalizeBookTitle("The Remains of the Day Book IV"), "remains of the day");
});

test("Remains of the Day at 600 min uses tier 2 and the published chapter names", async () => {
  const files = Array.from({ length: 8 }, () => 4500);
  const seen = mockFetch({
    products: () => [product()],
    remote: () => remainsRemote(),
  });
  const found = await lookupBook({
    title: "The Remains of the Day",
    author: "Kazuo Ishiguro",
    narrator: "Someone Else",
    totalSeconds: 600 * 60,
    fileDurations: files,
    fetchImpl: seen.fetchImpl,
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.asin, REMAINS_ASIN);
  assert.equal(found.match?.adjusted, true);
  assert.equal(found.match?.region, "us");
  assert.equal(found.match?.chapters[0].title, "Prologue: July 1956: Darlington Hall");
  assert.equal(found.match?.chapters.at(-1)?.title, "Chapter 7: Day Six - Evening: Weymouth");
  assert.equal(found.match?.chapters.length, 8);
  assert.equal(found.match?.chapters.some((chapter) => /credits/i.test(chapter.title)), false);
  assert.equal(found.match?.chapters[1].startSeconds, 4500);
  assert.deepEqual([...new Set(seen.regions)].sort(), ["au", "ca", "uk", "us"]);
  assert.equal(seen.queries.every((query) => query === "The Remains of the Day Kazuo Ishiguro"), true);
});

test("eight files and eight chapters after credits use count-match names", async () => {
  const durations = [10, 20, 30, 40, 50, 60, 70, 80];
  const titles = Array.from({ length: 8 }, (_, i) => `Scene ${i + 1}`);
  const remote: RemoteChapters = {
    runtimeLengthMs: 50 * 60 * 1000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: [
      chapter("Opening Credits", 0, 12),
      ...titles.map((title, i) => chapter(title, 12 + i * 100, 90)),
      chapter("End Credits", 900, 12),
    ],
  };
  const found = await lookupChapters({
    title: "Sample Book",
    author: "Ada Author",
    totalSeconds: durations.reduce((sum, n) => sum + n, 0),
    fileDurations: durations,
    fetchImpl: mockFetch({
      products: () => [product({ asin: "B00COUNT12", title: "Sample Book", authors: ["Ada Author"], runtimeMin: 50, narrators: ["N"] })],
      remote: () => remote,
    }).fetchImpl,
  });
  assert.ok(found);
  assert.equal(found?.adjusted, true);
  assert.deepEqual(found?.chapters.map((chapter) => chapter.title), titles);
  let at = 0;
  found?.chapters.forEach((chapter, index) => {
    assert.equal(chapter.startSeconds, at);
    at += durations[index];
  });
});

test("proportional snapping accepts pauses near the scaled offsets", async () => {
  const audible = 28_800;
  const total = 9 * 3600 + 50 * 60;
  const offsets = [0, 7200, 14400, 21600];
  const scale = total / audible;
  const pauses = offsets.map((start) => start * scale + 12);
  const titles = ["One", "Two", "Three", "Four"];
  const found = await lookupBook({
    title: "Long Book",
    author: "Ada Author",
    totalSeconds: total,
    fileDurations: [total],
    pauses,
    fetchImpl: mockFetch({
      products: () => [product({ asin: "B00SCALE123", title: "Long Book", authors: ["Ada Author"], runtimeMin: audible / 60, narrators: ["N"] })],
      remote: () => ({
        runtimeLengthMs: audible * 1000,
        brandIntroDurationMs: 0,
        brandOutroDurationMs: 0,
        chapters: titles.map((title, index) => chapter(title, offsets[index], index === titles.length - 1 ? 7200 : 7200)),
      }),
    }).fetchImpl,
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.adjusted, true);
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), titles);
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.startSeconds), [0, ...pauses.slice(1)]);
});

test("no pauses near the scaled offsets falls back to Chapter N", async () => {
  const audible = 28_800;
  const total = 9 * 3600 + 50 * 60;
  const offsets = [0, 7200, 14400, 21600];
  const scale = total / audible;
  const pauses = offsets.map((start) => start * scale + 2000);
  const found = await lookupBook({
    title: "Long Book",
    author: "Ada Author",
    totalSeconds: total,
    fileDurations: [total],
    pauses,
    fetchImpl: mockFetch({
      products: () => [product({ asin: "B00SCALE123", title: "Long Book", authors: ["Ada Author"], runtimeMin: audible / 60, narrators: ["N"] })],
      remote: () => ({
        runtimeLengthMs: audible * 1000,
        brandIntroDurationMs: 0,
        brandOutroDurationMs: 0,
        chapters: offsets.map((start, index) => chapter(`Part ${index + 1}`, start, 7200)),
      }),
    }).fetchImpl,
  });
  assert.equal(found.match, null);
  assert.equal(found.failure, "misaligned");
  assert.deepEqual(numberedTitles(1), ["Chapter 1"]);
});

test("an exact-runtime match stays on tier 1 and prefers the us listing", async () => {
  const remote: RemoteChapters = {
    runtimeLengthMs: 120_000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: [
      chapter("Opening Credits", 0, 5),
      chapter("The First Hall", 5, 55),
      chapter("The Second Hall", 60, 55),
      chapter("End Credits", 115, 5),
    ],
  };
  const seen = mockFetch({
    products: (url) => [product({
      asin: "B00EXACT12",
      title: url.searchParams.get("region") === "us" ? "From US" : "From UK",
      authors: ["Ada Author"],
      narrators: ["N"],
      runtimeMin: 2,
    })],
    remote: () => remote,
  });
  const found = await lookupBook({
    title: "From US",
    author: "Ada Author",
    narrator: "N",
    totalSeconds: 120,
    fileDurations: [60, 60],
    fetchImpl: seen.fetchImpl,
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.asin, "B00EXACT12");
  assert.equal(found.match?.title, "From US");
  assert.equal(found.match?.region, "us");
  assert.equal(found.match?.adjusted, undefined);
  assert.equal(found.match?.chapters.length, 4);
  assert.equal(found.match?.chapters[0].title, "Opening Credits");
  assert.equal(found.match?.chapters[1].title, "The First Hall");
  assert.equal(found.match?.chapters[1].startSeconds, 5);
  assert.deepEqual([...new Set(seen.regions)].sort(), ["au", "ca", "uk", "us"]);
});

test("a title-only retry filters by author and narrator breaks a tier-2 tie", async () => {
  const titles = ["Alpha", "Beta"];
  const remote = (label: string): RemoteChapters => ({
    runtimeLengthMs: 10_000_000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: titles.map((title, index) => chapter(`${label} ${title}`, index * 100, 100)),
  });
  const seen = mockFetch({
    products: (url) => {
      const q = url.searchParams.get("q") ?? "";
      if (q === "Tied Book Ada Author") return [];
      if (q !== "Tied Book") return [];
      return [
        product({ asin: "B00CLOSE12", title: "Tied Book", authors: ["Ada Author"], narrators: ["Other Voice"], runtimeMin: 160 }),
        product({ asin: "B00NARRAT1", title: "Tied Book", authors: ["Author, Ada"], narrators: ["Wanted Voice"], runtimeMin: 30 }),
        product({ asin: "B00WRONGAU", title: "Tied Book", authors: ["Nobody Else"], narrators: ["Wanted Voice"], runtimeMin: 30 }),
      ];
    },
    remote: (asin) => remote(asin),
  });
  const found = await lookupBook({
    title: "Tied Book",
    author: "Ada Author",
    narrator: "Wanted Voice",
    totalSeconds: 10_000,
    fileDurations: [5000, 5000],
    fetchImpl: seen.fetchImpl,
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.asin, "B00NARRAT1");
  assert.equal(found.match?.adjusted, true);
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), ["B00NARRAT1 Alpha", "B00NARRAT1 Beta"]);
  assert.ok(seen.queries.includes("Tied Book Ada Author"));
  assert.ok(seen.queries.includes("Tied Book"));
});

test("a credits-like neighbor within one chapter still takes file boundaries", () => {
  const remote: RemoteChapters = {
    runtimeLengthMs: 9_000_000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: [
      chapter("Studio Credits", 0, 30),
      chapter("Alpha", 30, 100),
      chapter("Beta", 130, 100),
    ],
  };
  const named = alignLooseChapters({
    remote,
    totalSeconds: 300,
    fileDurations: [100, 200],
    pauses: [],
  });
  assert.deepEqual(named, [
    { title: "Alpha", startSeconds: 0 },
    { title: "Beta", startSeconds: 100 },
  ]);
  const skipped = alignLooseChapters({
    remote: {
      ...remote,
      chapters: [chapter("Alpha", 0, 100), chapter("Beta", 100, 100)],
    },
    totalSeconds: 300,
    fileDurations: [40, 60, 200],
    fileTitles: ["Opening Credits", "Alpha file", "Beta file"],
    pauses: [],
  });
  assert.deepEqual(skipped, [
    { title: "Alpha", startSeconds: 40 },
    { title: "Beta", startSeconds: 100 },
  ]);
});

test("search failures explain why chapter names were not applied", async () => {
  const base: LookupBookOptions = {
    title: "Missing Book",
    author: "Ada Author",
    totalSeconds: 120,
    fileDurations: [120],
  };
  const none = await lookupBook({
    ...base,
    fetchImpl: mockFetch({ products: () => [] }).fetchImpl,
  });
  assert.equal(none.match, null);
  assert.equal(none.failure, "none");
  assert.equal(await lookupChapters({ ...base, fetchImpl: mockFetch({ products: () => [] }).fetchImpl }), null);

  const missing = await lookupBook({
    ...base,
    fetchImpl: mockFetch({
      products: () => [product({ title: "Missing Book", authors: ["Ada Author"], runtimeMin: 2 })],
      remote: () => "missing",
    }).fetchImpl,
  });
  assert.equal(missing.match, null);
  assert.equal(missing.failure, "no-chapters");

  let calls = 0;
  const blocked = await lookupBook({
    ...base,
    fetchImpl: async () => {
      calls += 1;
      return new Response("no", { status: 429 });
    },
  });
  assert.equal(blocked.match, null);
  assert.equal(blocked.failure, "offline");
  assert.equal(calls, 4);

  const thrown = await lookupBook({
    ...base,
    fetchImpl: async () => {
      throw new Error("down");
    },
  });
  assert.equal(thrown.failure, "offline");

  const started = Date.now();
  const timed = await lookupBook({
    ...base,
    timeoutMs: 40,
    fetchImpl: () => new Promise<Response>(() => undefined),
  });
  assert.equal(timed.match, null);
  assert.equal(timed.failure, "offline");
  assert.ok(Date.now() - started < 2000);

  const blank = await lookupBook({ ...base, title: "  " });
  assert.deepEqual(blank, { match: null, failure: null });
});

test("a pasted link keeps Invalid link for junk and reports the other failures", async () => {
  const junk = await lookupListing({ input: "not a book", totalSeconds: 10, fetchImpl: async () => Response.json({}) });
  assert.deepEqual(junk, { ok: false, error: LISTING_ERROR });
  const invalid = await lookupListingDetail({ input: "not a book", totalSeconds: 10, fetchImpl: async () => Response.json({}) });
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.equal(invalid.failure, "invalid");

  const previous = Object.getOwnPropertyDescriptor(globalThis.navigator, "onLine");
  Object.defineProperty(globalThis.navigator, "onLine", { configurable: true, get: () => false });
  try {
    let fetched = 0;
    const offline = await lookupListingDetail({
      input: "B00RDN62Z4",
      totalSeconds: 10,
      fetchImpl: async () => {
        fetched += 1;
        return Response.json({});
      },
    });
    assert.equal(fetched, 0);
    assert.equal(offline.ok, false);
    if (!offline.ok) {
      assert.equal(offline.error, LISTING_ERROR);
      assert.equal(offline.failure, "offline");
    }
  } finally {
    delete (navigator as { onLine?: boolean }).onLine;
    if (previous) Object.defineProperty(globalThis.navigator, "onLine", previous);
  }

  const gone = await lookupListingDetail({
    input: "B00RDN62Z4",
    totalSeconds: 10,
    fetchImpl: async () => new Response("missing", { status: 404 }),
  });
  assert.equal(gone.ok, false);
  if (!gone.ok) assert.equal(gone.failure, "no-chapters");

  const down = await lookupListingDetail({
    input: "B00RDN62Z4",
    totalSeconds: 10,
    fetchImpl: async () => {
      throw new Error("down");
    },
  });
  assert.equal(down.ok, false);
  if (!down.ok) assert.equal(down.failure, "offline");
});

test("each failure message is the spec sentence", () => {
  const app = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  assert.equal(app.includes("Couldn't find this book on Audible."), false);
  assert.equal(app.includes("to the right book."), false);
  assert.match(app, /NO_CHAPTER_NAMES_LINE/);
  assert.match(app, /Found the book, but its chapters didn't line up with your files\./);
  assert.match(app, /No chapter list was found for this book\./);
  assert.match(app, /to a different edition\./);
  assert.match(app, /Couldn't reach the chapter name sources\.\{" "\}/);
  assert.match(app, />try again</);
  assert.equal(app.includes("Chapters didn't line up, so Stitch used one chapter per file."), false);
  assert.match(app, /encode-fallback/);
  assert.match(app, /to your edition\./);
  assert.match(app, /\(different edition, timing adjusted\)/);
  assert.match(app, /setLinkError\("Invalid link"\)/);
  assert.match(app, /result\.failure === "invalid"/);
  assert.match(app, /lookup\.failure && title\.trim\(\) && !lookup\.edited/);
  assert.match(app, /function retryLookup\(/);
  assert.equal(app.includes("Failed to find chapter names on Audible."), false);
  assert.equal(app.includes("❌"), false);
});
