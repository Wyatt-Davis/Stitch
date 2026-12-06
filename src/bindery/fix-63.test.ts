import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  alignLooseChapters,
  lookupBook,
  NORMAL_SNAP,
  RELAXED_SNAP,
  type LookupMatch,
  type RelayProduct,
  type RemoteChapter,
  type RemoteChapters,
} from "./lookup.ts";
import type { PausePoint } from "./pauses.ts";

const BOOK = "Sample Book";
const AUTHOR = "Ada Author";

interface PauseSet {
  totalSeconds: number;
  truthStarts?: number[];
  pauses: PausePoint[];
}

const cleanNarration = JSON.parse(readFileSync(new URL("../../attachments/clean-narration.json", import.meta.url), "utf8")) as {
  edition: { runtimeLengthMs: number; chapters: RemoteChapter[] };
  clean_gap14: PauseSet;
  clean_gap18: PauseSet;
  busy_gap3: PauseSet;
};
const countMatch = JSON.parse(readFileSync(new URL("../../attachments/count-match.json", import.meta.url), "utf8")) as {
  donor8: { runtimeLengthMs: number; chapters: RemoteChapter[] };
  clean_gap25: PauseSet;
};

interface Edition {
  asin: string;
  region: "us" | "uk" | "ca" | "au";
  runtimeSec: number;
  narrator: string;
  chapters: RemoteChapter[];
}

function mulberry(seed0: number) {
  let seed = seed0 >>> 0;
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function filesOf(total: number, count = 10): number[] {
  return Array.from({ length: count }, () => total / count);
}

function remoteOf(chapters: readonly RemoteChapter[], runtimeSec: number): RemoteChapters {
  return {
    runtimeLengthMs: Math.round(runtimeSec * 1000),
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: chapters.map((chapter) => ({ ...chapter })),
  };
}

function randomProps(count: number, random: () => number): number[] {
  return Array.from({ length: count }, () => 0.04 + random() * 0.92).sort((a, b) => a - b);
}

function titledChapters(props: readonly number[], runtimeSec: number, titles: readonly string[]): RemoteChapter[] {
  return titles.map((title, index) => ({
    title,
    startOffsetMs: Math.round((props[index] ?? 0) * runtimeSec * 1000),
    lengthMs: 60_000,
  }));
}

function partTitles(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `Part ${index}: Section Title ${String.fromCharCode(65 + index)}`);
}

function withCredits(body: readonly RemoteChapter[], runtimeSec: number): RemoteChapter[] {
  return [
    { title: "Opening Credits", startOffsetMs: 0, lengthMs: 8_000 },
    ...body.map((chapter) => ({ ...chapter })),
    { title: "End Credits", startOffsetMs: Math.max(0, Math.round(runtimeSec * 1000) - 8_000), lengthMs: 8_000 },
  ];
}

function product(edition: Edition): RelayProduct {
  return {
    asin: edition.asin,
    title: BOOK,
    authors: [AUTHOR],
    narrators: [edition.narrator],
    runtimeMin: edition.runtimeSec / 60,
  };
}

function fetchOf(editions: readonly Edition[]) {
  return async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
    if (url.hostname.includes("audnex")) {
      const edition = editions.find((item) => url.pathname.includes(item.asin)) ?? editions[0];
      return Response.json(remoteOf(edition.chapters, edition.runtimeSec));
    }
    const region = url.searchParams.get("region");
    return Response.json({ products: editions.filter((item) => item.region === region).map(product) });
  };
}

function timingPlaced(match: LookupMatch | null | undefined): boolean {
  return Boolean(match?.placedAtPauses && !match.countMatched);
}

async function lookup(editions: readonly Edition[], pauses: readonly PausePoint[], total: number) {
  return lookupBook({
    title: BOOK,
    author: AUTHOR,
    totalSeconds: total,
    fileDurations: filesOf(total),
    sources: true,
    detectPauses: async () => ({ pauses: pauses.map((pause) => ({ ...pause })), decodedSeconds: 1 }),
    fetchImpl: fetchOf(editions),
  });
}

