import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import { inspectFile } from "../../packages/engine/src/inspect.ts";
import { parseId3v2 } from "../../packages/engine/src/id3.ts";
import { embeddedChapters, stripContinuation, type EmbeddedFile } from "./markers.ts";
import {
  FILE_CHAPTER_LINE,
  MARKER_CHAPTER_LINE,
  showsOnlineNames,
  type LookupMatch,
} from "./lookup.ts";

const chrome = "/opt/pw-browsers/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const BOOK = "Sample Book";
const AUTHOR = "Ada Author";

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function u32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value >>> 0);
  return out;
}

function syncsafe(value: number): Uint8Array {
  return Uint8Array.from([(value >> 21) & 0x7f, (value >> 14) & 0x7f, (value >> 7) & 0x7f, value & 0x7f]);
}

function utf16le(value: string, bom: boolean): Uint8Array {
  const body = new Uint8Array(Buffer.from(value, "utf16le"));
  if (!bom) return body;
  const out = new Uint8Array(body.length + 2);
  out[0] = 0xff;
  out[1] = 0xfe;
  out.set(body, 2);
  return out;
}

function utf16be(value: string): Uint8Array {
  const le = Buffer.from(value, "utf16le");
  const out = new Uint8Array(le.length);
  for (let i = 0; i < le.length; i += 2) {
    out[i] = le[i + 1];
    out[i + 1] = le[i];
  }
  return out;
}

function terminated(bytes: Uint8Array, enc: number): Uint8Array {
  const end = enc === 1 || enc === 2 ? new Uint8Array([0, 0]) : new Uint8Array([0]);
  return concat([bytes, end]);
}

function encodeText(value: string, enc: number): Uint8Array {
  if (enc === 0) return new Uint8Array(Buffer.from(value, "latin1"));
  if (enc === 1) return utf16le(value, true);
  if (enc === 2) return utf16be(value);
  return new Uint8Array(Buffer.from(value, "utf8"));
}

function frame(id: string, data: Uint8Array, version = 3, flags = 0): Uint8Array {
  if (version === 2) {
    const header = new Uint8Array(6);
    header.set(Buffer.from(id.slice(0, 3)));
    header[3] = (data.length >> 16) & 0xff;
    header[4] = (data.length >> 8) & 0xff;
    header[5] = data.length & 0xff;
    return concat([header, data]);
  }
  const header = new Uint8Array(10);
  header.set(Buffer.from(id));
  const size = version === 4 ? syncsafe(data.length) : u32(data.length);
  header.set(size, 4);
  header[8] = (flags >> 8) & 0xff;
  header[9] = flags & 0xff;
  return concat([header, data]);
}

function tag(frames: Uint8Array[], version = 3): Uint8Array {
  const body = concat(frames);
  const header = new Uint8Array(10);
  header.set([0x49, 0x44, 0x33, version, 0, 0]);
  header.set(syncsafe(body.length), 6);
  return concat([header, body]);
}

function txxx(description: string, value: string, enc: number): Uint8Array {
  return concat([
    Uint8Array.of(enc),
    terminated(encodeText(description, enc), enc),
    encodeText(value, enc),
  ]);
}

function unsync(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (const byte of data) {
    out.push(byte);
    if (byte === 0xff) out.push(0);
  }
  return Uint8Array.from(out);
}

function chap(elementId: string, startMs: number, title: string | null, version = 3): Uint8Array {
  const body: Uint8Array[] = [new Uint8Array(Buffer.from(`${elementId}\0`, "latin1")), u32(startMs), u32(startMs + 1000), u32(0xffffffff), u32(0xffffffff)];
  if (title != null) body.push(frame("TIT2", concat([Uint8Array.of(0), new Uint8Array(Buffer.from(title, "latin1"))]), version));
  return concat(body);
}

function fileOf(tags: { mediaMarkers?: string; chapters?: { title: string; startMs: number }[] } | null, duration: number): EmbeddedFile {
  return { tags, duration };
}

test("showsOnlineNames hides the button for embedded markers", () => {
  const match = { origin: "markers", breaksOnly: false } as LookupMatch;
  assert.equal(showsOnlineNames(match), false);
  assert.equal(showsOnlineNames({ ...match, origin: "audible" }), true);
});

