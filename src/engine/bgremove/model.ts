/// <reference lib="webworker" />
/**
 * BiRefNet (lite, fp16, MIT licence): a dichotomous image segmentation model that separates
 * the main subject (person, object, product, animal...) from the background.
 *
 * Two variants, both free and downloaded once from Hugging Face:
 * - GPU (WebGPU): 1024x1024 input, best edges.
 * - CPU (WASM) fallback for browsers/devices without a working WebGPU: the 1024 model needs
 *   more than the 4 GB WASM can address, so we use the 512x512 version of the same model.
 *   The full-resolution matting step (matte.ts) then sharpens its edges against the photo.
 */
import * as ort from 'onnxruntime-web/webgpu';
import { splitWideNodes } from './onnxPatch';
import { downsampleRgb, resizeBilinear } from './matte';

interface ModelSpec {
  /** Pinned to a commit so the cached file never silently changes. */
  url: string;
  bytes: number;
  res: number;
  label: string;
}

const GPU_MODEL: ModelSpec = {
  url: 'https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/de15b22ba131738a16dff04aab8bdf8dc32e3ac1/onnx/model_fp16.onnx',
  bytes: 114_538_221,
  res: 1024,
  label: 'GPU',
};
const CPU_MODEL: ModelSpec = {
  url: 'https://huggingface.co/studioludens/birefnet-lite-512/resolve/962e67969ec6acec9c19fab76acee4f5e22e990c/onnx/model_fp16.onnx',
  bytes: 98_484_532,
  res: 512,
  label: 'CPU',
};
const CACHE_NAME = 'drawme-models-v1';
const PREF_URL = '/__drawme/bg-backend'; // remembered choice, kept in Cache Storage (workers have no localStorage)

/**
 * A GPU run slower than this means a weak integrated GPU (e.g. 28 s on Intel UHD), where the
 * multi-threaded CPU model is faster (about 7 s) and just as good. Then we switch and remember.
 */
const SLOW_GPU_MS = 12_000;

async function readPref(): Promise<string | null> {
  try {
    return (await (await caches.open(CACHE_NAME)).match(PREF_URL))?.text() ?? null;
  } catch {
    return null;
  }
}
async function savePref(v: string) {
  try {
    await (await caches.open(CACHE_NAME)).put(PREF_URL, new Response(v));
  } catch {
    /* ignore */
  }
}

// Threads need cross-origin isolation (COOP/COEP headers, see vercel.json); without it, one thread.
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)) : 1;
ort.env.logLevel = 'error';
// ORT's runtime files are served as-is from public/ort/<version>/ (scripts/copy-wasm.mjs).
ort.env.wasm.wasmPaths = `/ort/${ort.env.versions.web}/`;
// Never hang forever if the runtime can't start: fail with an error the user can see.
ort.env.wasm.initTimeout = 120_000;

export type Progress = (stage: string, fraction?: number) => void;

interface Loaded {
  session: ort.InferenceSession;
  res: number;
  backend: 'webgpu' | 'wasm';
}

let loaded: Promise<Loaded> | null = null;
/** Set once the GPU path has failed on this device, so we stop trying it. */
let gpuBroken = false;

/** Dev/testing: behave as if this device had no WebGPU. */
export function forceCpu() {
  gpuBroken = true;
  loaded = null;
}

async function webgpuAvailable(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return !!gpu && !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

/** Download a model once and keep it in Cache Storage (browsers may evict the plain HTTP cache). */
async function loadModelBytes(spec: ModelSpec, onProgress: Progress): Promise<Uint8Array> {
  let cache: Cache | null = null;
  try {
    cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(spec.url);
    if (hit) {
      const buf = new Uint8Array(await hit.arrayBuffer());
      if (buf.byteLength === spec.bytes) return buf;
      await cache.delete(spec.url);
    }
  } catch {
    cache = null; // Cache Storage unavailable (private mode etc.): just download.
  }

  const res = await fetch(spec.url);
  if (!res.ok || !res.body) throw new Error(`Couldn't download the background remover (HTTP ${res.status}). Check your connection and try again.`);
  const total = spec.bytes;
  const buf = new Uint8Array(total);
  const reader = res.body.getReader();
  let got = 0;
  let last = -1;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (got + value.byteLength > total) throw new Error('Background remover download was corrupted. Try again.');
    buf.set(value, got);
    got += value.byteLength;
    const pct = Math.floor((got / total) * 100);
    if (pct !== last) {
      last = pct;
      onProgress(`Downloading background remover (first time only) ${pct}%`, got / total);
    }
  }
  if (got !== total) throw new Error('Background remover download was interrupted. Try again.');
  if (cache) {
    try {
      await cache.put(spec.url, new Response(buf, { headers: { 'content-type': 'application/octet-stream' } }));
    } catch (e) {
      console.warn('Could not cache the model', e); // quota: still works, downloads again next time
    }
  }
  return buf;
}