function place(set: PauseSet, chapters: readonly RemoteChapter[], runtimeSec: number, gate = NORMAL_SNAP) {
  return alignLooseChapters({
    remote: remoteOf(chapters, runtimeSec),
    totalSeconds: set.totalSeconds,
    fileDurations: filesOf(set.totalSeconds),
    pauses: set.pauses,
    gate,
  });
}

function medianDelta(left: readonly number[], right: readonly number[]): number {
  const deltas = left.map((value, index) => Math.abs(value - right[index])).sort((a, b) => a - b);
  const mid = Math.floor(deltas.length / 2);
  return deltas.length % 2 === 1 ? deltas[mid] : (deltas[mid - 1] + deltas[mid]) / 2;
}

function truthProps(set: PauseSet): number[] {
  const starts = set.truthStarts?.[0] === 0 ? set.truthStarts : [0, ...(set.truthStarts ?? [])];
  return starts.map((start) => start / set.totalSeconds);
}

test("busy random editions almost never keep a timing placement", { timeout: 180_000 }, async () => {
  const busy = cleanNarration.busy_gap3;
  const total = busy.totalSeconds;
  let timing = 0;
  for (let seed = 1; seed <= 200; seed += 1) {
    const random = mulberry(seed);
    const descriptiveRuntime = total * 1.02;
    const genericRuntimes = [0.94, 0.98, 1.08];
    const regions = ["uk", "ca", "au"] as const;
    const editions: Edition[] = [
      {
        asin: "B00DESCR01",
        region: "us",
        runtimeSec: descriptiveRuntime,
        narrator: "Narrator A",
        chapters: withCredits(titledChapters(randomProps(8, random), descriptiveRuntime, partTitles(8)), descriptiveRuntime),
      },
      ...regions.map((region, index) => {
        const runtimeSec = total * genericRuntimes[index];
        return {
          asin: `B00GENRIC${index + 1}`,
          region,
          runtimeSec,
          narrator: "Narrator B",
          chapters: titledChapters(randomProps(8, random), runtimeSec, Array.from({ length: 8 }, (_, row) => `Chapter ${row + 1}`)),
        } satisfies Edition;
      }),
    ];
    const found = await lookup(editions, busy.pauses, total);
    if (timingPlaced(found.match)) timing += 1;
  }
  assert.ok(timing / 200 <= 0.01, `timing ${timing}/200`);
});

test("busy narration keeps a true placement when the editions agree", async () => {
  const busy = cleanNarration.busy_gap3;
  const total = busy.totalSeconds;
  const props = truthProps(busy);
  const titles = partTitles(props.length);
  const editions: Edition[] = [
    {
      asin: "B00DESCR01",
      region: "us",
      runtimeSec: total * 1.01,
      narrator: "Narrator A",
      chapters: withCredits(titledChapters(props, total * 1.01, titles), total * 1.01),
    },
    ...(["uk", "ca", "au"] as const).map((region, index) => {
      const runtimeSec = total * (0.97 + index * 0.02);
      return {
        asin: `B00GENRIC${index + 1}`,
        region,
        runtimeSec,
        narrator: "Narrator B",
        chapters: titledChapters(props, runtimeSec, Array.from({ length: props.length }, (_, row) => `Chapter ${row + 1}`)),
      } satisfies Edition;
    }),
  ];
  const found = await lookup(editions, busy.pauses, total);
  assert.equal(found.failure, null);
  assert.equal(timingPlaced(found.match), true);
  assert.equal(found.match?.countMatched, undefined);
  assert.equal(found.match?.asin, "B00DESCR01");
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), titles);
  const expected = place(busy, editions[0].chapters, editions[0].runtimeSec);
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.startSeconds), expected?.map((chapter) => chapter.startSeconds));
  assert.equal(found.match?.chapters[0]?.startSeconds, 0);
});

