import assert from "node:assert/strict";
import test from "node:test";
import { lookupBook, lookupListingDetail, sameBookTitle, type RelayProduct, type RemoteChapters } from "./lookup.ts";

const SERIES = "The Stormlight Archive, Book 2: Words of Radiance";
const ASIN = "B00HWF0MHW";

function remote(): RemoteChapters {
  return {
    runtimeLengthMs: 2895 * 60 * 1000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters: Array.from({ length: 8 }, (_, index) => ({
      title: `Chapter ${index + 1}`,
      startOffsetMs: index * 60_000,
      lengthMs: 60_000,
    })),
  };
}

test("a series prefix is searched once as the book title", async () => {
  const queries: string[] = [];
  const fetched: string[] = [];
  const found = await lookupBook({
    title: SERIES,
    author: "Brandon Sanderson",
    totalSeconds: 180,
    fileDurations: [60, 60, 60],
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) {
        const asin = decodeURIComponent(url.pathname.split("/").filter(Boolean)[1] ?? "");
        fetched.push(asin);
        return Response.json(remote());
      }
      const query = url.searchParams.get("q") ?? "";
      queries.push(query);
      const products: RelayProduct[] = query === "Words of Radiance Brandon Sanderson"
        ? [{
          asin: ASIN,
          title: "Words of Radiance",
          subtitle: "Book Two of the Stormlight Archive",
          authors: ["Brandon Sanderson"],
          narrators: ["Michael Kramer"],
          runtimeMin: 2895,
        }]
        : [];
      return Response.json({ products });
    },
  });
  assert.deepEqual(queries.slice(0, 4), Array(4).fill(`${SERIES} Brandon Sanderson`));
  assert.deepEqual(queries.slice(4, 8), Array(4).fill(SERIES));
  assert.deepEqual(queries.slice(8), Array(4).fill("Words of Radiance Brandon Sanderson"));
  assert.equal(queries.length, 12);
  assert.ok(fetched.includes(ASIN));
  assert.notEqual(found.failure, "none");
  assert.equal(found.match, null);
});

test("a colon title is not a series prefix and still excludes Dune", async () => {
  assert.equal(sameBookTitle("Dune", "Dune: The Road to Dune", ""), false);
  const queries: string[] = [];
  const fetched: string[] = [];
  const found = await lookupBook({
    title: "Dune: The Road to Dune",
    author: "Frank Herbert",
    totalSeconds: 22 * 60,
    fileDurations: [440, 440, 440],
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) {
        fetched.push(decodeURIComponent(url.pathname.split("/").filter(Boolean)[1] ?? ""));
        return Response.json(remote());
      }
      queries.push(url.searchParams.get("q") ?? "");
      const products: RelayProduct[] = [
        {
          asin: "B002V1OF70",
          title: "Dune",
          authors: ["Frank Herbert"],
          narrators: ["Scott Brick"],
          runtimeMin: 1262,
        },
        {
          asin: "B09M4BJSH8",
          title: "Dune: The Road to Dune",
          authors: ["Frank Herbert"],
          narrators: ["Scott Brick"],
          runtimeMin: 878,
        },
      ];
      return Response.json({ products });
    },
  });
  assert.deepEqual(queries, Array(4).fill("Dune: The Road to Dune Frank Herbert"));
  assert.deepEqual(fetched, ["B09M4BJSH8"]);
  assert.equal(found.failure, "misaligned");
  assert.equal(found.match, null);
});

test("a title with no series prefix makes the same relay calls", async () => {
  const queries: string[] = [];
  const found = await lookupBook({
    title: "The Hobbit",
    author: "J.R.R. Tolkien",
    totalSeconds: 180,
    fileDurations: [60, 60, 60],
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) return Response.json(remote());
      queries.push(url.searchParams.get("q") ?? "");
      return Response.json({ products: [] });
    },
  });
  assert.equal(found.failure, "none");
  assert.deepEqual(queries, [
    ...Array(4).fill("The Hobbit J.R.R. Tolkien"),
    ...Array(4).fill("The Hobbit"),
  ]);

  const hit: string[] = [];
  await lookupBook({
    title: "The Hobbit",
    author: "J.R.R. Tolkien",
    totalSeconds: 180,
    fileDurations: [60, 60, 60],
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) return new Response("missing", { status: 404 });
      hit.push(url.searchParams.get("q") ?? "");
      return Response.json({
        products: [{
          asin: "B00HOBBIT1",
          title: "The Hobbit",
          authors: ["J.R.R. Tolkien"],
          narrators: ["Rob Inglis"],
          runtimeMin: 3,
        }],
      });
    },
  });
  assert.deepEqual(hit, Array(4).fill("The Hobbit J.R.R. Tolkien"));
});

test("a numbered series and a trailing tag are one extra search, and a pasted link is not", async () => {
  const chronicles: string[] = [];
  await lookupBook({
    title: "Dune Chronicles 1 - Dune",
    author: "Frank Herbert",
    totalSeconds: 180,
    fileDurations: [60, 60, 60],
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      chronicles.push(url.searchParams.get("q") ?? "");
      return Response.json({ products: [] });
    },
  });
  assert.deepEqual(chronicles.slice(8), Array(4).fill("Dune Frank Herbert"));
  assert.equal(chronicles.length, 12);

  const tagged: string[] = [];
  await lookupBook({
    title: "Words of Radiance (Unabridged)",
    author: "Brandon Sanderson",
    totalSeconds: 180,
    fileDurations: [60, 60, 60],
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      tagged.push(url.searchParams.get("q") ?? "");
      return Response.json({ products: [] });
    },
  });
  assert.deepEqual(tagged.slice(8), Array(4).fill("Words of Radiance Brandon Sanderson"));

  const urls: string[] = [];
  const pasted = await lookupListingDetail({
    input: ASIN,
    bookTitle: SERIES,
    totalSeconds: 180,
    fileDurations: [60, 60, 60],
    fetchImpl: async (input) => {
      urls.push(String(input));
      return Response.json({ chapters: [] });
    },
  });
  assert.equal(pasted.ok, false);
  assert.deepEqual(urls.map((url) => url.includes("/chapters")), [true, false]);
  assert.equal(urls.some((url) => url.includes("stitch-relay") || url.includes("q=")), false);
});
