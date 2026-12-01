import { prepareInput } from './segment';
import type { Drawing, Effort, WorkerMessage } from './types';

export type { Drawing, Effort } from './types';
export { PRESETS, EFFORT_LABELS } from './presets';
export { warmUp } from './segment';
export { Pen, PAPER } from './pen';
export { renderVideo } from './video';

/** Photo -> ordered pen strokes. Segmentation runs on the main thread (GPU), the rest in a worker. */
export async function makeDrawing(
  photo: Blob,
  effort: Effort,
  seed: number,
  onStage: (s: string, fraction?: number) => void,
): Promise<Drawing> {
  const input = await prepareInput(photo, effort, seed, onStage);
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<Drawing>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<WorkerMessage>) => {
        const m = e.data;
        if (m.type === 'progress') onStage(m.stage);
        else if (m.type === 'done') resolve(m.drawing);
        else reject(new Error(m.message));
      };
      worker.onerror = (e) => reject(new Error(e.message || 'Drawing worker crashed'));
      worker.postMessage(input, [input.gray.buffer, input.category.buffer]);
    });
  } finally {
    worker.terminate();
  }
}
export { removeBackground, warmUpBackgroundRemover, type CutoutResult } from './bgremove';
