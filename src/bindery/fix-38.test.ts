import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { resolveWrittenChapters } from "../../packages/engine/src/silence.ts";
import { chapterStatsLine } from "./format.ts";
import {
  applyMatch,
  chapterIsWholeFile,
  emptyLookup,
  foldShortChapters,
  matchRemote,
  planForEncode,
  withoutChapterMarker,
  type LookupSession,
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
const OUR = 42520.48;

const REMOTE: RemoteChapters = {
  runtimeLengthMs: RUNTIME_MS,
  brandIntroDurationMs: 1904,
  brandOutroDurationMs: 4969,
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

function lengths(starts: readonly number[], total: number): number[] {
  return starts.map((start, index) => (index + 1 < starts.length ? starts[index + 1] : total) - start);
}

function buriedSession(): { session: LookupSession; durations: number[] } {
  const durations = seventeenFiles(OUR);
  const match = matchRemote({
    products: [PRODUCT],
    remote: REMOTE,
    totalSeconds: OUR,
    fileDurations: durations,
    narrator: "David Horovitch",
  });
  assert.ok(match);
  assert.equal(match.chapters.length, 19);
  assert.equal(match.shifted, false);
  const session = applyMatch(emptyLookup(), match, false);
  assert.equal(session.status, "found");
  assert.equal(session.titles?.length, 19);
  return { session, durations };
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

test("Buried Giant: removing Opening Credits drops the marker, not the file", () => {
  const { session, durations } = buriedSession();
  const starts = session.match!.chapters.map((chapter) => chapter.startSeconds);
  assert.equal(chapterIsWholeFile(durations, starts, 0, OUR), false);
  assert.equal(session.titles?.[0], "Opening Credits");
  const beforeStats = chapterStatsLine(19, OUR, 340_000_000);
  assert.match(beforeStats, /19 chapters · 11h 48m · /);

  const next = withoutChapterMarker(session, 0);
  assert.notEqual(next, session);
  assert.equal(next.status, "found");
  assert.equal(next.failure, null);
  assert.equal(next.titles?.length, 18);
  assert.equal(next.match?.chapters.length, 18);
  assert.equal(next.titles?.[0], "Chapter One");
  assert.equal(next.match?.chapters[0].title, "Chapter One");
  assert.equal(next.match?.chapters[0].startSeconds, 0);
  assert.equal(next.titles?.includes("Opening Credits"), false);
  assert.equal(next.titles?.[1], "Chapter Two");
  assert.ok(next.titles?.includes("End Credits"));
  assert.equal(durations.length, 17);
  assert.ok(Math.abs(durations.reduce((sum, n) => sum + n, 0) - OUR) < 1e-6);
  const afterStats = chapterStatsLine(next.titles!.length, OUR, 340_000_000);
  assert.match(afterStats, /18 chapters · 11h 48m · /);
  assert.equal(afterStats.split(" · ").slice(1).join(" · "), beforeStats.split(" · ").slice(1).join(" · "));

  const plan = planForEncode(
    durations.map((_, index) => ({ fileIndex: index, title: `Chapter ${index + 1}` })),
    next.match,
    next.titles,
  );
  assert.equal(plan.found?.chapters.length, 18);
  assert.equal(plan.found?.chapters[0].title, "Chapter One");
  assert.equal(plan.found?.chapters[0].startSeconds, 0);
  const hop = 0.1;
  const written = resolveWrittenChapters({
    found: plan.found!.chapters,
    fileTitles: durations.map((_, index) => `Chapter ${index + 1}`),
    fileDurations: durations,
    decodedSeconds: OUR,
    runtimeLengthMs: plan.found!.runtimeLengthMs,
    introMs: plan.found!.brandIntroDurationMs,
    outroMs: plan.found!.brandOutroDurationMs,
    db: pauses(OUR, hop, plan.found!.chapters.map((chapter) => chapter.startSeconds)),
    hopSeconds: hop,
  });
  assert.equal(written.source, "lookup");
  assert.equal(written.titles.length, 18);
  assert.equal(written.titles[0], "Chapter One");
  assert.ok(Math.abs(written.startSeconds[0]) < 1e-6);
  const covered = OUR - written.startSeconds[0];
  assert.ok(Math.abs(covered - OUR) < 1e-6);
});

test("removing End Credits lets Chapter Seventeen run to the end of the book", () => {
  const { session, durations } = buriedSession();
  const starts = session.match!.chapters.map((chapter) => chapter.startSeconds);
  const endIndex = starts.length - 1;
  assert.equal(session.titles?.[endIndex], "End Credits");
  assert.equal(chapterIsWholeFile(durations, starts, endIndex, OUR), false);
  const seventeen = starts[endIndex - 1];
  const next = withoutChapterMarker(session, endIndex);
  assert.equal(next.titles?.length, 18);
  assert.equal(next.titles?.at(-1), "Chapter Seventeen");
  assert.equal(next.match?.chapters.at(-1)?.title, "Chapter Seventeen");
  assert.ok(Math.abs((next.match?.chapters.at(-1)?.startSeconds ?? -1) - seventeen) < 1e-6);
  const end = OUR;
  const run = end - (next.match?.chapters.at(-1)?.startSeconds ?? 0);
  const previousRun = starts[endIndex] - seventeen;
  const removed = OUR - starts[endIndex];
  assert.ok(Math.abs(run - (previousRun + removed)) < 1e-6);
  assert.ok(Math.abs((next.match?.chapters.at(-1)?.startSeconds ?? 0) + run - OUR) < 1e-6);
});

test("removing a middle marker gives its audio to the previous chapter", () => {
  const { session, durations } = buriedSession();
  const starts = session.match!.chapters.map((chapter) => chapter.startSeconds);
  const index = session.titles!.indexOf("Chapter One");
  assert.ok(index > 0);
  assert.equal(chapterIsWholeFile(durations, starts, index, OUR), false);
  const before = lengths(starts, OUR);
  const next = withoutChapterMarker(session, index);
  const afterStarts = next.match!.chapters.map((chapter) => chapter.startSeconds);
  const after = lengths(afterStarts, OUR);
  assert.equal(next.titles?.[index - 1], "Opening Credits");
  assert.equal(next.titles?.includes("Chapter One"), false);
  assert.ok(Math.abs(after[index - 1] - (before[index - 1] + before[index])) < 1e-6);
  assert.equal(durations.length, 17);

  const seventeen = session.titles!.indexOf("Chapter Seventeen");
  assert.equal(chapterIsWholeFile(durations, starts, seventeen, OUR), false);
  const seventeenGone = withoutChapterMarker(session, seventeen);
  const grown = lengths(seventeenGone.match!.chapters.map((chapter) => chapter.startSeconds), OUR);
  const previous = seventeen - 1;
  assert.equal(seventeenGone.titles?.[previous], session.titles?.[previous]);
  assert.ok(Math.abs(grown[previous] - (before[previous] + before[seventeen])) < 1e-6);
});

test("a one-file row is still a file, and a tier-2b slice is still a marker", () => {
  const durations = [120, 180, 240];
  const total = 540;
  const aligned = [0, 120, 300];
  assert.deepEqual(aligned.map((_, index) => chapterIsWholeFile(durations, aligned, index, total)), [true, true, true]);

  const slices = [0, 40, 90];
  assert.deepEqual(slices.map((_, index) => chapterIsWholeFile([120], slices, index, 120)), [false, false, false]);
  const session = applyMatch(emptyLookup(), {
    asin: "B001",
    title: "Slice",
    narrator: "",
    runtimeLengthMs: 120_000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    shifted: false,
    fileCount: 1,
    chapters: [
      { title: "One", startSeconds: 0 },
      { title: "Two", startSeconds: 40 },
      { title: "Three", startSeconds: 90 },
    ],
    region: "us",
  }, false);
  const removed = withoutChapterMarker(session, 1);
  assert.deepEqual(removed.titles, ["One", "Three"]);
  assert.deepEqual(removed.match?.chapters.map((chapter) => chapter.startSeconds), [0, 90]);
  assert.ok(Math.abs(lengths(removed.match!.chapters.map((chapter) => chapter.startSeconds), 120)[0] - 90) < 1e-9);

  const first = withoutChapterMarker(session, 0);
  assert.equal(first.titles?.[0], "Two");
  assert.equal(first.match?.chapters[0].startSeconds, 0);
  assert.ok(Math.abs(lengths(first.match!.chapters.map((chapter) => chapter.startSeconds), 120)[0] - 90) < 1e-9);
});

test("undo of a marker removal restores the previous names, and the page says so", () => {
  const { session } = buriedSession();
  const names = session.titles?.slice();
  const starts = session.match?.chapters.map((chapter) => chapter.startSeconds);
  const next = withoutChapterMarker(session, 0);
  assert.equal(next.titles?.length, 18);
  assert.deepEqual(session.titles, names);
  assert.deepEqual(session.match?.chapters.map((chapter) => chapter.startSeconds), starts);
  assert.equal(session.titles?.[0], "Opening Credits");

  const app = fs.readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  assert.match(app, /Chapter marker removed\. <button type="button" className="text-btn" onClick=\{undoRemove\}>Undo<\/button>/);
  assert.match(app, /Removed\. <button type="button" className="text-btn" onClick=\{undoRemove\}>Undo<\/button>/);
  assert.match(app, /<button type="button" className="undo-chip" aria-label="Undo start over" onClick=\{undoClear\}>/);
  assert.equal(app.includes("Cleared. <button"), false);
  assert.match(app, /aria-label=\{marker \? `Remove chapter marker \$\{index \+ 1\}` : `Remove chapter \$\{index \+ 1\}`\}/);
  const remove = app.slice(app.indexOf("function removeFoundChapter"), app.indexOf("function startOver"));
  assert.match(remove, /chapterIsWholeFile/);
  assert.match(remove, /withoutChapterMarker/);
  assert.match(remove, /removeFileChapter/);
  assert.match(remove, /setLive\("Chapter marker removed\."\)/);
  const undo = app.slice(app.indexOf("function undoRemove"), app.indexOf("function removeFileChapter"));
  assert.match(undo, /pending\.kind === "marker"/);
  assert.match(undo, /setLookup\(pending\.lookup\)/);
});
