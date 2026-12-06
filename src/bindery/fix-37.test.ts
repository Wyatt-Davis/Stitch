import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import type { InspectResult } from "../../packages/engine/src/inspect.ts";
import { normalizeTitle } from "../../packages/engine/src/ingest.ts";
import { suggestBook } from "../../packages/engine/src/plan.ts";
import {
  applyLandedNames,
  emptyLookup,
  isGenericTitle,
  lookupBook,
  lookupSkipped,
  noteEdited,
  shouldLookup,
  titlesLookGeneric,
  type LookupMatch,
} from "./lookup.ts";

function inspection(tags?: InspectResult["tags"]): InspectResult {
  return {
    rejected: false,
    durationEstimate: 60,
    expectedDurationSeconds: 60,
    tags: tags ?? null,
    mpeg: null,
    size: 1000,
    ms: 1,
  };
}

function titles(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);
}

function ready(chapterTitles: string[], title: string, author: string, edited = false) {
  return shouldLookup({ phase: "ready", title, author, titles: chapterTitles, edited, suppressed: false });
}

function matchOf(names: string[]): LookupMatch {
  return {
    asin: "B00TEST0001",
    title: "Some Book",
    narrator: "Ann Reader",
    runtimeLengthMs: names.length * 60_000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    shifted: false,
    fileCount: names.length,
    region: "us",
    chapters: names.map((title, index) => ({ title, startSeconds: index * 60 })),
  };
}

test("Track 1…18 with album and author runs a lookup and replaces the names", async () => {
  const files = titles("Track ", 18);
  assert.equal(ready(files, "Some Book", "Ann Author"), true);
  const calls: string[] = [];
  const remote = {
    runtimeLengthMs: 18 * 60_000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: files.map((_, index) => ({
      title: `Audible ${index + 1}`,
      startOffsetMs: index * 60_000,
      lengthMs: 60_000,
    })),
  };
  const result = await lookupBook({
    title: "Some Book",
    author: "Ann Author",
    totalSeconds: 18 * 60,
    fileDurations: files.map(() => 60),
    fileTitles: files,
    fetchImpl: async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("api.audnex.us")) return Response.json(remote);
      return Response.json({
        products: [{
          asin: "B00TRACK018",
          title: "Some Book",
          authors: ["Ann Author"],
          narrators: ["Ann Reader"],
          runtimeMin: 18,
        }],
      });
    },
  });
  assert.ok(calls.some((url) => url.includes("stitch-relay") && url.includes(encodeURIComponent("Some Book Ann Author"))));
  assert.equal(result.match?.chapters.length, 18);
  assert.equal(result.match?.chapters[0].title, "Audible 1");
  assert.equal(result.match?.chapters[17].title, "Audible 18");
  const applied = applyLandedNames(
    { ...emptyLookup(), status: "looking" },
    result.match,
    files,
    files.map(() => false),
    false,
    null,
  );
  assert.equal(applied.status, "found");
  assert.deepEqual(applied.titles, result.match?.chapters.map((chapter) => chapter.title));
});

test("Kapitel, Part, Disc Track, and a shared prefix are generic", () => {
  assert.equal(titlesLookGeneric(titles("Kapitel ", 46)), true);
  assert.equal(titlesLookGeneric(titles("Part ", 17)), true);
  assert.equal(titlesLookGeneric(["Disc 1 Track 01", "Disc 1 Track 02", "Disc 2 Track 03", "cd1-track04"]), true);
  assert.equal(titlesLookGeneric(titles("HP1 Part ", 19)), true);
  assert.equal(titlesLookGeneric(titles("Hitchhikers Guide ", 36)), true);
  assert.equal(ready(titles("Track ", 18), "Some Book", "Ann Author"), true);
  assert.equal(isGenericTitle("01"), true);
  assert.equal(isGenericTitle("Part I"), false);
  assert.equal(ready(["Part I"], "The Buried Giant", "Kazuo Ishiguro"), false);
});

