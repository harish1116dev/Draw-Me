/// <reference lib="webworker" />
import {
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  QUALITY_VERY_HIGH,
  getFirstEncodableVideoCodec,
} from 'mediabunny';
import { PAPER, Plotter, drawPencil } from './pen';
import type { Drawing } from './types';

export interface VideoRequest {
  drawing: Drawing;
  /** How long the live animation takes at 1x; the video is sped up to stay under a minute. */
  liveSeconds: number;
  /** Site address printed under the caption, e.g. "drawme.vercel.app". */
  site: string;
  /** Total video length cap, seconds (intro + drawing + finished hold). */
  maxSeconds: number;
}

export type VideoMessage =
  | { type: 'progress'; value: number }
  | { type: 'done'; buffer: ArrayBuffer }
  | { type: 'error'; message: string; unsupported?: boolean };

const FPS = 30;
const INTRO = 0.5;

const post = (m: VideoMessage, transfer: Transferable[] = []) =>
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, transfer);

self.onmessage = async (e: MessageEvent<VideoRequest>) => {
  try {
    const buffer = await render(e.data);
    post({ type: 'done', buffer }, [buffer]);
  } catch (err) {
    const unsupported = err instanceof Error && err.message === 'unsupported';
    post({ type: 'error', message: err instanceof Error ? err.message : String(err), unsupported });
  }
};

async function render({ drawing, liveSeconds, site, maxSeconds }: VideoRequest): Promise<ArrayBuffer> {
  if (typeof OffscreenCanvas === 'undefined' || typeof VideoEncoder === 'undefined') throw new Error('unsupported');

  // Vertical 9:16 for Stories/Reels; fall back to 720p if the device can't encode 1080p.
  let W = 1080, H = 1920;
  let codec = await getFirstEncodableVideoCodec(['avc'], { width: W, height: H });
  if (!codec) {
    W = 720;
    H = 1280;
    codec = await getFirstEncodableVideoCodec(['avc'], { width: W, height: H });
  }
  if (!codec) throw new Error('unsupported');

  // Fit the drawing in Instagram's Story "safe zone": the top ~11% is covered by the profile
  // header and the bottom ~18% by the reply bar, so the caption sits just above that bar.
  const padX = W * 0.06, padTop = H * 0.11, padBottom = H * 0.3;
  const fit = Math.min((W - padX * 2) / drawing.width, (H - padTop - padBottom) / drawing.height);
  const dw = Math.round(drawing.width * fit), dh = Math.round(drawing.height * fit);
  const ox = Math.round((W - dw) / 2), oy = Math.round(padTop + (H - padTop - padBottom - dh) / 2);

  const sheet = new OffscreenCanvas(dw, dh);
  const plot = new Plotter(sheet, drawing);
  const frame = new OffscreenCanvas(W, H);
  const ctx = frame.getContext('2d')!;
  const unit = Math.max(1, W / 540);

  const paint = (withPencil: boolean) => {
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(sheet, ox, oy);
    if (withPencil) {
      const [x, y] = plot.tip();
      drawPencil(ctx, ox + x, oy + y, unit * 1.4);
    }
    // Caption + the site address (videos can't hold clickable links; this tells viewers where to go).
    const font = 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(38,35,31,0.55)';
    ctx.font = `600 ${Math.round(H * 0.02)}px ${font}`;
    ctx.fillText('✏️ drawn with Draw Me', W / 2, H - padBottom * 0.8);
    if (site) {
      ctx.fillStyle = '#b8741a';
      ctx.font = `700 ${Math.round(H * 0.024)}px ${font}`;
      ctx.fillText('Draw yours 👇', W / 2, H - padBottom * 0.67);
      // Shown as a classic web link (https://, blue, underlined): viewers recognise that as an
      // address to visit, while a bare "name.vercel.app" didn't read as a website to many.
      const url = `https://${site}`;
      let size = Math.round(H * 0.025);
      ctx.font = `600 ${size}px ${font}`;
      const maxW = W * 0.9;
      if (ctx.measureText(url).width > maxW) {
        size = Math.floor((size * maxW) / ctx.measureText(url).width);
        ctx.font = `600 ${size}px ${font}`;
      }
      const y = H - padBottom * 0.52;
      const tw = ctx.measureText(url).width;
      ctx.fillStyle = '#1a5fd6';
      ctx.fillText(url, W / 2, y);
      ctx.fillRect(W / 2 - tw / 2, y + size * 0.16, tw, Math.max(2, size * 0.075));
    }
  };

  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
  const source = new CanvasSource(frame, { codec, quality: QUALITY_VERY_HIGH, keyFrameInterval: 2 });
  output.addVideoTrack(source, { frameRate: FPS });
  await output.start();

  // Short videos hold the finished picture a bit less, so more of the time goes to drawing.
  const OUTRO = maxSeconds <= 20 ? 2 : 3;
  const drawSeconds = Math.min(liveSeconds, maxSeconds - INTRO - OUTRO);
  const frames = Math.max(1, Math.round(drawSeconds * FPS));
  const perFrame = plot.total / frames;
  let t = 0;
  const dt = 1 / FPS;

  // Short blank-paper intro.
  paint(false);
  await source.add(t, INTRO);
  t += INTRO;

  for (let f = 0; f < frames && !plot.finished; f++) {
    plot.advance(perFrame);
    paint(!plot.finished);
    await source.add(t, dt);
    t += dt;
    if (f % 15 === 0) post({ type: 'progress', value: f / frames });
  }
  plot.advance(Infinity); // make sure nothing is left due to rounding

  // Hold the finished drawing.
  paint(false);
  for (let k = 0; k < OUTRO * 2; k++) {
    await source.add(t, 0.5);
    t += 0.5;
  }

  await output.finalize();
  post({ type: 'progress', value: 1 });
  return target.buffer!;
}
