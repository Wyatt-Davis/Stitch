import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import {
  alignLooseChapters,
  audibleListingUrl,
  lookupBook,
  pausePlacementCopy,
  type RelayProduct,
  type RemoteChapter,
  type RemoteChapters,
} from "./lookup.ts";
import { type PausePoint } from "./pauses.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const SMITH = "0593209699";
const TOTAL = 29_580;
const RUNTIME = 563 * 60;
const REMAINS = [
  "Prologue",
  "Chapter 1: Day One - Evening",
  "Chapter 2: Day Two - Morning",
  "Chapter 3: Day Two - Afternoon",
  "Chapter 4: Day Three",
  "Chapter 5: Day Four",
  "Chapter 6: Day Five",
  "Chapter 7: Day Six - Evening",
];

function scaled(ms: number, total = TOTAL, runtime = RUNTIME): number {
  return (ms / 1000) * (total / runtime);
}

function remainsRemote(prologueMs: number, withCredits: boolean): RemoteChapters {
  const starts = [prologueMs];
  const tail = REMAINS.length - 1;
  const tailStart = 2_759_714;
  const span = RUNTIME * 1000 - tailStart;
  for (let index = 0; index < tail; index += 1) {
    starts.push(Math.round(tailStart + (index * span) / tail));
  }
  const chapters: RemoteChapter[] = [];
  if (withCredits) chapters.push({ title: "Opening Credits", startOffsetMs: 0, lengthMs: prologueMs });
  for (let index = 0; index < REMAINS.length; index += 1) {
    const start = starts[index];
    const end = index + 1 < starts.length ? starts[index + 1] : RUNTIME * 1000;
    chapters.push({ title: REMAINS[index], startOffsetMs: start, lengthMs: Math.max(6_000, end - start) });
  }
  return {
    runtimeLengthMs: RUNTIME * 1000,
    brandIntroDurationMs: 0,
    brandOutroDurationMs: 0,
    chapters,
  };
}

function planted(remote: RemoteChapters): PausePoint[] {
  const content = remote.chapters.filter((chapter) => !/credits/i.test(chapter.title));
  return [{ t: 13.3, d: 3 }, ...content.slice(1).map((chapter) => ({ t: scaled(chapter.startOffsetMs), d: 3 }))];
}

test("dropped opening credits pin the prologue to 0:00", () => {
  const remote = remainsRemote(18_992, true);
  const snapped = alignLooseChapters({
    remote,
    totalSeconds: TOTAL,
    fileDurations: Array.from({ length: 10 }, () => TOTAL / 10),
    pauses: planted(remote),
  });
  assert.ok(snapped);
  assert.equal(snapped[0].title, "Prologue");
  assert.equal(snapped[0].startSeconds, 0);
  assert.ok(Math.abs(snapped[1].startSeconds - scaled(2_759_714)) <= 1);

  const numeric = alignLooseChapters({
    remote,
    totalSeconds: TOTAL,
    fileDurations: Array.from({ length: 10 }, () => TOTAL / 10),
    pauses: planted(remote).map((pause) => pause.t),
  });
  assert.ok(numeric);
  assert.equal(numeric[0].title, "Prologue");
  assert.equal(numeric[0].startSeconds, 0);
});

test("a first chapter already at 0 stays at 0:00", () => {
  const remote = remainsRemote(0, false);
  const snapped = alignLooseChapters({
    remote,
    totalSeconds: TOTAL,
    fileDurations: Array.from({ length: 10 }, () => TOTAL / 10),
    pauses: planted(remote),
  });
  assert.ok(snapped);
  assert.equal(snapped[0].title, "Prologue");
  assert.equal(snapped[0].startSeconds, 0);
});