test("embedded chapter markers follow the continuation rules", () => {
  const durations = Array.from({ length: 10 }, () => 2958);
  assert.equal(durations.reduce((sum, n) => sum + n, 0), 29580);
  const at = [0, 100, 50, 0, 200, 10, 10, 0, 400, 10, 10];
  const names = [
    "Opening Credits",
    "Prologue",
    "Part One",
    "Part One",
    "Part Two",
    "Part Three",
    "Part Four",
    "Part Four (12:34)",
    "Part Five",
    "Part Six",
    "Part Seven",
  ];
  const files: EmbeddedFile[] = durations.map((duration) => ({ tags: { mediaMarkers: "<Markers></Markers>" }, duration }));
  const plan: { file: number; name: string; t: number }[] = [
    { file: 0, name: names[0], t: at[0] },
    { file: 0, name: names[1], t: at[1] },
    { file: 1, name: names[2], t: at[2] },
    { file: 2, name: names[3], t: at[3] },
    { file: 2, name: names[4], t: at[4] },
    { file: 3, name: names[5], t: at[5] },
    { file: 4, name: names[6], t: at[6] },
    { file: 5, name: names[7], t: at[7] },
    { file: 5, name: names[8], t: at[8] },
    { file: 6, name: names[9], t: at[9] },
    { file: 7, name: names[10], t: at[10] },
  ];
  const xml = new Map<number, string>();
  for (const marker of plan) {
    const clock = `${Math.floor(marker.t / 60)}:${String(Math.floor(marker.t % 60)).padStart(2, "0")}.000`;
    xml.set(marker.file, `${xml.get(marker.file) ?? ""}<Marker><Name>${marker.name}</Name><Time>${clock}</Time></Marker>`);
  }
  for (const [index, body] of xml) files[index] = fileOf({ mediaMarkers: `<Markers>${body}</Markers>` }, durations[index]);
  const found = embeddedChapters(files);
  assert.equal(found?.source, "mediamarkers");
  const offset = (file: number, t: number) => durations.slice(0, file).reduce((sum, n) => sum + n, 0) + t;
  assert.deepEqual(found?.chapters, [
    { title: "Opening Credits", startSeconds: 0 },
    { title: "Prologue", startSeconds: offset(0, 100) },
    { title: "Part One", startSeconds: offset(1, 50) },
    { title: "Part Two", startSeconds: offset(2, 200) },
    { title: "Part Three", startSeconds: offset(3, 10) },
    { title: "Part Four", startSeconds: offset(4, 10) },
    { title: "Part Five", startSeconds: offset(5, 400) },
    { title: "Part Six", startSeconds: offset(6, 10) },
    { title: "Part Seven", startSeconds: offset(7, 10) },
  ]);

  const edge = embeddedChapters([
    fileOf({ mediaMarkers: `<Markers><Marker><Name>A</Name><Time>0:10.000</Time></Marker><Marker><Name>Late</Name><Time>1:39.800</Time></Marker></Markers>` }, 100),
    fileOf({ mediaMarkers: `<Markers><Marker><Name>B</Name><Time>0:20.000</Time></Marker></Markers>` }, 100),
  ]);
  assert.deepEqual(edge?.chapters.map((chapter) => chapter.title), ["A", "B"]);
  assert.equal(edge?.chapters[1].startSeconds, 120);

  const close = embeddedChapters([fileOf({
    mediaMarkers: "<Markers><Marker><Name>A</Name><Time>0:00.000</Time></Marker><Marker><Name>B</Name><Time>0:00.400</Time></Marker><Marker><Name>C</Name><Time>0:10.000</Time></Marker></Markers>",
  }, 30)]);
  assert.deepEqual(close?.chapters.map((chapter) => chapter.title), ["A", "C"]);

  const onlyLater = embeddedChapters([
    fileOf({}, 40),
    fileOf({ chapters: [{ title: "Later", startMs: 5_000 }, { title: "After", startMs: 15_000 }] }, 30),
  ]);
  assert.equal(onlyLater?.chapters[0].startSeconds, 0);
  assert.equal(onlyLater?.chapters[0].title, "Later");
  assert.equal(onlyLater?.chapters[1].startSeconds, 55);

  assert.equal(embeddedChapters([fileOf({ mediaMarkers: "<Markers><Marker><Name>Only</Name><Time>0:01.000</Time></Marker></Markers>" }, 20)]), null);
  assert.equal(stripContinuation("(continued)"), "(continued)");
  const kept = embeddedChapters([fileOf({
    mediaMarkers: "<Markers><Marker><Name>(continued)</Name><Time>0:00.000</Time></Marker><Marker><Name>After</Name><Time>0:05.000</Time></Marker></Markers>",
  }, 20)]);
  assert.equal(kept?.chapters[0].title, "(continued)");

  const messy = embeddedChapters([fileOf({
    mediaMarkers: "<Markers><Marker><Name>North & Hall</Name><Time>0:00.000</Time></Marker><Marker><Name>Caf&eacute; &unknown; Room</Name><Time>0:12.000</Time></Marker><Marker><Name>Broken</Name><Time>nope</Time></Marker></Markers>",
  }, 40)]);
  assert.deepEqual(messy?.chapters.map((chapter) => chapter.title), ["North & Hall", "Café &unknown; Room"]);

  const both = embeddedChapters([fileOf({
    mediaMarkers: "<Markers><Marker><Name>From Markers</Name><Time>0:00.000</Time></Marker><Marker><Name>Also Markers</Name><Time>0:08.000</Time></Marker></Markers>",
    chapters: [{ title: "From Chap", startMs: 0 }, { title: "Other Chap", startMs: 4_000 }],
  }, 20)]);
  assert.equal(both?.source, "mediamarkers");
  assert.deepEqual(both?.chapters.map((chapter) => chapter.title), ["From Markers", "Also Markers"]);
});

