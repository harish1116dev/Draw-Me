/**
 * Robust photo decoding for every phone (main thread only).
 *
 * Why: `createImageBitmap(file)` throws "The source image could not be decoded" for
 *  - HEIC/HEIF photos (default or optional camera format on many Android phones, e.g. Motorola,
 *    Samsung, Pixel, Xiaomi; Chrome can't decode HEIC at all), and
 *  - huge photos (50-200 MP "ultra-res" modes) that don't fit in a phone's decode memory.
 *
 * So we sniff the real format from the bytes and try several decoders in order:
 *  1. the browser's own decoder (fast; Safari also handles HEIC natively),
 *  2. for huge JPEG/PNG/WebP: WebCodecs ImageDecoder, which decodes straight to a smaller size
 *     (a 200 MP JPEG decodes at 1/8 scale in ~0.25 s with little memory),
 *  3. an <img> element (different decode path, works where createImageBitmap is picky),
 *  4. for HEIC: libheif (WebAssembly, loaded only when a HEIC photo is picked).
 * The result is always an EXIF-oriented ImageBitmap no larger than `maxPixels`.
 */

export interface DecodedPhoto {
  bitmap: ImageBitmap;
  /** Size of the photo before any scaling (after EXIF rotation where known). */
  originalWidth: number;
  originalHeight: number;
}

type Kind = 'jpeg' | 'png' | 'webp' | 'gif' | 'bmp' | 'heic' | 'avif' | 'unknown';

export class UnsupportedPhotoError extends Error {}

