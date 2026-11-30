/**
 * Tonal pencil engine: reproduces the photo's actual light and dark with thousands of
 * short pencil strokes, the way an artist builds up graphite.
 *
 * - A *target* darkness map comes from the photo (so likeness is exact).
 * - A *flow field* (edge tangent from the structure tensor) makes strokes follow
 *   hair strands and the curves of the face; in flat areas they fall back to hatching.
 * - Strokes are placed greedily: only where the simulated drawing is still lighter
 *   than the target, and each stroke's ink is deposited into the simulation.
 */
import { gaussianBlur } from './raster';
import type { Stroke } from './types';

export interface TonalLayer {
  width: number; // stroke width in image px
  alpha: number; // ink opacity per stroke
  maxLen: number; // px
  spacing: number; // seed grid spacing, px
  threshold: number; // only draw where target - drawn > threshold
  flowMix: number; // 0 = straight hatching at `angle`, 1 = follow the image's flow
  angle: number; // hatching angle in degrees
  passes: number;
}

export interface Flow {
  tx: Float32Array; // unit tangent x
  ty: Float32Array; // unit tangent y
  coh: Float32Array; // coherence 0..1 (how strongly directional the area is)
}

/** Edge tangent flow from the smoothed structure tensor. */
export function flowField(tone: Float32Array, w: number, h: number, sigmaPre: number, sigmaTensor: number): Flow {
  const g = gaussianBlur(tone, w, h, sigmaPre);
  const N = w * h;
  const jxx = new Float32Array(N), jxy = new Float32Array(N), jyy = new Float32Array(N);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = (g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1]) / 8;
      const gy = (g[i + w - 1] + 2 * g[i + w] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - w] - g[i - w + 1]) / 8;
      jxx[i] = gx * gx;
      jxy[i] = gx * gy;
      jyy[i] = gy * gy;
    }
  }
  const sxx = gaussianBlur(jxx, w, h, sigmaTensor);
  const sxy = gaussianBlur(jxy, w, h, sigmaTensor);
  const syy = gaussianBlur(jyy, w, h, sigmaTensor);
  const tx = new Float32Array(N), ty = new Float32Array(N), coh = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const a = sxx[i], b = sxy[i], c = syy[i];
    const phi = 0.5 * Math.atan2(2 * b, a - c); // gradient direction
    tx[i] = -Math.sin(phi); // tangent = gradient rotated 90°
    ty[i] = Math.cos(phi);
    const tr = a + c;
    const d = Math.sqrt((a - c) * (a - c) + 4 * b * b);
    coh[i] = tr > 1e-7 ? Math.min(1, d / tr) : 0;
  }
  return { tx, ty, coh };
}

