import { FaceLandmarker, FilesetResolver, ImageSegmenter, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import { PRESETS } from './presets';
import type { Effort, PipelineInput } from './types';
import { subjectMask } from './bgremove';

const WASM_PATH = '/mediapipe-wasm';
const MODELS = {
  // 6 classes: background, hair, body skin, face skin, clothes, others. Bigger, used for medium/perfect.
  multiclass:
    'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite',
  // Person vs background only, tiny. Used for fast mode.
  selfie:
    'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite',
  face: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
};

type Fileset = Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;
let fileset: Promise<Fileset> | null = null;
const segmenters: Partial<Record<'multiclass' | 'selfie', Promise<ImageSegmenter>>> = {};
let faceLandmarker: Promise<FaceLandmarker> | null = null;

const getFileset = () => (fileset ??= FilesetResolver.forVisionTasks(WASM_PATH));

/**
 * Always run on the CPU. These models process one small image, so the CPU is quick, and some
 * phone GPUs return garbled segmentation masks (which made the app draw the background
 * and leave white holes in people).
 */
function withDelegate<T>(make: (delegate: 'GPU' | 'CPU') => Promise<T>): Promise<T> {
  return make('CPU');
}

function getSegmenter(kind: 'multiclass' | 'selfie') {
  return (segmenters[kind] ??= getFileset().then((fs) =>
    withDelegate((delegate) =>
      ImageSegmenter.createFromOptions(fs, {
        baseOptions: { modelAssetPath: MODELS[kind], delegate },
        runningMode: 'IMAGE',
        // Per-class probabilities are read the same way on every device; the category mask
        // is not reliable across phones.
        outputCategoryMask: false,
        outputConfidenceMasks: true,
      }),
    ),
  ));
}

function getFaceLandmarker() {
  return (faceLandmarker ??= getFileset().then((fs) =>
    withDelegate((delegate) =>
      FaceLandmarker.createFromOptions(fs, {
        baseOptions: { modelAssetPath: MODELS.face, delegate },
        runningMode: 'IMAGE',
        numFaces: 6,
      }),
    ),
  ));
}

/** Start downloading models in the background so the first drawing starts faster. */
export function warmUp(effort: Effort) {
  const p = PRESETS[effort];
  if (!p.portrait) void getSegmenter(p.regionLines ? 'multiclass' : 'selfie').catch(() => {});
  if (p.faceLandmarks) void getFaceLandmarker().catch(() => {});
}

/** Decode, resize, segment and find faces. Returns what the worker needs. */
export async function prepareInput(
  source: Blob,
  effort: Effort,
  seed: number,
  onStage: (s: string, fraction?: number) => void,
): Promise<PipelineInput> {
  const P = PRESETS[effort];
  onStage('Reading photo');
  const bitmap = await createImageBitmap(source, { imageOrientation: 'from-image' });
  const scale = Math.min(1, P.workRes / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(16, Math.round(bitmap.width * scale));
  const h = Math.max(16, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();

  const rgba = ctx.getImageData(0, 0, w, h).data;
  const gray = new Float32Array(w * h);
  for (let i = 0, j = 0; j < gray.length; i += 4, j++) {
    gray[j] = (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) / 255;
  }

  // 1. Background removal first (same model as the Remove BG tool): finds the main subject,
  //    person or object, including costumes, armour, capes and props that a person
  //    segmenter misses. Falls back to person segmentation if the GPU model can't run.
  let subject: Float32Array | null = null;
  try {
    subject = await subjectMask(canvas, w, h, onStage);
  } catch (e) {
    console.warn('Background remover unavailable, using person segmentation', e);
  }

  // 2. Person regions (hair / skin / clothes) for the region lines in Fast mode. The portrait
  //    styles only need the subject mask, so they skip this when it is available.
  const category = new Uint8Array(w * h);
  const needLabels = !subject || !P.portrait;
  if (needLabels) {
    onStage('Loading AI model (first time takes a moment)');
    const kind = P.regionLines ? 'multiclass' : 'selfie';
    const segmenter = await getSegmenter(kind);
    onStage(subject ? 'Finding hair, face and clothes' : 'Finding people');
    const result = segmenter.segment(canvas);
    try {
      const masks = result.confidenceMasks ?? [];
      if (!masks.length) throw new Error('Segmentation returned no masks');
      const mw = masks[0].width, mh = masks[0].height;
      const probs = masks.map((m) => m.getAsFloat32Array());
      // Nearest-neighbour lookup in case the mask isn't the same size as our canvas.
      const sx = mw / w, sy = mh / h;
      for (let y = 0; y < h; y++) {
        const my = Math.min(mh - 1, Math.floor((y + 0.5) * sy));
        for (let x = 0; x < w; x++) {
          const mi = my * mw + Math.min(mw - 1, Math.floor((x + 0.5) * sx));
          const i = y * w + x;
          if (kind === 'multiclass') {
            // class 0 = background; person = background probability below 0.5,
            // and the region label is the most likely person class (hair/skin/clothes/...)
            if (probs[0][mi] >= 0.5) continue;
            let best = 1;
            for (let k = 2; k < probs.length; k++) if (probs[k][mi] > probs[best][mi]) best = k;
            category[i] = best;
          } else {
            if (probs[0][mi] > 0.5) category[i] = 2;
          }
        }
      }
    } finally {
      result.close();
    }
  }

  if (subject) {
    // The subject mask decides what gets drawn. Inside it, keep the person label where there
    // is one; everything else (objects, armour, props) counts as "clothes", one plain region.
    for (let i = 0; i < category.length; i++) category[i] = subject[i] >= 0.5 ? category[i] || 4 : 0;
  }

  let faceLines: number[][] = [];
  if (P.faceLandmarks) {
    onStage('Looking at faces');
    try {
      const fl = await getFaceLandmarker();
      const faces = fl.detect(canvas).faceLandmarks;
      faceLines = faces.flatMap((lm) => facePolylines(lm, w, h, effort === 'perfect'));
    } catch (e) {
      console.warn('Face landmarks unavailable', e);
    }
  }

  return { width: w, height: h, gray, category, faceLines, effort, seed };
}

// Landmark index chains for the nose, which MediaPipe doesn't export as a constant.
const NOSE_BOTTOM = [64, 98, 97, 2, 326, 327, 294];

function facePolylines(lm: NormalizedLandmark[], w: number, h: number, withIris: boolean): number[][] {
  const sets = [
    FaceLandmarker.FACE_LANDMARKS_LEFT_EYE,
    FaceLandmarker.FACE_LANDMARKS_RIGHT_EYE,
    FaceLandmarker.FACE_LANDMARKS_LEFT_EYEBROW,
    FaceLandmarker.FACE_LANDMARKS_RIGHT_EYEBROW,
    FaceLandmarker.FACE_LANDMARKS_LIPS,
  ];
  const toPts = (idx: number[]) => idx.flatMap((i) => [round1(lm[i].x * w), round1(lm[i].y * h)]);
  const out = sets.flatMap((conns) => chainConnections(conns).map(toPts));
  out.push(toPts(NOSE_BOTTOM));
  if (withIris) {
    // Iris landmarks are 4 rim points + centre; draw them as a small circle.
    for (const conns of [FaceLandmarker.FACE_LANDMARKS_LEFT_IRIS, FaceLandmarker.FACE_LANDMARKS_RIGHT_IRIS]) {
      const idx = [...new Set(conns.flatMap((c) => [c.start, c.end]))];
      const cx = idx.reduce((a, i) => a + lm[i].x * w, 0) / idx.length;
      const cy = idx.reduce((a, i) => a + lm[i].y * h, 0) / idx.length;
      const r = idx.reduce((a, i) => a + Math.hypot(lm[i].x * w - cx, lm[i].y * h - cy), 0) / idx.length;
      const circle: number[] = [];
      for (let k = 0; k <= 24; k++) {
        const a = (k / 24) * Math.PI * 2;
        circle.push(round1(cx + Math.cos(a) * r), round1(cy + Math.sin(a) * r));
      }
      out.push(circle);
    }
  }
  return out;
}

/** Turn an unordered list of {start,end} edges into as few index chains as possible. */
function chainConnections(conns: { start: number; end: number }[]): number[][] {
  const adj = new Map<number, number[]>();
  const key = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const unused = new Set<string>();
  for (const { start, end } of conns) {
    if (!adj.has(start)) adj.set(start, []);
    if (!adj.has(end)) adj.set(end, []);
    adj.get(start)!.push(end);
    adj.get(end)!.push(start);
    unused.add(key(start, end));
  }
  const chains: number[][] = [];
  const walkFrom = (s: number) => {
    const chain = [s];
    let cur = s;
    for (;;) {
      const next = adj.get(cur)!.find((n) => unused.has(key(cur, n)));
      if (next === undefined) break;
      unused.delete(key(cur, next));
      chain.push(next);
      cur = next;
    }
    if (chain.length > 1) chains.push(chain);
  };
  for (const [node, ns] of adj) if (ns.length % 2 === 1) walkFrom(node);
  for (const node of adj.keys()) walkFrom(node);
  return chains;
}

const round1 = (v: number) => Math.round(v * 10) / 10;
