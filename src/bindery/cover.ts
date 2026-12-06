import { COVER_MAX_SIDE, isCleanBaselineRgbJpeg } from "../../packages/engine/src/ingest.ts";
import { needsCoverFit, renderSquareCover } from "../../packages/engine/src/cover-fit.ts";

export function coverReadNote(name: string): string {
  const base = name.split("/").pop() || name || "This image";
  return `Couldn't read ${base}, so it wasn't used as the cover.`;
}

export type SettledCover =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; note: string };

/**
 * Decode a cover fully. A clean baseline RGB JPEG at or under 2400 px that is
 * already square is returned unchanged. Anything else that decodes is
 * re-encoded as baseline RGB JPEG, letterboxed onto a square when it isn't.
 * A file that does not decode is left out.
 */
export async function normalizeCover(name: string, bytes: Uint8Array): Promise<SettledCover> {
  const decoded = await probeImage(bytes);
  if (!decoded) return { ok: false, note: coverReadNote(name) };
  if (isCleanBaselineRgbJpeg(bytes) && !needsCoverFit(decoded.width, decoded.height)) return { ok: true, bytes };
  try {
    const jpeg = await reencodeImage(bytes, decoded);
    if (!jpeg || jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return { ok: false, note: coverReadNote(name) };
    return { ok: true, bytes: jpeg };
  } catch {
    return { ok: false, note: coverReadNote(name) };
  }
}

async function probeImage(bytes: Uint8Array): Promise<{ width: number; height: number } | null> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]));
      const size = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
      return size.width > 0 && size.height > 0 ? size : null;
    } catch {
      return null;
    }
  }
  const text = await pillow("probe", bytes);
  if (typeof text !== "string") return null;
  const [width, height] = text.split(" ").map(Number);
  if (!width || !height) return null;
  return { width, height };
}

function blurSupported(): boolean {
  if (typeof OffscreenCanvas === "undefined") return true;
  const context = new OffscreenCanvas(1, 1).getContext("2d");
  return !!context && "filter" in context;
}

async function reencodeImage(bytes: Uint8Array, size: { width: number; height: number }): Promise<Uint8Array | null> {
  if (typeof createImageBitmap === "function" && typeof OffscreenCanvas !== "undefined") {
    const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]));
    try {
      const width = bitmap.width || size.width;
      const height = bitmap.height || size.height;
      if (needsCoverFit(width, height)) {
        const source = new OffscreenCanvas(width, height);
        const sourceContext = source.getContext("2d");
        if (!sourceContext) return null;
        sourceContext.drawImage(bitmap, 0, 0);
        const pixels = sourceContext.getImageData(0, 0, width, height);
        const fitted = renderSquareCover(pixels.data, width, height, COVER_MAX_SIDE, { blur: blurSupported() });
        const canvas = new OffscreenCanvas(fitted.width, fitted.height);
        const context = canvas.getContext("2d");
        if (!context) return null;
        context.putImageData(new ImageData(fitted.data as Uint8ClampedArray<ArrayBuffer>, fitted.width, fitted.height), 0, 0);
        const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
        return new Uint8Array(await blob.arrayBuffer());
      }
      const long = Math.max(width, height);
      const scale = long > COVER_MAX_SIDE ? COVER_MAX_SIDE / long : 1;
      const targetWidth = Math.max(1, Math.round(width * scale));
      const targetHeight = Math.max(1, Math.round(height * scale));
      const canvas = new OffscreenCanvas(targetWidth, targetHeight);
      const g = canvas.getContext("2d");
      if (!g) return null;
      g.fillStyle = "#fff";
      g.fillRect(0, 0, targetWidth, targetHeight);
      g.imageSmoothingQuality = "high";
      g.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
      const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
      return new Uint8Array(await blob.arrayBuffer());
    } finally {
      bitmap.close();
    }
  }
  const raw = await pillow("jpeg", bytes);
  return raw instanceof Uint8Array ? raw : null;
}

/** Node tests have no canvas. The browser never takes this path. */
async function pillow(op: "probe" | "jpeg", bytes: Uint8Array): Promise<string | Uint8Array | null> {
  const proc = (globalThis as { process?: { versions?: { node?: string } } }).process;
  if (!proc?.versions?.node) return null;
  const dyn = new Function("s", "return import(s)") as (s: string) => Promise<{ spawnSync: typeof import("node:child_process").spawnSync }>;
  const { spawnSync } = await dyn("node:child_process");
  const script = `
import sys
from io import BytesIO
from PIL import Image, ImageEnhance, ImageFilter
op = sys.argv[1]
data = sys.stdin.buffer.read()
try:
    im = Image.open(BytesIO(data))
    im.load()
except Exception:
    sys.exit(2)
if op == "probe":
    sys.stdout.write(f"{im.size[0]} {im.size[1]}")
else:
    max_side = 2400
    if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
        rgba = im.convert("RGBA")
        bg = Image.new("RGB", rgba.size, (255, 255, 255))
        bg.paste(rgba, mask=rgba.split()[-1])
        im = bg
    else:
        im = im.convert("RGB")
    w, h = im.size
    short = min(w, h) or 1
    long = max(w, h)
    if long / short > 1.02:
        side = max(1, min(long, max_side))
        cover = side / short
        cw, ch = max(1, round(w * cover)), max(1, round(h * cover))
        plate = im.resize((cw, ch), Image.Resampling.LANCZOS)
        left = max(0, (cw - side) // 2)
        top = max(0, (ch - side) // 2)
        plate = plate.crop((left, top, left + side, top + side))
        if plate.size != (side, side):
            plate = plate.resize((side, side), Image.Resampling.LANCZOS)
        plate = plate.filter(ImageFilter.BoxBlur(max(1, round(side * 0.04))))
        plate = ImageEnhance.Brightness(plate).enhance(0.75)
        fit = side / long
        fw, fh = max(1, round(w * fit)), max(1, round(h * fit))
        fg = im.resize((fw, fh), Image.Resampling.LANCZOS)
        plate.paste(fg, ((side - fw) // 2, (side - fh) // 2))
        im = plate
    elif long > max_side:
        k = max_side / long
        im = im.resize((max(1, round(w * k)), max(1, round(h * k))), Image.Resampling.LANCZOS)
    out = BytesIO()
    im.save(out, "JPEG", quality=90, progressive=False)
    sys.stdout.buffer.write(out.getvalue())
`;
  const result = spawnSync("python3", ["-c", script, op], {
    input: Buffer.from(bytes),
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0 || !result.stdout?.length) return null;
  if (op === "probe") return Buffer.from(result.stdout).toString("utf8");
  return new Uint8Array(result.stdout);
}
