# ✏️ Draw Me

Upload a photo and a virtual pencil draws **its main subject** (a person, a costume, a pet, an object), stroke by stroke, the way Python's turtle draws. Or pick **Remove BG** to get the photo back as a transparent PNG at its full resolution.

- **Remove BG:** transparent PNG at the photo's own size (a 4K photo gives a 4K PNG; up to 4096×4096 ≈ 16.7 MP, larger photos are scaled down to that). Before/after slider, download and share.
- **Effort:** Fast (line sketch with hatching, ~40 s) · Medium (pencil illustration built from the photo, ~70 s) · Perfect (realistic graphite portrait, ~3 min)
- No skipping; viewers can speed it up to 2×.
- Built mobile-first. When the drawing is done you can **share a vertical MP4 straight to your Instagram Story** through the phone's share sheet, save the video, or save a PNG.
- The video is 1080×1920 and always under 60 s. Longer drawings are sped up to fit. It's encoded in a background worker (WebCodecs + mediabunny) while the drawing plays.

All image processing runs **in the browser**: a background-removal model (BiRefNet) finds the subject on the GPU, MediaPipe finds hair/face/clothes regions and faces, and a Web Worker turns them into pen strokes. There's no server compute, so it can be hosted for free as a static site. Supabase only stores the uploaded photos and anonymous visitor stats, for the owner.

## How it works

### Background removal (`src/engine/bgremove/`)

Pixelcut does this on its own servers with a proprietary model: the page uploads the photo and gets a full-size cutout back. We do the same steps in the browser with an open model, so there is no server or API cost:

```
photo (full res, EXIF-rotated)
  ├─► 1024×1024 ─► BiRefNet-lite (fp16, MIT, ONNX Runtime Web on WebGPU) ─► subject alpha
  └─► full-res pixels
        ─► fast guided filter: alpha refined against the full-res photo (sharp hair/edges at 4K)
        ─► blur-fusion foreground estimation: removes background colour bleeding into edges
        ─► our own PNG encoder (no canvas premultiplication loss) ─► transparent PNG, same size
```

- The model (115 MB) downloads once from Hugging Face (pinned commit) and is kept in Cache Storage.
- `onnxPatch.ts` rewrites the model graph in the browser before loading: it splits very wide Concat/Split nodes (up to 1024 inputs) into small trees and turns `Sum` into `Add`s. Without this the model exceeds the GPU's storage-buffer limit (8 on most phones) and falls back to the CPU, where it runs out of memory. The maths is unchanged.
- **Works in every modern browser, free.** With WebGPU it uses the 1024 model on the GPU. Without WebGPU, if the GPU fails, or if the GPU turns out slow (a run over 12 s, typical of weak integrated GPUs), it switches to the 512 version of the same model on the CPU (98 MB, about 7 s on a laptop with threads) and remembers that choice for the device. The full-res matting step sharpens its edges, so results look nearly the same, and it is cleaner on busy backgrounds. The CPU model can't run at 1024 (WASM's 4 GB memory limit).
- The site sends `Cross-Origin-Opener-Policy: same-origin` + `Cross-Origin-Embedder-Policy: credentialless` (vercel.json, vite.config.ts) so the CPU model can use several threads. Safari ignores `credentialless`, so it runs single-threaded there (slower, still works).
- Dev only: open the app with `?cpu` to force the CPU model.

### Drawing

```
photo ─► resize ─► BiRefNet subject mask (any object, costumes, props)
                 └► MediaPipe segmenter (hair/face/clothes regions; fallback mask without WebGPU)
                 └► MediaPipe face landmarker (eyes, brows, lips, nose, irises)
      ─► worker: silhouette contour + region borders + DoG detail lines
              ─► thin ─► trace ─► simplify (RDP) ─► smooth (Chaikin) ─► order (nearest neighbour)
      ─► Pen: animates the strokes on a <canvas> with a pencil cursor
```

| File | Role |
|---|---|
| `src/engine/bgremove/` | Background remover: model loading, graph patch, matting, PNG encoder (runs in a worker) |
| `src/lib/decode.ts` | Opens any phone photo: HEIC/HEIF (libheif, loaded only when needed), huge 50-200 MP photos (decoded straight to a smaller size), EXIF rotation; several fallbacks per format |
| `src/engine/segment.ts` | Subject mask + MediaPipe models, builds the worker input |
| `src/engine/pipeline.ts` | Pixels in, ordered strokes out (runs in `worker.ts`) |
| `src/engine/presets.ts` | All the Fast/Medium/Perfect tuning knobs |
| `src/engine/pen.ts` | Turtle-style animated renderer |
| `supabase/migrations/0001_init.sql` | Visitor/sketch tables, upload-only storage, logging functions |

## Run locally

```bash
npm install          # also copies the MediaPipe WASM into public/
npm run dev          # https://localhost:5173 (self-signed cert) (also reachable from your phone on the same Wi-Fi)
```

Without a `.env.local`, nothing is sent anywhere.

## Supabase (owner only, no user logins)

Users never sign in. In the background the app:
- logs each device once per visit (`public.visitors`: an anonymous device id, first and last seen, visit count, sketch count, browser, screen size);
- uploads every photo someone draws, compressed to about 200 KB, to the private `photos` bucket under `uploads/<device-id>/`, and logs it in `public.sketches` with the style and effort.

The public key in the app can **only** call `track_visit` / `log_sketch` and upload new files. It cannot read, list, download or delete anything. You see all of it in the Supabase dashboard: **Table Editor** (`visitors`, `sketches`) and **Storage → photos**.

Setup for a new project: run `supabase/migrations/0001_init.sql` and `0002_removebg.sql` in the SQL Editor (0002 lets Remove BG jobs be logged with effort `removebg`), then put the URL and the publishable key in `.env.local` (see `.env.example`).

Free tier: 1 GB of storage holds about 5,000 photos. Projects pause after 7 days with no activity.

## Deploy

**Vercel:** import the repo (framework: Vite), add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`, and deploy. `vercel.json` handles the SPA routes.

**Cloudflare Pages** also works: build command `npm run build`, output `dist`, the same env vars, plus a `public/_redirects` file containing `/* /index.html 200`.

## Privacy

Photos are stored in a private bucket that only the project owner can access. The app shows a one-line notice that uploaded photos are saved.
