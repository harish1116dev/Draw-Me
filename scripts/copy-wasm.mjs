// Copies WASM runtimes into public/ so they are served from our own domain, unmodified.
// Runs on install and before every build (so a Vercel build always has them).
import { cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs';

mkdirSync('public/mediapipe-wasm', { recursive: true });
cpSync('node_modules/@mediapipe/tasks-vision/wasm', 'public/mediapipe-wasm', { recursive: true });
console.log('copied mediapipe wasm -> public/mediapipe-wasm');

// ONNX Runtime (background remover). These must be separate files, not bundled: ORT starts
// its CPU threads with `new Worker(new URL(import.meta.url))`, i.e. by loading its own file
// again. Bundled into our worker, that loads the wrong script and the model never starts.
// Versioned folder, so the files can be cached forever.
const { version } = JSON.parse(readFileSync('node_modules/onnxruntime-web/package.json', 'utf8'));
rmSync('public/ort', { recursive: true, force: true });
mkdirSync(`public/ort/${version}`, { recursive: true });
for (const f of ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm']) {
  cpSync(`node_modules/onnxruntime-web/dist/${f}`, `public/ort/${version}/${f}`);
}
console.log(`copied onnxruntime-web ${version} -> public/ort/${version}`);
