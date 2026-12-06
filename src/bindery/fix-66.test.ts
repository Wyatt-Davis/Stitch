import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readFrameHeader } from "../../packages/engine/src/id3.ts";
import { inspectBytes, inspectFile, TAIL_BYTES, type BlobLike } from "../../packages/engine/src/inspect.ts";
import { SyncMp3Decoder } from "../../packages/engine/src/decode.ts";
import { formatClock, formatStatsDuration } from "./format.ts";
import { embeddedChapters, stripContinuation } from "./markers.ts";

const SR = 44100;

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function blob(bytes: Uint8Array): BlobLike {
  return {
    size: bytes.length,
    slice(start = 0, end = bytes.length) {
      const from = Math.max(0, start);
      const to = Math.min(bytes.length, end ?? bytes.length);
      const view = bytes.subarray(from, to);
      return {
        async arrayBuffer() {
          return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer;
        },
      };
    },
  };
}

function id3v2(body = 0): Uint8Array {
  const b = new Uint8Array(10 + body);
  b.set([0x49, 0x44, 0x33, 0x03, 0x00, 0x00]);
  b[6] = (body >>> 21) & 0x7f;
  b[7] = (body >>> 14) & 0x7f;
  b[8] = (body >>> 7) & 0x7f;
  b[9] = body & 0x7f;
  return b;
}

function id3v1(): Uint8Array {
  const b = new Uint8Array(128);
  b.set([0x54, 0x41, 0x47]);
  return b;
}

/** MPEG1 Layer III, 44.1 kHz stereo. Bitrate index 5 is 64 kbps (208 + padding). */
function mp3Frame(padding: 0 | 1, bitrateIndex = 5): Uint8Array {
  const probe = readFrameHeader(Uint8Array.of(0xff, 0xfb, (bitrateIndex << 4) | (padding << 1), 0x00), 0);
  if (!probe) throw new Error("frame header");
  const frame = new Uint8Array(probe.frameBytes);
  frame[0] = 0xff;
  frame[1] = 0xfb;
  frame[2] = (bitrateIndex << 4) | (padding << 1);
  return frame;
}

function frames(count: number, bitrateIndex = 5, alternatePadding = true): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let i = 0; i < count; i++) out.push(mp3Frame(alternatePadding && i % 2 === 1 ? 1 : 0, bitrateIndex));
  return out;
}

function apeTag(payload: Uint8Array): Uint8Array {
  const key = Uint8Array.of(..."cover".split("").map((ch) => ch.charCodeAt(0)), 0);
  const item = new Uint8Array(8 + key.length + payload.length);
  const itemView = new DataView(item.buffer);
  itemView.setUint32(0, payload.length, true);
  itemView.setUint32(4, 2, true);
  item.set(key, 8);
  item.set(payload, 8 + key.length);
  const tagSize = item.length + 32;
  const block = (flags: number) => {
    const b = new Uint8Array(32);
    b.set([0x41, 0x50, 0x45, 0x54, 0x41, 0x47, 0x45, 0x58]);
    const view = new DataView(b.buffer);
    view.setUint32(8, 2000, true);
    view.setUint32(12, tagSize, true);
    view.setUint32(16, 1, true);
    view.setUint32(20, flags, true);
    return b;
  };
  return concat([block(0x80000000 | 0x20000000), item, block(0x80000000)]);
}

function lyrics3(text: string): Uint8Array {
  const body = `LYRICSBEGIN${text}`;
  const len = String(body.length).padStart(6, "0");
  return new Uint8Array(Buffer.from(`${body}${len}LYRICS200`, "latin1"));
}

function shownSeconds(text: string): number {
  const parts = text.split(":").map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return parts[0] * 60 + parts[1];
}

test("NBSP and other unicode spaces are whitespace in marker names", () => {
  const nbsp = "\u00a0".repeat(6);
  assert.equal(stripContinuation(`${nbsp}Day 2 - Morning (00:00)`), "Day 2 - Morning");
  assert.equal(stripContinuation("Day\u200b 3\u3000- Evening (00:00)"), "Day 3 - Evening");
  assert.equal(stripContinuation("\u200b(continued)"), "(continued)");
  const found = embeddedChapters([
    {
      tags: { mediaMarkers: `<Markers><Marker><Name>Day 2 - Morning</Name><Time>0:00.000</Time></Marker></Markers>` },
      duration: 30,
    },
    {
      tags: { mediaMarkers: `<Markers><Marker><Name>${nbsp}Day\u200b 2\u3000- Morning (00:00)</Name><Time>0:00.000</Time></Marker><Marker><Name>Later</Name><Time>0:10.000</Time></Marker></Markers>` },
      duration: 30,
    },
  ]);
  assert.deepEqual(found?.chapters.map((chapter) => chapter.title), ["Day 2 - Morning", "Later"]);
});

