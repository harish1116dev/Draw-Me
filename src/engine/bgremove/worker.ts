/// <reference lib="webworker" />
import { forceCpu, predictAlpha, warmModel } from './model';
import { cutout, dropSmallIslands, refineAlpha, resizeBilinear } from './matte';
import { encodePng } from './png';
import type { BgRequest, BgResponse } from './protocol';

const post = (m: BgResponse, transfer: Transferable[] = []) =>
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, transfer);

// One job at a time: the GPU session is shared.
let queue: Promise<unknown> = Promise.resolve();

self.onmessage = (e: MessageEvent<BgRequest>) => {
  const req = e.data;
  queue = queue.then(() => handle(req)).catch(() => {});
};

async function handle(req: BgRequest) {
  const progress = (stage: string, fraction?: number) => post({ id: req.id, type: 'progress', stage, fraction });
  try {
    if (req.type === 'force-cpu') {
      forceCpu();
      post({ id: req.id, type: 'ready' });
    } else if (req.type === 'warm') {
      await warmModel(progress);
      post({ id: req.id, type: 'ready' });
    } else if (req.type === 'mask') {
      const { alpha: low, res } = await predictAlpha({ data: req.pixels, width: req.width, height: req.height }, progress);
      const alpha = resizeBilinear(low, res, res, req.width, req.height);
      post({ id: req.id, type: 'mask', alpha }, [alpha.buffer]);
    } else {
      progress('Reading photo');
      const W = req.width, H = req.height;
      const rgba = req.pixels; // decoded and size-capped on the main thread

      const { alpha: low, res } = await predictAlpha({ data: rgba, width: W, height: H }, progress);
      let peak = 0;
      for (let i = 0; i < low.length; i++) if (low[i] > peak) peak = low[i];
      if (peak < 0.5) throw new Error("Couldn't find a subject in this photo. Try one with a clear main subject.");
      dropSmallIslands(low, res, res);

      progress('Refining the edges');
      const alpha = refineAlpha(rgba, W, H, low, res, res);
      progress('Cleaning up colours on the edges');
      const out = cutout(rgba, W, H, alpha);
      progress('Saving full-resolution PNG');
      const png = await encodePng(out, W, H);
      post({ id: req.id, type: 'cutout', png, width: W, height: H, originalWidth: req.originalWidth, originalHeight: req.originalHeight });
    }
  } catch (err) {
    post({
      id: req.id,
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
      unsupported: !!(err as { unsupported?: boolean })?.unsupported,
    });
  }
}