test("real titles are not generic and the link line is the way in", () => {
  const names = ["The Boy Who Lived", "Ep 1: News", "Ep 2: Weather"];
  assert.equal(titlesLookGeneric(names, "Harry Potter"), false);
  assert.equal(ready(names, "Harry Potter", "J. K. Rowling"), false);
  assert.equal(lookupSkipped({ title: "Harry Potter", author: "J. K. Rowling", titles: names, edited: false }), true);
  assert.equal(lookupSkipped({ title: "Some Book", author: "", titles: ["Track 1"], edited: false }), false);
  assert.equal(lookupSkipped({ title: "Some Book", author: "Ann", titles: ["Track 1"], edited: true }), true);
  const app = fs.readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  assert.match(app, /Search online for chapter names/);
  assert.match(app, />Add a link</);
});

test("a rename during lookup keeps that row and still shows the found line", () => {
  const session = { ...noteEdited(emptyLookup(), -1, ""), status: "looking" as const };
  const match = matchOf(["Opening", "The paper boat", "Derry"]);
  const next = applyLandedNames(
    session,
    match,
    ["Chapter 1", "My chapter", "Chapter 3"],
    [false, true, false],
    false,
    null,
  );
  assert.deepEqual(next.titles, ["Opening", "My chapter", "Derry"]);
  assert.equal(next.status, "found");
  assert.equal(next.offer, false);
  const wider = matchOf(["One", "Two", "Three", "Four"]);
  const offered = applyLandedNames(
    session,
    wider,
    ["Chapter 1", "My chapter"],
    [false, true],
    false,
    null,
  );
  assert.equal(offered.titles, null);
  assert.equal(offered.offer, true);
  assert.equal(offered.status, "idle");
  const app = fs.readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  assert.match(app, /Chapter names found on/);
  assert.match(app, /Chapter names found\./);
  assert.match(app, />Use them</);
  assert.match(app, /\(replaces your edits\)/);
});

test("a trailing article and Unabridged collapse to The X", async () => {
  assert.equal(normalizeTitle("X, The (Unabridged)"), "The X");
  assert.equal(normalizeTitle("Hitchhiker's Guide to the Galaxy, The (Unabridged)"), "The Hitchhiker's Guide to the Galaxy");
  assert.equal(normalizeTitle("Buried Giant, The"), "The Buried Giant");
  assert.equal(normalizeTitle("Story - Unabridged"), "Story");
  assert.equal(normalizeTitle("Story [Abridged]"), "Story");
  const tags = {
    version: "2.3.0",
    size: 10,
    pictures: [],
    album: "X, The (Unabridged)",
    artist: "Ann Author",
  };
  const named = ["a.mp3", "b.mp3"];
  const sug = await suggestBook(named, named.map(() => inspection(tags)), []);
  assert.equal(sug.metadata.title, "The X");
  const onlyTitle = named.map(() => inspection({ ...tags, album: undefined, title: "X, The (Unabridged)" }));
  const fromTitle = await suggestBook(named, onlyTitle, []);
  assert.equal(fromTitle.metadata.title, "The X");
});

test("a tag-less Title - Author folder fills the fields and the relay query", async () => {
  const names = [1, 2, 3, 4, 5].map((n) => `The Hobbit - J.R.R. Tolkien/${String(n).padStart(2, "0")}.mp3`);
  const sug = await suggestBook(names, names.map(() => inspection()), []);
  assert.equal(sug.metadata.title, "The Hobbit");
  assert.equal(sug.metadata.author, "J.R.R. Tolkien");
  assert.equal(ready(
    sug.plan.chapters.map((chapter) => chapter.title),
    sug.metadata.title,
    sug.metadata.author,
  ), true);
  const calls: string[] = [];
  await lookupBook({
    title: sug.metadata.title,
    author: sug.metadata.author,
    totalSeconds: 300,
    fileDurations: [60, 60, 60, 60, 60],
    fetchImpl: async (input) => {
      calls.push(String(input));
      return Response.json({ products: [] });
    },
  });
  assert.ok(calls.some((url) => url.includes(encodeURIComponent("The Hobbit J.R.R. Tolkien"))));
  const loose = ["01.mp3", "02.mp3"];
  const bare = await suggestBook(loose, loose.map(() => inspection()), []);
  assert.equal(bare.metadata.title, "");
  assert.equal(bare.metadata.author, "");
  const app = fs.readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  assert.match(app, /placeholder="Untitled"/);
  assert.match(app, /title\.trim\(\) \|\| "Untitled"/);
});