test("the tag reader keeps OverDrive markers and ID3 chapters", () => {
  const xml = "<Markers><Marker><Name>One</Name><Time>0:00.000</Time></Marker></Markers>";
  const encodings = [0, 1, 2, 3];
  for (const enc of encodings) {
    for (const version of [3, 4]) {
      const parsed = parseId3v2(tag([frame("TXXX", txxx("OverDrive MediaMarkers", xml, enc), version)], version));
      assert.equal(parsed?.mediaMarkers, xml, `enc ${enc} v2.${version}`);
    }
  }
  const v22 = parseId3v2(tag([frame("TXX", txxx("overdrive mediamarkers", xml, 0), 2)], 2));
  assert.equal(v22?.mediaMarkers, xml);

  const noisy = txxx("OverDrive MediaMarkers", `${xml}ÿ`, 0);
  const unsynced = parseId3v2(tag([frame("TXXX", unsync(noisy), 4, 0x0002)], 4));
  assert.equal(unsynced?.mediaMarkers, `${xml}ÿ`);

  const other = parseId3v2(tag([frame("TXXX", txxx("Comment", xml, 0))], 3));
  assert.equal(other?.mediaMarkers, undefined);

  const withTitle = parseId3v2(tag([frame("CHAP", chap("c1", 1500, "Prologue"))], 3));
  assert.deepEqual(withTitle?.chapters, [{ title: "Prologue", startMs: 1500 }]);
  const bare = parseId3v2(tag([frame("CHAP", chap("c2", 50, null))], 3));
  assert.deepEqual(bare?.chapters, [{ title: "", startMs: 50 }]);
  const ordered = parseId3v2(tag([
    frame("CHAP", chap("b", 2000, "Second")),
    frame("CHAP", chap("a", 100, "First")),
  ], 3));
  assert.deepEqual(ordered?.chapters?.map((chapter) => chapter.title), ["First", "Second"]);

  const picture = new Uint8Array(2_000_000);
  const apic = concat([
    Uint8Array.of(0),
    new Uint8Array(Buffer.from("image/jpeg\0", "latin1")),
    Uint8Array.of(3),
    Uint8Array.of(0),
    picture,
  ]);
  const big = parseId3v2(tag([frame("APIC", apic), frame("TXXX", txxx("OverDrive MediaMarkers", xml, 3))], 3));
  assert.equal(big?.mediaMarkers, xml);
  assert.equal(big?.pictures.length, 1);
});

function clock(seconds: number, kind: "m" | "mm" | "h"): string {
  const ms = Math.round(seconds * 1000);
  const frac = String(ms % 1000).padStart(3, "0");
  const whole = Math.floor(ms / 1000);
  const secs = whole % 60;
  const mins = Math.floor(whole / 60);
  const ss = String(secs).padStart(2, "0");
  if (kind === "h") {
    const hh = Math.floor(mins / 60);
    return `${hh}:${String(mins % 60).padStart(2, "0")}:${ss}.${frac}`;
  }
  if (kind === "mm") return `${String(mins).padStart(2, "0")}:${ss}.${frac}`;
  return `${mins}:${ss}.${frac}`;
}

function markerXml(rows: { name: string; t: number; kind: "m" | "mm" | "h" }[]): string {
  const body = rows.map((row) => `<Marker><Name>${row.name}</Name><Time>${clock(row.t, row.kind)}</Time></Marker>`).join("");
  return `<Markers>${body}</Markers>`;
}

