import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { resolveWrittenChapters } from "../../packages/engine/src/silence.ts";
import { chooseOutputFormat } from "../../packages/engine/src/defaults.ts";
import { chapterStatsLine, estimateAudioBytes, formatBytes } from "./format.ts";
import {
  AUDNEX_URL,
  LINK_PLACEHOLDER,
  LISTING_ERROR,
  NO_CHAPTERS,
  RELAY_URL,
  USE_DIFFERENT,
  USE_NUMBERED,
  applyManual,
  applyMatch,
  audibleListingUrl,
  chaptersFromListing,
  emptyLookup,
  lookupListing,
  matchRemote,
  noteEdited,
  parseAudibleLink,
  planForEncode,
  revertToNumbered,
  undoRevert,
  type LookupMatch,
  type RemoteChapters,
} from "./lookup.ts";

const ASIN = "B00RDN62Z4";

function remote(over: Partial<RemoteChapters> = {}): RemoteChapters {
  return {
    runtimeLengthMs: 20_000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: [
      { title: "Opening Credits", startOffsetMs: 0, lengthMs: 5_000 },
      { title: "Chapter One", startOffsetMs: 5_000, lengthMs: 15_000 },
    ],
    ...over,
  };
}

test("stats line is count, length, and bitrate × duration", () => {
  assert.equal(chapterStatsLine(19, 11 * 3600 + 48 * 60, 324_000_000), "19 chapters · 11h 48m · 324 MB");
  assert.equal(chapterStatsLine(1, 90, 1_200_000_000), "1 chapter · 1m 30s · 1.2 GB");
  const bitrate = chooseOutputFormat([{ sampleRate: 44100, channels: 2, bitrateKbps: 128, durationSeconds: 90 }]).bitrate;
  const bytes = estimateAudioBytes(90, bitrate);
  assert.equal(bytes, Math.round((90 * bitrate) / 8));
  assert.equal(chapterStatsLine(1, 90, bytes), `1 chapter · 1m 30s · ${formatBytes(bytes)}`);
  assert.equal(chapterStatsLine(2, 45, 500), "2 chapters · 0m 45s · 500 B");
});

test("Audible link href uses the chosen ASIN and region", () => {
  assert.equal(audibleListingUrl(ASIN, "us"), `https://www.audible.com/pd/${ASIN}?ipRedirectOverride=true`);
  const book = { title: "The Buried Giant", author: "Kazuo Ishiguro" };
  const hosts = { uk: "www.audible.co.uk", ca: "www.audible.ca", au: "www.audible.com.au", de: "www.audible.de", fr: "www.audible.fr" } as const;
  for (const region of ["uk", "ca", "au", "de", "fr"] as const) {
    assert.equal(audibleListingUrl(ASIN, region), `https://${hosts[region]}/pd/${ASIN}?ipRedirectOverride=true`);
    assert.equal(audibleListingUrl(ASIN, region, book)?.includes("/search"), false);
  }
  assert.equal(parseAudibleLink(`https://www.audible.com/pd/The-Buried-Giant/${ASIN}?ref=x`)?.asin, ASIN);
  assert.equal(parseAudibleLink(`https://www.audible.com/pd/The-Buried-Giant/${ASIN}?ref=x`)?.region, "us");
  assert.equal(parseAudibleLink(`https://www.audible.co.uk/pd/The-Buried-Giant/${ASIN}?ref=x`)?.region, "uk");
  assert.equal(parseAudibleLink(ASIN)?.region, "us");
  assert.equal(parseAudibleLink("b00rdn62z4")?.asin, ASIN);
  assert.equal(parseAudibleLink("https://www.audible.ca/pd/B00RDN62Z4")?.region, "ca");
  assert.equal(parseAudibleLink("https://www.audible.com.au/pd/B00RDN62Z4")?.region, "au");
  assert.equal(parseAudibleLink("https://www.audible.de/pd/B00RDN62Z4")?.region, "de");
  assert.equal(parseAudibleLink("https://www.audible.fr/pd/B00RDN62Z4")?.region, "fr");
  assert.equal(parseAudibleLink("https://audible.co.uk/pd/012345678X")?.asin, "012345678X");
  assert.equal(parseAudibleLink("https://www.audible.com/pd/B00RDN62Z4?asin=B0OTHER123")?.asin, ASIN);
  assert.equal(parseAudibleLink("https://example.com/pd/B00RDN62Z4"), null);
  assert.equal(parseAudibleLink("not a book"), null);
});

