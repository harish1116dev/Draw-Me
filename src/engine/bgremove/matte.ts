/**
 * Full-resolution matting: turns the model's 1024x1024 alpha into a cutout at the photo's
 * own resolution (a 4K photo gives a 4K PNG).
 *
 * 1. Fast guided filter (He & Sun 2015, colour guide): the low-res alpha is refined against
 *    the photo, then its linear coefficients are upsampled and applied to the full-res photo,
 *    so edges (hair, fingers, fabric) follow the real pixels instead of a blurry upscale.
 * 2. Blur-fusion foreground estimation (Forte & Pitié 2021): edge pixels are a mix of
 *    subject and background colour; this recovers the subject colour so no background
 *    "halo" is left on the edges.
 *
 * Pure functions on typed arrays, so they run in a worker (and can be tested in Node).
 */

/**
 * Remove stray specks: subject islands much smaller than the main subject (bits of the
 * background the model wasn't sure about). Works on the model-resolution alpha, in place.
 */
export function dropSmallIslands(alpha: Float32Array, w: number, h: number, minFraction = 0.01): void {
  const N = w * h;
  const label = new Int32Array(N).fill(-1);
  const areas: number[] = [];
  const stack: number[] = [];
  for (let s = 0; s < N; s++) {
    if (alpha[s] < 0.5 || label[s] !== -1) continue;
    const id = areas.length;
    let area = 0;
    label[s] = id;
    stack.push(s);
    while (stack.length) {
      const i = stack.pop()!;
      area++;
      const x = i % w, y = (i - x) / w;
      if (x > 0 && label[i - 1] === -1 && alpha[i - 1] >= 0.5) (label[i - 1] = id), stack.push(i - 1);
      if (x < w - 1 && label[i + 1] === -1 && alpha[i + 1] >= 0.5) (label[i + 1] = id), stack.push(i + 1);
      if (y > 0 && label[i - w] === -1 && alpha[i - w] >= 0.5) (label[i - w] = id), stack.push(i - w);
      if (y < h - 1 && label[i + w] === -1 && alpha[i + w] >= 0.5) (label[i + w] = id), stack.push(i + w);
    }
    areas.push(area);
  }
  if (areas.length < 2) return;
  const largest = Math.max(...areas);
  const keep = new Float32Array(N);
  let dropped = false;
  for (let i = 0; i < N; i++) {
    if (label[i] === -1) continue;
    if (areas[label[i]] >= largest * minFraction) keep[i] = 1;
    else dropped = true;
  }
  if (!dropped) return;
  // Grow what we keep a little so its soft edge survives; fade out the soft halo of dropped islands.
  const near = boxMean(keep, w, h, 4);
  for (let i = 0; i < N; i++) if (near[i] === 0) alpha[i] = 0;
}

/** Area-average downsample of an RGBA image to three float planes (0..1). */
export function downsampleRgb(rgba: Uint8ClampedArray | Uint8Array, W: number, H: number, w: number, h: number) {
  const r = new Float32Array(w * h), g = new Float32Array(w * h), b = new Float32Array(w * h);
  const sx = W / w, sy = H / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.min(H, Math.floor((y + 1) * sy)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.min(W, Math.floor((x + 1) * sx)));
      let sr = 0, sg = 0, sb = 0;
      for (let yy = y0; yy < y1; yy++) {
        let p = (yy * W + x0) * 4;
        for (let xx = x0; xx < x1; xx++, p += 4) {
          sr += rgba[p];
          sg += rgba[p + 1];
          sb += rgba[p + 2];
        }
      }
      const n = 255 * (y1 - y0) * (x1 - x0);
      const i = y * w + x;
      r[i] = sr / n;
      g[i] = sg / n;
      b[i] = sb / n;
    }
  }
  return [r, g, b] as const;
}

