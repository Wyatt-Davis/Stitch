import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { resolveWrittenChapters } from "../../packages/engine/src/silence.ts";
import {
  DONE_ADDED,
  DONE_FAILED,
  USE_NUMBERED,
  applyLookupTitles,
  applyMatch,
  doneChapterNote,
  emptyLookup,
  foldShortChapters,
  isGenericTitle,
  lookupChapters,
  lookupLine,
  matchRemote,
  noteEdited,
  numberedTitles,
  planForEncode,
  revertToNumbered,
  selectEdition,
  shouldLookup,
  undoRevert,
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

const RUNTIME_MS = 42520983;
const INTRO_MS = 1904;
const OUTRO_MS = 4969;
const OUR = 42520.48;

const REMOTE: RemoteChapters = {
  runtimeLengthMs: RUNTIME_MS,
  brandIntroDurationMs: INTRO_MS,
  brandOutroDurationMs: OUTRO_MS,
  chapters: CHAPTERS,
};

const PRODUCT: RelayProduct = {
  asin: "B00RDN62Z4",
  title: "The Buried Giant",
  authors: ["Kazuo Ishiguro"],
  narrators: ["David Horovitch"],
  runtimeMin: RUNTIME_MS / 60000,
};

function seventeenFiles(total: number): number[] {
  const starts = foldShortChapters(CHAPTERS)
    .map((chapter) => chapter.startOffsetMs / 1000)
    .filter((_, index, all) => index !== 1 && index !== all.length - 1);
  assert.equal(starts.length, 17);
  const durations: number[] = [];
  for (let i = 0; i < starts.length; i += 1) {
    const end = i + 1 < starts.length ? starts[i + 1] : total;
    durations.push(end - starts[i]);
  }
  return durations;
}

function pauses(seconds: number, hop: number, mids: readonly number[]): Float32Array {
  const db = new Float32Array(Math.ceil(seconds / hop));
  db.fill(-18);
  for (const mid of mids) {
    const i0 = Math.max(0, Math.round((mid - 1) / hop));
    const i1 = Math.min(db.length, Math.round((mid + 1) / hop));
    for (let i = i0; i < i1; i += 1) db[i] = -80;
  }
  return db;
}

test("Buried Giant folds Part stubs and matches the 17 files", () => {
  const folded = foldShortChapters(CHAPTERS);
  assert.equal(CHAPTERS.length, 23);
  assert.equal(folded.length, 19);
  assert.equal(folded[0].title, "Opening Credits");
  assert.equal(folded[1].title, "Chapter One");
  assert.equal(folded[1].startOffsetMs, 12904);
  assert.equal(folded.find((chapter) => chapter.title === "Chapter Six")?.startOffsetMs, 16555874);
  assert.equal(folded[folded.length - 1].title, "End Credits");
  assert.equal(folded.some((chapter) => /^Part /.test(chapter.title)), false);

  const durations = seventeenFiles(OUR);
  assert.ok(Math.abs(durations.reduce((sum, n) => sum + n, 0) - OUR) < 1e-6);
  const match = matchRemote({
    products: [PRODUCT],
    remote: REMOTE,
    totalSeconds: OUR,
    fileDurations: durations,
    narrator: "David Horovitch",
  });
  assert.ok(match);
  assert.equal(match.shifted, false);
  assert.equal(match.fileCount, 17);
  assert.equal(match.chapters.length, 19);
  assert.equal(match.narrator, "David Horovitch");
  assert.ok(Math.abs(match.chapters[1].startSeconds - 12.904) < 1e-6);
  assert.equal(match.chapters[1].title, "Chapter One");
  const line = lookupLine(match, false);
  assert.equal(line, "Chapter names found online");
  assert.equal(line.includes("B00RDN62Z4"), false);
  assert.equal(/audnexus|edition|confidence|\d+%/i.test(line), false);

  const applied = applyLookupTitles(numberedTitles(17), match.chapters.map((chapter) => chapter.title), numberedTitles(17).map(() => false));
  assert.deepEqual(applied, match.chapters.map((chapter) => chapter.title));

  const hop = 0.1;
  const written = resolveWrittenChapters({
    found: match.chapters,
    fileTitles: numberedTitles(17),
    fileDurations: durations,
    decodedSeconds: OUR,
    runtimeLengthMs: RUNTIME_MS,
    introMs: INTRO_MS,
    outroMs: OUTRO_MS,
    db: pauses(OUR, hop, match.chapters.map((chapter) => chapter.startSeconds)),
    hopSeconds: hop,
  });
  assert.equal(written.source, "lookup");
  assert.deepEqual(written.titles, match.chapters.map((chapter) => chapter.title));
  assert.equal(doneChapterNote(written.source), DONE_ADDED);
});

test("the same files in the wrong order are not a match", () => {
  const lengths = foldShortChapters(CHAPTERS).map((chapter) => chapter.lengthMs / 1000);
  const total = lengths.reduce((sum, n) => sum + n, 0);
  assert.ok(matchRemote({
    products: [PRODUCT],
    remote: REMOTE,
    totalSeconds: total,
    fileDurations: lengths,
    narrator: "David Horovitch",
  }));
  const swapped = lengths.slice();
  const held = swapped[2];
  swapped[2] = swapped[4];
  swapped[4] = held;
  assert.equal(matchRemote({
    products: [PRODUCT],
    remote: REMOTE,
    totalSeconds: total,
    fileDurations: swapped,
    narrator: "David Horovitch",
  }), null);
});

test("swapped 17 files fail the final check and fall back to Chapter N", () => {
  const durations = seventeenFiles(OUR);
  const match = matchRemote({
    products: [PRODUCT],
    remote: REMOTE,
    totalSeconds: OUR,
    fileDurations: durations,
    narrator: "David Horovitch",
  });
  assert.ok(match);
  const swapped = durations.slice();
  const held = swapped[3];
  swapped[3] = swapped[6];
  swapped[6] = held;
  const hop = 0.1;
  const written = resolveWrittenChapters({
    found: match.chapters,
    fileTitles: numberedTitles(17),
    fileDurations: swapped,
    decodedSeconds: OUR,
    runtimeLengthMs: RUNTIME_MS,
    introMs: INTRO_MS,
    outroMs: OUTRO_MS,
    db: new Float32Array(Math.ceil(OUR / hop)).fill(-18),
    hopSeconds: hop,
  });
  assert.equal(written.source, "files");
  assert.deepEqual(written.titles, numberedTitles(17));
  assert.equal(written.titles.length, 17);
  assert.equal(doneChapterNote("files"), DONE_FAILED);
  assert.equal(DONE_FAILED, "Chapter names didn't line up with your recording, so chapters are numbered Chapter 1, Chapter 2…");
});

test("one file missing is no match", () => {
  const durations = seventeenFiles(OUR).slice(1);
  const total = durations.reduce((sum, n) => sum + n, 0);
  assert.ok(OUR - total > 60);
  assert.equal(matchRemote({
    products: [PRODUCT],
    remote: REMOTE,
    totalSeconds: total,
    fileDurations: durations,
    narrator: "David Horovitch",
  }), null);
});

test("an Audible intro and outro shift the markers", () => {
  const stripped = RUNTIME_MS / 1000 - INTRO_MS / 1000 - OUTRO_MS / 1000;
  const match = matchRemote({
    products: [PRODUCT],
    remote: REMOTE,
    totalSeconds: stripped,
    fileDurations: [stripped],
    narrator: "David Horovitch",
  });
  assert.ok(match);
  assert.equal(match.shifted, true);
  assert.equal(match.chapters[0].title, "Opening Credits");
  assert.ok(Math.abs(match.chapters[0].startSeconds) < 1e-9);
  assert.equal(match.chapters[1].title, "Chapter One");
  assert.ok(Math.abs(match.chapters[1].startSeconds - 11) < 1e-6);
  assert.equal(match.chapters.length, 19);
});

test("a different narrator or runtime is no match", () => {
  const durations = seventeenFiles(OUR);
  const other = (asin: string, narrator: string, runtimeMin: number): RelayProduct => ({
    ...PRODUCT,
    asin,
    narrators: [narrator],
    runtimeMin,
  });
  assert.equal(selectEdition([
    other("A", "Simon Vance", PRODUCT.runtimeMin),
    other("B", "Kobna Holdbrook-Smith", PRODUCT.runtimeMin + 0.4),
  ], OUR, "David Horovitch"), null);
  assert.equal(matchRemote({
    products: [
      other("A", "Simon Vance", PRODUCT.runtimeMin),
      other("B", "Kobna Holdbrook-Smith", PRODUCT.runtimeMin + 0.4),
    ],
    remote: REMOTE,
    totalSeconds: OUR,
    fileDurations: durations,
    narrator: "David Horovitch",
  }), null);
  assert.equal(selectEdition([other("FAR", "David Horovitch", 100)], OUR, "David Horovitch"), null);
  assert.equal(matchRemote({
    products: [other("FAR", "David Horovitch", 100)],
    remote: REMOTE,
    totalSeconds: OUR,
    fileDurations: durations,
    narrator: "David Horovitch",
  }), null);
});

test("relay down, timeout, 429, and offline leave the book as it is", async () => {
  const opts = {
    title: "The Buried Giant",
    author: "Kazuo Ishiguro",
    narrator: "David Horovitch",
    totalSeconds: OUR,
    fileDurations: seventeenFiles(OUR),
  };
  assert.equal(await lookupChapters({ ...opts, fetchImpl: async () => { throw new Error("down"); } }), null);
  assert.equal(await lookupChapters({ ...opts, fetchImpl: async () => new Response("no", { status: 429 }) }), null);
  const started = Date.now();
  assert.equal(await lookupChapters({
    ...opts,
    timeoutMs: 40,
    fetchImpl: () => new Promise<Response>(() => undefined),
  }), null);
  assert.ok(Date.now() - started < 2000);

  let settled = false;
  const pending = lookupChapters({
    ...opts,
    timeoutMs: 30,
    fetchImpl: () => new Promise<Response>(() => undefined),
  }).then((match) => {
    settled = true;
    return match;
  });
  const plan = planForEncode([{ fileIndex: 0, title: "Chapter 1" }], null, null);
  assert.equal(plan.found, undefined);
  assert.equal(settled, false);
  assert.equal(await pending, null);

  const previous = Object.getOwnPropertyDescriptor(globalThis.navigator, "onLine");
  Object.defineProperty(globalThis.navigator, "onLine", { configurable: true, get: () => false });
  try {
    let called = 0;
    const match = await lookupChapters({
      ...opts,
      fetchImpl: async () => {
        called += 1;
        return new Response("{}", { status: 200 });
      },
    });
    assert.equal(match, null);
    assert.equal(called, 0);
  } finally {
    delete (navigator as { onLine?: boolean }).onLine;
    if (previous) Object.defineProperty(globalThis.navigator, "onLine", previous);
  }

  const found = await lookupChapters({
    ...opts,
    fetchImpl: async (input) => {
      const url = String(input);
      if (url.includes("api.audnex.us")) return Response.json(REMOTE);
      assert.match(url, /q=The%20Buried%20Giant%20Kazuo%20Ishiguro/);
      assert.match(url, /region=us/);
      return Response.json({ products: [PRODUCT] });
    },
  });
  assert.equal(found?.chapters.length, 19);
  assert.equal(found?.chapters[1].title, "Chapter One");
});

test("a typed name is kept, Use Chapter 1 reverts, and Undo restores it", () => {
  const durations = seventeenFiles(OUR);
  const match = matchRemote({
    products: [PRODUCT],
    remote: REMOTE,
    totalSeconds: OUR,
    fileDurations: durations,
    narrator: "David Horovitch",
  });
  assert.ok(match);
  assert.equal(applyLookupTitles(["Chapter 1"], ["Opening Credits"], [true]), null);

  let session = applyMatch(emptyLookup(), match, false);
  assert.equal(session.status, "found");
  assert.equal(session.titles?.[1], "Chapter One");
  session = noteEdited(session, 1, "The opening I typed");
  const prior = session.titles?.slice();
  session = { ...session, status: "looking" };
  session = applyMatch(session, {
    ...match,
    chapters: match.chapters.map((chapter) => ({ ...chapter, title: "Replaced" })),
  }, false);
  assert.equal(session.titles?.[1], "The opening I typed");

  session = revertToNumbered({ ...session, status: "found" });
  assert.equal(session.status, "reverted");
  assert.equal(session.titles, null);
  assert.deepEqual(session.undo, prior);
  session = undoRevert(session);
  assert.equal(session.status, "found");
  assert.deepEqual(session.titles, prior);

  const stitching = applyMatch({ ...emptyLookup(), status: "looking" }, match, true);
  assert.equal(stitching.titles, null);
  assert.equal(stitching.status, "idle");

  const typedFirst = applyMatch({ ...noteEdited(emptyLookup(), -1, ""), status: "looking" }, match, false);
  assert.equal(typedFirst.titles, null);

  const plan = planForEncode(
    durations.map((_, index) => ({ fileIndex: index, title: `Chapter ${index + 1}` })),
    match,
    prior ?? null,
  );
  assert.equal(plan.chapters[1].title, "Chapter 2");
  assert.equal(plan.found?.chapters[1].title, "The opening I typed");
  assert.equal(plan.found?.chapters[0].title, "Opening Credits");
  assert.equal(USE_NUMBERED, "Convert to Numbered Chapters");
  assert.equal(shouldLookup({ phase: "making", title: "The Buried Giant", author: "Kazuo Ishiguro", titles: ["Chapter 1"], edited: false, suppressed: false }), false);
  assert.equal(shouldLookup({ phase: "ready", title: "The Buried Giant", author: "", titles: ["Chapter 1"], edited: false, suppressed: false }), true);
  assert.equal(shouldLookup({ phase: "ready", title: "The Buried Giant", author: "Kazuo Ishiguro", titles: ["Chapter 1"], edited: true, suppressed: false }), false);
  assert.equal(shouldLookup({ phase: "ready", title: "The Buried Giant", author: "Kazuo Ishiguro", titles: ["Part I"], edited: false, suppressed: false }), false);
  assert.equal(shouldLookup({ phase: "ready", title: "The Buried Giant", author: "Kazuo Ishiguro", titles: ["Chapter 1", "2"], edited: false, suppressed: false }), true);
  assert.equal(isGenericTitle("01"), true);
  assert.equal(isGenericTitle("Part I"), false);
  assert.equal(lookupLine(null, true), "Looking up chapter names…");
  assert.equal(lookupLine(null, false), "");
  assert.equal(doneChapterNote(undefined), "");
});

test("the page has no lookup footer; the privacy bullets still say it", () => {
  const src = fs.readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  assert.equal(src.includes("Your audio never leaves your device. Only the title and author are looked up online."), false);
  assert.equal(src.includes('className="foot"'), false);
  assert.match(src, /<li>Files never leave your device\.<\/li>/);
  assert.match(src, /<li>No accounts, no tracking, no analytics\.<\/li>/);
  assert.match(src, /<li>Recent books are saved only in this browser\.<\/li>/);
  assert.match(src, /<li>Clear them anytime from Recent books\.<\/li>/);
  assert.match(src, /<li>Only the title and author are sent online, to find chapter names and a cover\. Your audio never leaves this device\.<\/li>/);
});