test("Use Different Link fetches Audnexus directly and keeps a short fold", async () => {
  const body = remote({
    chapters: [
      { title: "Part", startOffsetMs: 0, lengthMs: 1_000 },
      { title: "Chapter One", startOffsetMs: 1_000, lengthMs: 19_000 },
    ],
  });
  let calls = 0;
  const found = await lookupListing({
    input: `https://www.audible.com/pd/The-Buried-Giant/${ASIN}?ref=x`,
    totalSeconds: 20,
    fileDurations: [5, 15],
    fetchImpl: async (input) => {
      calls += 1;
      const url = String(input);
      assert.equal(url.includes(RELAY_URL), false);
      if (url.includes("/chapters")) {
        assert.equal(url, `${AUDNEX_URL}/books/${ASIN}/chapters?region=us`);
        return Response.json(body);
      }
      return Response.json({});
    },
  });
  assert.equal(calls, 2);
  assert.equal(found.ok, true);
  if (!found.ok) return;
  assert.equal(found.match.asin, ASIN);
  assert.equal(found.match.region, "us");
  assert.equal(found.match.lengthMismatch, false);
  assert.equal(found.match.chapters.length, 1);
  assert.equal(found.match.chapters[0].title, "Chapter One");
  assert.equal(audibleListingUrl(found.match.asin, found.match.region), `https://www.audible.com/pd/${ASIN}?ipRedirectOverride=true`);

  const uk = await lookupListing({
    input: `https://www.audible.co.uk/pd/The-Buried-Giant/${ASIN}`,
    totalSeconds: 20,
    fetchImpl: async (input) => {
      const url = String(input);
      if (url.includes("/chapters")) {
        assert.equal(url, `${AUDNEX_URL}/books/${ASIN}/chapters?region=uk`);
        return Response.json(remote());
      }
      return Response.json({});
    },
  });
  assert.equal(uk.ok, true);
  if (uk.ok) assert.equal(uk.match.region, "uk");

  const bare = await lookupListing({
    input: ASIN,
    totalSeconds: 20,
    fetchImpl: async (input) => {
      assert.match(String(input), /region=us$/);
      return Response.json(remote());
    },
  });
  assert.equal(bare.ok, true);
  if (bare.ok) {
    assert.equal(bare.match.asin, ASIN);
    assert.equal(bare.match.region, "us");
  }
});

test("a chosen listing skips the runtime prefilter and still flags a bad length", async () => {
  const swapped: RemoteChapters = remote();
  const blocked = matchRemote({
    products: [{ asin: ASIN, title: "T", authors: ["A"], narrators: ["N"], runtimeMin: 20 / 60 }],
    remote: swapped,
    totalSeconds: 20,
    fileDurations: [2, 18],
    narrator: "N",
  });
  assert.equal(blocked, null);

  const off = remote({
    runtimeLengthMs: 100_000,
    chapters: [
      { title: "Part", startOffsetMs: 0, lengthMs: 1_000 },
      { title: "One", startOffsetMs: 1_000, lengthMs: 50_000 },
      { title: "Two", startOffsetMs: 51_000, lengthMs: 49_000 },
    ],
  });
  const listed = await lookupListing({
    input: ASIN,
    totalSeconds: 20,
    fileDurations: [20],
    fetchImpl: async () => Response.json(off),
  });
  assert.equal(listed.ok, true);
  if (!listed.ok) return;
  assert.equal(listed.match.lengthMismatch, true);
  assert.deepEqual(listed.match.chapters.map((chapter) => chapter.title), ["One"]);
  assert.equal(listed.match.chapters[0].startSeconds, 0);

  const folded = chaptersFromListing(20, off);
  assert.equal(folded?.lengthMismatch, true);
  assert.deepEqual(folded?.chapters.map((chapter) => chapter.title), ["One"]);

  const plan = planForEncode(
    [{ fileIndex: 0, title: "Chapter 1" }],
    listed.match,
    listed.match.chapters.map((chapter) => chapter.title),
  );
  assert.equal(plan.found?.chapters[0].title, "One");
  const written = resolveWrittenChapters({
    found: plan.found?.chapters ?? [],
    fileTitles: ["Chapter 1"],
    fileDurations: [20],
    decodedSeconds: 20,
    runtimeLengthMs: listed.match.runtimeLengthMs,
    introMs: listed.match.brandIntroDurationMs,
    outroMs: listed.match.brandOutroDurationMs,
    db: new Float32Array(0),
    hopSeconds: 0.1,
  });
  assert.equal(written.source, "files");
  assert.deepEqual(written.titles, ["Chapter 1"]);
});

