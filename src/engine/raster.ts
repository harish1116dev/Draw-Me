// Low-level raster helpers on typed arrays. All images are row-major, w*h.

/** Fast Gaussian approximation: three successive box blurs (separable). */
export function gaussianBlur(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const boxes = boxesForGauss(sigma, 3);
  let a = Float32Array.from(src);
  let b = new Float32Array(src.length);
  for (const size of boxes) {
    const r = (size - 1) / 2;
    boxBlurH(a, b, w, h, r);
    boxBlurV(b, a, w, h, r);
  }
  return a;
}

function boxesForGauss(sigma: number, n: number): number[] {
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const mIdeal = (12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4);
  const m = Math.round(mIdeal);
  const sizes: number[] = [];
  for (let i = 0; i < n; i++) sizes.push(i < m ? wl : wu);
  return sizes.map((s) => Math.max(1, s));
}

function boxBlurH(src: Float32Array, dst: Float32Array, w: number, h: number, r: number) {
  if (r <= 0) {
    dst.set(src);
    return;
  }
  const iarr = 1 / (r + r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const fv = src[row];
    const lv = src[row + w - 1];
    let val = (r + 1) * fv;
    for (let j = 0; j < r; j++) val += src[row + Math.min(j, w - 1)];
    for (let x = 0; x < w; x++) {
      const addIdx = x + r;
      const subIdx = x - r - 1;
      val += (addIdx < w ? src[row + addIdx] : lv) - (subIdx >= 0 ? src[row + subIdx] : fv);
      dst[row + x] = val * iarr;
    }
  }
}

function boxBlurV(src: Float32Array, dst: Float32Array, w: number, h: number, r: number) {
  if (r <= 0) {
    dst.set(src);
    return;
  }
  const iarr = 1 / (r + r + 1);
  for (let x = 0; x < w; x++) {
    const fv = src[x];
    const lv = src[x + (h - 1) * w];
    let val = (r + 1) * fv;
    for (let j = 0; j < r; j++) val += src[x + Math.min(j, h - 1) * w];
    for (let y = 0; y < h; y++) {
      const addIdx = y + r;
      const subIdx = y - r - 1;
      val += (addIdx < h ? src[x + addIdx * w] : lv) - (subIdx >= 0 ? src[x + subIdx * w] : fv);
      dst[x + y * w] = val * iarr;
    }
  }
}

/** Binary erode/dilate with a square kernel of radius r. */
export function morph(src: Uint8Array, w: number, h: number, r: number, dilate: boolean): Uint8Array {
  // Separable: horizontal then vertical pass.
  const tmp = new Uint8Array(src.length);
  const out = new Uint8Array(src.length);
  const hit = dilate ? 1 : 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = dilate ? 0 : 1;
      for (let k = -r; k <= r; k++) {
        const xx = x + k;
        const s = xx < 0 || xx >= w ? 0 : src[y * w + xx];
        if (s === hit) {
          v = hit;
          break;
        }
      }
      tmp[y * w + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = dilate ? 0 : 1;
      for (let k = -r; k <= r; k++) {
        const yy = y + k;
        const s = yy < 0 || yy >= h ? 0 : tmp[yy * w + x];
        if (s === hit) {
          v = hit;
          break;
        }
      }
      out[y * w + x] = v;
    }
  }
  return out;
}

/** Keep only 8-connected components with at least `minArea` pixels. */
export function removeSmallComponents(bin: Uint8Array, w: number, h: number, minArea: number): Uint8Array {
  const out = new Uint8Array(bin.length);
  const seen = new Uint8Array(bin.length);
  const stack: number[] = [];
  const comp: number[] = [];
  for (let i = 0; i < bin.length; i++) {
    if (!bin[i] || seen[i]) continue;
    comp.length = 0;
    stack.push(i);
    seen[i] = 1;
    while (stack.length) {
      const p = stack.pop()!;
      comp.push(p);
      const x = p % w;
      const y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (bin[q] && !seen[q]) {
            seen[q] = 1;
            stack.push(q);
          }
        }
      }
    }
    if (comp.length >= minArea) for (const p of comp) out[p] = 1;
  }
  return out;
}

/** Zhang-Suen thinning: reduces blobs to 1px-wide skeletons. In place. */
export function thin(img: Uint8Array, w: number, h: number): Uint8Array {
  const toClear: number[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      toClear.length = 0;
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = y * w + x;
          if (!img[i]) continue;
          const p2 = img[i - w], p3 = img[i - w + 1], p4 = img[i + 1], p5 = img[i + w + 1];
          const p6 = img[i + w], p7 = img[i + w - 1], p8 = img[i - 1], p9 = img[i - w - 1];
          const b = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (b < 2 || b > 6) continue;
          const a =
            (+(!p2 && p3)) + (+(!p3 && p4)) + (+(!p4 && p5)) + (+(!p5 && p6)) +
            (+(!p6 && p7)) + (+(!p7 && p8)) + (+(!p8 && p9)) + (+(!p9 && p2));
          if (a !== 1) continue;
          if (pass === 0) {
            if (p2 * p4 * p6 !== 0 || p4 * p6 * p8 !== 0) continue;
          } else {
            if (p2 * p4 * p8 !== 0 || p2 * p6 * p8 !== 0) continue;
          }
          toClear.push(i);
        }
      }
      if (toClear.length) {
        changed = true;
        for (const i of toClear) img[i] = 0;
      }
    }
  }
  return img;
}

/** Seeded PRNG (mulberry32) so a replay of the same photo draws the same strokes. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
