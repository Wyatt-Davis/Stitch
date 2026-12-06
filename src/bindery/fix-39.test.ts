import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { formatStatsDuration } from "./format.ts";
import {
  LISTING_ERROR,
  foldShortChapters,
  lookupListing,
  lookupListingDetail,
  type RemoteChapter,
  type RemoteChapters,
} from "./lookup.ts";

/** Audnexus chapters for The Buried Giant, ASIN B00RDN62Z4. */
const CHAPTERS: RemoteChapter[] = [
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

const BURIED_RUNTIME_MS = 42520983;
const OUR = 42520.48;

function buriedFiles(total: number): number[] {
  const starts = foldShortChapters(CHAPTERS)
    .map((chapter) => chapter.startOffsetMs / 1000)
    .filter((_, index, all) => index !== 1 && index !== all.length - 1);
  const durations: number[] = [];
  for (let index = 0; index < starts.length; index += 1) {
    const end = index + 1 < starts.length ? starts[index + 1] : total;
    durations.push(end - starts[index]);
  }
  return durations;
}

function chapter(title: string, startSeconds: number, lengthSeconds: number): RemoteChapter {
  return { title, startOffsetMs: startSeconds * 1000, lengthMs: lengthSeconds * 1000 };
}

test("an exact Buried Giant link stays on tier 1 and still fetches the book for the narrator", async () => {
  const durations = buriedFiles(OUR);
  const urls: string[] = [];
  const found = await lookupListingDetail({
    input: "https://www.audible.com/pd/The-Buried-Giant/B00RDN62Z4",
    totalSeconds: OUR,
    fileDurations: durations,
    fileTitles: durations.map((_, index) => `Chapter ${index + 1}`),
    bookTitle: "The Buried Giant",
    fetchImpl: async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/chapters")) {
        return Response.json({
          runtimeLengthMs: BURIED_RUNTIME_MS,
          brandIntroDurationMs: 1904,
          brandOutroDurationMs: 4969,
          chapters: CHAPTERS,
        } satisfies RemoteChapters);
      }
      return Response.json({});
    },
  });
  assert.deepEqual(urls.map((url) => url.includes("/chapters")), [true, false]);
  assert.match(urls[0], /\/books\/B00RDN62Z4\/chapters\?region=us$/);
  assert.equal(found.ok, true);
  if (!found.ok) return;
  assert.equal(found.match.lengthMismatch, false);
  assert.equal(found.match.adjusted, undefined);
  assert.equal(found.match.region, "us");
  assert.equal(found.match.narrator, "");
  assert.equal(found.match.chapters.length, 19);
  assert.equal(found.match.chapters[0].title, "Opening Credits");
  assert.equal(found.match.chapters[1].title, "Chapter One");
});

test("a short Dune pasted onto the 21-hour edition does not take those names", async () => {
  const urls: string[] = [];
  const longChapters = Array.from({ length: 40 }, (_, index) => chapter(`Chapter ${index + 1}`, index * 1800, 1800));
  longChapters.unshift(chapter("Opening Credits", 0, 12));
  const found = await lookupListingDetail({
    input: "https://www.audible.com/pd/Dune-Audiobook/B002V1OF70",
    totalSeconds: 22 * 60,
    fileDurations: [440, 440, 440],
    fileTitles: ["Chapter 1", "Chapter 2", "Chapter 3"],
    bookTitle: "Dune",
    fetchImpl: async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/chapters")) {
        return Response.json({
          runtimeLengthMs: 1262 * 60 * 1000,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters: longChapters,
        } satisfies RemoteChapters);
      }
      return Response.json({ title: "Dune", subtitle: "", narrators: [{ name: "Scott Brick" }], runtimeLengthMin: 1262 });
    },
  });
  assert.deepEqual(urls.map((url) => url.includes("/chapters")), [true, false]);
  assert.equal(found.ok, false);
  if (found.ok) return;
  assert.equal(found.failure, "edition");
  assert.equal(found.error, "That edition's chapters didn't line up with your files.");
});

test("a Remains paste of Hitchhiker's Guide is a different book", async () => {
  const audible = 5 * 3600 + 51 * 60;
  const files = 9 * 3600 + 24 * 60;
  const found = await lookupListingDetail({
    input: "https://www.audible.com/pd/B002VA9SWS",
    totalSeconds: files,
    fileDurations: Array.from({ length: 10 }, () => files / 10),
    fileTitles: Array.from({ length: 10 }, (_, index) => `Chapter ${index + 1}`),
    bookTitle: "The Remains of the Day",
    fetchImpl: async (input) => {
      const url = String(input);
      if (url.includes("/chapters")) {
        return Response.json({
          runtimeLengthMs: audible * 1000,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters: Array.from({ length: 36 }, (_, index) => chapter(`HH ${index + 1}`, index * 500, 500)),
        } satisfies RemoteChapters);
      }
      return Response.json({
        title: "The Hitchhiker's Guide to the Galaxy",
        narrators: ["Stephen Fry"],
        runtimeLengthMin: audible / 60,
      });
    },
  });
  assert.equal(found.ok, false);
  if (found.ok) return;
  assert.equal(found.failure, "different-book");
  assert.equal(
    found.error,
    `That link is a different book (${formatStatsDuration(audible)} at that link; your files are ${formatStatsDuration(files)}).`,
  );
  assert.equal(found.error, "That link is a different book (5h 51m at that link; your files are 9h 24m).");
});