function audioOnly(bytes: Buffer): Buffer {
  if (bytes.length < 10 || bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return bytes;
  const size = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f);
  return bytes.subarray(10 + size);
}

function tone(dir: string, name: string, seconds: number, gaps: readonly (readonly [number, number])[]): Buffer {
  const file = path.join(dir, name);
  const enable = gaps.length ? gaps.map(([start, end]) => `between(t,${start.toFixed(3)},${end.toFixed(3)})`).join("+") : "0";
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", `sine=frequency=220:sample_rate=44100:duration=${seconds}`,
    "-af", `volume=0:enable='${enable}'`,
    "-c:a", "libmp3lame", "-b:a", "64k", file,
  ], { stdio: "ignore" });
  return audioOnly(readFileSync(file));
}

async function durationOf(bytes: Uint8Array, name: string): Promise<number> {
  const info = await inspectFile(new File([Buffer.from(bytes)], name, { type: "audio/mpeg" }));
  assert.ok(info.durationEstimate > 0, name);
  return info.durationEstimate;
}

interface Built {
  overdrive: string[];
  chap: string[];
  plain: string[];
  durations: number[];
}

async function buildFixtures(dir: string): Promise<Built> {
  const requested = [95, 80, 70];
  const rough = requested.map((seconds, index) => tone(dir, `rough-${index}.mp3`, seconds, []));
  const roughDurations = await Promise.all(rough.map((bytes, index) => durationOf(bytes, `rough-${index}.mp3`)));
  const offsets = [0, roughDurations[0], roughDurations[0] + roughDurations[1]];
  const targets = [0, 12.5, 65.25, 135.03, 205.07, 237.07];
  const fileOfTarget = (time: number) => offsets.findIndex((offset, index) => time >= offset && time < offset + roughDurations[index] - 0.5);
  assert.deepEqual(targets.map(fileOfTarget), [0, 0, 0, 1, 2, 2], `durations ${roughDurations.join(",")}`);
  const rel = (time: number) => time - offsets[fileOfTarget(time)];
  const gapsFor = (index: number) => targets
    .filter((time) => time > 0 && fileOfTarget(time) === index)
    .map((time) => [rel(time) - 1.1, rel(time) + 1.1] as const);
  const audio = requested.map((seconds, index) => tone(dir, `audio-${index}.mp3`, seconds, gapsFor(index)));
  const durations = await Promise.all(audio.map((bytes, index) => durationOf(bytes, `audio-${index}.mp3`)));
  const base = [0, durations[0], durations[0] + durations[1]];
  const belongs = (time: number) => base.findIndex((offset, index) => time >= offset && time < offset + durations[index] - 0.5);
  assert.deepEqual(targets.map(belongs), [0, 0, 0, 1, 2, 2], `final ${durations.join(",")}`);
  const relative = (time: number) => time - base[belongs(time)];
  const parts = [
    markerXml([
      { name: "Opening Credits", t: relative(0), kind: "m" },
      { name: "Prologue", t: relative(12.5), kind: "m" },
      { name: "Chapter 1", t: relative(65.25), kind: "mm" },
    ]),
    markerXml([
      { name: "Chapter 1 (continued)", t: 0, kind: "m" },
      { name: "Chapter 2: Caf&eacute; Society", t: relative(135.03), kind: "h" },
    ]),
    markerXml([
      { name: "Chapter 2: Caf&eacute; Society (00:40)", t: 0, kind: "m" },
      { name: "Chapter 3 - Salt & Light", t: relative(205.07), kind: "mm" },
      { name: "End Credits", t: relative(237.07), kind: "h" },
    ]),
  ];
  const encodings = [0, 1, 3];
  const overdrive = parts.map((xml, index) => {
    const marked = concat([tag([frame("TXXX", txxx("OverDrive MediaMarkers", xml, encodings[index]), 3)], 3), audio[index]]);
    const file = path.join(dir, `part-0${index + 1}.mp3`);
    writeFileSync(file, marked);
    return file;
  });
  const chapRows = [
    [{ id: "p", title: "Prologue", t: 0 }, { id: "c1", title: "Chapter 1", t: 30 }],
    [{ id: "c1b", title: "Chapter 1", t: 0 }, { id: "c2", title: "Chapter 2", t: 145.03 - base[1] }],
    [{ id: "c3", title: "Chapter 3", t: 175.07 - base[2] }],
  ];
  const chapFiles = chapRows.map((rows, index) => {
    const frames = rows.map((row) => frame("CHAP", chap(row.id, Math.round(row.t * 1000), row.title)));
    const marked = concat([tag(frames, 3), audio[index]]);
    const file = path.join(dir, `chap-0${index + 1}.mp3`);
    writeFileSync(file, marked);
    return file;
  });
  const plain = audio.map((bytes, index) => {
    const file = path.join(dir, `plain-0${index + 1}.mp3`);
    writeFileSync(file, bytes);
    return file;
  });
  return { overdrive, chap: chapFiles, plain, durations };
}