/** Bilinear resample of a single-channel map (pixel centres aligned). */
export function resizeBilinear(src: Float32Array, sw: number, sh: number, dw: number, dh: number): Float32Array {
  const out = new Float32Array(dw * dh);
  const fx = sw / dw, fy = sh / dh;
  for (let y = 0; y < dh; y++) {
    const syf = Math.min(sh - 1, Math.max(0, (y + 0.5) * fy - 0.5));
    const y0 = Math.floor(syf), y1 = Math.min(sh - 1, y0 + 1), ty = syf - y0;
    for (let x = 0; x < dw; x++) {
      const sxf = Math.min(sw - 1, Math.max(0, (x + 0.5) * fx - 0.5));
      const x0 = Math.floor(sxf), x1 = Math.min(sw - 1, x0 + 1), tx = sxf - x0;
      const a = src[y0 * sw + x0], b = src[y0 * sw + x1], c = src[y1 * sw + x0], d = src[y1 * sw + x1];
      out[y * dw + x] = (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
    }
  }
  return out;
}

/** Mean over a (2r+1)^2 window with edge clamping (window shrinks at borders). Separable, O(n). */
export function boxMean(src: Float32Array, w: number, h: number, r: number, tmp: Float32Array = new Float32Array(w * h), out: Float32Array = new Float32Array(w * h)): Float32Array {
  // Horizontal pass -> tmp
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let s = 0;
    const r0 = Math.min(r, w - 1);
    for (let x = 0; x <= r0; x++) s += src[row + x];
    for (let x = 0; x < w; x++) {
      const lo = Math.max(0, x - r), hi = Math.min(w - 1, x + r);
      tmp[row + x] = s / (hi - lo + 1);
      if (x + r + 1 < w) s += src[row + x + r + 1];
      if (x - r >= 0) s -= src[row + x - r];
    }
  }
  // Vertical pass -> out
  for (let x = 0; x < w; x++) {
    let s = 0;
    const r0 = Math.min(r, h - 1);
    for (let y = 0; y <= r0; y++) s += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      const lo = Math.max(0, y - r), hi = Math.min(h - 1, y + r);
      out[y * w + x] = s / (hi - lo + 1);
      if (y + r + 1 < h) s += tmp[(y + r + 1) * w + x];
      if (y - r >= 0) s -= tmp[(y - r) * w + x];
    }
  }
  return out;
}

/**
 * Colour guided filter on low-res planes. Returns the averaged linear coefficients
 * (ar, ag, ab, b) so that alpha ≈ ar*R + ag*G + ab*B + b, ready to be upsampled.
 */
export function guidedCoefficients(I: readonly [Float32Array, Float32Array, Float32Array], p: Float32Array, w: number, h: number, r: number, eps: number) {
  const N = w * h;
  const [R, G, B] = I;
  const tmp = new Float32Array(N);
  const mean = (a: Float32Array) => boxMean(a, w, h, r, tmp);
  const mul = (a: Float32Array, b: Float32Array) => {
    const o = new Float32Array(N);
    for (let i = 0; i < N; i++) o[i] = a[i] * b[i];
    return o;
  };
  const mR = mean(R), mG = mean(G), mB = mean(B), mP = mean(p);
  const mRP = mean(mul(R, p)), mGP = mean(mul(G, p)), mBP = mean(mul(B, p));
  const vRR = mean(mul(R, R)), vRG = mean(mul(R, G)), vRB = mean(mul(R, B));
  const vGG = mean(mul(G, G)), vGB = mean(mul(G, B)), vBB = mean(mul(B, B));
  const aR = new Float32Array(N), aG = new Float32Array(N), aB = new Float32Array(N), bb = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const cR = mRP[i] - mR[i] * mP[i], cG = mGP[i] - mG[i] * mP[i], cB = mBP[i] - mB[i] * mP[i];
    // Covariance of the guide + eps*I, inverted (symmetric 3x3).
    const a11 = vRR[i] - mR[i] * mR[i] + eps, a12 = vRG[i] - mR[i] * mG[i], a13 = vRB[i] - mR[i] * mB[i];
    const a22 = vGG[i] - mG[i] * mG[i] + eps, a23 = vGB[i] - mG[i] * mB[i];
    const a33 = vBB[i] - mB[i] * mB[i] + eps;
    const i11 = a22 * a33 - a23 * a23, i12 = a13 * a23 - a12 * a33, i13 = a12 * a23 - a13 * a22;
    const i22 = a11 * a33 - a13 * a13, i23 = a13 * a12 - a11 * a23, i33 = a11 * a22 - a12 * a12;
    const det = a11 * i11 + a12 * i12 + a13 * i13;
    const ar = (i11 * cR + i12 * cG + i13 * cB) / det;
    const ag = (i12 * cR + i22 * cG + i23 * cB) / det;
    const ab = (i13 * cR + i23 * cG + i33 * cB) / det;
    aR[i] = ar;
    aG[i] = ag;
    aB[i] = ab;
    bb[i] = mP[i] - ar * mR[i] - ag * mG[i] - ab * mB[i];
  }
  return [mean(aR).slice(), mean(aG).slice(), mean(aB).slice(), mean(bb).slice()] as const;
}

