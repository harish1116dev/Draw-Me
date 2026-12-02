import type { Drawing, StrokeKind } from './types';

export const PAPER = '#fbf8f1';
const INK = '#26231f';
const GRAIN_MEAN = 0.86; // average opacity of the graphite pattern

type Canvas2D = HTMLCanvasElement | OffscreenCanvas;
type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const KIND_STYLE: Record<StrokeKind, { width: number; alpha: number }> = {
  outline: { width: 2.1, alpha: 0.92 },
  region: { width: 1.4, alpha: 0.7 },
  face: { width: 1.6, alpha: 0.88 },
  detail: { width: 1.15, alpha: 0.75 },
  shade: { width: 0.85, alpha: 0.33 },
  ink: { width: 1.2, alpha: 0.8 },
  tone: { width: 1.5, alpha: 0.15 },
};

/**
 * Relative time per pixel of ink: a hand slows down for contours and features and moves
 * quickly through shading strokes.
 */
const KIND_PACE: Record<StrokeKind, number> = {
  outline: 1.6,
  region: 1.6,
  face: 2,
  detail: 1.6,
  ink: 1.6,
  shade: 1,
  tone: 1,
};

/** Graphite grain: ink-coloured noise used as the stroke "colour", so lines look like pencil on paper. */
function graphitePattern(ctx: Ctx2D): CanvasPattern | string {
  const size = 96;
  const c: Canvas2D =
    typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(size, size) : document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d') as Ctx2D | null;
  if (!g) return INK;
  const img = g.createImageData(size, size);
  let seed = 1234567;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < size * size; i++) {
    img.data[i * 4] = 0x26;
    img.data[i * 4 + 1] = 0x23;
    img.data[i * 4 + 2] = 0x1f;
    img.data[i * 4 + 3] = Math.round(255 * (0.72 + 0.28 * rnd()));
  }
  g.putImageData(img, 0, 0);
  return ctx.createPattern(c, 'repeat') ?? INK;
}

/**
 * Canvas-agnostic plotter: moves a virtual pencil along the strokes by a given amount of ink.
 * Used both for the live animation (Pen) and for rendering video frames in a worker.
 */
export class Plotter {
  readonly ctx: Ctx2D;
  readonly scale: number;
  readonly lineScale: number;
  readonly total: number;
  private lens: number[][] = [];
  private done = 0;
  private si = 0; // stroke index
  private pi = 0; // segment index within stroke
  private t = 0; // distance along current segment

  constructor(
    readonly canvas: Canvas2D,
    readonly drawing: Drawing,
  ) {
    this.ctx = canvas.getContext('2d') as Ctx2D;
    this.scale = canvas.width / drawing.width;
    this.lineScale = Math.max(1, canvas.width / 700);
    let total = 0;
    for (const s of drawing.strokes) {
      const l: number[] = [];
      // Broad light shading strokes are quick sweeps; fine dark ones are slower and careful.
      const pace = s.kind === 'tone' && s.w !== undefined ? Math.min(1.2, Math.max(0.55, 1.4 - 0.25 * s.w)) : KIND_PACE[s.kind];
      for (let i = 2; i < s.pts.length; i += 2) {
        // Lengths are in "time units", so slow strokes take longer to draw.
        const d = Math.hypot(s.pts[i] - s.pts[i - 2], s.pts[i + 1] - s.pts[i - 1]) * pace;
        l.push(d);
        total += d;
      }
      this.lens.push(l);
    }
    // Pen lifts cost a little time too (see advance), so include them in the total.
    this.total = total + drawing.strokes.length * 1.5;
    const ctx = this.ctx;
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = graphitePattern(ctx);
  }

  get finished() {
    return this.si >= this.drawing.strokes.length;
  }

  get progress() {
    return this.total ? Math.min(1, this.done / this.total) : 1;
  }