async function create(backend: 'webgpu' | 'wasm', onProgress: Progress): Promise<Loaded> {
  const spec = backend === 'webgpu' ? GPU_MODEL : CPU_MODEL;
  const original = await loadModelBytes(spec, onProgress);
  onProgress('Starting background remover');
  // Make the model fit the GPU limits of phones and laptops (see onnxPatch.ts). Same maths.
  const bytes = backend === 'webgpu' ? splitWideNodes(original).bytes : original;
  const session = await ort.InferenceSession.create(bytes, {
    executionProviders: [backend],
    graphOptimizationLevel: 'all',
    logSeverityLevel: 3, // errors only (fp16 constant-folding warnings are expected)
  });
  return { session, res: spec.res, backend };
}

function getModel(onProgress: Progress): Promise<Loaded> {
  if (!loaded) {
    loaded = (async () => {
      if (!gpuBroken && (await readPref()) === 'wasm') gpuBroken = true;
      if (!gpuBroken && (await webgpuAvailable())) {
        try {
          return await create('webgpu', onProgress);
        } catch (e) {
          console.warn('WebGPU background remover failed, using the CPU version', e);
          gpuBroken = true;
        }
      }
      return create('wasm', onProgress);
    })();
    // Allow a retry after a failed download.
    loaded.catch(() => (loaded = null));
  }
  return loaded;
}

/** Load (download + compile) the model ahead of time. */
export async function warmModel(onProgress: Progress): Promise<void> {
  await getModel(onProgress);
}

const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

/** Straight RGBA pixels (what ImageData holds). Workers don't need a canvas this way. */
export interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/**
 * Subject probability (0..1), res x res, for a photo (stretched to a square, the way the model
 * was trained). If the GPU fails mid-run (driver error, out of GPU memory) we switch to the CPU
 * model and try again.
 */
export async function predictAlpha(source: Pixels, onProgress: Progress): Promise<{ alpha: Float32Array; res: number }> {
  let model = await getModel(onProgress);
  try {
    const t0 = performance.now();
    const result = await run(model, source, onProgress);
    const ms = performance.now() - t0;
    if (model.backend === 'webgpu' && ms > SLOW_GPU_MS && self.crossOriginIsolated && (navigator.hardwareConcurrency || 0) >= 4) {
      console.info(`GPU took ${Math.round(ms)} ms; using the faster CPU model from now on`);
      gpuBroken = true;
      loaded = null;
      void savePref('wasm');
      void model.session.release();
      void getModel(() => {}).catch(() => {}); // fetch the CPU model now, while the user looks at this result
    }
    return result;
  } catch (e) {
    if (model.backend !== 'webgpu') throw e;
    console.warn('WebGPU run failed, switching to the CPU version', e);
    gpuBroken = true;
    loaded = null;
    model = await getModel(onProgress);
    return run(model, source, onProgress);
  }
}

/** Resize the photo to S x S float planes (0..1): area average when shrinking, bilinear when enlarging. */
function toModelPlanes(src: Pixels, S: number): Float32Array[] {
  const { data, width: W, height: H } = src;
  if (W >= S && H >= S) return [...downsampleRgb(data, W, H, S, S)];
  const planes: Float32Array[] = [];
  for (let c = 0; c < 3; c++) {
    const full = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) full[i] = data[i * 4 + c] / 255;
    planes.push(resizeBilinear(full, W, H, S, S));
  }
  return planes;
}

async function run({ session, res: S }: Loaded, source: Pixels, onProgress: Progress) {
  onProgress('Finding the subject');
  const N = S * S;
  const planes = toModelPlanes(source, S);
  const input = new Float32Array(3 * N);
  for (let c = 0; c < 3; c++) {
    const pl = planes[c], o = c * N, m = MEAN[c], sd = STD[c];
    for (let i = 0; i < N; i++) input[o + i] = (pl[i] - m) / sd;
  }
  const feeds = { [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, S, S]) };
  const results = await session.run(feeds);
  const out = results[session.outputNames[0]];
  const logits = (await out.getData()) as Float32Array;
  const alpha = new Float32Array(N);
  for (let i = 0; i < N; i++) alpha[i] = 1 / (1 + Math.exp(-logits[i]));
  out.dispose();
  return { alpha, res: S };
}
