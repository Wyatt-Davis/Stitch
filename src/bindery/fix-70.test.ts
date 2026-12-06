import assert from "node:assert/strict";
import test from "node:test";
import { assignCredits } from "../../packages/engine/src/ingest.ts";
import { parseId3v2 } from "../../packages/engine/src/id3.ts";
import {
  lookupBook,
  lookupListingDetail,
  narratorAfterDrop,
  narratorAfterMatch,
  reconcileAuthor,
  type RemoteChapters,
} from "./lookup.ts";

function syncsafe(size: number): number[] {
  return [(size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f];
}

function textFrame(id: string, text: string, major: number): Uint8Array {
  const body = Uint8Array.from([0, ...new TextEncoder().encode(text)]);
  const size = major >= 4 ? syncsafe(body.length) : [(body.length >>> 24) & 255, (body.length >>> 16) & 255, (body.length >>> 8) & 255, body.length & 255];
  const header = Uint8Array.from([...id].map((char) => char.charCodeAt(0)).concat(size, [0, 0]));
  const frame = new Uint8Array(header.length + body.length);
  frame.set(header);
  frame.set(body, header.length);
  return frame;
}

function id3(major: number, frames: Uint8Array[]): Uint8Array {
  const body = frames.reduce((sum, frame) => sum + frame.length, 0);
  const bytes = new Uint8Array(10 + body);
  bytes.set(Uint8Array.from([0x49, 0x44, 0x33, major, 0, 0, ...syncsafe(body)]));
  let pos = 10;
  for (const frame of frames) {
    bytes.set(frame, pos);
    pos += frame.length;
  }
  return bytes;
}

function remote(runtime: number, titles: readonly string[]): RemoteChapters {
  const step = runtime / titles.length;
  return {
    runtimeLengthMs: Math.round(runtime * 1000),
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: titles.map((title, index) => ({
      title,
      startOffsetMs: Math.round(index * step * 1000),
      lengthMs: Math.round(step * 1000),
    })),
  };
}

function durationsFrom(titles: readonly string[], total: number): number[] {
  const step = total / titles.length;
  return titles.map(() => step);
}

test("tag rows split author and narrator", () => {
  const remains = assignCredits({ artist: "Kazuo Ishiguro/Simon Prebble" });
  assert.equal(remains.author, "Kazuo Ishiguro");
  assert.equal(remains.narrator, "Simon Prebble");

  const horses = assignCredits({ artist: "Mick Herron", composer: "Narrator..................Sean Barrett" });
  assert.equal(horses.author, "Mick Herron");
  assert.equal(horses.narrator, "Sean Barrett");

  const head = assignCredits({ albumArtist: "Paul Tremblay" });
  assert.equal(head.author, "Paul Tremblay");
  assert.equal(head.narrator, undefined);

  const labelled = assignCredits({ artist: "Neil Gaiman/Terry Pratchett", comment: "Read by Stephen Briggs" });
  assert.equal(labelled.author, "Neil Gaiman, Terry Pratchett");
  assert.equal(labelled.narrator, "Stephen Briggs");

  const shared = assignCredits({ artist: "Ada Writer/Bea Voice", comment: "Publisher note\nNarrator: Bea Voice" });
  assert.equal(shared.author, "Ada Writer");
  assert.equal(shared.narrator, "Bea Voice");

  const slash = assignCredits({ artist: "Jane Doe / John Roe" });
  assert.equal(slash.author, "Jane Doe");
  assert.equal(slash.narrator, "John Roe");

  const composer = assignCredits({ artist: "Kazuo Ishiguro", composer: "Read by: Simon Prebble" });
  assert.equal(composer.author, "Kazuo Ishiguro");
  assert.equal(composer.narrator, "Simon Prebble");

  const buried = assignCredits({ artist: "Ishiguro, Kazuo", albumArtist: "Horovitch, David (narrator)" });
  assert.equal(buried.author, "Kazuo Ishiguro");
  assert.equal(buried.narrator, "David Horovitch");
});

test("ID3 text frames keep every person", () => {
  const v24 = parseId3v2(id3(4, [textFrame("TPE1", "Neil Gaiman\0Terry Pratchett", 4)]));
  assert.deepEqual(v24?.artistValues, ["Neil Gaiman", "Terry Pratchett"]);
  const v23 = parseId3v2(id3(3, [textFrame("TPE1", "Jane Doe / John Roe", 3)]));
  assert.deepEqual(v23?.artistValues, ["Jane Doe", "John Roe"]);
  const readBy = parseId3v2(id3(3, [textFrame("TCOM", "Read by: Simon Prebble", 3)]));
  assert.equal(assignCredits({ composerValues: readBy?.composerValues, composer: readBy?.composer }).narrator, "Simon Prebble");
});

test("an online match reconciles a swapped author and fills a blank one", () => {
  assert.deepEqual(
    reconcileAuthor({
      author: "Simon Prebble",
      source: "tags",
      tagAuthor: "Simon Prebble",
      audibleAuthor: "",
      tagValues: ["Simon Prebble", "Kazuo Ishiguro"],
      matchAuthors: ["Kazuo Ishiguro"],
      matchNarrators: ["Simon Prebble"],
    }),
    { author: "Kazuo Ishiguro", source: "tags" },
  );
  assert.deepEqual(
    reconcileAuthor({
      author: "",
      source: "none",
      tagAuthor: "",
      audibleAuthor: "",
      tagValues: [],
      matchAuthors: ["Paul Tremblay"],
      matchNarrators: ["Joy Osmanski"],
    }),
    { author: "Paul Tremblay", source: "audible" },
  );
  assert.deepEqual(
    reconcileAuthor({
      author: "Jane Smith",
      source: "user",
      tagAuthor: "Paul Tremblay",
      audibleAuthor: "",
      tagValues: ["Paul Tremblay"],
      matchAuthors: ["Paul Tremblay"],
      matchNarrators: ["Joy Osmanski"],
    }),
    { author: "Jane Smith", source: "user" },
  );
});

test("a generic exact edition keeps its own titles when no named peer exists", async () => {
  const titles = ["Opening Credits", "Chapter 1", "Chapter 2", "End Credits"];
  const total = 400;
  const found = await lookupBook({
    title: "Sample Book",
    author: "Ada Author",
    totalSeconds: total,
    fileDurations: durationsFrom(titles, total),
    fileTitles: titles.map((_, index) => `Chapter ${index + 1}`),
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) return Response.json(remote(total, titles));
      return Response.json({
        products: [{ asin: "B00GENERIC1", title: "Sample Book", authors: ["Ada Author"], narrators: ["Ada Narrator", "Bea Narrator"], runtimeMin: total / 60 }],
      });
    },
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.breaksOnly, undefined);
  assert.equal(found.match?.listed, true);
  assert.equal(found.match?.asin, "B00GENERIC1");
  assert.equal(found.match?.narrator, "Ada Narrator, Bea Narrator");
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), titles);
});