export function tonalStrokes(
  target: Float32Array,
  mask: Uint8Array,
  w: number,
  h: number,
  flow: Flow,
  layers: TonalLayer[],
  rand: () => number,
): Stroke[] {
  const N = w * h;
  const drawn = new Float32Array(N); // simulated darkness of the drawing so far
  const stamp = new Int32Array(N).fill(-1); // avoid depositing twice from the same stroke
  const out: Stroke[] = [];
  let strokeId = 0;

  const sampleDir = (x: number, y: number, layer: TonalLayer, hx: number, hy: number): [number, number] => {
    const i = (y | 0) * w + (x | 0);
    const m = layer.flowMix * Math.min(1, flow.coh[i] * 1.6);
    let dx = flow.tx[i], dy = flow.ty[i];
    // keep the flow vector pointing the same way as the hatch direction before mixing
    if (dx * hx + dy * hy < 0) {
      dx = -dx;
      dy = -dy;
    }
    const vx = hx * (1 - m) + dx * m;
    const vy = hy * (1 - m) + dy * m;
    const len = Math.hypot(vx, vy) || 1;
    return [vx / len, vy / len];
  };

  const deposit = (pts: number[], layer: TonalLayer, id: number) => {
    const r = layer.width / 2;
    const rr = Math.ceil(r);
    const a = layer.alpha;
    for (let k = 0; k < pts.length; k += 2) {
      const cx = pts[k], cy = pts[k + 1];
      const x0 = Math.max(0, Math.floor(cx - rr)), x1 = Math.min(w - 1, Math.ceil(cx + rr));
      const y0 = Math.max(0, Math.floor(cy - rr)), y1 = Math.min(h - 1, Math.ceil(cy + rr));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
          if (dx * dx + dy * dy > (r + 0.35) * (r + 0.35)) continue;
          const i = y * w + x;
          if (stamp[i] === id) continue;
          stamp[i] = id;
          drawn[i] += a * (1 - drawn[i]);
        }
      }
    }
  };

  // Seeds just under the threshold are still accepted sometimes (more often the closer they
  // are), so tone fades out gradually instead of stopping at a hard border.
  const accept = (residual: number, thr: number) => {
    if (residual > thr) return true;
    if (residual <= thr * 0.35) return false;
    const t = (residual - thr * 0.35) / (thr * 0.65);
    return rand() < t * t;
  };

  for (const layer of layers) {
    const ha = (layer.angle * Math.PI) / 180;
    const hx = Math.cos(ha), hy = Math.sin(ha);
    const step = 1;
    for (let pass = 0; pass < layer.passes; pass++) {
      // Jittered seed grid in random order.
      const seeds: number[] = [];
      for (let y = layer.spacing / 2; y < h; y += layer.spacing) {
        for (let x = layer.spacing / 2; x < w; x += layer.spacing) {
          const sx = Math.min(w - 1, x + (rand() - 0.5) * layer.spacing);
          const sy = Math.min(h - 1, y + (rand() - 0.5) * layer.spacing);
          const i = (sy | 0) * w + (sx | 0);
          if (mask[i] && accept(target[i] - drawn[i], layer.threshold)) seeds.push(sx, sy);
        }
      }
      for (let k = seeds.length / 2 - 1; k > 0; k--) {
        const j = Math.floor(rand() * (k + 1));
        const ax = seeds[k * 2], ay = seeds[k * 2 + 1];
        seeds[k * 2] = seeds[j * 2];
        seeds[k * 2 + 1] = seeds[j * 2 + 1];
        seeds[j * 2] = ax;
        seeds[j * 2 + 1] = ay;
      }

      let added = 0;
      for (let k = 0; k < seeds.length; k += 2) {
        const sx = seeds[k], sy = seeds[k + 1];
        const si = (sy | 0) * w + (sx | 0);
        if (target[si] - drawn[si] <= layer.threshold * 0.35) continue;
        const half = layer.maxLen * (0.6 + rand() * 0.4) * 0.5;
        // Trace both ways from the seed so the stroke is centred on it.
        const fwd = trace(sx, sy, 1, half);
        const bwd = trace(sx, sy, -1, half);
        const pts: number[] = [];
        for (let q = bwd.length - 2; q >= 2; q -= 2) pts.push(bwd[q], bwd[q + 1]);
        for (let q = 0; q < fwd.length; q++) pts.push(fwd[q]);
        if (pts.length < 6) continue;
        deposit(pts, layer, strokeId++);
        out.push({ pts: simplify(pts), kind: 'tone', w: layer.width, a: layer.alpha });
        added++;
      }
      if (added < 20) break;

      function trace(x: number, y: number, sign: number, maxLen: number): number[] {
        const pts = [r1(x), r1(y)];
        let [px, py] = sampleDir(x, y, layer, hx, hy);
        px *= sign;
        py *= sign;
        let len = 0;
        while (len < maxLen) {
          let [dx, dy] = sampleDir(x, y, layer, hx, hy);
          if (dx * px + dy * py < 0) {
            dx = -dx;
            dy = -dy;
          }
          if (dx * px + dy * py < 0.75) break; // too sharp a turn
          x += dx * step;
          y += dy * step;
          if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) break;
          const i = (y | 0) * w + (x | 0);
          if (!mask[i] || target[i] - drawn[i] < layer.threshold * 0.25) break;
          px = dx;
          py = dy;
          len += step;
          pts.push(r1(x), r1(y));
        }
        return pts;
      }
    }
  }
  return out;
}

/** Keep every 3rd point (strokes are short and smooth). */
function simplify(p: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < p.length; i += 6) out.push(p[i], p[i + 1]);
  if (out[out.length - 2] !== p[p.length - 2] || out[out.length - 1] !== p[p.length - 1]) out.push(p[p.length - 2], p[p.length - 1]);
  return out;
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** Sort strokes along a Hilbert curve so the pencil works region by region, not randomly. */
export function hilbertOrder(strokes: Stroke[], size: number): Stroke[] {
  const cell = 24; // coarse cells so neighbouring strokes stay together
  let n = 1;
  while (n < Math.ceil(size / cell)) n <<= 1;
  const key = (x: number, y: number) => {
    let d = 0;
    let xx = Math.max(0, Math.min(n - 1, x | 0));
    let yy = Math.max(0, Math.min(n - 1, y | 0));
    for (let s = n >> 1; s > 0; s >>= 1) {
      const rx = (xx & s) > 0 ? 1 : 0;
      const ry = (yy & s) > 0 ? 1 : 0;
      d += s * s * ((3 * rx) ^ ry);
      if (ry === 0) {
        if (rx === 1) {
          xx = s - 1 - xx;
          yy = s - 1 - yy;
        }
        const t = xx;
        xx = yy;
        yy = t;
      }
    }
    return d;
  };
  return strokes
    .map((s) => ({ s, k: key(s.pts[0] / cell, s.pts[1] / cell) }))
    .sort((a, b) => a.k - b.k)
    .map((o) => o.s);
}
