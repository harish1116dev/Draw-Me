import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';

export default defineConfig(({ command }) => ({
  // Self-signed HTTPS in dev so phones on the LAN get a secure context (camera, crypto, auth).
  plugins: [react(), ...(command === 'serve' ? [basicSsl()] : [])],
  worker: { format: 'es' },
  // Pre-bundle deps used inside workers so the dev server never serves them stale.
  optimizeDeps: {
    include: ['mediabunny', '@mediapipe/tasks-vision', '@supabase/supabase-js'],
    // ONNX Runtime finds its .wasm next to its own module (import.meta.url); pre-bundling breaks that.
    exclude: ['onnxruntime-web'],
  },
  server: { host: true, port: 5173 },
}));
