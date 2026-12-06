import assert from "node:assert/strict";
import test from "node:test";
import { buildAudioSpecificConfig } from "../../packages/engine/src/aac.ts";
import { runWithEncoderFallback } from "../../packages/engine/src/build.ts";
import { BinderyError } from "../../packages/engine/src/errors.ts";
import { M4BWriter } from "../../packages/engine/src/mp4writer.ts";
import { MemorySink } from "../../packages/engine/src/sink.ts";

const SAMPLE_RATE = 44100;

function neroChapters(header: Uint8Array): { title: string; startSample: number }[] {
  let at = -1;
  for (let i = 0; i < header.length - 4; i++) {
    if (header[i] === 0x63 && header[i + 1] === 0x68 && header[i + 2] === 0x70 && header[i + 3] === 0x6c) {
      at = i;
      break;
    }
  }
  if (at < 0) throw new Error("no chapter list");
  let p = at + 4 + 4 + 4;
  const count = header[p++];
  const chapters: { title: string; startSample: number }[] = [];
  for (let n = 0; n < count; n++) {
    let ticks = 0;
    for (let b = 0; b < 8; b++) ticks = ticks * 256 + header[p++];
    const len = header[p++];
    const title = new TextDecoder().decode(header.subarray(p, p + len));
    p += len;
    chapters.push({ title, startSample: Math.round((ticks * SAMPLE_RATE) / 10_000_000) });
  }
  return chapters;
}

test("a mock encoder that returns N−2256 samples finishes and keeps chapter starts", () => {
  const inputSamples = SAMPLE_RATE * 100;
  const shortBy = 2256;
  const encoderDelay = 1600;
  const mediaSamples = inputSamples - shortBy + encoderDelay;
  assert.equal(mediaSamples % 1024, 0);
  const sink = new MemorySink();
  const writer = new M4BWriter(
    { sampleRate: SAMPLE_RATE, channels: 1, audioSpecificConfig: buildAudioSpecificConfig(SAMPLE_RATE, 1), encoderDelay },
    sink,
  );
  const frame = new Uint8Array([0x21, 0x10, 0x04, 0x60]);
  for (let i = 0; i < mediaSamples / 1024; i++) writer.addFrame(frame, 1024);
  const chapters = [
    { title: "Opening", startSample: 0 },
    { title: "Middle", startSample: SAMPLE_RATE * 30 },
    { title: "End", startSample: SAMPLE_RATE * 70 },
  ];
  const starts = chapters.map((chapter) => chapter.startSample);
  const header = writer.finalize({
    chapters,
    metadata: { title: "Hundred", author: "A" },
    totalSamples: inputSamples,
  });
  const duration = writer.layout?.durationSamples ?? 0;
  assert.equal(duration, inputSamples - shortBy);
  assert.ok(((inputSamples - duration) / SAMPLE_RATE) * 1000 <= 60);
  assert.deepEqual(chapters.map((chapter) => chapter.startSample), starts);
  assert.deepEqual(neroChapters(header).map((chapter) => chapter.startSample), starts);
});

test("a fast path INTERNAL error runs the ffmpeg fallback once", async () => {
  const events: string[] = [];
  const book = await runWithEncoderFallback({
    allowFallback: true,
    usedFast: () => true,
    discard: () => { events.push("discard"); },
    run: async (which) => {
      events.push(which);
      if (which === "webcodecs") throw new BinderyError({ code: "INTERNAL", message: "totalSamples must be 1..4407744, got 4410000" });
      return "m4b";
    },
  });
  assert.equal(book, "m4b");
  assert.deepEqual(events, ["webcodecs", "discard", "ffmpeg"]);
});

test("CANCELLED never triggers the fallback", async () => {
  let runs = 0;
  await assert.rejects(
    () => runWithEncoderFallback({
      allowFallback: true,
      usedFast: () => true,
      discard: () => { throw new Error("discarded"); },
      run: async () => {
        runs++;
        throw new BinderyError({ code: "CANCELLED", message: "Cancelled" });
      },
    }),
    (err: BinderyError) => err.code === "CANCELLED",
  );
  assert.equal(runs, 1);

  runs = 0;
  await assert.rejects(
    () => runWithEncoderFallback({
      allowFallback: true,
      usedFast: () => true,
      discard: () => { throw new Error("discarded"); },
      run: async () => {
        runs++;
        throw new BinderyError({ code: "NO_SPACE", message: "Not enough storage space" });
      },
    }),
    (err: BinderyError) => err.code === "NO_SPACE",
  );
  assert.equal(runs, 1);
});