test("an invalid, missing, or offline link keeps the error", async () => {
  let calls = 0;
  const junk = await lookupListing({
    input: "https://example.com/pd/B00RDN62Z4",
    totalSeconds: 10,
    fetchImpl: async () => {
      calls += 1;
      return Response.json(remote());
    },
  });
  assert.equal(calls, 0);
  assert.deepEqual(junk, { ok: false, error: LISTING_ERROR });
  assert.equal(LISTING_ERROR, "Couldn't find that book at that link.");

  const missing = await lookupListing({
    input: "not a book",
    totalSeconds: 10,
    fetchImpl: async () => {
      calls += 1;
      return Response.json(remote());
    },
  });
  assert.equal(calls, 0);
  assert.deepEqual(missing, { ok: false, error: "Couldn't find that book at that link." });

  const gone = await lookupListing({
    input: ASIN,
    totalSeconds: 10,
    fetchImpl: async () => new Response("missing", { status: 404 }),
  });
  assert.deepEqual(gone, { ok: false, error: "Couldn't find that book at that link." });

  const previous = Object.getOwnPropertyDescriptor(globalThis.navigator, "onLine");
  Object.defineProperty(globalThis.navigator, "onLine", { configurable: true, get: () => false });
  try {
    let fetched = 0;
    const offline = await lookupListing({
      input: ASIN,
      totalSeconds: 10,
      fetchImpl: async () => {
        fetched += 1;
        return Response.json(remote());
      },
    });
    assert.equal(fetched, 0);
    assert.deepEqual(offline, { ok: false, error: "Couldn't find that book at that link." });
  } finally {
    delete (navigator as { onLine?: boolean }).onLine;
    if (previous) Object.defineProperty(globalThis.navigator, "onLine", previous);
  }
});

test("Convert to Numbered Chapters reverts, and a pasted link never replaces a typed name", () => {
  const match: LookupMatch = {
    asin: ASIN,
    title: "",
    narrator: "",
    runtimeLengthMs: 20_000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    shifted: false,
    fileCount: 1,
    region: "uk",
    lengthMismatch: false,
    chapters: [
      { title: "Opening Credits", startSeconds: 0 },
      { title: "Chapter One", startSeconds: 5 },
    ],
  };
  const applied = applyManual(emptyLookup(), match);
  assert.equal(applied.status, "found");
  assert.equal(applied.manual, true);
  assert.deepEqual(applied.titles, ["Opening Credits", "Chapter One"]);
  assert.equal(USE_NUMBERED, "Convert to Numbered Chapters");
  assert.equal(USE_DIFFERENT, "Use Different Link");
  assert.equal(NO_CHAPTERS, "No chapter names found");
  assert.equal(LINK_PLACEHOLDER, "Paste a new link");

  const reverted = revertToNumbered(applied);
  assert.equal(reverted.status, "reverted");
  assert.equal(reverted.titles, null);
  assert.equal(reverted.manual, true);
  assert.deepEqual(reverted.undo, ["Opening Credits", "Chapter One"]);
  const restored = undoRevert(reverted);
  assert.equal(restored.status, "found");
  assert.deepEqual(restored.titles, ["Opening Credits", "Chapter One"]);

  const typed = noteEdited(applied, 0, "By hand");
  const kept = applyManual(typed, {
    ...match,
    chapters: [{ title: "Replaced", startSeconds: 0 }],
  });
  assert.equal(kept, typed);
  assert.equal(kept.titles?.[0], "By hand");

  const auto = applyMatch(applied, {
    ...match,
    region: "us",
    chapters: [{ title: "Auto", startSeconds: 0 }],
  }, false);
  assert.equal(auto.titles?.[0], "Opening Credits");
  assert.equal(auto.manual, true);

  const missed = applyMatch(emptyLookup(), null, false);
  assert.equal(missed.status, "miss");
  assert.equal(missed.titles, null);
});

test("the status line no longer uses the old chapter-name sentence", () => {
  const app = fs.readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  const lookup = fs.readFileSync(new URL("./lookup.ts", import.meta.url), "utf8");
  assert.equal(app.includes("Found chapter names for"), false);
  assert.equal(app.includes("We'll check they fit"), false);
  assert.equal(app.includes("chapters from"), false);
  assert.equal(app.includes("Use Chapter 1, Chapter 2… instead"), false);
  assert.equal(lookup.includes("Found chapter names for"), false);
  assert.equal(lookup.includes("We'll check they fit"), false);
  assert.equal(lookup.includes("chapters from"), false);
  assert.equal(app.includes("Chapter names sourced from"), false);
  assert.equal(app.includes("Convert to Numbered Chapters"), false);
  assert.match(app, /Chapter names found on/);
  assert.match(app, /\(wrong chapter names\?\)/);
  assert.equal(app.includes("(use a different link)"), false);
  assert.match(app, /NO_CHAPTER_NAMES_LINE/);
  assert.equal(app.includes("Couldn't find this book on Audible."), false);
  assert.match(app, />Add a link</);
  assert.match(app, /target="_blank"/);
  assert.match(app, /rel="noopener noreferrer"/);
  assert.match(app, /audibleListingUrl\(/);
  assert.match(app, /placeholder=\{LINK_PLACEHOLDER\}/);
  assert.match(app, /aria-label="Use this link"/);
  assert.match(app, /aria-label="Cancel"/);
  assert.match(app, /Invalid link/);
  assert.equal(app.includes(">Use<"), false);
  assert.match(app, /chapterStatsLine\(/);
});