test("two real file titles stay on a generic edition's breaks", async () => {
  const total = 200;
  const audible = ["Chapter 1", "Chapter 2"];
  const files = ["The Crossing", "The Return"];
  const found = await lookupBook({
    title: "Sample Book",
    author: "Ada Author",
    totalSeconds: total,
    fileDurations: [100, 100],
    fileTitles: files,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) return Response.json(remote(total, audible));
      return Response.json({
        products: [{ asin: "B00GENERIC1", title: "Sample Book", authors: ["Ada Author"], narrators: ["Ada Narrator"], runtimeMin: total / 60 }],
      });
    },
  });
  assert.equal(found.match?.breaksOnly, true);
  assert.equal(found.match?.listed, false);
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), files);
});

test("one file title never replaces a generic edition's own chapters", async () => {
  const titles = ["Opening Credits", "Chapter 1", "Chapter 2", "End Credits"];
  const total = 400;
  const found = await lookupBook({
    title: "Sample Book",
    author: "Ada Author",
    totalSeconds: total,
    fileDurations: [total],
    fileTitles: ["The Whole Novel"],
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) return Response.json(remote(total, titles));
      return Response.json({
        products: [{ asin: "B00GENERIC1", title: "Sample Book", authors: ["Ada Author"], narrators: ["Ada Narrator"], runtimeMin: total / 60 }],
      });
    },
  });
  assert.equal(found.match?.breaksOnly, undefined);
  assert.equal(found.match?.listed, true);
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), titles);
});

test("a generic Hoopla edition keeps its own titles and narrator", async () => {
  const found = await lookupBook({
    title: "Sample Book",
    author: "Ada Author",
    totalSeconds: 300,
    fileDurations: [300],
    sources: true,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) {
        return Response.json({
          editions: [{
            source: "hoopla",
            id: "99",
            url: "https://www.hoopladigital.com/title/99",
            title: "Sample Book",
            authors: ["Ada Author"],
            narrators: ["Hoopla Voice"],
            chapters: [
              { title: "Chapter 1", start: 0, duration: 100 },
              { title: "Chapter 2", start: 100, duration: 100 },
              { title: "Chapter 3", start: 200, duration: 100 },
            ],
          }],
        });
      }
      return Response.json({ products: [] });
    },
  });
  assert.equal(found.failure, null);
  assert.equal(found.match?.breaksOnly, undefined);
  assert.equal(found.match?.origin, "hoopla");
  assert.equal(found.match?.narrator, "Hoopla Voice");
  assert.deepEqual(found.match?.chapters.map((chapter) => chapter.title), ["Chapter 1", "Chapter 2", "Chapter 3"]);
});

