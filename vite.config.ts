import { existsSync, readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';

export default defineConfig(({ command }) => ({
  // Self-signed HTTPS in dev so phones on the LAN get a secure context (camera, crypto, auth).
  plugins: [react(), ...(command === 'serve' ? [basicSsl(), serveOrtAsIs()] : [])],
  worker: { format: 'es' },
  resolve: {
    alias: [
      // ONNX Runtime build that loads its runtime files from env.wasm.wasmPaths (public/ort/),
      // instead of the default bundle that inlines them (which breaks its CPU threads).
      {
        find: /^onnxruntime-web\/webgpu$/,
        replacement: fileURLToPath(new URL('./node_modules/onnxruntime-web/dist/ort.webgpu.min.mjs', import.meta.url)),
      },
    ],
  },
  // Pre-bundle deps used inside workers so the dev server never serves them stale.
  optimizeDeps: {
    include: ['mediabunny', '@mediapipe/tasks-vision', '@supabase/supabase-js'],
    // ONNX Runtime finds its .wasm next to its own module (import.meta.url); pre-bundling breaks that.
    exclude: ['onnxruntime-web'],
  },
  // Cross-origin isolation lets the CPU background remover use several threads (same headers
  // as vercel.json). "credentialless" keeps cross-origin model downloads working.
  server: {
    host: true,
    port: 5173,
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless' },
  },
  preview: {
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless' },
  },
}));

/**
 * Dev only: ONNX Runtime imports its runtime file from public/ort/ at run time, and the dev
 * server tags that import with "?import" and refuses public files. Serve those files
 * directly, unmodified, as they are in production.
 */
function serveOrtAsIs(): Plugin {
  return {
    name: 'serve-ort-as-is',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith('/ort/')) return next();
        const file = resolvePath('public', decodeURIComponent(req.url.split('?')[0]).slice(1));
        if (!file.startsWith(resolvePath('public', 'ort')) || !existsSync(file)) return next();
        res.setHeader('Content-Type', file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
        res.end(readFileSync(file));
      });
    },
  };
}
