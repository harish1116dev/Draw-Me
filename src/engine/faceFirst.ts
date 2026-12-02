import { orderIndices, reversePoly } from './vector';
import type { Drawing, Stroke } from './types';

/** Head area in image px: [x0, y0, x1, y1]. */
export type FaceBox = number[];

/**
 * Reorder the strokes so the pencil starts on the face, like an artist would: each face
 * (biggest first) is drawn completely, its feature lines first and then its shading, before
 * the rest of the picture. Strokes that cross a face's edge are split there.
 * The pencil uses a single graphite colour, so only the order changes, not the result.
 */
export function faceFirst(d: Drawing, faces: FaceBox[]): Drawing {
  if (!faces.length) return d;
  const which = (x: number, y: number) => {
    for (let k = 0; k < faces.length; k++) {
      const b = faces[k];
      if (x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]) return k;
    }
    return -1;
  };
  const groups: Stroke[][] = faces.map(() => []);
  const rest: Stroke[] = [];
  const emit = (s: Stroke, g: number, pts: number[]) => (g < 0 ? rest : groups[g]).push(pts === s.pts ? s : { ...s, pts });

  for (const s of d.strokes) {
    const p = s.pts;
    const n = p.length / 2;
    let g = which(p[0], p[1]);
    let start = 0;
    for (let k = 1; k < n; k++) {
      const gk = which(p[2 * k], p[2 * k + 1]);
      if (gk === g) continue;
      // The segment that crosses the edge stays with the run it leaves.
      emit(s, g, start === 0 && k === n - 1 ? p : p.slice(start * 2, (k + 1) * 2));
      start = k;
      g = gk;
    }
    if (start === 0) emit(s, g, p);
    else if (start < n - 1) emit(s, g, p.slice(start * 2));
  }

  const out: Stroke[] = [];
  faces.forEach((b, k) => {
    const lines = groups[k].filter((s) => s.kind !== 'tone' && s.kind !== 'shade');
    const shading = groups[k].filter((s) => s.kind === 'tone' || s.kind === 'shade');
    const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    for (const [i, rev] of orderIndices(lines.map((s) => s.pts), cx, cy)) {
      out.push(rev ? { ...lines[i], pts: reversePoly(lines[i].pts) } : lines[i]);
    }
    for (const s of shading) out.push(s);
  });
  for (const s of rest) out.push(s);
  return { ...d, strokes: out };
}