export interface MatteResult {
  /** Full-res alpha 0..1. */
  alpha: Float32Array;
}

/**
 * Upscale the model's alpha to the full photo with a fast guided filter.
 * Interior and background stay exactly 1 / 0; only the edge band is refined.
 */
export function refineAlpha(rgba: Uint8ClampedArray | Uint8Array, W: number, H: number, low: Float32Array, lowW: number, lowH: number): Float32Array {
  // Guided-filter working size: about the model's resolution (it has no finer information),
  // the full photo supplies the fine detail through the coefficients.
  const s = Math.min(1, 1536 / Math.max(W, H));
  const w = Math.max(8, Math.round(W * s)), h = Math.max(8, Math.round(H * s));
  const I = downsampleRgb(rgba, W, H, w, h);
  const p = resizeBilinear(low, lowW, lowH, w, h);
  const r = Math.max(2, Math.round(Math.max(w, h) / 320));
  // The 512 (CPU) model has softer edges: snap its alpha harder so they don't leave a haze.
  // The 1024 (GPU) model keeps a gentle snap so fine fibres and hair survive.
  const [lo, hi] = Math.max(lowW, lowH) < 1024 ? [0.15, 0.9] : [0.02, 0.98];
  const [aR, aG, aB, b] = guidedCoefficients(I, p, w, h, r, 1e-4);

  // Edge band: where the neighbourhood isn't fully subject or fully background.
  const near = boxMean(p, w, h, r * 2 + 1);
  const band = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const m = near[i];
    band[i] = Math.min(1, Math.min(m, 1 - m) * 40);
  }

  const out = new Float32Array(W * H);
  const fx = w / W, fy = h / H;
  for (let y = 0; y < H; y++) {
    const syf = Math.min(h - 1, Math.max(0, (y + 0.5) * fy - 0.5));
    const y0 = Math.floor(syf), y1 = Math.min(h - 1, y0 + 1), ty = syf - y0;
    for (let x = 0; x < W; x++) {
      const sxf = Math.min(w - 1, Math.max(0, (x + 0.5) * fx - 0.5));
      const x0 = Math.floor(sxf), x1 = Math.min(w - 1, x0 + 1), tx = sxf - x0;
      const i00 = y0 * w + x0, i01 = y0 * w + x1, i10 = y1 * w + x0, i11 = y1 * w + x1;
      const w00 = (1 - tx) * (1 - ty), w01 = tx * (1 - ty), w10 = (1 - tx) * ty, w11 = tx * ty;
      const lerp = (a: Float32Array) => a[i00] * w00 + a[i01] * w01 + a[i10] * w10 + a[i11] * w11;
      const base = lerp(p);
      const bw = lerp(band);
      let v = base;
      if (bw > 0.001) {
        const k = (y * W + x) * 4;
        const q = lerp(aR) * (rgba[k] / 255) + lerp(aG) * (rgba[k + 1] / 255) + lerp(aB) * (rgba[k + 2] / 255) + lerp(b);
        v = bw * q + (1 - bw) * base;
      }
      // Snap near-certain values so the interior is fully opaque and the background fully clear.
      v = (v - lo) / (hi - lo);
      out[y * W + x] = v < 0 ? 0 : v > 1 ? 1 : v;
    }
  }
  return out;
}

