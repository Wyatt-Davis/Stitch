import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, statSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { parseMpegInfo, readFrameHeader } from "../../packages/engine/src/id3.ts";
import { inspectFile, type BlobLike } from "../../packages/engine/src/inspect.ts";

function encode(out: string, extra: string[]) {
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    ...extra, "-c:a", "libmp3lame", out,
  ], { stdio: "ignore" });
}

function openBlob(file: string, onRead?: (n: number) => void): BlobLike {
  const size = statSync(file).size;
  const fd = openSync(file, "r");
  return {
    size,
    slice(start = 0, end = size) {
      const from = Math.max(0, start);
      const to = Math.min(size, end ?? size);
      return {
        async arrayBuffer() {
          const len = Math.max(0, to - from);
          onRead?.(len);
          const buf = Buffer.alloc(len);
          let off = 0;
          while (off < len) off += readSync(fd, buf, off, len - off, from + off);
          return buf.buffer.slice(buf.byteOffset, buf.byteOffset + len);
        },
      };
    },
  };
}

/** Duration the old first-frame bitrate shortcut would report for a headerless file. */
function legacyEstimate(bytes: Uint8Array): number {
  const mpeg = parseMpegInfo(bytes, 0);
  assert.ok(mpeg);
  assert.equal(mpeg.vbrHeader, null);
  const h = readFrameHeader(bytes, mpeg.offset);
  assert.ok(h);
  const frames = (bytes.length - mpeg.offset) / h.frameBytes;
  return Math.max(0, (frames * h.samplesPerFrame - 529) / h.sampleRate);
}

test("a 6.0 s VBR file without Xing is estimated within 0.2 s", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fix15-vbr-"));
  const file = path.join(dir, "vbr.mp3");
  encode(file, ["-t", "6", "-q:a", "5", "-write_xing", "0"]);
  const result = await inspectFile(openBlob(file));
  assert.equal(result.rejected, false);
  assert.equal(result.mpeg?.vbrHeader ?? null, null);
  assert.ok(Math.abs(result.durationEstimate - 6) <= 0.2, `estimated ${result.durationEstimate}`);
});

test("CBR without Xing is the frame count, not the first frame's size", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fix15-cbr-"));
  const file = path.join(dir, "cbr.mp3");
  encode(file, ["-t", "3", "-b:a", "128k", "-write_xing", "0"]);
  const bytes = new Uint8Array(readFileSync(file));
  const result = await inspectFile(openBlob(file));
  assert.equal(result.rejected, false);
  assert.equal(result.mpeg?.vbrHeader ?? null, null);
  const exact = frameDuration(bytes, result.audioOffset ?? 0, result.audioEnd ?? bytes.length);
  assert.ok(Math.abs(result.expectedDurationSeconds - exact) <= 0.03, `expected ${result.expectedDurationSeconds} vs ${exact}`);
  assert.ok(Math.abs(result.durationEstimate - exact) <= 0.03, `estimate ${result.durationEstimate} vs ${exact}`);
  const legacy = legacyEstimate(bytes);
  if (Math.abs(legacy - exact) > 0.02) assert.ok(Math.abs(result.durationEstimate - exact) < Math.abs(legacy - exact));
});

test("a 100 MB CBR file without Xing is counted from its frames", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fix15-big-"));
  const seedPath = path.join(dir, "seed.mp3");
  encode(seedPath, ["-t", "1", "-b:a", "128k", "-write_xing", "0"]);
  const seed = new Uint8Array(readFileSync(seedPath));
  const seedInfo = await inspectFile(openBlob(seedPath));
  assert.equal(seedInfo.rejected, false);
  const audio = seed.subarray(seedInfo.audioOffset ?? 0, seedInfo.audioEnd ?? seed.length);
  const big = path.join(dir, "big.mp3");
  const out = openSync(big, "w");
  const target = 100 * 1024 * 1024;
  let written = 0;
  while (written < target) {
    writeSync(out, audio);
    written += audio.length;
  }
  closeSync(out);

  let readBytes = 0;
  const blob = openBlob(big, (n) => {
    readBytes += n;
  });
  const t0 = performance.now();
  const result = await inspectFile(blob);
  const elapsed = performance.now() - t0;
  const exact = frameDuration(new Uint8Array(readFileSync(big)), result.audioOffset ?? 0, result.audioEnd ?? written);
  assert.ok(Math.abs(result.expectedDurationSeconds - exact) <= 0.03, `expected ${result.expectedDurationSeconds} vs ${exact}`);
  assert.ok(Math.abs(result.durationEstimate - exact) <= 0.03, `estimate ${result.durationEstimate} vs ${exact}`);
  assert.ok(readBytes > target / 2, `read ${readBytes} bytes of a ${written}-byte file`);
  assert.ok(elapsed < 8000, `inspect took ${elapsed.toFixed(1)} ms`);
});

function frameDuration(bytes: Uint8Array, start: number, end: number): number {
  const h0 = readFrameHeader(bytes, start);
  assert.ok(h0);
  let frames = 0;
  let o = start;
  while (o + 4 <= end) {
    const h = readFrameHeader(bytes, o);
    if (!h || h.sampleRate !== h0.sampleRate || h.layer !== h0.layer || o + h.frameBytes > end) break;
    frames += 1;
    o += h.frameBytes;
  }
  return (frames * h0.samplesPerFrame) / h0.sampleRate;
}