test("an empty author matches one exact listing and rejects a close pair or a different title", async () => {
  const total = 80_000;
  const titles = ["Opening Credits", "Chapter 1", "End Credits"];
  const chapterBody = remote(total, titles);
  const search = (products: { asin: string; title: string; authors: string[]; narrators: string[]; runtimeMin: number; format?: string }[]) => lookupBook({
    title: "Sample Book",
    author: "",
    totalSeconds: total,
    fileDurations: durationsFrom(titles, total),
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) return Response.json(chapterBody);
      const query = url.searchParams.get("q") ?? "";
      assert.equal(query, "Sample Book");
      return Response.json({ products });
    },
  });
  const one = await search([{ asin: "B00ONE0001", title: "Sample Book", authors: ["Ada Author"], narrators: ["Ada Narrator"], runtimeMin: total / 60 }]);
  assert.equal(one.failure, null);
  assert.equal(one.match?.asin, "B00ONE0001");
  assert.deepEqual(one.match?.authors, ["Ada Author"]);
  assert.equal(one.match?.narrator, "Ada Narrator");
  assert.equal(one.match?.breaksOnly, undefined);
  assert.deepEqual(one.match?.chapters.map((chapter) => chapter.title), titles);

  const close = await search([
    { asin: "B00ONE0001", title: "Sample Book", authors: ["Ada Author"], narrators: ["Ada Narrator"], runtimeMin: total / 60 },
    { asin: "B00TWO0002", title: "Sample Book", authors: ["Bea Author"], narrators: ["Bea Narrator"], runtimeMin: (total + 40) / 60 },
  ]);
  assert.equal(close.match, null);
  assert.equal(close.failure, "none");

  const other = await search([{ asin: "B00OTHER01", title: "Other Book", authors: ["Ada Author"], narrators: ["Ada Narrator"], runtimeMin: total / 60 }]);
  assert.equal(other.match, null);
  assert.equal(other.failure, "none");

  const abridged = await search([{ asin: "B00SHORT01", title: "Sample Book", authors: ["Ada Author"], narrators: ["Ada Narrator"], runtimeMin: total / 60, format: "abridged" }]);
  assert.equal(abridged.match, null);
  assert.equal(abridged.failure, "none");
});

test("a pasted exact link fetches the narrator with the chapters", async () => {
  const urls: string[] = [];
  const found = await lookupListingDetail({
    input: "https://www.audible.com/pd/Sample/B0TEST0070",
    totalSeconds: 200,
    fileDurations: [100, 100],
    bookTitle: "Sample Book",
    fetchImpl: async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/chapters")) {
        return Response.json(remote(200, ["Chapter 1", "Chapter 2"]));
      }
      return Response.json({ narrators: [{ name: "Ada Narrator" }, { name: "Bea Narrator" }], authors: [{ name: "Ada Author" }] });
    },
  });
  assert.deepEqual(urls.map((url) => url.includes("/chapters")), [true, false]);
  assert.equal(found.ok, true);
  if (!found.ok) return;
  assert.equal(found.match.narrator, "Ada Narrator, Bea Narrator");
  assert.deepEqual(found.match.narrators, ["Ada Narrator", "Bea Narrator"]);
  assert.deepEqual(found.match.authors, ["Ada Author"]);

  const failed = await lookupListingDetail({
    input: "https://www.audible.com/pd/Sample/B0TEST0070",
    totalSeconds: 200,
    fileDurations: [100, 100],
    bookTitle: "Sample Book",
    fetchImpl: async (input) => {
      const url = String(input);
      if (url.includes("/chapters")) return Response.json(remote(200, ["Chapter 1", "Chapter 2"]));
      throw new Error("book down");
    },
  });
  assert.equal(failed.ok, true);
  if (!failed.ok) return;
  assert.equal(failed.match.narrator, "");
});

test("narrator autofill replaces tags and a drop restores them", () => {
  assert.deepEqual(narratorAfterMatch("tags", "Sean Barrett", "Ada Narrator, Bea Narrator"), { source: "audible", narrator: "Ada Narrator, Bea Narrator", open: true });
  assert.deepEqual(narratorAfterMatch("user", "Jane Smith", "Ada Narrator"), { source: "user", narrator: "Jane Smith", open: true });
  assert.deepEqual(narratorAfterMatch("tags", "Sean Barrett", ""), { source: "tags", narrator: "Sean Barrett", open: true });
  assert.deepEqual(narratorAfterDrop("audible", "Ada Narrator", "Sean Barrett"), { source: "tags", narrator: "Sean Barrett", open: true });
  assert.deepEqual(narratorAfterDrop("audible", "Ada Narrator"), { source: "none", narrator: "", open: false });
});
