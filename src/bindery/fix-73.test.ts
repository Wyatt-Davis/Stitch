import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { resolveWrittenChapters, snapMarkers } from "../../packages/engine/src/silence.ts";

const fixture = JSON.parse(readFileSync(new URL("../../FIX-73-fixtures/real-slowhorses-written.json", import.meta.url), "utf8")) as {
  hopSeconds: number;
  frames: number;
  median: number;
  fileTitles: string[];
  fileDurations: number[];
  decodedSeconds: number;
  runtimeLengthMs: number;
  introMs: number;
  outroMs: number;
  found: { title: string; startSeconds: number }[];
  windows: { from: number; db: string }[];
};

/** The book's loudness: real frames near every chapter start, its median everywhere else. */
function bookDb(): Float32Array {
  const db = new Float32Array(fixture.frames).fill(fixture.median);
  for (const window of fixture.windows) {
    const bytes = Buffer.from(window.db, "base64");
    const levels = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length);
    db.set(Float32Array.from(levels), window.from);
  }
  return db;
}

function boundaries(): number[] {
  const out: number[] = [];
  let at = 0;
  for (const duration of fixture.fileDurations) {
    out.push(at);
    at += duration;
  }
  return out;
}

test("Slow Horses keeps its 23 Audible chapters when the book is written", () => {
  const written = resolveWrittenChapters({
    found: fixture.found,
    fileTitles: fixture.fileTitles,
    fileDurations: fixture.fileDurations,
    decodedSeconds: fixture.decodedSeconds,
    runtimeLengthMs: fixture.runtimeLengthMs,
    introMs: fixture.introMs,
    outroMs: fixture.outroMs,
    db: bookDb(),
    hopSeconds: fixture.hopSeconds,
  });
  assert.equal(written.source, "lookup");
  assert.equal(written.titles.length, 23);
  assert.deepEqual(written.titles, fixture.found.map((chapter) => chapter.title));
  written.startSeconds.forEach((start, index) => {
    assert.ok(Math.abs(start - fixture.found[index].startSeconds) <= 3, `${fixture.found[index].title} moved to ${start}`);
  });
});

test("every Slow Horses chapter start snaps, including the ones at the end of a 5 s pause", () => {
  const snap = snapMarkers({
    expected: fixture.found.map((chapter) => chapter.startSeconds),
    fileBoundaries: boundaries(),
    db: bookDb(),
    hopSeconds: fixture.hopSeconds,
  });
  assert.equal(snap.snapped.filter(Boolean).length, fixture.found.length);
});

test("a marker at the end of a long pause snaps to that pause", () => {
  // 60 s of speech at -20 dB with a 6 s silence from 30 s to 36 s; the page puts the chapter at 35.75 s.
  const db = new Float32Array(6000).fill(-20);
  db.fill(-80, 3000, 3600);
  const snap = snapMarkers({ expected: [0, 35.75], fileBoundaries: [0], db, hopSeconds: 0.01 });
  assert.deepEqual(snap.snapped, [true, true]);
  assert.ok(snap.starts[1] >= 30 && snap.starts[1] <= 36, `start ${snap.starts[1]}`);
});

test("a marker 3 s clear of any pause still does not snap", () => {
  const db = new Float32Array(6000).fill(-20);
  db.fill(-80, 3000, 3600);
  const snap = snapMarkers({ expected: [0, 39.5, 25], fileBoundaries: [0], db, hopSeconds: 0.01 });
  assert.equal(snap.snapped[1], false);
});