test("embedded markers from the real-files manifest keep the eight chapter times", () => {
  const expected = JSON.parse(readFileSync(new URL("../../FIX-65-fixtures/real-remains-expected.json", import.meta.url), "utf8")) as {
    totalSeconds: number;
    chapters: { title: string; startSeconds: number; lengthShown: string }[];
    parts: { frames: number; mediaMarkersRaw: string }[];
  };
  const durations = expected.parts.map((part) => (part.frames * 1152) / SR);
  const total = durations.reduce((sum, n) => sum + n, 0);
  assert.ok(Math.abs(total - expected.totalSeconds) < 0.005, String(total));
  assert.equal(formatStatsDuration(total), "8h 8m");
  const found = embeddedChapters(expected.parts.map((part, index) => ({
    tags: { mediaMarkers: part.mediaMarkersRaw },
    duration: durations[index],
  })));
  assert.equal(found?.chapters.length, expected.chapters.length);
  found?.chapters.forEach((chapter, index) => {
    const row = expected.chapters[index];
    assert.equal(chapter.title, row.title);
    assert.equal(chapter.title, chapter.title.trim());
    assert.equal(chapter.title.includes("(00:00)"), false);
    assert.ok(Math.abs(chapter.startSeconds - row.startSeconds) <= 0.1, `${chapter.title} ${chapter.startSeconds}`);
    const end = found.chapters[index + 1]?.startSeconds ?? total;
    const shown = shownSeconds(formatClock(end - chapter.startSeconds));
    assert.ok(Math.abs(shown - shownSeconds(row.lengthShown)) <= 1, `${chapter.title} ${formatClock(end - chapter.startSeconds)} vs ${row.lengthShown}`);
  });
});

test("CBR without Xing counts frames and a large APE tag is not audio", async () => {
  const count = 1000;
  const audio = frames(count);
  const audioBytes = concat(audio);
  const tag = id3v2(64);
  const picture = new Uint8Array(40_000);
  picture[0] = 0xff;
  picture[1] = 0xd8;
  const ape = apeTag(picture);
  assert.ok(ape.length > TAIL_BYTES);
  const file = concat([tag, audioBytes, ape, id3v1()]);
  const apeAt = tag.length + audioBytes.length;
  const result = await inspectFile(blob(file));
  const exact = (count * 1152) / SR;
  assert.equal(result.rejected, false);
  assert.equal(result.mpeg?.vbrHeader ?? null, null);
  assert.equal(result.audioEnd, apeAt);
  assert.ok(result.audioEnd! < file.length - TAIL_BYTES, "the tag extends past the tail read");
  assert.ok(Math.abs(result.durationEstimate - exact) <= 0.03, `estimate ${result.durationEstimate}`);
  assert.ok(Math.abs(result.expectedDurationSeconds - exact) <= 0.03, `expected ${result.expectedDurationSeconds}`);
  const first = readFrameHeader(audio[0], 0)!;
  const byFirst = ((audioBytes.length / first.frameBytes) * 1152) / SR;
  assert.ok(Math.abs(byFirst - exact) > 0.03, "the first-frame shortcut should be the wrong one");

  const head = file.subarray(tag.length, tag.length + 64 * 1024);
  const tailStart = Math.max(tag.length, file.length - TAIL_BYTES);
  const fallback = inspectBytes({
    size: file.length,
    tagBytes: file.subarray(0, tag.length),
    audioStart: tag.length,
    head,
    tailStart,
    tail: file.subarray(tailStart),
  });
  const avg = (1152 / 8) * 64 * 1000 / SR;
  const byAvg = (audioBytes.length / avg) * 1152 / SR;
  assert.ok(Math.abs(fallback.durationEstimate - Math.max(0, byAvg - 529 / SR)) < 1e-6);
  assert.equal(fallback.audioEnd, apeAt);
});

