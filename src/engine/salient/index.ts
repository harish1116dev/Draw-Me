import { SALIENT_RES, type SalientRequest, type SalientResponse } from './protocol';

/**
 * Main-thread client for the subject (salient object) detector. Everything here is optional:
 * on any failure or timeout it returns null and the drawing falls back to MediaPipe alone.
 */
let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (m: SalientResponse) => void>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<SalientResponse>) => {
    const done = pending.get(e.data.id);
    pending.delete(e.data.id);
    done?.(e.data);
  };
  worker.onerror = () => {
    for (const done of pending.values()) done({ id: 0, type: 'error', message: 'worker crashed' });
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;

function call(req: WithoutId<SalientRequest>, transfer: Transferable[] = [], timeoutMs = 30_000): Promise<SalientResponse> {
  const id = nextId++;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ id, type: 'error', message: 'timed out' });
    }, timeoutMs);
    pending.set(id, (m) => {
      clearTimeout(timer);
      resolve(m);
    });
    getWorker().postMessage({ ...req, id }, transfer);
  });
}

/** Start downloading the model (4.6 MB) and the runtime in the background. */
export function warmUpSalient() {
  void call({ type: 'warm' }, [], 120_000);
}

/**
 * Subject probability (0..1) for each pixel of `canvas`, at its own size. Null if the detector
 * isn't available on this device (the caller then uses MediaPipe only).
 */
export async function salientMask(canvas: HTMLCanvasElement): Promise<Float32Array | null> {
  const S = SALIENT_RES;
  const small = document.createElement('canvas');
  small.width = S;
  small.height = S;
  const ctx = small.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, S, S); // stretched to a square, as the model was trained
  const pixels = ctx.getImageData(0, 0, S, S).data;
  const res = await call({ type: 'mask', pixels }, [pixels.buffer]);
  if (res.type !== 'mask') {
    console.warn('Subject detector unavailable, using person segmentation only:', res.type === 'error' ? res.message : res.type);
    return null;
  }
  return resizeBilinear(res.prob, S, S, canvas.width, canvas.height);
}

function resizeBilinear(src: Float32Array, sw: number, sh: number, dw: number, dh: number): Float32Array {
  const out = new Float32Array(dw * dh);
  const fx = sw / dw, fy = sh / dh;
  for (let y = 0; y < dh; y++) {
    const syf = Math.min(sh - 1, Math.max(0, (y + 0.5) * fy - 0.5));
    const y0 = Math.floor(syf), y1 = Math.min(sh - 1, y0 + 1), ty = syf - y0;
    for (let x = 0; x < dw; x++) {
      const sxf = Math.min(sw - 1, Math.max(0, (x + 0.5) * fx - 0.5));
      const x0 = Math.floor(sxf), x1 = Math.min(sw - 1, x0 + 1), tx = sxf - x0;
      const a = src[y0 * sw + x0], b = src[y0 * sw + x1], c = src[y1 * sw + x0], d = src[y1 * sw + x1];
      out[y * dw + x] = (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
    }
  }
  return out;
}