test("clean narration with real editions matches the timing gate", async () => {
  const edition = cleanNarration.edition;
  const runtimeSec = edition.runtimeLengthMs / 1000;
  const sets = [cleanNarration.clean_gap14, cleanNarration.clean_gap18, countMatch.clean_gap25];
  for (const set of sets) {
    const alone: Edition = {
      asin: "B00REAL001",
      region: "us",
      runtimeSec,
      narrator: "Narrator A",
      chapters: edition.chapters,
    };
    const copyRuntime = runtimeSec * 1.01;
    const body = edition.chapters.filter((chapter) => !/credits$/i.test(chapter.title));
    const props = body.map((chapter) => chapter.startOffsetMs / edition.runtimeLengthMs);
    const copy: Edition = {
      asin: "B00REAL002",
      region: "uk",
      runtimeSec: copyRuntime,
      narrator: "Narrator B",
      chapters: edition.chapters.map((chapter) => {
        const index = body.indexOf(chapter);
        if (index < 0) return { ...chapter, startOffsetMs: Math.round(chapter.startOffsetMs * 1.01) };
        return { ...chapter, startOffsetMs: Math.round(props[index] * copyRuntime * 1000) };
      }),
    };
    const expected = place(set, edition.chapters, runtimeSec);
    assert.ok(expected);
    for (const editions of [[alone], [alone, copy]]) {
      const found = await lookup(editions, set.pauses, set.totalSeconds);
      assert.equal(timingPlaced(found.match), true);
      assert.equal(found.match?.countMatched, undefined);
      assert.deepEqual(found.match?.chapters.map((chapter) => chapter.startSeconds), expected.map((chapter) => chapter.startSeconds));
      assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), expected.map((chapter) => chapter.title));
    }
  }
});

test("one candidate edition is unchanged by the agreement rule", async () => {
  const busy = cleanNarration.busy_gap3;
  const total = busy.totalSeconds;
  const titles = partTitles(8);
  let accepted: { props: number[]; gate: typeof NORMAL_SNAP } | null = null;
  let rejected: number[] | null = null;
  for (let seed = 1; seed <= 400 && (!accepted || !rejected); seed += 1) {
    const props = randomProps(8, mulberry(seed));
    const chapters = titledChapters(props, total, titles);
    const strict = place(busy, chapters, total, NORMAL_SNAP);
    const relaxed = strict ? strict : place(busy, chapters, total, RELAXED_SNAP);
    if (relaxed && !accepted) accepted = { props, gate: strict ? NORMAL_SNAP : RELAXED_SNAP };
    if (!strict && !place(busy, chapters, total, RELAXED_SNAP) && !rejected) rejected = props;
  }
  assert.ok(accepted);
  assert.ok(rejected);
  const acceptedChapters = titledChapters(accepted.props, total, titles);
  const expected = place(busy, acceptedChapters, total, accepted.gate);
  const kept = await lookup([{
    asin: "B00ONLY001",
    region: "us",
    runtimeSec: total,
    narrator: "Narrator A",
    chapters: acceptedChapters,
  }], busy.pauses, total);
  assert.equal(timingPlaced(kept.match), true);
  assert.deepEqual(kept.match?.chapters, expected);
  const dropped = await lookup([{
    asin: "B00ONLY001",
    region: "us",
    runtimeSec: total,
    narrator: "Narrator A",
    chapters: titledChapters(rejected, total, titles),
  }], busy.pauses, total);
  assert.equal(timingPlaced(dropped.match), false);
});

