import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  foldShortChapters,
  lookupBook,
  type RelayProduct,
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

const BURIED: RemoteChapters = {
  runtimeLengthMs: 42520983,
  brandIntroDurationMs: 1904,
  brandOutroDurationMs: 4969,
  chapters: CHAPTERS,
};

function buriedFiles(total: number): number[] {
  const starts = foldShortChapters(CHAPTERS)
    .map((chapter) => chapter.startOffsetMs / 1000)
    .filter((_, index, all) => index !== 1 && index !== all.length - 1);
  const durations: number[] = [];
  for (let i = 0; i < starts.length; i += 1) {
    const end = i + 1 < starts.length ? starts[i + 1] : total;
    durations.push(end - starts[i]);
  }
  return durations;
}

function buriedProduct(): RelayProduct {
  return {
    asin: "B00RDN62Z4",
    title: "The Buried Giant",
    authors: ["Kazuo Ishiguro"],
    narrators: ["David Horovitch"],
    runtimeMin: 708,
  };
}

function regions(products: (region: string) => RelayProduct[]) {
  const chapterUrls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname.includes("audnex")) {
      chapterUrls.push(`${url.pathname}${url.search}`);
      const asin = decodeURIComponent(url.pathname.split("/").filter(Boolean)[1] ?? "");
      if (url.searchParams.get("region") !== "us") return new Response("missing", { status: 404 });
      if (asin !== "B00RDN62Z4") return new Response("missing", { status: 404 });
      return Response.json(BURIED);
    }
    return Response.json({ products: products(url.searchParams.get("region") ?? "") });
  };
  return { fetchImpl, chapterUrls };
}

test("a UK-only edition is requested with region=uk and stays on tier 1", async () => {
  const total = 425.2 * 60;
  const names = ["Day One Evening", "Day Two Morning", "Day Three Afternoon", "Day Four", "Day Five", "Day Six", "Day Seven", "Day Eight at the Hall"];
  const step = total / names.length;
  const urls: string[] = [];
  const found = await lookupBook({
    title: "The Remains of the Day",
    author: "Kazuo Ishiguro",
    narrator: "Dominic West",
    totalSeconds: total,
    fileDurations: names.map(() => step),
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) {
        urls.push(url.toString());
        if (url.searchParams.get("region") !== "uk") return new Response("missing", { status: 404 });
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
      const region = url.searchParams.get("region");
      const products: RelayProduct[] = region === "uk"
        ? [{
          asin: "B008PTT3N8",
          title: "The Remains of the Day",
          authors: ["Kazuo Ishiguro"],
          narrators: ["Dominic West"],
          runtimeMin: 425,
        }]
        : [];
      return Response.json({ products });
    },
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.adjusted, undefined);
  assert.equal(found.match?.asin, "B008PTT3N8");
  assert.equal(found.match?.region, "uk");
  assert.equal(found.match?.chapters.length, 8);
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), names);
  assert.equal(urls.some((url) => url.includes("region=uk")), true);
  assert.equal(urls.some((url) => url.includes("region=us")), false);
});

test("Buried Giant in order is tier 1, and swapped or shortened files are not", async () => {
  const total = 708.7 * 60;
  const ordered = buriedFiles(total);
  assert.equal(ordered.length, 17);
  const audible = foldShortChapters(CHAPTERS).map((chapter) => chapter.startOffsetMs / 1000);
  const run = (fileDurations: number[]) => lookupBook({
    title: "The Buried Giant",
    author: "Kazuo Ishiguro",
    narrator: "David Horovitch",
    totalSeconds: fileDurations.reduce((sum, n) => sum + n, 0),
    fileDurations,
    fetchImpl: regions(() => [buriedProduct()]).fetchImpl,
  });

  const intact = await run(ordered);
  assert.equal(intact.failure, null);
  assert.equal(intact.match?.adjusted, undefined);
  assert.equal(intact.match?.chapters.length, 19);
  assert.equal(intact.match?.chapters[0].title, "Opening Credits");

  const swapped = ordered.slice();
  const held = swapped[1];
  swapped[1] = swapped[2];
  swapped[2] = held;
  const wrongOrder = await run(swapped);
  const wrongStarts = wrongOrder.match?.chapters.map((chapter) => chapter.startSeconds) ?? [];
  assert.equal(wrongOrder.match?.adjusted === undefined && wrongStarts.length === 19, false);
  assert.notDeepEqual(wrongStarts, audible);

  const shortened = ordered.slice();
  shortened.splice(15, 1);
  const missing = await run(shortened);
  assert.equal(missing.match?.adjusted === undefined && missing.match?.chapters[0]?.title === "Opening Credits", false);
  assert.notEqual(missing.match?.chapters.length, 19);
});

test("a 5.9s drift across 46 files stays on tier 1", async () => {
  const end = 17_718;
  const count = 46;
  const markers = Array.from({ length: count }, (_, index) => index * (end / (count - 1)));
  const fileStart = markers.map((marker) => marker + 5.9 * (marker / end));
  const total = fileStart[count - 1] + 30;
  const durations: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const next = index + 1 < count ? fileStart[index + 1] : total;
    durations.push(next - fileStart[index]);
  }
  const chapters: RemoteChapter[] = markers.map((marker, index) => ({
    title: `Scene ${index + 1}: The Long Road`,
    startOffsetMs: Math.round(marker * 1000),
    lengthMs: Math.round(((index + 1 < count ? markers[index + 1] : total) - marker) * 1000),
  }));
  const found = await lookupBook({
    title: "Long Recording",
    author: "Ada Author",
    narrator: "Narrator",
    totalSeconds: total,
    fileDurations: durations,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) {
        return Response.json({
          runtimeLengthMs: Math.round(total * 1000),
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters,
        } satisfies RemoteChapters);
      }
      return Response.json({
        products: [{
          asin: "B00DRIFT46",
          title: "Long Recording",
          authors: ["Ada Author"],
          narrators: ["Narrator"],
          runtimeMin: total / 60,
        }],
      });
    },
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.adjusted, undefined);
  assert.equal(found.match?.asin, "B00DRIFT46");
  assert.equal(found.match?.chapters.length, 46);
});

