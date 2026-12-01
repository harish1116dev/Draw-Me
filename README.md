# ✏️ Draw Me

Upload a photo and a virtual pencil draws **only the people in it**, stroke by stroke, the way Python's turtle draws.

- **Effort:** Fast (line sketch with hatching, ~40 s) · Medium (pencil illustration built from the photo, ~70 s) · Perfect (realistic graphite portrait, ~3 min)
- No skipping; viewers can speed it up to 2×.
- Built mobile-first. When the drawing is done you can **share a vertical MP4 straight to your Instagram Story** through the phone's share sheet, save the video, or save a PNG.
- The video is 1080×1920 and always under 60 s. Longer drawings are sped up to fit. It's encoded in a background worker (WebCodecs + mediabunny) while the drawing plays.

All image processing runs **in the browser**: MediaPipe finds people and faces, and a Web Worker turns them into pen strokes. There's no server compute, so it can be hosted for free as a static site. Supabase only stores the uploaded photos and anonymous visitor stats, for the owner.

## How it works

```
photo ─► resize ─► MediaPipe segmenter (person mask + hair/face/clothes regions)
                 └► MediaPipe face landmarker (eyes, brows, lips, nose, irises)
      ─► worker: silhouette contour + region borders + DoG detail lines
              ─► thin ─► trace ─► simplify (RDP) ─► smooth (Chaikin) ─► order (nearest neighbour)
      ─► Pen: animates the strokes on a <canvas> with a pencil cursor
```

| File | Role |
|---|---|
| `src/engine/salient/` | U²-Net-P subject detector (4.6 MB, Apache-2.0, `public/models/u2netp.onnx`), single-threaded ONNX Runtime in a worker. Adds costumes/props to people and lets objects be drawn; optional, falls back to MediaPipe |
| `src/lib/decode.ts` | Opens any phone photo: HEIC/HEIF (libheif, loaded only when needed), huge photos, EXIF rotation |
| `src/engine/segment.ts` | Loads MediaPipe models, builds the worker input |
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

Setup for a new project: run `supabase/migrations/0001_init.sql` in the SQL Editor, then put the URL and the publishable key in `.env.local` (see `.env.example`).

Free tier: 1 GB of storage holds about 5,000 photos. Projects pause after 7 days with no activity.

## Deploy

**Vercel:** import the repo (framework: Vite), add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`, and deploy. `vercel.json` handles the SPA routes.

**Cloudflare Pages** also works: build command `npm run build`, output `dist`, the same env vars, plus a `public/_redirects` file containing `/* /index.html 200`.

## Privacy

Photos are stored in a private bucket that only the project owner can access. The app shows a one-line notice that uploaded photos are saved.
