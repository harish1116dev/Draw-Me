import { orderIndices, polyLength, reversePoly } from './vector';
import type { Drawing, Stroke } from './types';

/** Head area in image px: [x0, y0, x1, y1]. */
export type FaceBox = number[];

/**
 * Put the strokes in the order an artist would draw them, instead of scanning the page:
 *
 *  1. Eyes and face features first (the likeness anchors everything else).
 *  2. The big contours: silhouette and long structural lines (general before specific).
 *  3. Shading in passes from light to dark. Every pass starts at the face and spreads
 *     out, and is laid down patch by patch (a hand-sized area at a time) with
 *     back-and-forth hatching strokes, like a real pencil.
 *  4. Small details and accents last, as finishing touches.
 *
 * The pencil uses a single graphite colour, so only the order changes, never the picture.
 */
export function artistOrder(d: Drawing, faces: FaceBox[]): Drawing {
  const { width: W, height: H } = d;
  const isShading = (s: Stroke) => s.kind === 'tone' || s.kind === 'shade';
  const out: Stroke[] = [];
  let px = W / 2, py = 0; // where the pencil is now
  const emit = (s: Stroke) => {
    out.push(s);
    px = s.pts[s.pts.length - 2];
    py = s.pts[s.pts.length - 1];
  };
  const emitNearest = (lines: Stroke[]) => {
    for (const [i, rev] of orderIndices(lines.map((s) => s.pts), px, py)) {
      emit(rev ? { ...lines[i], pts: reversePoly(lines[i].pts) } : lines[i]);
    }
  };

  // The focal point: eye level of the biggest face, else the top of the drawing.
  const focus: [number, number] = faces.length
    ? [(faces[0][0] + faces[0][2]) / 2, faces[0][1] + (faces[0][3] - faces[0][1]) * 0.42]
    : [W / 2, 0];

  // ---- 1. Face features ------------------------------------------------------
  const inFace = (x: number, y: number) => {
    for (let k = 0; k < faces.length; k++) {
      const b = faces[k];
      if (x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]) return k;
    }
    return -1;
  };
  const faceLines: Stroke[][] = faces.map(() => []);
  const otherLines: Stroke[] = [];
  for (const s of d.strokes) {
    if (isShading(s)) continue;
    const [mx, my] = midpoint(s.pts);
    const g = inFace(mx, my);
    (g < 0 ? otherLines : faceLines[g]).push(s);
  }
  faces.forEach((b, k) => {
    px = (b[0] + b[2]) / 2;
    py = b[1] + (b[3] - b[1]) * 0.42; // eye level
    emitNearest(faceLines[k]);
  });

  // ---- 2. Big contours, then (later) small details -------------------------------
  const big = Math.max(W, H) * 0.05;
  const major = otherLines.filter((s) => s.kind === 'outline' || polyLength(s.pts) >= big);
  const minor = otherLines.filter((s) => !(s.kind === 'outline' || polyLength(s.pts) >= big));
  if (!faces.length) [px, py] = focus;
  emitNearest(major);

  // ---- 3. Shading passes, light to dark, patch by patch -----------------------------
  // A pass = strokes of one pencil (same width/opacity) or, for plain hatching, one direction.
  const passes = new Map<string, Stroke[]>();
  for (const s of d.strokes) {
    if (!isShading(s)) continue;
    const key = s.w !== undefined ? `${s.kind}|${s.w}|${s.a}` : `${s.kind}|${Math.round(angleOf(s.pts) / 15)}`;
    let list = passes.get(key);
    if (!list) passes.set(key, (list = []));
    list.push(s);
  }
  const cell = Math.max(24, Math.max(W, H) / 16); // one "patch" the hand covers without moving
  const cols = Math.ceil(W / cell);
  const cellOf = (x: number, y: number) => Math.floor(Math.max(0, Math.min(H - 1, y)) / cell) * cols + Math.floor(Math.max(0, Math.min(W - 1, x)) / cell);
  for (const strokes of passes.values()) {
    const patches = new Map<number, Stroke[]>();
    for (const s of strokes) {
      // Whole strokes only: cutting one leaves two overlapping round ends, a dark dot.
      // The jitter gives patches ragged, hand-made edges instead of tidy squares.
      const [mx, my] = midpoint(s.pts);
      const c = cellOf(mx + (hash(mx, my) - 0.5) * cell * 0.7, my + (hash(my, mx) - 0.5) * cell * 0.7);
      let p = patches.get(c);
      if (!p) patches.set(c, (p = []));
      p.push(s);
    }
    // Start at the face each pass and grow outward: the next patch is close to the pencil
    // and also close to the face, so the shading spreads from the face without leaving
    // holes to come back to later.
    const ids = [...patches.keys()];
    const centre = (c: number) => [((c % cols) + 0.5) * cell, (Math.floor(c / cols) + 0.5) * cell];
    const used = new Uint8Array(ids.length);
    let [cx, cy] = focus;
    for (let n = 0; n < ids.length; n++) {
      let best = -1, bestD = Infinity;
      for (let i = 0; i < ids.length; i++) {
        if (used[i]) continue;
        const [x, y] = centre(ids[i]);
        const dd = Math.hypot(x - cx, y - cy) + 0.8 * Math.hypot(x - focus[0], y - focus[1]);
        if (dd < bestD) {
          bestD = dd;
          best = i;
        }
      }
      used[best] = 1;
      [cx, cy] = centre(ids[best]);
      for (const s of zigzag(patches.get(ids[best])!)) emit(s);
    }
  }

  // ---- 4. Finishing details -----------------------------------------------------
  emitNearest(minor);
  return { ...d, strokes: out };
}

/** Deterministic pseudo-random 0..1 from a position. */
function hash(x: number, y: number): number {
  const v = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return v - Math.floor(v);
}

/** The point halfway along a stroke's point list. */
function midpoint(p: number[]): [number, number] {
  const k = (p.length >> 2) << 1;
  return [p[k], p[k + 1]];
}

/** Direction of a stroke in degrees, 0..180 (undirected). */
function angleOf(p: number[]): number {
  const a = (Math.atan2(p[p.length - 1] - p[1], p[p.length - 2] - p[0]) * 180) / Math.PI;
  return (a + 360) % 180;
}

/**
 * Hatch a patch the way a hand does: strokes side by side across the patch, alternating
 * direction (down-up-down...), instead of in random order.
 */
function zigzag(strokes: Stroke[]): Stroke[] {
  if (strokes.length < 2) return strokes;
  // Dominant direction (undirected average via doubled angles), weighted by length.
  let c2 = 0, s2 = 0;
  for (const s of strokes) {
    const p = s.pts;
    const dx = p[p.length - 2] - p[0], dy = p[p.length - 1] - p[1];
    const len = Math.hypot(dx, dy);
    if (!len) continue;
    const t = Math.atan2(dy, dx);
    c2 += Math.cos(2 * t) * len;
    s2 += Math.sin(2 * t) * len;
  }
  const phi = Math.atan2(s2, c2) / 2;
  const ax = Math.cos(phi), ay = Math.sin(phi);
  const nx = -ay, ny = ax;
  const sorted = strokes
    .map((s) => {
      const [mx, my] = midpoint(s.pts);
      return { s, k: mx * nx + my * ny };
    })
    .sort((a, b) => a.k - b.k);
  return sorted.map(({ s }, i) => {
    const p = s.pts;
    const along = (p[p.length - 2] - p[0]) * ax + (p[p.length - 1] - p[1]) * ay;
    const wantForward = i % 2 === 0;
    return along >= 0 === wantForward ? s : { ...s, pts: reversePoly(p) };
  });
}
