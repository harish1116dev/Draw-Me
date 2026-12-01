/**
 * Largest cutout we produce, in pixels: 4096x4096 (≈16.7 MP). Covers 4K (3840x2160, 8.3 MP)
 * and typical 12 MP phone photos at full size. Bigger photos are scaled down to fit, because
 * the matting buffers would not fit in a phone's memory (and iOS caps canvases at 16.7 MP).
 */
export const MAX_CUTOUT_PIXELS = 4096 * 4096;

export type BgRequest =
  | { id: number; type: 'warm' }
  /** Dev only: pretend WebGPU is missing, to test the CPU fallback (open the app with ?cpu). */
  | { id: number; type: 'force-cpu' }
  /**
   * Photos arrive as raw RGBA pixels, decoded on the main thread (lib/decode.ts), so the worker
   * needs no canvas (older iPhones have no OffscreenCanvas in workers). At most MAX_CUTOUT_PIXELS.
   */
  | { id: number; type: 'cutout'; pixels: Uint8ClampedArray; width: number; height: number; originalWidth: number; originalHeight: number }
  | { id: number; type: 'mask'; pixels: Uint8ClampedArray; width: number; height: number };

export type BgResponse =
  | { id: number; type: 'progress'; stage: string; fraction?: number }
  | { id: number; type: 'ready' }
  | { id: number; type: 'cutout'; png: Blob; width: number; height: number; originalWidth: number; originalHeight: number }
  | { id: number; type: 'mask'; alpha: Float32Array }
  | { id: number; type: 'error'; message: string; unsupported: boolean };
