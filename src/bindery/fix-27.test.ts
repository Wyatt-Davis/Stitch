import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { chromium } from "playwright";
import {
  AUDNEX_URL,
  RELAY_URL,
  coverCandidateUrls,
  fetchListingCover,
  largerCoverUrl,
  userSuppliedCover,
  withoutAudibleCover,
} from "./lookup.ts";

const ASIN = "B00RDN62Z4";
const SIZED = "https://m.media-amazon.com/images/I/51abc._SL500_.jpg";
const LARGER = "https://m.media-amazon.com/images/I/51abc.jpg";
const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

test("a sized Audible cover prefers the base image", () => {
  assert.equal(largerCoverUrl(SIZED), LARGER);
  assert.deepEqual(coverCandidateUrls(SIZED), [LARGER, SIZED]);
  assert.equal(largerCoverUrl("https://m.media-amazon.com/images/I/51abc._AC_SL500_.jpg"), LARGER);
  assert.deepEqual(coverCandidateUrls(LARGER), [LARGER]);
  assert.deepEqual(coverCandidateUrls("  "), []);
  assert.equal(largerCoverUrl("https://m.media-amazon.com/images/I/51abc._SL500_.png?x=1"), "https://m.media-amazon.com/images/I/51abc.png?x=1");
});

test("the listing cover is fetched from Audnexus, larger image first", async () => {
  const urls: string[] = [];
  const bytes = await fetchListingCover({
    asin: ASIN,
    fetchImpl: async (input) => {
      const url = String(input);
      urls.push(url);
      if (url === `${AUDNEX_URL}/books/${ASIN}?region=us`) return Response.json({ image: SIZED });
      assert.equal(url.includes(RELAY_URL), false);
      assert.equal(url.includes("/chapters"), false);
      if (url === LARGER) return new Response(jpeg, { status: 200 });
      return new Response("no", { status: 404 });
    },
  });
  assert.deepEqual(urls, [`${AUDNEX_URL}/books/${ASIN}?region=us`, LARGER]);
  assert.ok(bytes);
  assert.equal(bytes?.[0], 0xff);
  assert.equal(bytes?.[1], 0xd8);
});

test("a missing larger cover falls back to the sized image", async () => {
  const urls: string[] = [];
  const bytes = await fetchListingCover({
    asin: ASIN,
    fetchImpl: async (input) => {
      const url = String(input);
      urls.push(url);
      if (url === `${AUDNEX_URL}/books/${ASIN}?region=us`) return Response.json({ image: SIZED });
      if (url === LARGER) return new Response("no", { status: 404 });
      if (url === SIZED) return new Response(jpeg, { status: 200 });
      return new Response("no", { status: 500 });
    },
  });
  assert.deepEqual(urls, [`${AUDNEX_URL}/books/${ASIN}?region=us`, LARGER, SIZED]);
  assert.equal(bytes?.length, jpeg.length);
});

test("cover fetch failure is null and does not throw", async () => {
  const missing = await fetchListingCover({
    asin: ASIN,
    fetchImpl: async () => Response.json({}),
  });
  assert.equal(missing, null);

  const down = await fetchListingCover({
    asin: ASIN,
    fetchImpl: async () => new Response("no", { status: 500 }),
  });
  assert.equal(down, null);

  const badImage = await fetchListingCover({
    asin: ASIN,
    fetchImpl: async (input) => {
      const url = String(input);
      if (url === `${AUDNEX_URL}/books/${ASIN}?region=us`) return Response.json({ image: SIZED });
      return new Response("not an image at all", { status: 200 });
    },
  });
  assert.equal(badImage, null);

  await assert.doesNotReject(() => fetchListingCover({
    asin: ASIN,
    fetchImpl: async () => {
      throw new Error("offline");
    },
  }));
  assert.equal(await fetchListingCover({ asin: "  ", fetchImpl: async () => Response.json({}) }), null);
});

