import { PRESETS, type Preset } from './presets';
import { gaussianBlur, morph, removeSmallComponents, rng, thin } from './raster';
import { cleanLines, orderLines, traceSkeleton } from './vector';
import { hatch } from './hatch';
import { buildPortrait } from './portrait';
import { artistOrder } from './artistOrder';
import type { Drawing, PipelineInput, Stroke, StrokeKind } from './types';

/** Pure function: pixels in, ordered pen strokes out. Runs inside a Web Worker. */
export function buildDrawing(input: PipelineInput, progress: (stage: string) => void = () => {}): Drawing {
  // Draw in an artist's order (face first, big shapes, light-to-dark shading, details last).
  return artistOrder(buildStrokes(input, progress), input.faces);
}

function buildStrokes(input: PipelineInput, progress: (stage: string) => void): Drawing {
  const { width: w, height: h, gray, category, faceLines, effort, seed } = input;
  const P = PRESETS[effort];
  const rand = rng(seed);
  const N = w * h;

  // Full photo: the whole frame is the subject, background and all.
  if (P.fullFrame) return buildFullPhoto(gray, w, h, P, rand, progress);

  // ---- 1. Person mask ------------------------------------------------------
  progress('Outlining the subject');
  let mask: Uint8Array = new Uint8Array(N);
  for (let i = 0; i < N; i++) mask[i] = category[i] > 0 ? 1 : 0;
  mask = morph(morph(mask, w, h, 1, true), w, h, 1, false); // close small holes
  {
    // Smooth jagged segmentation edges: blur the mask and re-threshold.
    const soft = gaussianBlur(Float32Array.from(mask), w, h, Math.max(1.5, Math.max(w, h) / 300));
    for (let i = 0; i < N; i++) mask[i] = soft[i] > 0.5 ? 1 : 0;
  }
  mask = removeSmallComponents(mask, w, h, Math.max(200, N * 0.004));
  let area = 0;
  for (let i = 0; i < N; i++) area += mask[i];
  if (area === 0) throw new Error("Couldn't find anyone or anything to draw in this photo. Try one with a clear main subject.");
  // Small holes fully inside the subject are segmentation misses (patches on suits, shiny
  // armour, logos): fill them. Bigger gaps, like between an arm and the body, stay open.
  area += fillSmallHoles(mask, w, h, area * 0.015);
  const inner = morph(mask, w, h, 2, false);

  // ---- 2. Tone, contrast-stretched to the person only ----------------------
  const hist = new Uint32Array(256);
  for (let i = 0; i < N; i++) if (mask[i]) hist[Math.min(255, (gray[i] * 255) | 0)]++;
  const lo = percentile(hist, area, 0.02) / 255;
  const hi = percentile(hist, area, 0.98) / 255;
  const range = Math.max(0.05, hi - lo);
  const tone = new Float32Array(N);
  for (let i = 0; i < N; i++) tone[i] = mask[i] ? clamp01((gray[i] - lo) / range) : 0;
  // Fill the background with the person's nearby tones (normalized convolution), so the
  // edge detector doesn't see a fake edge running just inside the silhouette.
  {
    const m = Float32Array.from(mask);
    const num = gaussianBlur(tone, w, h, 8);
    const den = gaussianBlur(m, w, h, 8);
    for (let i = 0; i < N; i++) if (!mask[i]) tone[i] = den[i] > 0.01 ? num[i] / den[i] : 0.7;
  }

  // ---- 3. Silhouette outline ----------------------------------------------
  progress('Tracing outline');
  const boundary = new Uint8Array(N);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2) continue; // don't draw the photo frame
      if (!mask[i - 1] || !mask[i + 1] || !mask[i - w] || !mask[i + w]) boundary[i] = 1;
    }
  }
  const outline = cleanLines(traceSkeleton(thin(boundary, w, h), w, h), P.rdpEpsilon, P.minStrokeLen * 1.5);

  // Medium / Perfect: photo-faithful pencil portrait.
  if (P.portrait) {
    return buildPortrait({ w, h, mask, inner, tone, outline, P, rand, progress });
  }

  // ---- 4. Region borders (hair / face / neck / clothes) ---------------------
  let region: number[][] = [];
  const regionMap = new Uint8Array(N);
  if (P.regionLines) {
    for (let y = 0; y < h - 1; y++) {
      for (let x = 0; x < w - 1; x++) {
        const i = y * w + x;
        if (!inner[i]) continue;
        const c = category[i];
        if ((inner[i + 1] && category[i + 1] !== c) || (inner[i + w] && category[i + w] !== c)) regionMap[i] = 1;
      }
    }
    const cleaned = removeSmallComponents(thin(regionMap, w, h), w, h, P.minStrokeLen);
    region = cleanLines(traceSkeleton(cleaned, w, h), P.rdpEpsilon, P.minStrokeLen);
  }

  // ---- 5. Detail lines (difference of Gaussians) ---------------------------
  progress('Finding details');
  const g1 = gaussianBlur(tone, w, h, P.dogSigma);
  const g2 = gaussianBlur(tone, w, h, P.dogSigma * 1.6);
  let lines: Uint8Array = new Uint8Array(N);
  for (let i = 0; i < N; i++) if (inner[i] && g1[i] - g2[i] < -P.dogThreshold) lines[i] = 1;
  lines = removeSmallComponents(lines, w, h, P.minStrokeLen);
  const detail = cleanLines(traceSkeleton(thin(lines, w, h), w, h), P.rdpEpsilon, P.minStrokeLen);

  const face = P.faceLandmarks ? faceLines.filter((l) => l.length >= 4) : [];

  // ---- 6. Assemble per style -------------------------------------------------
  const strokes: Stroke[] = [];
  let cx = w / 2;
  let cy = 0;
  const addGroup = (group: number[][], kind: StrokeKind) => {
    if (!group.length) return;
    const ordered = orderLines(group, cx, cy);
    for (const pts of ordered) strokes.push({ pts, kind });
    const last = ordered[ordered.length - 1];
    cx = last[last.length - 2];
    cy = last[last.length - 1];
  };

  // Fast: lines + hatching.
  addGroup(outline, 'outline');
  addGroup(region, 'region');
  addGroup(face, 'face');
  addGroup(detail, 'detail');
  progress('Shading');
  const shadeTone = gaussianBlur(tone, w, h, 2);
  addGroup(hatch(shadeTone, inner, w, h, P.hatch, rand), 'shade');

  progress('Ready');
  return { width: w, height: h, strokes };
}