test("the UK Remains link matches tier 1 and fetches the book alongside chapters", async () => {
  const total = 425.2 * 60;
  const names = ["Chapter One", "Chapter Two", "Chapter Three", "Chapter Four", "Chapter Five", "Chapter Six", "Chapter Seven", "Chapter Eight"];
  const step = total / names.length;
  const urls: string[] = [];
  const found = await lookupListingDetail({
    input: "https://www.audible.co.uk/pd/B008PTT3N8",
    totalSeconds: total,
    fileDurations: names.map(() => step),
    bookTitle: "The Remains of the Day",
    fetchImpl: async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/chapters")) {
        return Response.json({
          runtimeLengthMs: 25_511_578,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters: names.map((title, index) => ({
            title,
            startOffsetMs: Math.round(index * step * 1000),
            lengthMs: Math.round(step * 1000),
          })),
        } satisfies RemoteChapters);
      }
      return Response.json({});
    },
  });
  assert.deepEqual(urls.map((url) => url.includes("/chapters")), [true, false]);
  assert.equal(found.ok, true);
  if (!found.ok) return;
  assert.equal(found.match.region, "uk");
  assert.equal(found.match.adjusted, undefined);
  assert.equal(found.match.lengthMismatch, false);
  assert.deepEqual(found.match.chapters.map((item) => item.title), names);
});

test("not a link is invalid, and a same-title edition can still adjust", async () => {
  const junk = await lookupListing({ input: "not a link", totalSeconds: 10, bookTitle: "Dune", fetchImpl: async () => Response.json({}) });
  assert.deepEqual(junk, { ok: false, error: LISTING_ERROR });
  const detail = await lookupListingDetail({ input: "not a link", totalSeconds: 10, bookTitle: "Dune", fetchImpl: async () => Response.json({}) });
  assert.equal(detail.ok, false);
  if (!detail.ok) assert.equal(detail.failure, "invalid");

  const names = ["Alpha", "Beta", "Gamma"];
  const adjusted = await lookupListingDetail({
    input: "B00SAMEBOK",
    totalSeconds: 300,
    fileDurations: [100, 100, 100],
    bookTitle: "Sample Book",
    fetchImpl: async (input) => {
      const url = String(input);
      if (url.includes("/chapters")) {
        return Response.json({
          runtimeLengthMs: 50 * 60 * 1000,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters: [
            chapter("Opening Credits", 0, 8),
            ...names.map((title, index) => chapter(title, 8 + index * 100, 90)),
            chapter("End Credits", 400, 8),
          ],
        } satisfies RemoteChapters);
      }
      return Response.json({ title: "Sample Book (Unabridged)", narrators: [{ name: "Ada Narrator" }] });
    },
  });
  assert.equal(adjusted.ok, true);
  if (!adjusted.ok) return;
  assert.equal(adjusted.match.adjusted, true);
  assert.equal(adjusted.match.lengthMismatch, false);
  assert.equal(adjusted.match.narrator, "Ada Narrator");
  assert.equal(adjusted.match.runtimeLengthMs, 300_000);
  assert.equal(adjusted.match.brandIntroDurationMs, 0);
  assert.deepEqual(adjusted.match.chapters.map((item) => item.title), names);
  assert.deepEqual(adjusted.match.chapters.map((item) => item.startSeconds), [0, 100, 200]);
});

test("pasted-link failures stay in the form and do not apply names", () => {
  const app = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  assert.match(app, /setLinkError\("Invalid link"\)/);
  assert.match(app, /result\.failure === "invalid"/);
  assert.match(app, /result\.failure === "edition" \|\| result\.failure === "different-book"/);
  assert.match(app, /bookTitle: titleValueRef\.current/);
  assert.match(app, /That edition's chapters didn't line up with your files\./);
  assert.match(app, /to your edition\./);
  assert.match(app, /to the right one\./);
  assert.equal(app.includes("to the right book."), false);
  assert.match(app, /That link is a different book/);
  assert.match(app, /input\.select\(\)/);
  const submit = app.slice(app.indexOf("async function submitDifferentLink"), app.indexOf("function openPicker"));
  const reject = submit.slice(submit.indexOf('result.failure === "edition"'), submit.indexOf("const before"));
  assert.match(reject, /setLinkError\(result\.error\)/);
  assert.equal(reject.includes("applyManual"), false);
  assert.equal(reject.includes("setLinkOpen(false)"), false);
});