test("an unaligned rip stays on tier 1 when pauses sit on the markers", async () => {
  const file = 3 * 3600;
  const total = file * 3;
  const markers = [0, 1000, 2500, 4000, 5500, 7000, 9000, 11000, 14000, 20000];
  const pauses = markers.slice(0, 9);
  const chapters: RemoteChapter[] = markers.map((marker, index) => ({
    title: `Stack ${index + 1}: The Archive`,
    startOffsetMs: marker * 1000,
    lengthMs: ((index + 1 < markers.length ? markers[index + 1] : total) - marker) * 1000,
  }));
  const found = await lookupBook({
    title: "Library Rip",
    author: "Ada Author",
    narrator: "Narrator",
    totalSeconds: total,
    fileDurations: [file, file, file],
    pauses,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) {
        return Response.json({
          runtimeLengthMs: total * 1000,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters,
        } satisfies RemoteChapters);
      }
      return Response.json({
        products: [{
          asin: "B00RIP0001",
          title: "Library Rip",
          authors: ["Ada Author"],
          narrators: ["Narrator"],
          runtimeMin: total / 60,
        }],
      });
    },
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.adjusted, undefined);
  assert.equal(found.match?.chapters.length, markers.length);
  assert.equal(found.match?.chapters[0].title, "Stack 1: The Archive");
});

test("Dune prefers the full title and reports that the chapters did not line up", async () => {
  const fetched: string[] = [];
  const found = await lookupBook({
    title: "Dune",
    author: "Frank Herbert",
    totalSeconds: 22 * 60,
    fileDurations: [440, 440, 440],
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) {
        const asin = decodeURIComponent(url.pathname.split("/").filter(Boolean)[1] ?? "");
        fetched.push(asin);
        const runtime = asin === "B002V1OF70" ? 1262 : 878;
        return Response.json({
          runtimeLengthMs: runtime * 60 * 1000,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters: Array.from({ length: 8 }, (_, index) => ({
            title: `Chapter ${index + 1}`,
            startOffsetMs: index * 1000 * 60,
            lengthMs: 1000 * 60,
          })),
        } satisfies RemoteChapters);
      }
      const region = url.searchParams.get("region");
      const products: RelayProduct[] = region === "us"
        ? [{
          asin: "B002V1OF70",
          title: "Dune",
          authors: ["Frank Herbert"],
          narrators: ["Scott Brick"],
          runtimeMin: 1262,
        }]
        : region === "uk"
          ? [{
            asin: "B09M4BJSH8",
            title: "Dune: The Road to Dune",
            authors: ["Frank Herbert"],
            narrators: ["Scott Brick"],
            runtimeMin: 878,
          }]
          : [];
      return Response.json({ products });
    },
  });
  assert.equal(found.match, null);
  assert.equal(found.failure, "misaligned");
  assert.deepEqual(fetched, ["B002V1OF70"]);
  const app = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  assert.match(app, /Found the book, but its chapters didn't line up with your files\./);
  assert.match(app, /to your edition\./);
});

test("an abridged-only listing is not a match for an unabridged title", async () => {
  const found = await lookupBook({
    title: "Sample Book",
    author: "Ada Author",
    narrator: "Narrator",
    totalSeconds: 120,
    fileDurations: [60, 60],
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) {
        return Response.json({
          runtimeLengthMs: 120_000,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters: [
            { title: "One", startOffsetMs: 0, lengthMs: 60_000 },
            { title: "Two", startOffsetMs: 60_000, lengthMs: 60_000 },
          ],
        } satisfies RemoteChapters);
      }
      return Response.json({
        products: [{
          asin: "B00ABRIDG1",
          title: "Sample Book",
          authors: ["Ada Author"],
          narrators: ["Narrator"],
          runtimeMin: 2,
          format: "abridged",
        }],
      });
    },
  });
  assert.equal(found.match, null);
  assert.equal(found.failure, "none");
});

test("a non-JSON Audnexus or relay body is offline, not a missing book", async () => {
  const html = async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("audnex")) return new Response("<html>", { status: 200, headers: { "content-type": "text/html" } });
    return Response.json({
      products: [{
        asin: "B00HTML123",
        title: "Some Book",
        authors: ["Ada Author"],
        narrators: ["Narrator"],
        runtimeMin: 2,
      }],
    });
  };
  const audnex = await lookupBook({
    title: "Some Book",
    author: "Ada Author",
    totalSeconds: 120,
    fileDurations: [120],
    fetchImpl: html,
  });
  assert.equal(audnex.match, null);
  assert.equal(audnex.failure, "offline");

  const relay = await lookupBook({
    title: "Some Book",
    author: "Ada Author",
    totalSeconds: 120,
    fileDurations: [120],
    fetchImpl: async () => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }),
  });
  assert.equal(relay.match, null);
  assert.equal(relay.failure, "offline");

  const app = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  assert.match(app, /Couldn't reach the chapter name sources\.\{" "\}/);
  assert.match(app, />try again</);
});
