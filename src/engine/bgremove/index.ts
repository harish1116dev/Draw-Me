import { MAX_CUTOUT_PIXELS, type BgRequest, type BgResponse } from './protocol';
import { decodePhoto } from '../../lib/decode';

/**
 * Main-thread client for the background remover. One long-lived worker keeps the model
 * loaded on the GPU, so only the first job pays for loading it.
 */
let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (m: BgResponse) => void; reject: (e: Error) => void; onStage?: (s: string, f?: number) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  if (import.meta.env.DEV && new URLSearchParams(location.search).has('cpu')) {
    worker.postMessage({ id: 0, type: 'force-cpu' } satisfies BgRequest);
  }
  worker.onmessage = (e: MessageEvent<BgResponse>) => {
    const m = e.data;
    const p = pending.get(m.id);
    if (m.type === 'progress') {
      // Jobs run one at a time in the worker, and the first one is usually the background
      // model download started when the photo was picked. Show its progress to everyone
      // waiting, so the screen never sits on "Reading photo" while 100 MB downloads.
      for (const q of pending.values()) q.onStage?.(m.stage, m.fraction);
      return;
    }
    if (!p) return;
    pending.delete(m.id);
    if (m.type === 'error') p.reject(Object.assign(new Error(m.message), { unsupported: m.unsupported }));
    else p.resolve(m);
  };
  worker.onerror = (e) => {
    const err = new Error(e.message || 'Background remover crashed');
    for (const p of pending.values()) p.reject(err);
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;

function call<T extends BgResponse['type']>(
  req: WithoutId<BgRequest>,
  onStage?: (s: string, f?: number) => void,
  transfer: Transferable[] = [],
): Promise<Extract<BgResponse, { type: T }>> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve: resolve as (m: BgResponse) => void, reject, onStage });
    getWorker().postMessage({ ...req, id }, transfer);
  });
}

export interface CutoutResult {
  png: Blob;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
}

/** Remove the background at the photo's full resolution. Returns a transparent PNG. */
export async function removeBackground(file: Blob, onStage?: (s: string, f?: number) => void): Promise<CutoutResult> {
  onStage?.('Reading photo');
  // Decode here (not in the worker): HEIC and huge photos need main-thread fallbacks.
  const photo = await decodePhoto(file, MAX_CUTOUT_PIXELS);
  const px = readPixels(photo.bitmap);
  photo.bitmap.close();
  const { png, width, height, originalWidth, originalHeight } = await call<'cutout'>(
    { type: 'cutout', pixels: px.data, width: px.width, height: px.height, originalWidth: photo.originalWidth, originalHeight: photo.originalHeight },
    onStage,
    [px.data.buffer],
  );
  return { png, width, height, originalWidth, originalHeight };
}

/** Subject probability (0..1) per pixel of a canvas, at its width x height. */
export async function subjectMask(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  onStage?: (s: string, f?: number) => void,
): Promise<Float32Array> {
  const px = readPixels(canvas);
  const { alpha } = await call<'mask'>({ type: 'mask', pixels: px.data, width, height }, onStage, [px.data.buffer]);
  return alpha;
}

/** RGBA pixels of an image, read through an ordinary page canvas. */
function readPixels(src: ImageBitmap | HTMLCanvasElement): ImageData {
  if (src instanceof HTMLCanvasElement) return src.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, src.width, src.height);
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(src, 0, 0);
  const data = ctx.getImageData(0, 0, c.width, c.height);
  c.width = c.height = 0; // free the canvas memory right away (matters on iPhones)
  return data;
}

/** Start downloading / compiling the model in the background. */
export function warmUpBackgroundRemover() {
  call<'ready'>({ type: 'warm' }).catch(() => {});
}
