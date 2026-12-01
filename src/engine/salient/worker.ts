/// <reference lib="webworker" />
/**
 * U^2-Net-P (4.6 MB, Apache-2.0): salient object detection, i.e. "what is the main subject of
 * this photo", for any kind of subject (people in costumes, armour, capes, props, objects).
 * MediaPipe only knows people, so on its own it leaves holes in costumes and can't see objects.
 *
 * Single-threaded on purpose: no cross-origin isolation needed, and ONNX Runtime starts no
 * helper thread workers (those broke when bundled). The model is tiny, so one thread is fast.
 */
import * as ort from 'onnxruntime-web/wasm';
import type { SalientRequest, SalientResponse } from './protocol';
import { SALIENT_RES } from './protocol';

ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.logLevel = 'error';

const MODEL_URL = '/models/u2netp.onnx';
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

let session: Promise<ort.InferenceSession> | null = null;
const getSession = () => {
  session ??= (async () => {
    const res = await fetch(MODEL_URL);
    if (!res.ok) throw new Error(`model download failed (HTTP ${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    return ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  })();
  session.catch(() => (session = null)); // allow a retry later
  return session;
};

const post = (m: SalientResponse, transfer: Transferable[] = []) =>
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, transfer);

self.onmessage = async (e: MessageEvent<SalientRequest>) => {
  const req = e.data;
  try {
    const s = await getSession();
    if (req.type === 'warm') return post({ id: req.id, type: 'ready' });

    const S = SALIENT_RES, N = S * S, px = req.pixels;
    const input = new Float32Array(3 * N);
    for (let i = 0, p = 0; i < N; i++, p += 4) {
      input[i] = (px[p] / 255 - MEAN[0]) / STD[0];
      input[N + i] = (px[p + 1] / 255 - MEAN[1]) / STD[1];
      input[2 * N + i] = (px[p + 2] / 255 - MEAN[2]) / STD[2];
    }
    const out = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, S, S]) });
    const d0 = out[s.outputNames[0]].data as Float32Array; // finest side output, already 0..1
    // Normalise to the full 0..1 range, as the reference implementation does.
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < N; i++) {
      if (d0[i] < mn) mn = d0[i];
      if (d0[i] > mx) mx = d0[i];
    }
    const prob = new Float32Array(N);
    const range = mx - mn || 1;
    for (let i = 0; i < N; i++) prob[i] = (d0[i] - mn) / range;
    post({ id: req.id, type: 'mask', prob }, [prob.buffer]);
  } catch (err) {
    post({ id: req.id, type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