let built: Promise<Built> | null = null;
function fixtures(): Promise<Built> {
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix65-"));
  return built ??= buildFixtures(dir);
}

test("fixture markers match the reference chapter times", async () => {
  const files = await fixtures();
  const over = await Promise.all(files.overdrive.map(async (file) => inspectFile(new File([readFileSync(file)], path.basename(file), { type: "audio/mpeg" }))));
  assert.deepEqual(over.map((item) => item.tags?.mediaMarkers ? "yes" : "no"), ["yes", "yes", "yes"]);
  const marked = embeddedChapters(over.map((item) => ({ tags: item.tags, duration: item.durationEstimate })));
  assert.equal(marked?.source, "mediamarkers");
  const expected = [
    ["Opening Credits", 0],
    ["Prologue", 12.5],
    ["Chapter 1", 65.25],
    ["Chapter 2: Café Society", 135.03],
    ["Chapter 3 - Salt & Light", 205.07],
    ["End Credits", 237.07],
  ] as const;
  assert.equal(marked?.chapters.length, expected.length);
  marked?.chapters.forEach((chapter, index) => {
    assert.equal(chapter.title, expected[index][0]);
    assert.ok(Math.abs(chapter.startSeconds - expected[index][1]) <= 0.15, `${chapter.title} ${chapter.startSeconds}`);
  });
  assert.equal(marked?.chapters.some((chapter) => /continued|\(00:40\)/i.test(chapter.title)), false);

  const chapInfo = await Promise.all(files.chap.map(async (file) => inspectFile(new File([readFileSync(file)], path.basename(file), { type: "audio/mpeg" }))));
  const fromChap = embeddedChapters(chapInfo.map((item) => ({ tags: item.tags, duration: item.durationEstimate })));
  assert.equal(fromChap?.source, "id3chap");
  const chapExpected = [
    ["Prologue", 0],
    ["Chapter 1", 30],
    ["Chapter 2", 145.03],
    ["Chapter 3", 175.07],
  ] as const;
  assert.equal(fromChap?.chapters.length, chapExpected.length);
  fromChap?.chapters.forEach((chapter, index) => {
    assert.equal(chapter.title, chapExpected[index][0]);
    assert.ok(Math.abs(chapter.startSeconds - chapExpected[index][1]) <= 0.15, `${chapter.title} ${chapter.startSeconds}`);
  });

  const without = embeddedChapters(chapInfo.map((item) => ({ tags: item.tags, duration: item.durationEstimate })).slice(0, 2));
  assert.deepEqual(without?.chapters.map((chapter) => chapter.title), ["Prologue", "Chapter 1", "Chapter 2"]);
  const reordered = embeddedChapters([2, 0, 1].map((index) => ({ tags: over[index].tags, duration: over[index].durationEstimate })));
  assert.equal(reordered?.chapters[0].startSeconds, 0);
  assert.equal(reordered?.chapters[0].title, "Chapter 2: Café Society");
  assert.ok(reordered?.chapters.some((chapter) => chapter.title === "Opening Credits"));
});

async function open(page: Page) {
  await page.goto("http://127.0.0.1:8080/", { waitUntil: "domcontentloaded" });
  await page.locator("h1.wordmark").waitFor();
}

async function drop(page: Page, files: string[]) {
  await page.locator('input[type="file"][accept*="mp3"]').setInputFiles(files);
  await page.locator("#book-title").waitFor({ timeout: 60_000 });
}

function product(asin: string, runtimeSec: number) {
  return { asin, title: BOOK, authors: [AUTHOR], narrators: ["Narrator"], runtimeMin: runtimeSec / 60 };
}

