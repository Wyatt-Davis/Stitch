import assert from "node:assert/strict";
import test from "node:test";
import type { InspectResult } from "../../packages/engine/src/inspect.ts";
import { suggestChapterTitles } from "../../packages/engine/src/ingest.ts";
import { suggestBook } from "../../packages/engine/src/plan.ts";

function inspection(title?: string): InspectResult {
  return {
    rejected: false,
    durationEstimate: 12,
    expectedDurationSeconds: 12,
    tags: title ? { version: "2.3.0", size: 10, title, pictures: [] } : null,
    mpeg: null,
    size: 1000,
    ms: 1,
  };
}

test("a missing chapter name falls back to Chapter N", () => {
  assert.deepEqual(
    suggestChapterTitles([undefined, "a1b2c3d4e5f67890", "01", ""]),
    ["Chapter 1", "Chapter 2", "Chapter 3", "Chapter 4"],
  );
  assert.deepEqual(
    suggestChapterTitles(["Buried Giant, The (02 of 17)", "Buried Giant, The (01 of 17)"], {
      bookTitles: ["Buried Giant, The", "The Buried Giant"],
    }),
    ["Chapter 2", "Chapter 1"],
  );
});

test("real Part names from tags and file names stay", async () => {
  assert.equal(suggestChapterTitles(["Part I"])[0], "Part I");
  assert.equal(suggestChapterTitles(["Part One"])[0], "Part One");
  assert.deepEqual(
    suggestChapterTitles(["Part (4 of 12)", "Part One"]),
    ["Part 4", "Part One"],
  );
  const names = ["Part I.mp3", "Part One.mp3", "Part 4.mp3"];
  const sug = await suggestBook(names, names.map(() => inspection()), []);
  assert.deepEqual(
    sug.plan.chapters.map((chapter) => chapter.title),
    ["Part 4", "Part I", "Part One"],
  );
  const tagged = await suggestBook(
    ["a.mp3", "b.mp3"],
    [inspection("Part I"), inspection("Part One")],
    [],
  );
  assert.deepEqual(
    tagged.plan.chapters.map((chapter) => chapter.title),
    ["Part I", "Part One"],
  );
});
