/** Aspect above this is letterboxed onto a square instead of embedded as-is. */
export const COVER_FIT_RATIO = 1.02;

export function needsCoverFit(width: number, height: number): boolean {
  if (width <= 0 || height <= 0) return false;
  return Math.max(width, height) / Math.min(width, height) > COVER_FIT_RATIO;
}

export function coverSquareSide(width: number, height: number, maxSide: number): number {
  return Math.max(1, Math.min(Math.max(width, height), maxSide));
}

export interface FittedCover {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/**
 * Paint a non-square image onto a square.
 * Background is the image scaled to cover, blurred by `side * 0.04`, then
 * darkened about 25%. Without a blur (canvas filters missing), the background
 * is the average colour of the outer 4% border.
 * Foreground is the image scaled to fit, centered, not cropped.
 */
export function renderSquareCover(
  src: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  maxSide: number,
  options?: { blur?: boolean },
): FittedCover {
  const side = coverSquareSide(width, height, maxSide);
  const out = new Uint8ClampedArray(side * side * 4);
  const blur = options?.blur !== false;
  if (blur) {
    const covered = coverSample(src, width, height, side);
    boxBlur(covered, side, side, Math.max(1, Math.round(side * 0.04)), out);
    for (let i = 0; i < out.length; i += 4) {
      out[i] = Math.round(out[i] * 0.75);
      out[i + 1] = Math.round(out[i + 1] * 0.75);
      out[i + 2] = Math.round(out[i + 2] * 0.75);
      out[i + 3] = 255;
    }
  } else {
    const [r, g, b] = averageBorder(src, width, height);
    for (let i = 0; i < out.length; i += 4) {
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      out[i + 3] = 255;
    }
  }
  paintFit(src, width, height, out, side);
  return { width: side, height: side, data: out };
}

function coverSample(src: Uint8ClampedArray | Uint8Array, sw: number, sh: number, side: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(side * side * 4);
  const scale = side / Math.min(sw, sh);
  const dw = sw * scale;
  const dh = sh * scale;
  const ox = (side - dw) / 2;
  const oy = (side - dh) / 2;
  for (let y = 0; y < side; y++) {
    const sy = Math.min(sh - 1, Math.max(0, Math.floor((y - oy) / scale)));
    for (let x = 0; x < side; x++) {
      const sx = Math.min(sw - 1, Math.max(0, Math.floor((x - ox) / scale)));
      const si = (sy * sw + sx) * 4;
      const di = (y * side + x) * 4;
      data[di] = src[si];
      data[di + 1] = src[si + 1];
      data[di + 2] = src[si + 2];
      data[di + 3] = 255;
    }
  }
  return data;
}

function boxBlur(src: Uint8ClampedArray, width: number, height: number, radius: number, dest: Uint8ClampedArray): void {
  const tmp = new Float32Array(width * height * 3);
  const span = radius * 2 + 1;
  for (let y = 0; y < height; y++) {
    let r = 0;
    let g = 0;
    let b = 0;
    for (let k = -radius; k <= radius; k++) {
      const x = Math.min(width - 1, Math.max(0, k));
      const i = (y * width + x) * 4;
      r += src[i];
      g += src[i + 1];
      b += src[i + 2];
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 3;
      tmp[o] = r / span;
      tmp[o + 1] = g / span;
      tmp[o + 2] = b / span;
      const lose = Math.min(width - 1, Math.max(0, x - radius));
      const gain = Math.min(width - 1, Math.max(0, x + radius + 1));
      const li = (y * width + lose) * 4;
      const gi = (y * width + gain) * 4;
      r += src[gi] - src[li];
      g += src[gi + 1] - src[li + 1];
      b += src[gi + 2] - src[li + 2];
    }
  }
  for (let x = 0; x < width; x++) {
    let r = 0;
    let g = 0;
    let b = 0;
    for (let k = -radius; k <= radius; k++) {
      const y = Math.min(height - 1, Math.max(0, k));
      const i = (y * width + x) * 3;
      r += tmp[i];
      g += tmp[i + 1];
      b += tmp[i + 2];
    }
    for (let y = 0; y < height; y++) {
      const di = (y * width + x) * 4;
      dest[di] = Math.round(r / span);
      dest[di + 1] = Math.round(g / span);
      dest[di + 2] = Math.round(b / span);
      dest[di + 3] = 255;
      const lose = Math.min(height - 1, Math.max(0, y - radius));
      const gain = Math.min(height - 1, Math.max(0, y + radius + 1));
      const li = (lose * width + x) * 3;
      const gi = (gain * width + x) * 3;
      r += tmp[gi] - tmp[li];
      g += tmp[gi + 1] - tmp[li + 1];
      b += tmp[gi + 2] - tmp[li + 2];
    }
  }
}

function averageBorder(src: Uint8ClampedArray | Uint8Array, width: number, height: number): [number, number, number] {
  const band = Math.max(1, Math.round(Math.min(width, height) * 0.04));
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x >= band && y >= band && x < width - band && y < height - band) continue;
      const i = (y * width + x) * 4;
      r += src[i];
      g += src[i + 1];
      b += src[i + 2];
      n += 1;
    }
  }
  if (!n) return [0, 0, 0];
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}

function paintFit(src: Uint8ClampedArray | Uint8Array, sw: number, sh: number, dest: Uint8ClampedArray, side: number): void {
  const scale = side / Math.max(sw, sh);
  const dw = sw * scale;
  const dh = sh * scale;
  const ox = (side - dw) / 2;
  const oy = (side - dh) / 2;
  if (Math.abs(scale - 1) < 1e-6) {
    const oxi = Math.round(ox);
    const oyi = Math.round(oy);
    for (let y = 0; y < sh; y++) {
      const dy = oyi + y;
      if (dy < 0 || dy >= side) continue;
      for (let x = 0; x < sw; x++) {
        const dx = oxi + x;
        if (dx < 0 || dx >= side) continue;
        const si = (y * sw + x) * 4;
        const di = (dy * side + dx) * 4;
        dest[di] = src[si];
        dest[di + 1] = src[si + 1];
        dest[di + 2] = src[si + 2];
        dest[di + 3] = 255;
      }
    }
    return;
  }
  for (let y = 0; y < side; y++) {
    const sy = (y - oy) / scale;
    if (sy < 0 || sy >= sh) continue;
    const y0 = Math.min(sh - 1, Math.max(0, Math.floor(sy)));
    for (let x = 0; x < side; x++) {
      const sx = (x - ox) / scale;
      if (sx < 0 || sx >= sw) continue;
      const x0 = Math.min(sw - 1, Math.max(0, Math.floor(sx)));
      const si = (y0 * sw + x0) * 4;
      const di = (y * side + x) * 4;
      dest[di] = src[si];
      dest[di + 1] = src[si + 1];
      dest[di + 2] = src[si + 2];
      dest[di + 3] = 255;
    }
  }
}