export async function decodePhoto(file: Blob, maxPixels: number): Promise<DecodedPhoto> {
  const head = new Uint8Array(await file.slice(0, 512 * 1024).arrayBuffer());
  const kind = sniff(head);
  const dims = readDims(head, kind);
  const huge = !!dims && dims.w * dims.h > maxPixels * 1.5;

  const attempts: [string, () => Promise<DecodedPhoto>][] = [];
  if (kind === 'heic') {
    attempts.push(['native', () => viaNative(file, maxPixels)], ['img', () => viaImg(file, maxPixels)], ['libheif', () => viaLibheif(file, maxPixels)]);
  } else if (huge) {
    attempts.push(
      ['imagedecoder', () => viaImageDecoder(file, kind, dims!, maxPixels)],
      ['native-resized', () => viaNativeResized(file, dims!, maxPixels)],
      ['img', () => viaImg(file, maxPixels)],
    );
  } else {
    attempts.push(['native', () => viaNative(file, maxPixels)], ['img', () => viaImg(file, maxPixels)]);
    if (dims) attempts.push(['imagedecoder', () => viaImageDecoder(file, kind, dims, maxPixels)]);
    // Mislabelled or unrecognised HEIC (some gallery apps strip the extension/type).
    if (kind === 'unknown') attempts.push(['libheif', () => viaLibheif(file, maxPixels)]);
  }

  const errors: string[] = [];
  for (const [name, attempt] of attempts) {
    try {
      return await attempt();
    } catch (e) {
      errors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  console.warn('Could not decode photo', { kind, dims, type: file.type, size: file.size, errors });
  throw new UnsupportedPhotoError(
    kind === 'unknown'
      ? "This file isn't a photo we can open. Please pick a JPG, PNG, WebP or HEIC photo."
      : "Couldn't open this photo on your phone. Try another photo, or take a screenshot of it and pick the screenshot.",
  );
}

// ---------------------------------------------------------------------------- decoders

async function viaNative(file: Blob, maxPixels: number): Promise<DecodedPhoto> {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  return fit(bmp, maxPixels);
}

async function viaNativeResized(file: Blob, dims: Dims, maxPixels: number): Promise<DecodedPhoto> {
  // Only the width is given so the browser keeps the (EXIF-rotated) aspect ratio. Using the
  // narrower aspect keeps the pixel count within the limit whichever way the photo is rotated.
  const aspect = Math.min(dims.w / dims.h, dims.h / dims.w);
  const resizeWidth = Math.max(1, Math.floor(Math.sqrt(maxPixels * aspect)));
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image', resizeWidth, resizeQuality: 'high' });
  const original = orientedOriginal(dims, bmp);
  // Some browsers ignore the resize options: make sure the size limit holds anyway.
  return { ...(await fit(bmp, maxPixels)), ...original };
}

async function viaImageDecoder(file: Blob, kind: Kind, dims: Dims, maxPixels: number): Promise<DecodedPhoto> {
  const ID = (globalThis as unknown as { ImageDecoder?: ImageDecoderCtor }).ImageDecoder;
  const type = MIME[kind];
  if (!ID || !type || !(await ID.isTypeSupported(type))) throw new Error('ImageDecoder unavailable');
  const k = Math.min(1, Math.sqrt(maxPixels / (dims.w * dims.h)));
  const decoder = new ID({
    data: file.stream(),
    type,
    desiredWidth: Math.max(1, Math.round(dims.w * k)),
    desiredHeight: Math.max(1, Math.round(dims.h * k)),
  });
  try {
    const { image } = await decoder.decode();
    try {
      // displayWidth/Height include the EXIF rotation, and drawImage applies it.
      const w = image.displayWidth, h = image.displayHeight;
      const s = Math.min(1, Math.sqrt(maxPixels / (w * h)));
      const cw = Math.max(1, Math.round(w * s)), ch = Math.max(1, Math.round(h * s));
      const c = makeCanvas(cw, ch);
      const ctx = c.getContext('2d') as CanvasRenderingContext2D;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image as unknown as CanvasImageSource, 0, 0, cw, ch);
      const bitmap = await createImageBitmap(c);
      return { bitmap, ...orientedOriginal(dims, bitmap) };
    } finally {
      image.close();
    }
  } finally {
    decoder.close();
  }
}

async function viaImg(file: Blob, maxPixels: number): Promise<DecodedPhoto> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const w = img.naturalWidth, h = img.naturalHeight; // EXIF-oriented in all current browsers
    if (!w || !h) throw new Error('empty image');
    const s = Math.min(1, Math.sqrt(maxPixels / (w * h)));
    const cw = Math.max(1, Math.round(w * s)), ch = Math.max(1, Math.round(h * s));
    const c = makeCanvas(cw, ch);
    const ctx = c.getContext('2d') as CanvasRenderingContext2D;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, cw, ch);
    return { bitmap: await createImageBitmap(c), originalWidth: w, originalHeight: h };
  } finally {
    URL.revokeObjectURL(url);
  }
}

type HeifImage = {
  get_width(): number;
  get_height(): number;
  display(d: ImageData, cb: (d: ImageData | null) => void): void;
  free?(): void;
};
type Libheif = { HeifDecoder: new () => { decode(b: Uint8Array): HeifImage[] } };
let libheifPromise: Promise<Libheif> | null = null;

async function viaLibheif(file: Blob, maxPixels: number): Promise<DecodedPhoto> {
  libheifPromise ??= import('libheif-js/libheif-wasm/libheif-bundle.mjs').then(async (m) => {
    const lib = await (m.default as () => Libheif | Promise<Libheif>)();
    return lib;
  });
  libheifPromise.catch(() => (libheifPromise = null));
  const libheif = await libheifPromise;
  const images = new libheif.HeifDecoder().decode(new Uint8Array(await file.arrayBuffer()));
  if (!images.length) throw new Error('no image in HEIC file');
  const img = images[0]; // primary image; libheif applies the HEIC rotation/mirror itself
  try {
    const w = img.get_width(), h = img.get_height();
    const full = new ImageData(w, h);
    await new Promise<void>((resolve, reject) => img.display(full, (d) => (d ? resolve() : reject(new Error('HEIC decode failed')))));
    const src = makeCanvas(w, h);
    (src.getContext('2d') as CanvasRenderingContext2D).putImageData(full, 0, 0);
    const bmp = await createImageBitmap(src);
    return { ...(await fit(bmp, maxPixels)), originalWidth: w, originalHeight: h };
  } finally {
    for (const i of images) i.free?.();
  }
}

