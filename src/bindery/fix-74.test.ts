import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { lookupBook, reconcileAuthor, type RemoteChapters } from "./lookup.ts";
import type { PausePoint } from "./pauses.ts";

const auto = JSON.parse(readFileSync(new URL("../../FIX-74-fixtures/real-slowhorses-auto.json", import.meta.url), "utf8")) as {
  title: string;
  author: string;
  narrator: string;
  fileTitles: string[];
  fileDurations: number[];
  responses: Record<string, unknown>;
  pauses: string;
};
const written = JSON.parse(readFileSync(new URL("../../FIX-73-fixtures/real-slowhorses-written.json", import.meta.url), "utf8")) as {
  found: { title: string; startSeconds: number }[];
};

function recordedPauses(): PausePoint[] {
  let at = 0;
  return auto.pauses.split(",").map((pair) => {
    const [dt, d] = pair.split(":").map(Number);
    at += dt;
    return { t: at / 100, d: d / 100 };
  });
}

test("Slow Horses finds its 23 Audible chapters with no link, and keeps the people right", async () => {
  const pauses = recordedPauses();
  const total = auto.fileDurations.reduce((sum, value) => sum + value, 0);
  const found = await lookupBook({
    title: auto.title,
    author: auto.author,
    narrator: auto.narrator,
    totalSeconds: total,
    fileDurations: auto.fileDurations,
    fileTitles: auto.fileTitles,
    sources: true,
    fetchImpl: async (input) => {
      const body = auto.responses[String(input)];
      return body === undefined ? new Response("", { status: 404 }) : Response.json(body);
    },
    // A scan that spans most of the book runs out of time partway, as it does on a 9.8 h book in a
    // browser; narrower scans finish.
    detectPauses: async (windows) => {
      const span = windows.reduce((sum, window) => sum + window.end - window.start, 0);
      const reach = span > total / 2 ? total / 3 : total;
      return {
        pauses: pauses.filter((pause) => pause.t < reach && windows.some((window) => pause.t + 0.25 > window.start - 0.05 && pause.t + 0.25 - pause.d < window.end + 0.05)),
        decodedSeconds: 1,
      };
    },
  });
  assert.equal(found.failure, null);
  const match = found.match;
  assert.ok(match);
  assert.ok(["B0CP4GG9WX", "B0CP4H6QG4", "B0CP4HLN95"].includes(match.asin), match.asin);
  assert.equal(match.breaksOnly, undefined);
  assert.equal(match.approximate, false);
  assert.deepEqual(match.authors, ["Mick Herron"]);
  assert.equal(match.narrator, "Sean Barrett");
  assert.deepEqual(match.chapters.map((chapter) => chapter.title), written.found.map((chapter) => chapter.title));
  match.chapters.forEach((chapter, index) => {
    assert.ok(Math.abs(chapter.startSeconds - written.found[index].startSeconds) <= 3, `${chapter.title} at ${chapter.startSeconds}`);
  });
});

test("a series index in the tag title is left out of the search and the title match", async () => {
  const titles = ["Opening Credits", "The Crossing", "The Return", "End Credits"];
  const total = 400;
  const step = total / titles.length;
  const queries: string[] = [];
  const remote: RemoteChapters = {
    runtimeLengthMs: total * 1000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: titles.map((title, index) => ({ title, startOffsetMs: index * step * 1000, lengthMs: step * 1000 })),
  };
  const found = await lookupBook({
    title: "[Sample Saga 01] - Sample Book",
    author: "Ada Author",
    totalSeconds: total,
    fileDurations: titles.map(() => step),
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) return Response.json(remote);
      queries.push(url.searchParams.get("q") ?? "");
      return Response.json({
        products: [{ asin: "B00SAMPLE01", title: "Sample Book", authors: ["Ada Author"], narrators: ["Ada Narrator"], runtimeMin: total / 60 }],
      });
    },
  });
  assert.ok(queries.length > 0 && queries.every((query) => !query.includes("[") && query.startsWith("Sample Book")), queries.join(" | "));
  assert.equal(found.match?.asin, "B00SAMPLE01");
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), titles);
});

test("a tag narrator never joins the author when the match lists no narrators", () => {
  assert.deepEqual(
    reconcileAuthor({
      author: "Mick Herron",
      source: "tags",
      tagAuthor: "Mick Herron",
      audibleAuthor: "",
      tagValues: ["Mick Herron", "Sean Barrett"],
      matchAuthors: ["Mick Herron"],
      matchNarrators: [],
      tagNarrator: "Sean Barrett",
    }),
    { author: "Mick Herron", source: "tags" },
  );
  assert.deepEqual(
    reconcileAuthor({
      author: "Ada Author",
      source: "tags",
      tagAuthor: "Ada Author",
      audibleAuthor: "",
      tagValues: ["Ada Author", "Bea Reader"],
      matchAuthors: [],
      matchNarrators: [],
      tagNarrator: "Bea Reader",
    }),
    { author: "Ada Author", source: "tags" },
  );
});

test("a swapped tag author is still fixed when the tag narrator is the real author", () => {
  assert.deepEqual(
    reconcileAuthor({
      author: "Simon Prebble",
      source: "tags",
      tagAuthor: "Simon Prebble",
      audibleAuthor: "",
      tagValues: ["Simon Prebble", "Kazuo Ishiguro"],
      matchAuthors: ["Kazuo Ishiguro"],
      matchNarrators: ["Simon Prebble"],
      tagNarrator: "Kazuo Ishiguro",
    }),
    { author: "Kazuo Ishiguro", source: "tags" },
  );
});
