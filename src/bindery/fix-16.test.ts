import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildAudioSpecificConfig } from "../../packages/engine/src/aac.ts";
import { buildBook } from "../../packages/engine/src/build.ts";
import { SyncMp3Decoder, type SyncFile } from "../../packages/engine/src/decode.ts";
import { inspectFile } from "../../packages/engine/src/inspect.ts";
import { MemorySink } from "../../packages/engine/src/sink.ts";

function mp3(): Uint8Array {
  const dir = mkdtempSync(path.join(tmpdir(), "fix16-src-"));
  const file = path.join(dir, "Chapter 1.mp3");
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", "0.4", "-c:a", "libmp3lame", "-q:a", "9", "-write_xing", "0", file,
  ], { stdio: "ignore" });
  return new Uint8Array(readFileSync(file));
}

const AUDIO = mp3();

function tagsOf(file: string): Record<string, string> {
  const probe = spawnSync("ffprobe", [
    "-v", "error", "-show_entries", "format_tags", "-of", "json", file,
  ], { encoding: "utf8" });
  assert.equal(probe.status, 0, probe.stderr);
  const parsed = JSON.parse(probe.stdout) as { format?: { tags?: Record<string, string> } };
  return parsed.format?.tags ?? {};
}

async function makeBook(author: string): Promise<string> {
  const file: SyncFile = {
    name: "Chapter 1.mp3",
    size: AUDIO.length,
    readSync: (start, end) => AUDIO.subarray(start, end),
  };
  const inspection = await inspectFile(new Blob([AUDIO as BlobPart]));
  const decoder = await SyncMp3Decoder.create();
  const sink = new MemorySink();
  const asc = buildAudioSpecificConfig(44100, 1);
  try {
    const result = await buildBook({
      files: [file],
      inspections: [inspection],
      plan: { chapters: [{ fileIndex: 0, title: "Chapter 1" }] },
      metadata: { title: "Quiet", author },
      decoder,
      sink,
      createEncoder: async () => ({
        kind: "ffmpeg",
        primingSource: "test",
        encodeMs: 0,
        close() {},
        async run(pull, onFrame) {
          while (pull()) { /* drain so chapter lengths come from the file */ }
          onFrame(new Uint8Array([0x21, 0x10, 0x04, 0x60]), { asc, encoderDelay: 0 });
          return { asc, encoderDelay: 0 };
        },
      }),
    });
    const payload = sink.toBytes();
    const bytes = new Uint8Array(result.header.length + payload.length);
    bytes.set(result.header, 0);
    bytes.set(payload, result.header.length);
    const out = path.join(mkdtempSync(path.join(tmpdir(), "fix16-m4b-")), "book.m4b");
    writeFileSync(out, bytes);
    return out;
  } finally {
    decoder.free();
  }
}

test("ffprobe shows encoder=Stitch and no Bindery in the metadata", async () => {
  const file = await makeBook("Ada");
  const tags = tagsOf(file);
  assert.equal(tags.encoder, "Stitch");
  const dump = spawnSync("ffprobe", ["-hide_banner", "-show_format", "-show_streams", file], { encoding: "utf8" });
  const text = `${dump.stdout}\n${dump.stderr}`;
  assert.equal(text.includes("Bindery"), false);
  assert.match(text, /encoder\s*[:=]\s*Stitch/);
});

test("a blank author writes no artist or album_artist tags", async () => {
  const tags = tagsOf(await makeBook(""));
  assert.equal("artist" in tags, false);
  assert.equal("album_artist" in tags, false);
  assert.equal(tags.encoder, "Stitch");
});
