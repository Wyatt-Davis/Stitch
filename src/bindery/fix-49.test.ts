import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { lookupBook, sameBookTitle, type RelayProduct, type RemoteChapters } from "./lookup.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const SERIES = "The Stormlight Archive, Book 2: Words of Radiance";
const ASIN = "B00HWF0MHW";

function mp3(file: string, seconds: number) {
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", String(seconds), "-c:a", "libmp3lame", "-q:a", "9", file,
  ], { stdio: "ignore" });
}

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

const radiance: RelayProduct = {
  asin: ASIN,
  title: "Words of Radiance",
  subtitle: "Book Two of the Stormlight Archive",
  authors: ["Brandon Sanderson"],
  narrators: ["Michael Kramer"],
  runtimeMin: 2895,
};

test("a scrolling list does not squash warning rows, and narrow rejects sit under the name", { timeout: 180_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix49-"));
  const base = path.join(dir, "base.mp3");
  mp3(base, 2);
  const files = Array.from({ length: 15 }, (_, index) => {
    const file = path.join(dir, `Chapter ${String(index + 1).padStart(2, "0")}.mp3`);
    copyFileSync(base, file);
    return file;
  });
  const cut = path.join(dir, "bonus material with an extremely long file name that keeps going.mp3");
  writeFileSync(cut, readFileSync(base).subarray(0, Math.max(64, readFileSync(base).length - 80)));
  writeFileSync(path.join(dir, "17 empty.mp3"), Buffer.alloc(0));
  writeFileSync(path.join(dir, "18 not an mp3.mp3"), Buffer.from("this is not audio"));
  writeFileSync(path.join(dir, "19 unreadable.mp3"), Buffer.from("ID3junk"));
  files.push(cut, path.join(dir, "17 empty.mp3"), path.join(dir, "18 not an mp3.mp3"), path.join(dir, "19 unreadable.mp3"));
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
    await page.locator("h1.wordmark").waitFor();
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(files);
    await page.locator(".rows.scroll").waitFor({ timeout: 60_000 });
    await page.locator(".cut-line").first().waitFor();
    await page.locator(".row.bad").nth(2).waitFor();
    const count = await page.locator(".rows.scroll > .row").count();
    assert.ok(count >= 19, `rows ${count}`);

    const spill = () => page.evaluate(() => {
      const bad: string[] = [];
      const shrink = getComputedStyle(document.querySelector(".rows.scroll > .row")!).flexShrink;
      if (shrink !== "0") bad.push(`shrink ${shrink}`);
      [...document.querySelectorAll<HTMLElement>(".rows.scroll > .row")].forEach((row, index) => {
        const bottom = row.getBoundingClientRect().bottom;
        let max = bottom;
        for (const el of row.querySelectorAll<HTMLElement>("*")) {
          if (getComputedStyle(el).display === "none") continue;
          max = Math.max(max, el.getBoundingClientRect().bottom);
        }
        if (max > bottom + 0.5) bad.push(`${index}:${row.className}:${(max - bottom).toFixed(1)}`);
      });
      return bad;
    });

    for (const width of [320, 390, 960, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      assert.deepEqual(await spill(), [], `width ${width}`);
      if (width < 480) {
        const placed = await page.evaluate(() => {
          const row = document.querySelector<HTMLElement>(".row.bad");
          const name = row?.querySelector<HTMLElement>(".name");
          const line = row?.querySelector<HTMLElement>(".bad-line");
          const len = row?.querySelector<HTMLElement>(".len");
          if (!row || !name || !line || !len) return null;
          const nameBox = name.getBoundingClientRect();
          const lineBox = line.getBoundingClientRect();
          return {
            len: getComputedStyle(len).display,
            line: getComputedStyle(line).display,
            below: lineBox.top >= nameBox.bottom - 1,
            underName: lineBox.left <= nameBox.left + 2,
            nameWidth: nameBox.width,
          };
        });
        assert.ok(placed, `missing reject row at ${width}`);
        assert.equal(placed.len, "none", `${width} message still in the length cell`);
        assert.equal(placed.line, "block");
        assert.equal(placed.below, true, `${width} message is not under the name`);
        assert.equal(placed.underName, true);
        assert.ok(placed.nameWidth >= 60, `${width} name width ${placed.nameWidth}`);
      }
    }

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => { document.documentElement.style.zoom = "2"; });
    assert.deepEqual(await spill(), [], "200% zoom");
  } finally {
    await browser.close();
  }
});

test("a series hit in the full-title results still matches the book title", async () => {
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
        fetched.push(decodeURIComponent(url.pathname.split("/").filter(Boolean)[1] ?? ""));
        return Response.json(remote());
      }
      const query = url.searchParams.get("q") ?? "";
      queries.push(query);
      return Response.json({ products: query.startsWith(SERIES) ? [radiance] : [] });
    },
  });
  assert.deepEqual(queries, Array(4).fill(`${SERIES} Brandon Sanderson`));
  assert.deepEqual(fetched, [ASIN]);
  assert.equal(found.failure, "misaligned");
  assert.equal(found.match, null);

  assert.equal(sameBookTitle("Dune", "Dune: The Road to Dune", ""), false);
  const duneQueries: string[] = [];
  const duneFetched: string[] = [];
  const dune = await lookupBook({
    title: "Dune: The Road to Dune",
    author: "Frank Herbert",
    totalSeconds: 22 * 60,
    fileDurations: [440, 440, 440],
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.hostname.includes("audnex")) {
        const asin = decodeURIComponent(url.pathname.split("/").filter(Boolean)[1] ?? "");
        duneFetched.push(asin);
        return Response.json(remote());
      }
      duneQueries.push(url.searchParams.get("q") ?? "");
      return Response.json({
        products: [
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
        ],
      });
    },
  });
  assert.equal(duneQueries.includes("Dune Frank Herbert"), false);
  assert.deepEqual(duneFetched, ["B09M4BJSH8"]);
  assert.equal(dune.failure, "misaligned");
});
