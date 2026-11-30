import type { Preset } from './presets';
import { gaussianBlur, removeSmallComponents, thin } from './raster';
import { flowField, hilbertOrder, tonalStrokes } from './tonal';
import { chaikin, orderIndices, orderLines, polyLength, rdp, reversePoly, traceSkeleton } from './vector';
import type { Drawing, Stroke } from './types';

interface Args {
  w: number;
  h: number;
  mask: Uint8Array;
  inner: Uint8Array;
  /** Luminance 0..1 (1 = white), background already filled with nearby tones. */
  tone: Float32Array;
  outline: number[][];
  P: Preset;
  rand: () => number;
  progress: (s: string) => void;
}

/**
 * Pencil portrait that copies the photo: ink lines come from the photo's real edges
 * (weighted by how strong they are) and shading is built stroke by stroke until the
 * drawing matches the photo's darkness.
 */
export function buildPortrait({ w, h, mask, inner, tone, outline, P, rand, progress }: Args): Drawing {
  const cfg = P.portrait!;
  const N = w * h;

  // ---- Ink lines from real photo edges ---------------------------------------
  progress('Studying the face');
  const { sigma, threshold, width, alphaMin, alphaMax } = cfg.ink;
  const g1 = gaussianBlur(tone, w, h, sigma);
  const g2 = gaussianBlur(tone, w, h, sigma * 1.6);
  const resp = new Float32Array(N); // how much darker than its surroundings (line strength)
  let bin: Uint8Array = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const r = g2[i] - g1[i];
    resp[i] = r;
    if (inner[i] && r > threshold) bin[i] = 1;
  }
  bin = removeSmallComponents(bin, w, h, P.minStrokeLen);
  const inkStrokes: Stroke[] = [];
  const inkLines: number[][] = [];
  const inkAlpha: number[] = [];
  for (const raw of traceSkeleton(thin(bin, w, h), w, h)) {
    if (polyLength(raw) < P.minStrokeLen) continue;
    let s = 0;
    for (let k = 0; k < raw.length; k += 2) s += resp[raw[k + 1] * w + raw[k]];
    s /= raw.length / 2;
    const strength = Math.min(1, (s - threshold) / (threshold * 4));
    inkLines.push(chaikin(rdp(raw, P.rdpEpsilon), 2).map(r1));
    inkAlpha.push(alphaMin + (alphaMax - alphaMin) * strength);
  }
  for (const [i, rev] of orderIndices(inkLines, w / 2, 0)) {
    inkStrokes.push({ pts: rev ? reversePoly(inkLines[i]) : inkLines[i], kind: 'ink', w: width, a: inkAlpha[i] });
  }
  const outlineStrokes: Stroke[] =
    cfg.outlineAlpha > 0 ? orderLines(outline, w / 2, 0).map((pts) => ({ pts, kind: 'ink' as const, w: width * 1.2, a: cfg.outlineAlpha })) : [];

  // ---- Target darkness: what the finished drawing should look like -----------
  progress('Planning the shading');
  const dark = new Float32Array(N);
  for (let i = 0; i < N; i++) dark[i] = mask[i] ? 1 - tone[i] : 0;
  const local = gaussianBlur(dark, w, h, Math.max(w, h) / 90);
  const softMask = gaussianBlur(Float32Array.from(mask), w, h, 1.5);
  const target = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    if (!mask[i]) continue;
    let v = dark[i] + cfg.contrast * (dark[i] - local[i]); // local contrast, like an artist pushing shadows
    // Soft floor: the lightest highlights fade gradually to paper (a hard cut-off here
    // leaves white islands with sharp edges on the skin).
    v = clamp01(v);
    v = v < 0.12 ? (v * v) / 0.24 : v - 0.06;
    target[i] = Math.pow(clamp01(v / 0.94), cfg.gamma) * 0.94 * softMask[i];
  }
  // Smooth the target slightly so photo noise doesn't turn into blotches.
  {
    const sm = gaussianBlur(target, w, h, 1.2);
    for (let i = 0; i < N; i++) target[i] = mask[i] ? sm[i] : 0;
  }

  progress('Shading');
  const flow = flowField(tone, w, h, cfg.flow[0], cfg.flow[1]);
  const all = tonalStrokes(target, mask, w, h, flow, cfg.layers, rand);
  // Keep layers in order (light broad strokes first, fine dark ones last) and sweep each
  // layer region by region instead of jumping around.
  const shade: Stroke[] = [];
  for (const layer of cfg.layers) {
    const ofLayer = all.filter((s) => s.w === layer.width && s.a === layer.alpha);
    // Plain loop, not push(...arr): spreading tens of thousands of strokes as call
    // arguments overflows the (smaller) call stack on phones.
    for (const s of hilbertOrder(ofLayer, Math.max(w, h))) shade.push(s);
  }

  const strokes = cfg.inkFirst
    ? [...outlineStrokes, ...inkStrokes, ...shade]
    : [...outlineStrokes, ...shade, ...inkStrokes];
  return { width: w, height: h, strokes };
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const r1 = (v: number) => Math.round(v * 10) / 10;