test("Buried Giant stays 19 chapters and Remains keeps the Smith listing", async () => {
  const titles = Array.from({ length: 19 }, (_, index) => `Chapter ${index + 1}: Scene`);
  const buried = await lookupBook({
    title: "The Buried Giant",
    author: "Kazuo Ishiguro",
    totalSeconds: 19 * 60,
    fileDurations: Array.from({ length: 19 }, () => 60),
    sources: true,
    detectPauses: async () => ({ pauses: [], decodedSeconds: 0 }),
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) {
        return Response.json({
          runtimeLengthMs: 19 * 60 * 1000,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters: titles.map((title, index) => ({ title, startOffsetMs: index * 60_000, lengthMs: 60_000 })),
        } satisfies RemoteChapters);
      }
      return Response.json({
        products: [{
          asin: "B00RDN62Z4",
          title: "The Buried Giant",
          authors: ["Kazuo Ishiguro"],
          narrators: ["David Horovitch"],
          runtimeMin: 19,
        } satisfies RelayProduct],
      });
    },
  });
  assert.equal(buried.failure, null);
  assert.equal(buried.match?.chapters.length, 19);
  assert.equal(buried.match?.asin, "B00RDN62Z4");

  const remote = remainsRemote(18_992, true);
  const remains = await lookupBook({
    title: "The Remains of the Day",
    author: "Kazuo Ishiguro",
    totalSeconds: TOTAL,
    fileDurations: Array.from({ length: 10 }, () => TOTAL / 10),
    sources: true,
    detectPauses: async () => ({ pauses: planted(remote), decodedSeconds: 1 }),
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/alt")) return Response.json({ editions: [] });
      if (url.hostname.includes("audnex")) return Response.json(remote);
      const products: RelayProduct[] = url.searchParams.get("region") === "us"
        ? [{
          asin: SMITH,
          title: "The Remains of the Day",
          authors: ["Kazuo Ishiguro"],
          narrators: ["Nicholas Guy Smith"],
          runtimeMin: 563,
        }]
        : [];
      return Response.json({ products });
    },
  });
  assert.equal(remains.failure, null);
  assert.equal(remains.match?.chapters[0].title, "Prologue");
  assert.equal(remains.match?.chapters[0].startSeconds, 0);
  assert.deepEqual(remains.match?.chapters.map((chapter) => chapter.title), REMAINS);
  assert.equal(audibleListingUrl(remains.match?.asin ?? "", remains.match?.region), `https://www.audible.com/pd/${SMITH}?ipRedirectOverride=true`);
  assert.equal(pausePlacementCopy(remains.match!).href, `https://www.audible.com/pd/${SMITH}?ipRedirectOverride=true`);
});

function mp3(dir: string, name: string, seconds = 2): string {
  const file = path.join(dir, name);
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", String(seconds), "-c:a", "libmp3lame", "-q:a", "9", file,
  ], { stdio: "ignore" });
  return file;
}

function toneFile(dir: string, name: string): string {
  const file = path.join(dir, name);
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=8000:duration=40",
    "-af", "volume=0:enable='between(t,25,28)'",
    "-c:a", "libmp3lame", "-b:a", "64k", file,
  ], { stdio: "ignore" });
  return file;
}

async function open(page: Page) {
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
}

async function blankLinks(page: Page) {
  return page.locator('a[target="_blank"]').evaluateAll((nodes) => nodes.map((node) => ({
    text: (node.textContent ?? "").replace(/\s+/g, " ").trim(),
    rel: node.getAttribute("rel") ?? "",
    href: node.getAttribute("href") ?? "",
  })));
}

function assertBothRels(links: { text: string; rel: string }[], label: string) {
  assert.ok(links.length > 0, `${label} rendered no blank link`);
  for (const link of links) {
    assert.match(link.rel, /noopener/, `${label} ${link.text} rel=${link.rel}`);
    assert.match(link.rel, /noreferrer/, `${label} ${link.text} rel=${link.rel}`);
  }
}

