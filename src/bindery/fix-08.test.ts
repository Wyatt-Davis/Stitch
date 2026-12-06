import assert from "node:assert/strict";
import test from "node:test";
import type { InspectResult } from "../../packages/engine/src/inspect.ts";
import { suggestBook } from "../../packages/engine/src/plan.ts";
import { isFolderFile } from "./files.ts";

function inspection(): InspectResult {
  return {
    rejected: false,
    durationEstimate: 12,
    expectedDurationSeconds: 12,
    tags: null,
    mpeg: null,
    size: 1000,
    ms: 1,
  };
}

async function titlesOf(names: string[]): Promise<string[]> {
  const sug = await suggestBook(names, names.map(() => inspection()), []);
  return sug.plan.chapters.map((chapter) => chapter.title);
}

test("Chapter N of 17 keeps Chapter 1, 2, 3, 9, 10, 11, 17 in that order", async () => {
  const nums = [17, 2, 10, 1, 11, 9, 3];
  const names = nums.map((n) => `Chapter ${n} of 17.mp3`);
  assert.deepEqual(await titlesOf(names), [1, 2, 3, 9, 10, 11, 17].map((n) => `Chapter ${n}`));
});

test("the zeros set gets one title rule", async () => {
  const names = ["0.mp3", "00.mp3", "000.mp3", "1.mp3", "01.mp3", "001.mp3", "2.mp3", "0010.mp3"];
  const titles = await titlesOf(names);
  assert.deepEqual(titles, titles.map((_, i) => `Chapter ${i + 1}`));
  assert.equal(titles.includes("0010"), false);
});

test("Prologue comes first and Epilogue last", async () => {
  const names = [
    "Epilogue.mp3",
    "Zebra.mp3",
    "Opening Credits.mp3",
    "Credits.mp3",
    "Intro.mp3",
    "Outro.mp3",
    "Preface.mp3",
    "Afterword.mp3",
    "Aardvark.mp3",
    "Prologue.mp3",
    "End Credits.mp3",
    "Introduction.mp3",
    "Foreword.mp3",
    "Acknowledgments.mp3",
  ];
  const sug = await suggestBook(names, names.map(() => inspection()), []);
  const ordered = sug.plan.chapters.map((chapter) => names[chapter.fileIndex]);
  assert.deepEqual(ordered, [
    "Foreword.mp3",
    "Intro.mp3",
    "Introduction.mp3",
    "Opening Credits.mp3",
    "Preface.mp3",
    "Prologue.mp3",
    "Aardvark.mp3",
    "Zebra.mp3",
    "Acknowledgments.mp3",
    "Afterword.mp3",
    "Credits.mp3",
    "End Credits.mp3",
    "Epilogue.mp3",
    "Outro.mp3",
  ]);
  assert.ok(ordered.indexOf("Prologue.mp3") < ordered.indexOf("Aardvark.mp3"));
  assert.ok(ordered.indexOf("Epilogue.mp3") > ordered.indexOf("Zebra.mp3"));
});

test("a backslash in a filename is not a folder separator", async () => {
  const bare = "06 back\\slash.mp3";
  const nested = "folder/06 back\\slash.mp3";
  assert.equal(isFolderFile(bare), false);
  assert.deepEqual(await titlesOf([bare]), ["back\\slash"]);
  assert.deepEqual(await titlesOf([nested]), ["back\\slash"]);
});
