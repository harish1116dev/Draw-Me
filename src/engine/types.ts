export type Effort = 'fast' | 'medium' | 'perfect' | 'full';

export type StrokeKind = 'outline' | 'region' | 'face' | 'detail' | 'shade' | 'tone' | 'ink';

/** A single pen-down path. `pts` is a flat [x0,y0,x1,y1,...] array in image pixels. */
export interface Stroke {
  pts: number[];
  kind: StrokeKind;
  /** Optional explicit width (image px) and opacity, overriding the kind's default. */
  w?: number;
  a?: number;
}

export interface Drawing {
  width: number;
  height: number;
  strokes: Stroke[];
}

/** Everything the worker needs, produced on the main thread by MediaPipe. */
export interface PipelineInput {
  width: number;
  height: number;
  /** Luminance 0..1, row-major. */
  gray: Float32Array;
  /** Selfie-multiclass category per pixel: 0 bg, 1 hair, 2 body skin, 3 face skin, 4 clothes, 5 other. */
  category: Uint8Array;
  /** Face feature polylines in pixel coords (flat arrays). */
  faceLines: number[][];
  /** Head areas [x0, y0, x1, y1], biggest first; the drawing starts there. Empty = no person. */
  faces: number[][];
  effort: Effort;
  seed: number;
}

export type WorkerMessage =
  | { type: 'progress'; stage: string }
  | { type: 'done'; drawing: Drawing }
  | { type: 'error'; message: string };