test("every new-tab chapter link has noopener and noreferrer", { timeout: 180_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix54-"));
  const mode: { kind: "same" | "alt" | "loose" | "miss" } = { kind: "same" };
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/alt")) {
        if (mode.kind !== "alt") {
          await route.fulfill({ json: { editions: [] } });
          return;
        }
        const source = url.searchParams.get("title")?.includes("Unconsoled") ? "hoopla" : "musicbrainz";
        const href = source === "hoopla"
          ? "https://www.hoopladigital.com/title/12009368"
          : "https://musicbrainz.org/release/2f5f0b3a-4c1e-4b2a-8d3e-111111111111";
        await route.fulfill({
          json: {
            editions: [{
              source,
              id: source === "hoopla" ? "12009368" : "2f5f0b3a-4c1e-4b2a-8d3e-111111111111",
              url: href,
              title: source === "hoopla" ? "The Unconsoled" : "The Buried Giant",
              authors: ["Kazuo Ishiguro"],
              narrators: ["Simon Vance"],
              chapters: [
                { title: "The Arrival", start: 0, duration: 6 },
                { title: "The City", start: 6, duration: 6 },
              ],
            }],
          },
        });
        return;
      }
      if (mode.kind === "alt") {
        await route.fulfill({ json: { products: [] } });
        return;
      }
      if (mode.kind === "miss") {
        const products: RelayProduct[] = url.searchParams.get("region") === "us"
          ? [{ asin: "B002V1OF70", title: "Dune", authors: ["Frank Herbert"], narrators: ["Scott Brick"], runtimeMin: 1262 }]
          : [];
        await route.fulfill({ json: { products } });
        return;
      }
      if (mode.kind === "loose") {
        const products: RelayProduct[] = url.searchParams.get("region") === "us"
          ? [{ asin: SMITH, title: "The Remains of the Day", authors: ["Kazuo Ishiguro"], narrators: ["Nicholas Guy Smith"], runtimeMin: 1 }]
          : [];
        await route.fulfill({ json: { products } });
        return;
      }
      await route.fulfill({
        json: {
          products: [{
            asin: "B00RDN62Z4",
            title: "The Buried Giant",
            authors: ["Kazuo Ishiguro"],
            narrators: ["David Horovitch"],
            runtimeMin: 0.2,
          }],
        },
      });
    });
    await page.route("**/api.audnex.us/**", async (route) => {
      if (mode.kind === "miss") {
        await route.fulfill({
          json: {
            runtimeLengthMs: 1262 * 60 * 1000,
            brandIntroDurationMs: 0,
            brandOutroDurationMs: 0,
            chapters: Array.from({ length: 8 }, (_, index) => ({
              title: `Chapter ${index + 1}`,
              startOffsetMs: index * 60_000,
              lengthMs: 60_000,
            })),
          },
        });
        return;
      }
      if (mode.kind === "loose") {
        await route.fulfill({
          json: {
            runtimeLengthMs: 60_000,
            brandIntroDurationMs: 0,
            brandOutroDurationMs: 0,
            chapters: [
              { title: "Prologue", startOffsetMs: 0, lengthMs: 40_000 },
              { title: "Darlington Hall", startOffsetMs: 40_000, lengthMs: 20_000 },
            ],
          },
        });
        return;
      }
      await route.fulfill({
        json: {
          runtimeLengthMs: 12_000,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters: [
            { title: "The Saxon Road", startOffsetMs: 0, lengthMs: 6_000 },
            { title: "The Hollow Hill", startOffsetMs: 6_000, lengthMs: 6_000 },
          ],
        },
      });
    });

    const show = async (files: string[], title: string, author: string) => {
      await open(page);
      await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(files);
      await page.locator("#book-title").waitFor({ timeout: 60_000 });
      await page.locator("#book-title").fill(title);
      await page.locator("#book-author").fill(author);
    };

    mode.kind = "same";
    await show([mp3(dir, "Chapter 1.mp3", 6), mp3(dir, "Chapter 2.mp3", 6)], "The Buried Giant", "Kazuo Ishiguro");
    const same = page.locator(".lookup-line a.link", { hasText: "Audible" });
    await same.waitFor({ timeout: 20_000 });
    assert.equal(await same.getAttribute("href"), "https://www.audible.com/pd/B00RDN62Z4?ipRedirectOverride=true");
    assertBothRels(await blankLinks(page), "same-edition");

    mode.kind = "loose";
    await show([toneFile(dir, "Track 01.mp3")], "The Remains of the Day", "Kazuo Ishiguro");
    const other = page.locator(".lookup-line a.link", { hasText: "Audible" });
    await other.waitFor({ timeout: 30_000 });
    assert.equal(await other.getAttribute("href"), `https://www.audible.com/pd/${SMITH}?ipRedirectOverride=true`);
    assert.match(await page.locator(".lookup-line").innerText(), /Chapter names found on Audible\./);
    assertBothRels(await blankLinks(page), "other-edition");

    mode.kind = "alt";
    await show([mp3(dir, "Chapter 1.mp3", 6), mp3(dir, "Chapter 2.mp3", 6)], "The Unconsoled", "Kazuo Ishiguro");
    const hoopla = page.locator(".lookup-line a.link", { hasText: "Hoopla" });
    await hoopla.waitFor({ timeout: 20_000 });
    assert.equal(await hoopla.getAttribute("href"), "https://www.hoopladigital.com/audiobook/12009368");
    assertBothRels(await blankLinks(page), "hoopla");

    await show([mp3(dir, "Chapter 1.mp3", 6), mp3(dir, "Chapter 2.mp3", 6)], "The Buried Giant", "Kazuo Ishiguro");
    const brainz = page.locator(".lookup-line a.link", { hasText: "MusicBrainz" });
    await brainz.waitFor({ timeout: 20_000 });
    assert.equal(await brainz.getAttribute("href"), "https://musicbrainz.org/release/2f5f0b3a-4c1e-4b2a-8d3e-111111111111");
    assertBothRels(await blankLinks(page), "musicbrainz");

    mode.kind = "miss";
    await show([mp3(dir, "01.mp3"), mp3(dir, "02.mp3"), mp3(dir, "03.mp3")], "Dune", "Frank Herbert");
    const book = page.locator(".lookup-copy a.link", { hasText: "the book" });
    await book.waitFor({ timeout: 20_000 });
    assertBothRels(await blankLinks(page), "misaligned");
  } finally {
    await browser.close();
  }
});