test("the file-names line uses the X and online lines keep theirs", { timeout: 120_000 }, async () => {
  const app = readFileSync(new URL("./app.tsx", import.meta.url), "utf8");
  const filesBranch = app.slice(app.indexOf('origin === "files"'), app.indexOf('origin === "recording"'));
  assert.match(filesBranch, /<NoNamesLine/);
  assert.equal(filesBranch.includes("<LookupCheck"), false);
  assert.match(filesBranch, /offerBreaks/);
  assert.match(filesBranch, /onSplit=\{/);
  assert.equal(filesBranch.includes("(wrong chapter names?)"), false);
  const breaks = app.slice(app.indexOf("lookup.match?.breaksOnly"), app.indexOf("lookup.match?.countMatched"));
  assert.match(breaks, /<NoNamesLine/);
  assert.equal(breaks.includes(">Try again<"), false);
  const names = app.slice(app.indexOf("function NoNamesLine"), app.indexOf("function LookupMiss"));
  assert.match(names, /<LookupX \/>/);
  assert.match(names, /NO_CHAPTER_NAMES_LINE/);
  assert.match(names, /Split at silences/);
  const recording = app.slice(app.indexOf('lookup.match?.origin === "recording"'), app.indexOf('lookup.match?.origin === "markers"'));
  assert.match(recording, /<LookupCheck \/>/);
  const markers = app.slice(app.indexOf('lookup.match?.origin === "markers"'), app.indexOf('lookup.status === "found" && lookup.match ?'));
  assert.match(markers, /<LookupCheck \/>/);
  assert.match(markers, /MARKER_CHAPTER_LINE/);
  assert.match(markers, />Add a link</);
  assert.equal(markers.includes("(wrong chapter names?)"), false);

  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const dir = mkdtempSync(path.join(tmpdir(), "stitch-fix65-icon-"));
  const mode: { kind: "files" | "audible" | "breaks" } = { kind: "files" };
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/alt")) {
        await route.fulfill({ json: { editions: [] } });
        return;
      }
      const region = url.searchParams.get("region");
      const products = mode.kind === "breaks"
        ? (region === "uk" ? [product("B00GENRIC1", 12)] : [])
        : region === "us"
          ? [product(mode.kind === "audible" ? "B00SAMPLE1" : "B00NOMATCH1", 12)]
          : [];
      await route.fulfill({ json: { products } });
    });
    await page.route("**/api.audnex.us/**", async (route) => {
      const titles = mode.kind === "audible"
        ? ["North Hall", "South Hall"]
        : mode.kind === "breaks"
          ? ["Chapter 1", "Chapter 2"]
          : ["North Hall", "South Hall", "East Hall", "West Hall", "Far Hall"];
      const starts = mode.kind === "files" ? [0, 0.4, 0.8, 1.2, 1.6] : [0, 6];
      await route.fulfill({
        json: {
          runtimeLengthMs: 12_000,
          brandIntroDurationMs: 0,
          brandOutroDurationMs: 0,
          chapters: titles.map((title, index) => ({
            title,
            startOffsetMs: Math.round(starts[index] * 1000),
            lengthMs: 6_000,
          })),
        },
      });
    });
    const clip = (seconds: number, name: string) => {
      const file = path.join(dir, name);
      execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", String(seconds), "-c:a", "libmp3lame", "-q:a", "9", file], { stdio: "ignore" });
      return file;
    };
    await open(page);
    await drop(page, [clip(6, "Part 01.mp3"), clip(6, "Part 02.mp3")]);
    await page.locator("#book-title").fill(BOOK);
    await page.locator("#book-author").fill(AUTHOR);
    await page.getByText(FILE_CHAPTER_LINE).waitFor({ timeout: 20_000 });
    const icon = await page.locator(".lookup-status svg.lookup-mark").getAttribute("class");
    assert.match(icon ?? "", /\bmiss\b/);
    assert.equal((icon ?? "").includes("check"), false);
    assert.equal(await page.getByRole("button", { name: "Add a link" }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "Split at silences" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "(wrong chapter names?)" }).count(), 0);

    mode.kind = "audible";
    await page.reload({ waitUntil: "domcontentloaded" });
    await drop(page, [clip(6, "Aud 01.mp3"), clip(6, "Aud 02.mp3")]);
    await page.locator("#book-title").fill(BOOK);
    await page.locator("#book-author").fill(AUTHOR);
    await page.getByText("Chapter names found on Audible.").waitFor({ timeout: 20_000 });
    const audible = await page.locator(".lookup-status svg.lookup-mark").getAttribute("class");
    assert.match(audible ?? "", /\bcheck\b/);
    assert.equal(await page.getByRole("button", { name: "(wrong chapter names?)" }).count(), 1);

    mode.kind = "breaks";
    await page.reload({ waitUntil: "domcontentloaded" });
    await drop(page, [clip(6, "Chapter 1.mp3"), clip(6, "Chapter 2.mp3")]);
    await page.locator("#book-title").fill(BOOK);
    await page.locator("#book-author").fill(AUTHOR);
    await page.getByText("Chapter names found on Audible.").waitFor({ timeout: 20_000 });
    const generic = await page.locator(".lookup-status svg.lookup-mark").getAttribute("class");
    assert.match(generic ?? "", /\bcheck\b/);
    assert.equal(await page.getByRole("button", { name: "(wrong chapter names?)" }).count(), 1);
  } finally {
    await browser.close();
  }
});