test("an offline browser does not fetch a cover", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis.navigator, "onLine");
  Object.defineProperty(globalThis.navigator, "onLine", { configurable: true, get: () => false });
  try {
    let called = 0;
    const bytes = await fetchListingCover({
      asin: ASIN,
      fetchImpl: async () => {
        called += 1;
        return Response.json({ image: SIZED });
      },
    });
    assert.equal(bytes, null);
    assert.equal(called, 0);
  } finally {
    delete (navigator as { onLine?: boolean }).onLine;
    if (previous) Object.defineProperty(globalThis.navigator, "onLine", previous);
  }
});

test("a cover the user supplied is kept; an Audible cover can be removed", () => {
  assert.equal(userSuppliedCover({ picked: true, embedded: false, dropped: false }), true);
  assert.equal(userSuppliedCover({ picked: false, embedded: true, dropped: false }), true);
  assert.equal(userSuppliedCover({ picked: false, embedded: false, dropped: true }), true);
  assert.equal(userSuppliedCover({ picked: false, embedded: false, dropped: false }), false);

  const audible = { id: `audible:${ASIN}`, source: "audible" };
  const dropped = { id: "drop", source: "dropped" };
  const cleared = withoutAudibleCover([audible, dropped], audible.id);
  assert.deepEqual(cleared.images, [dropped]);
  assert.equal(cleared.coverId, null);
  const kept = withoutAudibleCover([audible, dropped], dropped.id);
  assert.deepEqual(kept.images, [dropped]);
  assert.equal(kept.coverId, dropped.id);
  const none = withoutAudibleCover([dropped], dropped.id);
  assert.equal(none.coverId, dropped.id);
  assert.equal(none.images, none.images);
});

test("the subtitle is the one-line sentence with muted separators", () => {
  const app = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const markup = app.match(/<p className="subtitle">(.*?)<\/p>/s);
  assert.ok(markup);
  const text = markup[1].replace(/<[^>]+>/g, "");
  assert.equal(text, "Convert MP3s to M4B | Automatic chapter names | Files stay on your device");
  assert.match(markup[1], /className="subtitle-sep"> \| <\/span>/);
  assert.equal(app.includes("MP3s to M4B, with chapter names found for you"), false);
  assert.match(app, /fetchListingCover\(\{[^}]*asin,[^}]*region: lookup\.match\?\.region \?\? "us",[^}]*signal: ctrl\.signal/);
  assert.match(app, /source: "audible"/);
  assert.match(css, /\.subtitle-sep\s*\{\s*color:\s*var\(--muted\);\s*\}/);
  assert.match(css, /@media \(min-width: 768px\) \{\s*\.subtitle \{ white-space: nowrap; \}/);
});

test("the subtitle stays one line at 768 and wraps only below that", { timeout: 60_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    await page.locator("h1.wordmark").waitFor();
    await page.evaluate(() => document.fonts.ready);
    const wide = await page.evaluate(() => {
      const sub = document.querySelector<HTMLElement>(".subtitle");
      const sep = document.querySelector<HTMLElement>(".subtitle-sep");
      if (!sub || !sep) throw new Error("missing subtitle");
      const style = getComputedStyle(sub);
      const sepStyle = getComputedStyle(sep);
      return {
        text: (sub.textContent ?? "").replace(/\s+/g, " ").trim(),
        nowrap: style.whiteSpace,
        height: sub.getBoundingClientRect().height,
        sep: sepStyle.color,
      };
    });
    assert.equal(wide.text, "Convert MP3s to M4B | Automatic chapter names | Files stay on your device");
    assert.equal(wide.nowrap, "nowrap");
    assert.ok(wide.height <= 22, `subtitle height ${wide.height}`);
    assert.equal(wide.sep, "rgb(183, 205, 198)");

    await page.setViewportSize({ width: 375, height: 700 });
    const narrow = await page.evaluate(() => {
      const sub = document.querySelector<HTMLElement>(".subtitle");
      if (!sub) throw new Error("missing subtitle");
      return getComputedStyle(sub).whiteSpace;
    });
    assert.notEqual(narrow, "nowrap");
  } finally {
    await browser.close();
  }
});