/**
 * Recover the subject's true colour on semi-transparent edges (removes the background
 * colour that bleeds into hair and edges). Returns straight (un-premultiplied) RGBA.
 */
export function cutout(rgba: Uint8ClampedArray | Uint8Array, W: number, H: number, alpha: Float32Array): Uint8ClampedArray {
  const N = W * H;
  const out = new Uint8ClampedArray(N * 4);

  // Pass 1 (large radius) at reduced size: smooth estimates of foreground and background.
  const s = Math.min(1, 1024 / Math.max(W, H));
  const w = Math.max(8, Math.round(W * s)), h = Math.max(8, Math.round(H * s));
  const I = downsampleRgb(rgba, W, H, w, h);
  const aLow = downsampleMap(alpha, W, H, w, h);
  const r1 = Math.max(4, Math.round(Math.max(w, h) / 12));
  const n = w * h;
  const tmp = new Float32Array(n);
  const inv = new Float32Array(n);
  for (let i = 0; i < n; i++) inv[i] = 1 - aLow[i];
  const bA = boxMean(aLow, w, h, r1, tmp).slice();
  const bInv = boxMean(inv, w, h, r1, tmp).slice();
  const fLow: Float32Array[] = [], bLow: Float32Array[] = [];
  const t = new Float32Array(n);
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < n; i++) t[i] = I[c][i] * aLow[i];
    const fa = boxMean(t, w, h, r1, tmp).slice();
    for (let i = 0; i < n; i++) t[i] = I[c][i] * inv[i];
    const ba = boxMean(t, w, h, r1, tmp).slice();
    for (let i = 0; i < n; i++) {
      fa[i] = fa[i] / (bA[i] + 1e-5);
      ba[i] = ba[i] / (bInv[i] + 1e-5);
    }
    fLow.push(fa);
    bLow.push(ba);
  }

  // Pass 2 (small radius) at full resolution.
  const r2 = Math.max(2, Math.round(Math.max(W, H) / 400));
  const full = new Float32Array(N);
  const tmpF = new Float32Array(N);
  const bAlpha = boxMean(alpha, W, H, r2, tmpF).slice();
  for (let c = 0; c < 3; c++) {
    const F1 = resizeBilinear(fLow[c], w, h, W, H);
    const B1 = resizeBilinear(bLow[c], w, h, W, H);
    // F1 refined pointwise, then weighted by alpha.
    for (let i = 0; i < N; i++) {
      const a = alpha[i];
      const ic = rgba[i * 4 + c] / 255;
      const f = clamp01(F1[i] + a * (ic - a * F1[i] - (1 - a) * B1[i]));
      full[i] = f * a;
    }
    const fa2 = boxMean(full, W, H, r2, tmpF, F1); // reuse F1's buffer for the output
    for (let i = 0; i < N; i++) {
      const a = alpha[i];
      if (a <= 0) continue;
      const ic = rgba[i * 4 + c] / 255;
      let f: number;
      if (a >= 0.999) f = ic;
      else {
        const fb = fa2[i] / (bAlpha[i] + 1e-5);
        f = clamp01(fb + a * (ic - a * fb - (1 - a) * B1[i]));
      }
      out[i * 4 + c] = Math.round(f * 255);
    }
  }
  for (let i = 0; i < N; i++) out[i * 4 + 3] = Math.round(alpha[i] * 255);
  return out;
}

function downsampleMap(src: Float32Array, W: number, H: number, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  const sx = W / w, sy = H / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.min(H, Math.floor((y + 1) * sy)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.min(W, Math.floor((x + 1) * sx)));
      let s = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) s += src[yy * W + xx];
      out[y * w + x] = s / ((y1 - y0) * (x1 - x0));
    }
  }
  return out;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