/** Scale a bitmap down to at most maxPixels (no-op if it already fits). Canvas-based: works in every browser. */
async function fit(bmp: ImageBitmap, maxPixels: number): Promise<DecodedPhoto> {
  const w = bmp.width, h = bmp.height;
  if (w * h <= maxPixels) return { bitmap: bmp, originalWidth: w, originalHeight: h };
  const s = Math.sqrt(maxPixels / (w * h));
  const cw = Math.max(1, Math.floor(w * s)), ch = Math.max(1, Math.floor(h * s));
  const c = makeCanvas(cw, ch);
  const ctx = c.getContext('2d') as CanvasRenderingContext2D;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, cw, ch);
  bmp.close();
  return { bitmap: await createImageBitmap(c), originalWidth: w, originalHeight: h };
}

function makeCanvas(w: number, h: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Original size in the same orientation as the decoded bitmap. */
function orientedOriginal(dims: Dims, bmp: ImageBitmap) {
  const swapped = (dims.w > dims.h) !== (bmp.width > bmp.height) && dims.w !== dims.h;
  return swapped ? { originalWidth: dims.h, originalHeight: dims.w } : { originalWidth: dims.w, originalHeight: dims.h };
}

// ---------------------------------------------------------------------------- sniffing

const MIME: Partial<Record<Kind, string>> = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' };

function sniff(b: Uint8Array): Kind {
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return 'webp';
  if (ascii(b, 0, 3) === 'GIF') return 'gif';
  if (ascii(b, 0, 2) === 'BM') return 'bmp';
  if (ascii(b, 4, 4) === 'ftyp') {
    const size = (b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3];
    const brands: string[] = [ascii(b, 8, 4)];
    for (let o = 16; o + 4 <= Math.min(size, b.length); o += 4) brands.push(ascii(b, o, 4));
    if (brands.some((x) => x === 'avif' || x === 'avis')) return 'avif';
    if (brands.some((x) => ['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs', 'mif1', 'msf1', 'mif2'].includes(x))) return 'heic';
  }
  return 'unknown';
}

interface Dims {
  w: number;
  h: number;
}

/** Pixel size from the file header (not EXIF-rotated). */
function readDims(b: Uint8Array, kind: Kind): Dims | null {
  try {
    if (kind === 'png') return { w: u32(b, 16), h: u32(b, 20) };
    if (kind === 'jpeg') {
      let o = 2;
      while (o + 9 < b.length) {
        if (b[o] !== 0xff) {
          o++;
          continue;
        }
        const m = b[o + 1];
        if (m === 0xff) {
          o++;
          continue;
        }
        const len = (b[o + 2] << 8) | b[o + 3];
        // SOF0..SOF15 except DHT (C4), JPG (C8), DAC (CC)
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
          return { h: (b[o + 5] << 8) | b[o + 6], w: (b[o + 7] << 8) | b[o + 8] };
        }
        o += 2 + len;
      }
      return null;
    }
    if (kind === 'webp') {
      const chunk = ascii(b, 12, 4);
      if (chunk === 'VP8X') return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
      if (chunk === 'VP8 ') return { w: (b[26] | (b[27] << 8)) & 0x3fff, h: (b[28] | (b[29] << 8)) & 0x3fff };
      if (chunk === 'VP8L') {
        const v = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
        return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 };
      }
    }
  } catch {
    /* fall through */
  }
  return null;
}

const ascii = (b: Uint8Array, o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));
const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

interface ImageDecoderCtor {
  new (init: { data: ReadableStream<Uint8Array> | BufferSource; type: string; desiredWidth?: number; desiredHeight?: number }): {
    decode(): Promise<{ image: { displayWidth: number; displayHeight: number; close(): void } }>;
    close(): void;
  };
  isTypeSupported(type: string): Promise<boolean>;
}
