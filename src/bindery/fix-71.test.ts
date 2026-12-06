import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import { sanitizeChapterList } from "../../packages/engine/src/chapters.ts";
import { BinderyError } from "../../packages/engine/src/errors.ts";
import type { InspectResult } from "../../packages/engine/src/inspect.ts";
import type { BookMetadata } from "../../packages/engine/src/mp4writer.ts";
import { workerPayload } from "../../packages/engine/src/pipeline.ts";
import { OpfsSink } from "../../packages/engine/src/sink.ts";
import { makeErrorDetail } from "./copy.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";

test("NaN chapter starts are dropped", () => {
  const out = sanitizeChapterList(
    [{ title: "Keep", startSeconds: 0 }, { title: "Gone", startSeconds: Number.NaN }],
    30,
    [{ title: "File", startSeconds: 0, fileIndex: 0 }],
  );
  assert.deepEqual(out.map((chapter) => chapter.title), ["Keep"]);
});

test("unsorted chapter starts are sorted", () => {
  const out = sanitizeChapterList(
    [{ title: "Later", startSeconds: 10 }, { title: "Earlier", startSeconds: 0 }],
    30,
  );
  assert.deepEqual(out.map((chapter) => [chapter.title, chapter.startSeconds]), [["Earlier", 0], ["Later", 10]]);
});

test("a chapter start at or after the end is dropped", () => {
  const out = sanitizeChapterList(
    [{ title: "Keep", startSeconds: 0 }, { title: "Late", startSeconds: 30 }],
    30,
  );
  assert.deepEqual(out.map((chapter) => chapter.title), ["Keep"]);
});

test("a duplicate chapter start keeps the first title", () => {
  const out = sanitizeChapterList(
    [{ title: "First", startSeconds: 0 }, { title: "Second", startSeconds: 0 }, { title: "Close", startSeconds: 0.4 }],
    30,
  );
  assert.deepEqual(out, [{ title: "First", startSeconds: 0, fileIndex: -1 }]);
});

test("an empty chapter title becomes Chapter N", () => {
  const out = sanitizeChapterList(
    [{ title: "", startSeconds: 0 }, { title: "  ", startSeconds: 12 }],
    30,
  );
  assert.deepEqual(out.map((chapter) => chapter.title), ["Chapter 1", "Chapter 2"]);
});

test("all invalid chapters fall back to one chapter per file", () => {
  const files = [
    { title: "Part 1", startSeconds: 0, fileIndex: 0 },
    { title: "Part 2", startSeconds: 10, fileIndex: 1 },
  ];
  const out = sanitizeChapterList(
    [{ title: "Nope", startSeconds: Number.NaN }, { title: "Late", startSeconds: 100 }],
    30,
    files,
  );
  assert.deepEqual(out, [
    { title: "Part 1", startSeconds: 0, fileIndex: 0 },
    { title: "Part 2", startSeconds: 10, fileIndex: 1 },
  ]);
});

test("the worker payload is plain data structuredClone can send", () => {
  const storage = new Uint8Array(32);
  storage.set([9, 8, 7, 6], 4);
  const inspection = {
    rejected: false,
    durationEstimate: 1,
    expectedDurationSeconds: 1,
    tags: {
      version: "2.3.0",
      size: 10,
      pictures: [{ mime: "image/jpeg", pictureType: 3, description: "", data: storage.subarray(4, 8) }],
    },
    mpeg: {
      offset: 0, version: 1 as const, layer: 3 as const, sampleRate: 44100, channels: 1 as const,
      bitrateKbps: 64, samplesPerFrame: 1152, vbrHeader: null,
    },
    size: 100,
    ms: 1,
    evil() { return "nope"; },
  } as InspectResult;
  const payload = workerPayload({
    runId: "run",
    files: [new File(["abcd"], "part.mp3", { type: "audio/mpeg" })],
    inspections: [inspection],
    plan: { chapters: [{ fileIndex: 0, title: "One" }] },
    metadata: { title: "Sample", author: ["Ada", "Bea"], year: null } as unknown as BookMetadata,
    encoder: "auto",
  });
  assert.doesNotThrow(() => structuredClone(payload));
  assert.equal(payload.type, "build");
  if (payload.type !== "build") return;
  assert.equal("evil" in payload.inspections![0], false);
  assert.equal(payload.metadata.author, "Ada, Bea");
  assert.equal("year" in payload.metadata, false);
  const picture = payload.inspections![0].tags!.pictures[0].data;
  assert.deepEqual(Array.from(picture), [9, 8, 7, 6]);
  assert.equal(picture.buffer.byteLength, 4);
});

test("an OPFS write of a subarray is packed, and the quota sentinel is no space", () => {
  let seen = -1;
  const sink = new OpfsSink({
    truncate() {},
    flush() {},
    write(buffer: Uint8Array) {
      seen = buffer.byteLength === buffer.buffer.byteLength ? buffer.byteLength : -1;
      return buffer.byteLength;
    },
  });
  const raw = new Uint8Array(100);
  sink.write(raw.subarray(10, 14));
  assert.equal(seen, 4);

  const full = new OpfsSink({
    truncate() {},
    flush() {},
    write() { return 4294967288; },
  });
  assert.throws(() => full.write(new Uint8Array(4)), (err: BinderyError) => err.code === "NO_SPACE");
});

test("make error detail is the code, the message, and one line", () => {
  assert.equal(
    makeErrorDetail("INTERNAL", "encoder blew up", "boom at the muxer\n    at secret stack"),
    "INTERNAL: encoder blew up\nboom at the muxer",
  );
});

function mp3(dir: string): string {
  const file = path.join(dir, "part.mp3");
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=8000:duration=1",
    "-c:a", "libmp3lame", "-b:a", "24k", file,
  ], { stdio: "ignore" });
  return file;
}

async function openWithFile(page: Page): Promise<void> {
  await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", (route) => route.fulfill({ json: { products: [], editions: [] } }));
  await page.route("**/api.audnex.us/**", (route) => route.fulfill({ json: {} }));
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix71-"));
  await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([mp3(dir)]);
  await page.getByRole("button", { name: "Stitch It" }).waitFor({ timeout: 60_000 });
}

test("an internal make error shows the friendly line and the code", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const logged: unknown[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") logged.push(message.text());
  });
  try {
    await openWithFile(page);
    await page.evaluate(() => {
      (window as unknown as { __STITCH_FORCE_MAKE__?: { code: string; message: string; detail: string } }).__STITCH_FORCE_MAKE__ = {
        code: "INTERNAL",
        message: "encoder blew up",
        detail: "boom at the muxer\n    at secret stack",
      };
    });
    await page.getByRole("button", { name: "Stitch It" }).click();
    await page.getByRole("alert").getByText("Couldn't make the audiobook. Try again.").waitFor();
    await page.getByRole("button", { name: "Details" }).click();
    const detail = await page.locator(".banner pre").innerText();
    assert.match(detail, /^INTERNAL: encoder blew up/);
    assert.match(detail, /boom at the muxer/);
    assert.equal(detail.includes("secret"), false);
    assert.ok(logged.length > 0);
  } finally {
    await browser.close();
  }
});