/** Draw the entire photo: every pixel is "subject", contrast is stretched over the whole picture. */
function buildFullPhoto(
  gray: Float32Array,
  w: number,
  h: number,
  P: Preset,
  rand: () => number,
  progress: (stage: string) => void,
): Drawing {
  const N = w * h;
  progress('Studying the whole picture');
  const mask = new Uint8Array(N).fill(1);
  const inner = morph(mask, w, h, 2, false); // keeps ink lines off the photo's frame
  const hist = new Uint32Array(256);
  for (let i = 0; i < N; i++) hist[Math.min(255, (gray[i] * 255) | 0)]++;
  const lo = percentile(hist, N, 0.01) / 255;
  const hi = percentile(hist, N, 0.99) / 255;
  const range = Math.max(0.05, hi - lo);
  const tone = new Float32Array(N);
  for (let i = 0; i < N; i++) tone[i] = clamp01((gray[i] - lo) / range);
  const drawing = buildPortrait({ w, h, mask, inner, tone, outline: [], P, rand, progress });
  progress('Ready');
  return drawing;
}

function percentile(hist: Uint32Array, total: number, p: number): number {
  const target = total * p;
  let acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= target) return i;
  }
  return 255;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Fill background regions that don't touch the image border and are smaller than maxArea. Returns pixels filled. */
function fillSmallHoles(mask: Uint8Array, w: number, h: number, maxArea: number): number {
  const N = w * h;
  const seen = new Uint8Array(N);
  const stack: number[] = [];
  const region: number[] = [];
  let filled = 0;
  for (let s0 = 0; s0 < N; s0++) {
    if (mask[s0] || seen[s0]) continue;
    seen[s0] = 1;
    stack.push(s0);
    region.length = 0;
    let border = false;
    while (stack.length) {
      const i = stack.pop()!;
      region.push(i);
      const x = i % w, y = (i - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
      const visit = (j: number) => {
        if (!mask[j] && !seen[j]) {
          seen[j] = 1;
          stack.push(j);
        }
      };
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
      if (y > 0) visit(i - w);
      if (y < h - 1) visit(i + w);
    }
    if (!border && region.length <= maxArea) {
      for (const i of region) mask[i] = 1;
      filled += region.length;
    }
  }
  return filled;
}
