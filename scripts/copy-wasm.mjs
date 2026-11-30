// Copies MediaPipe's WASM runtime into public/ so it is served from our own domain.
import { cpSync, mkdirSync } from 'node:fs';
mkdirSync('public/mediapipe-wasm', { recursive: true });
cpSync('node_modules/@mediapipe/tasks-vision/wasm', 'public/mediapipe-wasm', { recursive: true });
console.log('copied mediapipe wasm -> public/mediapipe-wasm');
