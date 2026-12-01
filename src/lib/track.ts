import { supabase } from './supabase';
import { decodePhoto } from './decode';
import type { Effort } from '../engine';

const KEY = 'drawme.visitor';

/** Anonymous per-device id, so the owner can count unique visitors. */
export function visitorId(): string {
  let id = localStorage.getItem(KEY);
  if (!id) {
    id = uuid();
    localStorage.setItem(KEY, id);
  }
  return id;
}

let tracked = false;

export async function trackVisit() {
  if (!supabase || tracked) return;
  tracked = true;
  const { error } = await supabase.rpc('track_visit', {
    p_visitor: visitorId(),
    p_user_agent: navigator.userAgent,
    p_language: navigator.language,
    p_screen: `${screen.width}x${screen.height}`,
  });
  if (error) console.warn('track_visit failed', error.message);
}

/** Upload the (already compressed) photo and log which effort (or Remove BG) was used. */
export async function uploadPhoto(photo: Blob, effort: Effort | 'removebg') {
  if (!supabase) return;
  const visitor = visitorId();
  const id = uuid();
  const path = `uploads/${visitor}/${id}.jpg`;
  const up = await supabase.storage.from('photos').upload(path, photo, { contentType: 'image/jpeg', upsert: false });
  if (up.error) throw up.error;
  const { error } = await supabase.rpc('log_sketch', {
    p_id: id,
    p_visitor: visitor,
    p_photo_path: path,
    p_style: 'pencil',
    p_effort: effort,
  });
  if (error) throw error;
}

/**
 * Shrink a photo to <= maxEdge px JPEG (phone photos are often 4-12 MB). Accepts anything
 * decodePhoto can open (HEIC, huge photos...), so the result is always a plain JPEG.
 */
export async function compressImage(file: Blob, maxEdge = 1280, quality = 0.82): Promise<Blob> {
  const { bitmap: bmp } = await decodePhoto(file, maxEdge * maxEdge);
  const s = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * s));
  c.height = Math.max(1, Math.round(bmp.height * s));
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return new Promise((res, rej) =>
    c.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode image'))), 'image/jpeg', quality),
  );
}

function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
