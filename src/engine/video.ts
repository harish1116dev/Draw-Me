import type { Drawing } from './types';
import type { VideoMessage, VideoRequest } from './videoWorker';

export interface VideoJob {
  promise: Promise<Blob>;
  cancel: () => void;
}

/**
 * Instagram keeps only the first 15 s of a video shared into a Story from another app, so the
 * shared video must finish drawing inside that. The saved video can use a Story's full minute.
 */
export const STORY_SHARE_SECONDS = 14.5;
export const SAVED_VIDEO_SECONDS = 57.5;

/** Render the drawing animation to a vertical MP4 of at most `maxSeconds` in a background worker. */
export function renderVideo(
  drawing: Drawing,
  liveSeconds: number,
  site: string,
  onProgress: (p: number) => void,
  maxSeconds = SAVED_VIDEO_SECONDS,
): VideoJob {
  const worker = new Worker(new URL('./videoWorker.ts', import.meta.url), { type: 'module' });
  const promise = new Promise<Blob>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<VideoMessage>) => {
      const m = e.data;
      if (m.type === 'progress') onProgress(m.value);
      else if (m.type === 'done') {
        resolve(new Blob([m.buffer], { type: 'video/mp4' }));
        worker.terminate();
      } else {
        reject(Object.assign(new Error(m.message), { unsupported: m.unsupported }));
        worker.terminate();
      }
    };
    worker.onerror = (e) => {
      reject(new Error(e.message || 'Video worker crashed'));
      worker.terminate();
    };
  });
  const req: VideoRequest = { drawing, liveSeconds, site, maxSeconds };
  worker.postMessage(req);
  return { promise, cancel: () => worker.terminate() };
}