test("a random edition that passes the gate is dropped when the others agree", async () => {
  const busy = cleanNarration.busy_gap3;
  const total = busy.totalSeconds;
  const truth = truthProps(busy);
  const randomTitles = Array.from({ length: 8 }, (_, index) => `Lane ${index + 1}: North Hall`);
  let props: number[] | null = null;
  for (let seed = 1; seed <= 2000 && !props; seed += 1) {
    const candidate = randomProps(8, mulberry(seed + 500));
    if (medianDelta(candidate, truth) <= 0.02) continue;
    const chapters = titledChapters(candidate, total, randomTitles);
    if (place(busy, chapters, total, NORMAL_SNAP) || place(busy, chapters, total, RELAXED_SNAP)) props = candidate;
  }
  assert.ok(props);
  const agreeTitles = partTitles(8);
  const editions: Edition[] = [
    {
      asin: "B00RANDOM1",
      region: "us",
      runtimeSec: total,
      narrator: "Narrator A",
      chapters: titledChapters(props, total, randomTitles),
    },
    ...(["uk", "ca", "au"] as const).map((region, index) => {
      const runtimeSec = total * (1.04 + index * 0.03);
      return {
        asin: index === 0 ? "B00AGREE01" : `B00AGREE0${index + 1}`,
        region,
        runtimeSec,
        narrator: "Narrator B",
        chapters: titledChapters(truth, runtimeSec, agreeTitles),
      } satisfies Edition;
    }),
  ];
  const found = await lookup(editions, busy.pauses, total);
  assert.equal(found.failure, null);
  assert.equal(timingPlaced(found.match), true);
  assert.equal(found.match?.asin, "B00AGREE01");
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), agreeTitles);
  assert.equal(found.match?.chapters.some((chapter) => chapter.title.startsWith("Lane ")), false);
  const expected = place(busy, editions[1].chapters, editions[1].runtimeSec);
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.startSeconds), expected?.map((chapter) => chapter.startSeconds));
});

test("count matching still places names when every edition's timing is random", async () => {
  const set = countMatch.clean_gap25.totalSeconds === cleanNarration.clean_gap14.totalSeconds
    ? cleanNarration.clean_gap14
    : cleanNarration.clean_gap14;
  const donor = countMatch.donor8;
  const total = set.totalSeconds;
  let chosen: RemoteChapter[][] | null = null;
  for (let seed = 1; seed <= 40 && !chosen; seed += 1) {
    const random = mulberry(seed + 900);
    const scrambled = [0, 1].map((copy) => {
      const bodyProps = randomProps(donor.chapters.filter((chapter) => !/credits$/i.test(chapter.title)).length, random);
      let cursor = 0;
      return donor.chapters.map((chapter) => {
        if (/credits$/i.test(chapter.title)) return { ...chapter };
        const start = bodyProps[cursor];
        cursor += 1;
        return { ...chapter, startOffsetMs: Math.round(start * total * 1000), lengthMs: 60_000 };
      });
    });
    const misses = scrambled.every((chapters) => !place(set, chapters, total, NORMAL_SNAP) && !place(set, chapters, total, RELAXED_SNAP));
    if (misses) chosen = scrambled;
  }
  assert.ok(chosen);
  const editions: Edition[] = [
    { asin: "B00COUNT01", region: "us", runtimeSec: total * 1.02, narrator: "Narrator A", chapters: chosen[0] },
    { asin: "B00COUNT02", region: "uk", runtimeSec: total * 1.08, narrator: "Narrator B", chapters: chosen[1] },
  ];
  const found = await lookup(editions, set.pauses, total);
  assert.equal(found.failure, null);
  assert.equal(found.match?.countMatched, true);
  assert.equal(timingPlaced(found.match), false);
  assert.equal(found.match?.chapters[0]?.title, "Opening Credits");
  assert.equal(found.match?.chapters[0]?.startSeconds, 0);
  assert.equal(found.match?.chapters[1]?.title, "Part 0: Section Title A");
  assert.equal(found.match?.chapters[1]?.startSeconds, 31.9);
});

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "node_modules" || name === "dist") continue;
      found.push(...sourceFiles(full));
      continue;
    }
    if (/\.(tsx|ts)$/.test(name) && !name.endsWith(".test.ts")) found.push(full);
  }
  return found;
}

test("app code has no title, author, narrator, or ASIN literals", () => {
  const source = sourceFiles(path.resolve(new URL("../../src", import.meta.url).pathname))
    .filter((file) => file.endsWith(`${path.sep}lookup.ts`) || file.endsWith(`${path.sep}app.tsx`))
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
  assert.equal(/\bB0[0-9A-Z]{8}\b/.test(source), false);
  assert.equal(/\b\d{9}[\dX]\b/.test(source), false);
  for (const literal of ["Buried Giant", "Ishiguro", "Remains of the Day", "Dune", "Frank Herbert", "Kazuo", "Dominic West", "Horovitch", "Nicholas Guy", "Gawain"]) {
    assert.equal(source.includes(literal), false, literal);
  }
});
