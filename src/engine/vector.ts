// Raster skeleton -> polylines, plus polyline simplification, smoothing and ordering.

const NX = [1, 0, -1, 0, 1, -1, -1, 1];
const NY = [0, 1, 0, -1, 1, 1, -1, -1];

/** Trace a 1px-wide skeleton into polylines (flat xy arrays). */
export function traceSkeleton(img: Uint8Array, w: number, h: number): number[][] {
  const visited = new Uint8Array(img.length);
  const lines: number[][] = [];

  const neighbors = (i: number): number => {
    const x = i % w;
    const y = (i - x) / w;
    let n = 0;
    for (let k = 0; k < 8; k++) {
      const xx = x + NX[k];
      const yy = y + NY[k];
      if (xx >= 0 && yy >= 0 && xx < w && yy < h && img[yy * w + xx]) n++;
    }
    return n;
  };

  const walk = (start: number) => {
    const pts: number[] = [];
    let x = start % w;
    let y = (start - x) / w;

    // Attach to an already-drawn neighbour so branches meet their junction.
    for (let k = 0; k < 8; k++) {
      const xx = x + NX[k];
      const yy = y + NY[k];
      if (xx >= 0 && yy >= 0 && xx < w && yy < h && visited[yy * w + xx]) {
        pts.push(xx, yy);
        break;
      }
    }

    let dx = 0;
    let dy = 0;
    for (;;) {
      visited[y * w + x] = 1;
      pts.push(x, y);
      let best = -1;
      let bestScore = -Infinity;
      for (let k = 0; k < 8; k++) {
        const xx = x + NX[k];
        const yy = y + NY[k];
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const j = yy * w + xx;
        if (!img[j] || visited[j]) continue;
        // Prefer continuing straight, and 4-neighbours over diagonals.
        const score = NX[k] * dx + NY[k] * dy + (k < 4 ? 0.5 : 0);
        if (score > bestScore) {
          bestScore = score;
          best = k;
        }
      }
      if (best < 0) break;
      dx = NX[best];
      dy = NY[best];
      x += dx;
      y += dy;
    }
    if (pts.length >= 4) lines.push(pts);
  };

  // Endpoints first so open lines are traced end to end.
  for (let i = 0; i < img.length; i++) if (img[i] && !visited[i] && neighbors(i) === 1) walk(i);
  // Then whatever is left (closed loops and leftover branches).
  for (let i = 0; i < img.length; i++) if (img[i] && !visited[i]) walk(i);
  return lines;
}

export function polyLength(p: number[]): number {
  let len = 0;
  for (let i = 2; i < p.length; i += 2) len += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
  return len;
}

/** Ramer-Douglas-Peucker simplification. */
export function rdp(p: number[], eps: number): number[] {
  const n = p.length / 2;
  if (n < 3) return p.slice();
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  const eps2 = eps * eps;
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = p[a * 2], ay = p[a * 2 + 1];
    const bx = p[b * 2], by = p[b * 2 + 1];
    const vx = bx - ax, vy = by - ay;
    const vv = vx * vx + vy * vy || 1e-9;
    let maxD = -1;
    let idx = -1;
    for (let i = a + 1; i < b; i++) {
      const px = p[i * 2] - ax, py = p[i * 2 + 1] - ay;
      const t = Math.max(0, Math.min(1, (px * vx + py * vy) / vv));
      const ex = px - t * vx, ey = py - t * vy;
      const d = ex * ex + ey * ey;
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > eps2) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(p[i * 2], p[i * 2 + 1]);
  return out;
}

/** Chaikin corner cutting; keeps the endpoints of open lines. */
export function chaikin(p: number[], iterations = 2): number[] {
  let cur = p;
  for (let it = 0; it < iterations; it++) {
    const n = cur.length / 2;
    if (n < 3) return cur;
    const out: number[] = [cur[0], cur[1]];
    for (let i = 0; i < n - 1; i++) {
      const x0 = cur[i * 2], y0 = cur[i * 2 + 1];
      const x1 = cur[i * 2 + 2], y1 = cur[i * 2 + 3];
      out.push(0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1, 0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1);
    }
    out.push(cur[cur.length - 2], cur[cur.length - 1]);
    cur = out;
  }
  return cur;
}

/** Simplify + smooth + filter a batch of raw traced lines. */
export function cleanLines(lines: number[][], eps: number, minLen: number, smooth = 2): number[][] {
  const out: number[][] = [];
  for (const l of lines) {
    if (polyLength(l) < minLen) continue;
    const s = chaikin(rdp(l, eps), smooth);
    out.push(s.map((v) => Math.round(v * 10) / 10));
  }
  return out;
}

/** Greedy nearest-neighbour ordering (lines may be reversed) to keep pen-up travel short. */
export function orderLines(lines: number[][], startX = 0, startY = 0): number[][] {
  return orderIndices(lines, startX, startY).map(([i, rev]) => (rev ? reversePoly(lines[i]) : lines[i]));
}

/** Same as orderLines but returns [index, reversed] pairs, so callers can carry per-line data. */
export function orderIndices(lines: number[][], startX = 0, startY = 0): [number, boolean][] {
  const n = lines.length;
  const used = new Uint8Array(n);
  const out: [number, boolean][] = [];
  let cx = startX;
  let cy = startY;
  for (let k = 0; k < n; k++) {
    let best = -1;
    let bestD = Infinity;
    let rev = false;
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      const l = lines[i];
      const d0 = (l[0] - cx) ** 2 + (l[1] - cy) ** 2;
      const d1 = (l[l.length - 2] - cx) ** 2 + (l[l.length - 1] - cy) ** 2;
      if (d0 < bestD) {
        bestD = d0;
        best = i;
        rev = false;
      }
      if (d1 < bestD) {
        bestD = d1;
        best = i;
        rev = true;
      }
    }
    used[best] = 1;
    out.push([best, rev]);
    const l = lines[best];
    cx = rev ? l[0] : l[l.length - 2];
    cy = rev ? l[1] : l[l.length - 1];
  }
  return out;
}

export function reversePoly(p: number[]): number[] {
  const out = new Array<number>(p.length);
  for (let i = 0, j = p.length - 2; j >= 0; i += 2, j -= 2) {
    out[i] = p[j];
    out[i + 1] = p[j + 1];
  }
  return out;
}
