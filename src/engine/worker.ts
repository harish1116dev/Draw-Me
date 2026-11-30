/// <reference lib="webworker" />
import { buildDrawing } from './pipeline';
import type { PipelineInput, WorkerMessage } from './types';

const post = (m: WorkerMessage) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);

self.onmessage = (e: MessageEvent<PipelineInput>) => {
  try {
    const drawing = buildDrawing(e.data, (stage) => post({ type: 'progress', stage }));
    post({ type: 'done', drawing });
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
