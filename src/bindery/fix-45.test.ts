import assert from "node:assert/strict";
import test from "node:test";
import type { InspectResult } from "../../packages/engine/src/inspect.ts";
import { suggestBook } from "../../packages/engine/src/plan.ts";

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

async function book(paths: string[], tags?: InspectResult["tags"]) {
  return suggestBook(paths, paths.map(() => inspection(tags)), []);
}

test("disc and wrapper folders do not become the book title", async () => {
  const discs = await book([
    "w2_cds/The Hobbit - J.R.R. Tolkien/CD2/01.mp3",
    "w2_cds/The Hobbit - J.R.R. Tolkien/CD1/03.mp3",
    "w2_cds/The Hobbit - J.R.R. Tolkien/CD1/01.mp3",
  ]);
  assert.equal(discs.metadata.title, "The Hobbit");
  assert.equal(discs.metadata.author, "J.R.R. Tolkien");
  assert.deepEqual(discs.plan.chapters.map((chapter) => [
    "w2_cds/The Hobbit - J.R.R. Tolkien/CD2/01.mp3",
    "w2_cds/The Hobbit - J.R.R. Tolkien/CD1/03.mp3",
    "w2_cds/The Hobbit - J.R.R. Tolkien/CD1/01.mp3",
  ][chapter.fileIndex]), [
    "w2_cds/The Hobbit - J.R.R. Tolkien/CD1/01.mp3",
    "w2_cds/The Hobbit - J.R.R. Tolkien/CD1/03.mp3",
    "w2_cds/The Hobbit - J.R.R. Tolkien/CD2/01.mp3",
  ]);

  const deep = await book(["w3_deep/Audiobooks/Tolkien/The Hobbit/CD1/01.mp3"]);
  assert.equal(deep.metadata.title, "The Hobbit");
  assert.equal(deep.metadata.author, "");

  const mp3 = await book(["w4_mp3/The Hobbit - J.R.R. Tolkien/MP3/01.mp3"]);
  assert.equal(mp3.metadata.title, "The Hobbit");
  assert.equal(mp3.metadata.author, "J.R.R. Tolkien");

  const downloads = await book(["Downloads/The Hobbit - J.R.R. Tolkien/01.mp3"]);
  assert.equal(downloads.metadata.title, "The Hobbit");
  assert.equal(downloads.metadata.author, "J.R.R. Tolkien");

  const audiobooks = await book(["Audiobooks/The Hobbit - J.R.R. Tolkien/01.mp3"]);
  assert.equal(audiobooks.metadata.title, "The Hobbit");
  assert.equal(audiobooks.metadata.author, "J.R.R. Tolkien");

  const doubled = await book(["The Hobbit/The Hobbit/01.mp3"]);
  assert.equal(doubled.metadata.title, "The Hobbit");
  assert.equal(doubled.metadata.author, "");

  const onlyDisc = await book(["CD1/01.mp3"]);
  assert.equal(onlyDisc.metadata.title, "");
  assert.equal(onlyDisc.metadata.author, "");

  const tagged = await book(
    ["MP3/01.mp3", "MP3/02.mp3"],
    { version: "2.3.0", size: 10, pictures: [], title: "The Silmarillion", artist: "J.R.R. Tolkien" },
  );
  assert.equal(tagged.metadata.title, "The Silmarillion");
  assert.equal(tagged.metadata.author, "J.R.R. Tolkien");
});
