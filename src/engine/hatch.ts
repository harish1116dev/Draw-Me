/**
 * Pencil-style hatching. Each tone band is a set of parallel lines at one angle,
 * kept only where the image is darker than the band's threshold and inside the person.
 * Darker areas therefore get several crossing layers.
 */
export function hatch(
  tone: Float32Array,
  mask: Uint8Array,
  w: number,
  h: number,
  bands: [number, number, number][],
  rand: () => number,
): number[][] {
  const out: number[][] = [];
  const step = 1.5;
  const minRun = 6;

  for (const [thr, spacing, angleDeg] of bands) {
    const a = (angleDeg * Math.PI) / 180;
    const dx = Math.cos(a), dy = Math.sin(a);
    const nx = -dy, ny = dx;
    // Range of offsets along the normal that covers the whole image.
    const corners = [0, 0, w, 0, 0, h, w, h];
    let oMin = Infinity, oMax = -Infinity, tMin = Infinity, tMax = -Infinity;
    for (let i = 0; i < 8; i += 2) {
      const o = corners[i] * nx + corners[i + 1] * ny;
      const t = corners[i] * dx + corners[i + 1] * dy;
      oMin = Math.min(oMin, o); oMax = Math.max(oMax, o);
      tMin = Math.min(tMin, t); tMax = Math.max(tMax, t);
    }

    for (let o = oMin; o <= oMax; o += spacing * (0.85 + rand() * 0.3)) {
      let runStart = -1;
      let runLen = 0;
      const maxRun = 40 + rand() * 90;
      const flush = (tEnd: number) => {
        if (runStart >= 0 && (tEnd - runStart) >= minRun) {
          const x0 = o * nx + runStart * dx, y0 = o * ny + runStart * dy;
          const x1 = o * nx + tEnd * dx, y1 = o * ny + tEnd * dy;
          const wob = (rand() - 0.5) * 1.2;
          const mx = (x0 + x1) / 2 + nx * wob, my = (y0 + y1) / 2 + ny * wob;
          out.push([r1(x0), r1(y0), r1(mx), r1(my), r1(x1), r1(y1)]);
        }
        runStart = -1;
        runLen = 0;
      };
      for (let t = tMin; t <= tMax; t += step) {
        const x = Math.round(o * nx + t * dx);
        const y = Math.round(o * ny + t * dy);
        const inside = x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] && tone[y * w + x] < thr;
        if (inside) {
          if (runStart < 0) runStart = t;
          runLen += step;
          if (runLen > maxRun) flush(t);
        } else if (runStart >= 0) {
          flush(t - step);
        }
      }
      flush(tMax);
    }
  }
  return out;
}

const r1 = (v: number) => Math.round(v * 10) / 10;
