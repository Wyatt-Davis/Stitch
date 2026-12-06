import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { coverReadNote, normalizeCover } from "./cover.ts";

function picture(kind: "rgb" | "cmyk" | "webp" | "truncated"): Uint8Array {
  const script = `
import sys
from io import BytesIO
from PIL import Image
kind = sys.argv[1]
buf = BytesIO()
if kind == "cmyk":
    Image.new("CMYK", (40, 30), (10, 20, 30, 40)).save(buf, "JPEG", quality=85)
elif kind == "webp":
    Image.new("RGB", (24, 24), (1, 2, 3)).save(buf, "WEBP", quality=80)
elif kind == "truncated":
    Image.new("RGB", (32, 32), (200, 10, 10)).save(buf, "JPEG", quality=90)
    raw = buf.getvalue()
    sys.stdout.buffer.write(raw[: max(16, len(raw) // 2)])
    sys.exit(0)
else:
    Image.new("RGB", (48, 48), (9, 8, 7)).save(buf, "JPEG", quality=90, progressive=False)
sys.stdout.buffer.write(buf.getvalue())
`;
  const result = spawnSync("python3", ["-c", script, kind], { maxBuffer: 8 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(result.stderr.toString());
  return new Uint8Array(result.stdout);
}

function pilMode(bytes: Uint8Array): string {
  const result = spawnSync("python3", ["-c", `
import sys
from io import BytesIO
from PIL import Image
im = Image.open(BytesIO(sys.stdin.buffer.read()))
im.load()
sys.stdout.write(im.format + " " + im.mode)
`], { input: Buffer.from(bytes) });
  if (result.status !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString();
}

test("a truncated JPEG isn't used and the note appears", async () => {
  const settled = await normalizeCover("cover.jpg", picture("truncated"));
  assert.equal(settled.ok, false);
  if (!settled.ok) assert.equal(settled.note, "Couldn't read cover.jpg, so it wasn't used as the cover.");
  assert.equal(coverReadNote("Book/cover.jpg"), "Couldn't read cover.jpg, so it wasn't used as the cover.");
});

test("a CMYK JPEG is re-encoded as RGB", async () => {
  const source = picture("cmyk");
  assert.equal(pilMode(source), "JPEG CMYK");
  const settled = await normalizeCover("cover.jpg", source);
  assert.equal(settled.ok, true);
  if (!settled.ok) return;
  assert.equal(pilMode(settled.bytes), "JPEG RGB");
  assert.notDeepEqual(settled.bytes, source);
});

test("a WebP cover is used and embedded as JPEG", async () => {
  const settled = await normalizeCover("cover.webp", picture("webp"));
  assert.equal(settled.ok, true);
  if (!settled.ok) return;
  assert.equal(pilMode(settled.bytes), "JPEG RGB");
});

test("a valid RGB JPEG under 2400 px is embedded byte-identical", async () => {
  const source = picture("rgb");
  assert.equal(pilMode(source), "JPEG RGB");
  const settled = await normalizeCover("cover.jpg", source);
  assert.equal(settled.ok, true);
  if (!settled.ok) return;
  assert.deepEqual(settled.bytes, source);
});
