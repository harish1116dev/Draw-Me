import type { Effort } from './types';
import type { TonalLayer } from './tonal';

export interface Preset {
  /** Long edge of the working image in px. */
  workRes: number;
  /** Gaussian sigma for the line detector (bigger = only bold features). */
  dogSigma: number;
  /** How much darker than surroundings a pixel must be to count as a line. */
  dogThreshold: number;
  /** Ramer-Douglas-Peucker tolerance in px. */
  rdpEpsilon: number;
  /** Drop strokes shorter than this (px). */
  minStrokeLen: number;
  /** Draw borders between hair / face / clothes regions. */
  regionLines: boolean;
  /** Use MediaPipe face landmarks (eyes, brows, lips). */
  faceLandmarks: boolean;
  /** Hatching tone bands for the pencil style: [luminance threshold, spacing px, angle deg]. */
  hatch: [number, number, number][];
  /** Target animation duration at 1x speed, seconds. */
  drawSeconds: number;
  /** Draw the whole photo (background and all), not just the main subject. */
  fullFrame?: boolean;
  /** Medium/Perfect: photo-faithful pencil portrait settings (see tonal.ts). */
  portrait?: PortraitPreset;
}

export interface PortraitPreset {
  /** Local-contrast boost of the target darkness (artist "pushes" shadows). */
  contrast: number;
  /** Gamma on the target: >1 keeps light areas as bare paper. */
  gamma: number;
  /** Ink lines from photo edges: sigma, threshold, width, opacity range. */
  ink: { sigma: number; threshold: number; width: number; alphaMin: number; alphaMax: number };
  /** Silhouette outline opacity (0 = none). */
  outlineAlpha: number;
  /** Ink lines drawn before (illustration) or after (realistic) the shading. */
  inkFirst: boolean;
  /** Flow field smoothing: pre-blur and tensor sigma. */
  flow: [number, number];
  layers: TonalLayer[];
}

// Perfect = realistic graphite portrait built from many fine strokes (reference 2).
const PERFECT: Preset = {
  workRes: 1200,
  dogSigma: 0.9,
  dogThreshold: 0.02,
  rdpEpsilon: 0.5,
  minStrokeLen: 8,
  regionLines: true,
  faceLandmarks: false,
  hatch: [],
  drawSeconds: 180,
  portrait: {
    contrast: 0.3,
    gamma: 1.15,
    ink: { sigma: 0.9, threshold: 0.025, width: 0.9, alphaMin: 0.18, alphaMax: 0.55 },
    outlineAlpha: 0.2,
    inkFirst: false,
    flow: [1.5, 4],
    layers: [
      { width: 3.4, alpha: 0.09, maxLen: 32, spacing: 3, threshold: 0.1, flowMix: 0.7, angle: 40, passes: 3 },
      { width: 2.2, alpha: 0.11, maxLen: 24, spacing: 2.2, threshold: 0.09, flowMix: 0.85, angle: -40, passes: 3 },
      { width: 1.5, alpha: 0.16, maxLen: 16, spacing: 1.6, threshold: 0.09, flowMix: 0.95, angle: 60, passes: 3 },
      { width: 1.0, alpha: 0.24, maxLen: 10, spacing: 1.2, threshold: 0.1, flowMix: 1, angle: 20, passes: 2 },
      { width: 0.8, alpha: 0.38, maxLen: 7, spacing: 1.0, threshold: 0.14, flowMix: 1, angle: 20, passes: 2 },
    ],
  },
};

export const PRESETS: Record<Effort, Preset> = {
  // Fast = the old "perfect" line + hatching mechanism.
  fast: {
    workRes: 1024,
    dogSigma: 1.2,
    dogThreshold: 0.018,
    rdpEpsilon: 0.6,
    minStrokeLen: 8,
    regionLines: true,
    faceLandmarks: true,
    hatch: [
      [0.55, 6, 50],
      [0.4, 5, -40],
      [0.26, 4, 5],
      [0.15, 3.5, 95],
    ],
    drawSeconds: 40,
  },
  // Medium = pencil illustration: confident contour lines + straight hatching (reference 1).
  medium: {
    workRes: 1024,
    dogSigma: 1.3,
    dogThreshold: 0.02,
    rdpEpsilon: 0.7,
    minStrokeLen: 10,
    regionLines: true, // use the detailed segmentation model
    faceLandmarks: false,
    hatch: [],
    drawSeconds: 70,
    portrait: {
      contrast: 0.6,
      gamma: 1.6, // mostly shadows get hatched; lights fade to bare paper gradually
      ink: { sigma: 1.6, threshold: 0.013, width: 1.5, alphaMin: 0.45, alphaMax: 0.95 },
      outlineAlpha: 0.9,
      inkFirst: true,
      flow: [3, 8],
      layers: [
        { width: 1.15, alpha: 0.3, maxLen: 34, spacing: 4.2, threshold: 0.14, flowMix: 0.15, angle: 55, passes: 2 },
        { width: 1.1, alpha: 0.3, maxLen: 26, spacing: 3.6, threshold: 0.2, flowMix: 0.15, angle: -30, passes: 2 },
        { width: 1.0, alpha: 0.34, maxLen: 16, spacing: 2.6, threshold: 0.26, flowMix: 0.6, angle: 10, passes: 2 },
      ],
    },
  },
  perfect: PERFECT,
  // Full photo = the Perfect realistic graphite style applied to the entire picture
  // (background included), instead of only the subject.
  full: {
    ...PERFECT,
    regionLines: false, // no segmentation needed: everything gets drawn
    fullFrame: true,
    drawSeconds: 210,
    portrait: { ...PERFECT.portrait!, outlineAlpha: 0 }, // no subject silhouette
  },
};

export const EFFORT_LABELS: Record<Effort, { name: string; hint: string }> = {
  fast: { name: 'Fast', hint: 'Quick sketch · ~40s' },
  medium: { name: 'Medium', hint: 'Pencil illustration · ~1 min' },
  perfect: { name: 'Perfect', hint: 'Realistic portrait · ~3 min' },
  full: { name: 'Full photo', hint: 'Whole picture, background too · ~3.5 min' },
};