test("embedded markers become the chapter list without a lookup", { timeout: 240_000 }, async () => {
  const files = await fixtures();
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const hits: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (url.includes("stitch-relay") || url.includes("audnex") || url.includes("api.audnex")) hits.push(url);
  });
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", (route) => route.fulfill({ json: { products: [], editions: [] } }));
    await page.route("**/api.audnex.us/**", (route) => route.fulfill({
      json: {
        runtimeLengthMs: 245_000,
        brandIntroDurationMs: 0,
        brandOutroDurationMs: 0,
        chapters: [
          { title: "North Hall", startOffsetMs: 0, lengthMs: 120_000 },
          { title: "South Hall", startOffsetMs: 120_000, lengthMs: 125_000 },
        ],
      },
    }));
    await open(page);
    await drop(page, files.overdrive);
    try {
      await page.getByText(MARKER_CHAPTER_LINE).waitFor({ timeout: 20_000 });
    } catch (error) {
      const text = await page.locator(".lookup-line").innerText().catch(() => "");
      const names = await page.locator(".name-clip, .name").allInnerTexts().catch(() => []);
      throw new Error(`${text}\n${names.join(" | ")}\n${error}`);
    }
    await page.locator(".name-clip", { hasText: "Opening Credits" }).waitFor();
    const names = await page.locator(".name-clip").allInnerTexts();
    assert.deepEqual(names, [
      "Opening Credits",
      "Prologue",
      "Chapter 1",
      "Chapter 2: Café Society",
      "Chapter 3 - Salt & Light",
      "End Credits",
    ]);
    const icon = await page.locator(".lookup-status svg.lookup-mark").getAttribute("class");
    assert.match(icon ?? "", /\bcheck\b/);
    assert.equal(await page.getByRole("button", { name: "Add a link" }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "(wrong chapter names?)" }).count(), 0);
    assert.equal(hits.length, 0);
    await page.locator("#book-title").fill(BOOK);
    await page.locator("#book-author").fill(AUTHOR);
    await page.waitForTimeout(1500);
    assert.equal(hits.length, 0, hits.join("\n"));

    await page.getByRole("button", { name: "Add a link" }).click();
    await page.locator(".lookup-form input").fill("https://www.audible.com/pd/B00SAMPLE1");
    await page.getByRole("button", { name: "Use this link" }).click();
    await page.getByText("Chapter names found on Audible.").waitFor({ timeout: 20_000 });
    await page.locator(".name-clip", { hasText: "North Hall" }).waitFor();
    await page.locator(".toolbar-actions").getByRole("button", { name: "Undo", exact: true }).click();
    try {
      await page.getByText(MARKER_CHAPTER_LINE).waitFor({ timeout: 20_000 });
    } catch (error) {
      const text = await page.locator(".lookup-line").innerText().catch(() => "");
      const names = await page.locator(".name-clip").allInnerTexts().catch(() => []);
      throw new Error(`${text}\n${names.join(" | ")}\n${error}`);
    }
    await page.locator(".name-clip", { hasText: "Opening Credits" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "(wrong chapter names?)" }).count(), 0);

    await page.getByRole("button", { name: "Stitch It" }).click();
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 180_000 }),
      page.getByRole("button", { name: "Download" }).click(),
    ]);
    const saved = path.join(path.dirname(files.overdrive[0]), "book.m4b");
    await download.saveAs(saved);
    const probe = execFileSync("ffprobe", ["-v", "error", "-show_chapters", "-of", "json", saved], { encoding: "utf8" });
    const chapters = (JSON.parse(probe).chapters ?? []) as { start_time?: string; tags?: { title?: string } }[];
    assert.equal(chapters.length, 6);
    const expected = [
      ["Opening Credits", 0],
      ["Prologue", 12.5],
      ["Chapter 1", 65.25],
      ["Chapter 2: Café Society", 135.03],
      ["Chapter 3 - Salt & Light", 205.07],
      ["End Credits", 237.07],
    ] as const;
    chapters.forEach((chapter, index) => {
      assert.equal(chapter.tags?.title, expected[index][0]);
      assert.ok(Math.abs(Number(chapter.start_time) - expected[index][1]) <= 0.15, `${chapter.tags?.title} ${chapter.start_time}`);
    });
  } finally {
    await browser.close();
  }
});