test("a small APE tag, no trailer, and Lyrics3 plus ID3v1 end at the audio", async () => {
  const count = 80;
  const audio = concat(frames(count));
  const exact = (count * 1152) / SR;
  const smallApe = apeTag(new Uint8Array(200));
  assert.ok(smallApe.length < TAIL_BYTES);
  const withApe = concat([id3v2(), audio, smallApe, id3v1()]);
  const apeAt = 10 + audio.length;
  const apeResult = await inspectFile(blob(withApe));
  assert.equal(apeResult.audioEnd, apeAt);
  assert.ok(Math.abs(apeResult.durationEstimate - exact) <= 0.03);

  const bare = concat([id3v2(), audio]);
  const bareResult = await inspectFile(blob(bare));
  assert.equal(bareResult.audioEnd, bare.length);
  assert.ok(Math.abs(bareResult.expectedDurationSeconds - exact) <= 0.03);

  const lyrics = lyrics3("hello");
  const withLyrics = concat([id3v2(), audio, lyrics, id3v1()]);
  const lyricsResult = await inspectFile(blob(withLyrics));
  assert.equal(lyricsResult.audioEnd, 10 + audio.length);
  assert.ok(Math.abs(lyricsResult.durationEstimate - exact) <= 0.03);
});

test("a Xing frame count is the duration, and VBR without Xing is still an exact count", async () => {
  const audioFrames = frames(40);
  const xing = mp3Frame(0);
  xing.set([0x58, 0x69, 0x6e, 0x67], 36);
  const claimed = 80;
  const audioLength = xing.length + audioFrames.reduce((sum, frame) => sum + frame.length, 0);
  const view = new DataView(xing.buffer, xing.byteOffset, xing.byteLength);
  view.setUint32(40, 0x00000003);
  view.setUint32(44, claimed);
  view.setUint32(48, audioLength);
  const file = concat([id3v2(), xing, ...audioFrames]);
  const result = await inspectFile(blob(file));
  const fromHeader = (claimed * 1152) / SR;
  const fromCount = ((audioFrames.length + 1) * 1152) / SR;
  assert.equal(result.mpeg?.vbrHeader, "Xing");
  assert.ok(Math.abs(result.durationEstimate - fromHeader) < 0.001, `xing ${result.durationEstimate}`);
  assert.ok(Math.abs(result.durationEstimate - fromCount) > 0.5);

  const mixed: Uint8Array[] = [];
  for (let i = 0; i < 50; i++) mixed.push(mp3Frame(i % 2 === 1 ? 1 : 0, i % 2 === 0 ? 5 : 9));
  const vbr = concat([id3v2(), concat(mixed)]);
  const vbrResult = await inspectFile(blob(vbr));
  assert.equal(vbrResult.mpeg?.vbrHeader ?? null, null);
  assert.ok(Math.abs(vbrResult.expectedDurationSeconds - (50 * 1152) / SR) <= 0.03, String(vbrResult.expectedDurationSeconds));
});

test("the counted duration matches the samples the decoder writes", async () => {
  const count = 120;
  const file = concat([id3v2(), concat(frames(count)), apeTag(new Uint8Array(100)), id3v1()]);
  const info = await inspectFile(blob(file));
  const decoder = await SyncMp3Decoder.create();
  decoder.resetSync();
  const audio = file.subarray(info.audioOffset ?? 0, info.audioEnd ?? file.length);
  let samples = 0;
  let rate = SR;
  for (let at = 0; at < audio.length; at += 4096) {
    const decoded = decoder.decode(audio.subarray(at, Math.min(audio.length, at + 4096)));
    samples += decoded.samples;
    if (decoded.sampleRate) rate = decoded.sampleRate;
  }
  const flushed = decoder.decode(new Uint8Array(2881));
  samples += flushed.samples;
  const seconds = samples / rate;
  const exact = (count * 1152) / SR;
  // No Xing header, so mpg123 writes one frame of samples per frame. The
  // estimate keeps the existing 529-sample decoder delay (0.012 s).
  assert.ok(Math.abs(seconds - exact) <= 2 / SR, `decoded ${seconds} vs ${exact} (${samples} samples)`);
  assert.ok(Math.abs(info.expectedDurationSeconds - exact) <= 2 / SR);
  assert.ok(Math.abs(seconds - info.durationEstimate - 529 / SR) <= 2 / SR, `${seconds} vs ${info.durationEstimate}`);
  assert.ok(Math.abs(info.durationEstimate - exact) <= 0.012 + 1e-9);
});
