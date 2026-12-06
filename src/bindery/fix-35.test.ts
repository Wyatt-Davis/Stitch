import assert from "node:assert/strict";
import test from "node:test";
import { foldShortChapters, lookupBook, type RelayProduct, type RemoteChapter, type RemoteChapters } from "./lookup.ts";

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

function edition(asin: string, narrators: string[] = ["David Horovitch"], runtimeMin = 708): RelayProduct {
  return {
    asin,
    title: "The Buried Giant",
    authors: ["Kazuo Ishiguro"],
    narrators,
    runtimeMin,
  };
}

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

test("Buried Giant's exact editions stay on tier 1 across regions", async () => {
  const totalSeconds = 708.7 * 60;
  const fileDurations = buriedFiles(totalSeconds);
  const fetched: string[] = [];
  const found = await lookupBook({
    title: "The Buried Giant",
    author: "Kazuo Ishiguro",
    narrator: "David Horovitch",
    totalSeconds,
    fileDurations,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) {
        const asin = decodeURIComponent(url.pathname.split("/").filter(Boolean)[1] ?? "");
        fetched.push(asin);
        return Response.json(BURIED);
      }
      const region = url.searchParams.get("region");
      const products: RelayProduct[] = region === "us"
        ? [
          { asin: "B0USNOAUTH", title: "The Buried Giant", authors: [], narrators: ["David Horovitch"], runtimeMin: 708 },
          { asin: "B0USNONARR", title: "The Buried Giant", authors: ["Kazuo Ishiguro"], narrators: [], runtimeMin: 708 },
          edition("B00RDN62Z4"),
        ]
        : region === "uk"
          ? [edition("B00SNO0N4S")]
          : region === "ca"
            ? [
              { asin: "B0CAZERO01", title: "The Buried Giant", authors: [], narrators: [], runtimeMin: 0 },
              { asin: "B0CAZERO02", title: "The Buried Giant", authors: ["Kazuo Ishiguro"], narrators: [""], runtimeMin: 0 },
              edition("B0784QHVFW"),
            ]
            : region === "au"
              ? [edition("B00SNVP6L6")]
              : [];
      return Response.json({ products });
    },
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.adjusted, undefined);
  assert.equal(found.match?.asin, "B00RDN62Z4");
  assert.equal(found.match?.region, "us");
  assert.equal(found.match?.chapters.length, 19);
  assert.equal(found.match?.chapters[0].title, "Opening Credits");
  assert.equal(found.match?.chapters.some((chapter) => chapter.title === "Chapter One"), true);
  assert.deepEqual(fetched, ["B00RDN62Z4"]);
});

test("a failed runtime match tries the next candidate before tier 2", async () => {
  const totalSeconds = 40;
  const runtimeMin = 40 / 60;
  const fit = (title: string, startSeconds: number): RemoteChapter => ({
    title,
    startOffsetMs: startSeconds * 1000,
    lengthMs: (startSeconds === 0 ? 20 : 20) * 1000,
  });
  const remote = (titles: [string, string], secondStart: number): RemoteChapters => ({
    runtimeLengthMs: 40_000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: [fit(titles[0], 0), { title: titles[1], startOffsetMs: secondStart * 1000, lengthMs: (40 - secondStart) * 1000 }],
  });
  const book = (asin: string, narrators: string[], runtime = runtimeMin, authors: string[] = ["Ada Author"]): RelayProduct => ({
    asin,
    title: "Sample Book",
    authors,
    narrators,
    runtimeMin: runtime,
  });
  const found = await lookupBook({
    title: "Sample Book",
    author: "Ada Author",
    narrator: "Wanted Voice",
    totalSeconds,
    fileDurations: [20, 20],
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) {
        const asin = decodeURIComponent(url.pathname.split("/").filter(Boolean)[1] ?? "");
        const chapters: Record<string, RemoteChapters> = {
          B0USZERO01: remote(["Junk A", "Junk B"], 20),
          B00USSNAP1: remote(["Snap A", "Snap B"], 30),
          B0CANOAUTH: remote(["No Author", "Still Junk"], 20),
          B00UKOTHER: remote(["UK One", "UK Two"], 20),
          B00AUMATCH: remote(["Opening Credits", "The Crossing"], 20),
        };
        const body = chapters[asin];
        if (!body) return new Response("missing", { status: 404 });
        return Response.json(body);
      }
      const region = url.searchParams.get("region");
      const products = region === "us"
        ? [book("B0USZERO01", ["Wanted Voice"], 0), book("B00USSNAP1", ["Wanted Voice"])]
        : region === "uk"
          ? [book("B00UKOTHER", ["Other Voice"])]
          : region === "ca"
            ? [book("B0CANOAUTH", ["Wanted Voice"], runtimeMin, []), book("B0CABLANK1", [], runtimeMin)]
            : region === "au"
              ? [book("B00AUMATCH", ["Wanted Voice"], runtimeMin + 0.4)]
              : [];
      return Response.json({ products });
    },
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.adjusted, undefined);
  assert.equal(found.match?.asin, "B00AUMATCH");
  assert.equal(found.match?.region, "au");
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), ["Opening Credits", "The Crossing"]);
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.startSeconds), [0, 20]);
});