test("leaving a part out or moving it rebuilds the marker chapters", { timeout: 120_000 }, async () => {
  const files = await fixtures();
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", (route) => route.fulfill({ json: { products: [], editions: [] } }));
    await page.route("**/api.audnex.us/**", (route) => route.fulfill({ json: {} }));
    await open(page);
    await drop(page, files.overdrive.slice(0, 2));
    await page.getByText(MARKER_CHAPTER_LINE).waitFor({ timeout: 20_000 });
    assert.deepEqual(await page.locator(".name-clip").allInnerTexts(), [
      "Opening Credits",
      "Prologue",
      "Chapter 1",
      "Chapter 2: Café Society",
    ]);
    await page.locator('input[type="file"][accept*="mp3"]').setInputFiles([files.overdrive[2]]);
    await page.locator(".name-clip", { hasText: "End Credits" }).waitFor({ timeout: 20_000 });
    assert.equal((await page.locator(".name-clip").allInnerTexts()).length, 6);

    const dir = path.dirname(files.overdrive[0]);
    const moved = [files.overdrive[2], files.overdrive[0], files.overdrive[1]].map((file, index) => {
      const next = path.join(dir, `${index}-${path.basename(file)}`);
      writeFileSync(next, readFileSync(file));
      return next;
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await drop(page, moved);
    await page.getByText(MARKER_CHAPTER_LINE).waitFor({ timeout: 20_000 });
    const titles = await page.locator(".name-clip").allInnerTexts();
    assert.equal(titles[0], "Chapter 2: Café Society");
    assert.ok(titles.includes("Opening Credits"));
    assert.ok(titles.includes("Chapter 3 - Salt & Light"));
    assert.equal(await page.getByRole("button", { name: "(wrong chapter names?)" }).count(), 0);
  } finally {
    await browser.close();
  }
});

test("ID3 chapters are used when the files have no MediaMarkers", { timeout: 120_000 }, async () => {
  const files = await fixtures();
  const browser = await chromium.launch({ executablePath: chrome });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const hits: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (url.includes("stitch-relay") || url.includes("audnex")) hits.push(url);
  });
  try {
    await page.route("**/stitch-relay.stitch-m4b.workers.dev/**", (route) => route.fulfill({ json: { products: [], editions: [] } }));
    await page.route("**/api.audnex.us/**", (route) => route.fulfill({ json: {} }));
    await open(page);
    await drop(page, files.chap);
    await page.getByText(MARKER_CHAPTER_LINE).waitFor({ timeout: 20_000 });
    assert.deepEqual(await page.locator(".name-clip").allInnerTexts(), ["Prologue", "Chapter 1", "Chapter 2", "Chapter 3"]);
    assert.equal(hits.length, 0);
    await page.locator("#book-title").fill(BOOK);
    await page.locator("#book-author").fill(AUTHOR);
    await page.waitForTimeout(1000);
    assert.equal(hits.length, 0);
    assert.equal(await page.getByRole("button", { name: "(wrong chapter names?)" }).count(), 0);
    const icon = await page.locator(".lookup-status svg.lookup-mark").getAttribute("class");
    assert.match(icon ?? "", /\bcheck\b/);
  } finally {
    await browser.close();
  }
});

test("app code has no title, author, narrator, or ASIN literals", () => {
  const source = ["lookup.ts", "app.tsx", "markers.ts", "../../packages/engine/src/id3.ts"].map((name) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8")).join("\n");
  assert.equal(/\bB0[0-9A-Z]{8}\b/.test(source), false);
  assert.equal(/\b\d{9}[\dX]\b/.test(source), false);
  for (const literal of ["Buried Giant", "Ishiguro", "Remains of the Day", "Dune", "Frank Herbert", "Kazuo", "Dominic West", "Horovitch", "Nicholas Guy", "Gawain", "Café", "Salt & Light"]) {
    assert.equal(source.includes(literal), false, literal);
  }
  assert.equal(MARKER_CHAPTER_LINE, "Chapter names found in the files.");
  assert.equal(FILE_CHAPTER_LINE, "No chapter names found online.");
});