  /** Move the pen forward by `budget` units of drawing time (image px × the stroke kind's pace). */
  advance(budget: number) {
    const { strokes } = this.drawing;
    const k = this.scale;
    const ctx = this.ctx;
    while (budget > 0 && this.si < strokes.length) {
      const s = strokes[this.si];
      const lens = this.lens[this.si];
      const st = KIND_STYLE[s.kind];
      if (s.w !== undefined) {
        // Explicit size in image pixels (tonal shading must match its simulation).
        ctx.globalAlpha = Math.min(1, (s.a ?? st.alpha) / GRAIN_MEAN);
        ctx.lineWidth = Math.max(0.5, s.w * k);
      } else {
        ctx.globalAlpha = st.alpha;
        ctx.lineWidth = st.width * this.lineScale;
      }
      ctx.beginPath();
      let [x, y] = this.pos();
      ctx.moveTo(x * k, y * k);
      while (budget > 0 && this.pi < lens.length) {
        const remain = lens[this.pi] - this.t;
        if (budget >= remain) {
          budget -= remain;
          this.done += remain;
          this.pi++;
          this.t = 0;
          x = s.pts[this.pi * 2];
          y = s.pts[this.pi * 2 + 1];
        } else {
          this.t += budget;
          this.done += budget;
          budget = 0;
          [x, y] = this.pos();
        }
        ctx.lineTo(x * k, y * k);
      }
      ctx.stroke();
      if (this.pi >= lens.length) {
        this.si++;
        this.pi = 0;
        this.t = 0;
        budget -= 1.5; // a short pause for every pen lift
        this.done += 1.5;
      }
    }
    ctx.globalAlpha = 1;
  }

  /** Pen tip in canvas pixels. */
  tip(): [number, number] {
    const [x, y] = this.pos();
    return [x * this.scale, y * this.scale];
  }

  private pos(): [number, number] {
    const s = this.drawing.strokes[this.si];
    if (!s) return [0, 0];
    const p = s.pts;
    const i = this.pi * 2;
    if (i + 2 >= p.length) return [p[p.length - 2], p[p.length - 1]];
    const segLen = this.lens[this.si][this.pi] || 1;
    const f = this.t / segLen;
    return [p[i] + (p[i + 2] - p[i]) * f, p[i + 1] + (p[i + 3] - p[i + 1]) * f];
  }
}

/** Draw the little pencil with its tip at (px, py). */
export function drawPencil(o: Ctx2D, px: number, py: number, unit: number) {
  const L = 26 * unit;
  const W = 5 * unit;
  o.save();
  o.translate(px, py);
  o.rotate(-Math.PI / 4);
  o.fillStyle = '#e9c89b';
  o.beginPath();
  o.moveTo(0, 0);
  o.lineTo(W * 1.6, -W);
  o.lineTo(W * 1.6, W);
  o.closePath();
  o.fill();
  o.fillStyle = INK;
  o.beginPath();
  o.moveTo(0, 0);
  o.lineTo(W * 0.55, -W * 0.35);
  o.lineTo(W * 0.55, W * 0.35);
  o.closePath();
  o.fill();
  o.fillStyle = '#e8a33d';
  o.fillRect(W * 1.6, -W, L, W * 2);
  o.fillStyle = '#d9d4c7';
  o.fillRect(W * 1.6 + L, -W, W * 1.2, W * 2);
  o.fillStyle = '#e57373';
  o.fillRect(W * 2.8 + L, -W, W * 1.4, W * 2);
  o.restore();
}

/** Live, on-screen animation: a Plotter driven by requestAnimationFrame plus a pencil overlay. */
export class Pen {
  private plot: Plotter;
  private octx: CanvasRenderingContext2D;
  private raf = 0;
  private last = 0;
  private pxPerSec = 1;
  speed = 1;
  paused = false;
  onProgress: (fraction: number) => void = () => {};
  onDone: () => void = () => {};

  constructor(
    canvas: HTMLCanvasElement,
    private overlay: HTMLCanvasElement,
    drawing: Drawing,
  ) {
    this.plot = new Plotter(canvas, drawing);
    this.octx = overlay.getContext('2d')!;
  }

  start(durationSec: number) {
    this.pxPerSec = Math.max(1, this.plot.total / durationSec);
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  stop() {
    cancelAnimationFrame(this.raf);
  }

  /** Jump to the finished drawing (used by dev tooling only). */
  finish() {
    this.plot.advance(Infinity);
    this.octx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    this.stop();
    this.onProgress(1);
    this.onDone();
  }

  private frame = (now: number) => {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    if (!this.paused) {
      this.plot.advance(this.pxPerSec * this.speed * dt);
      this.onProgress(this.plot.progress);
    }
    this.octx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    if (this.plot.finished) {
      this.onDone();
      return;
    }
    const [x, y] = this.plot.tip();
    drawPencil(this.octx, x, y, this.plot.lineScale);
    this.raf = requestAnimationFrame(this.frame);
  };
}
