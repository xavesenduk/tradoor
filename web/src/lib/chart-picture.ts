// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A picture put on a chart: made small in the browser, then kept on the server under the reader's account, and the
 * drawing carries only its id. Fetched when the first is pasted or chosen.
 */
import { isSignedOut } from './api';
import { tlf } from './i18n';
import { authHeaders, SIGNED_OUT, startOver } from './owner';

/** The most pixels a side, and bytes, it is kept at: sharp at any size it is likely shown, a fraction of a photo's. */
const MOST_PX = 1600;
const MOST_BYTES = 600_000;
/** Pictures on one market's chart. */
export const MOST_ON_CHART = 10;

/** How large it is kept: itself, or as much of it as fits. */
export function fit(w: number, h: number, most = MOST_PX): { w: number; h: number } {
  const k = Math.min(1, most / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** As drawn on a chart first: no wider than a third of it or 360 pixels, nor taller than half of it. */
export function firstSize(w: number, h: number, plot: { w: number; h: number }): number {
  return Math.max(24, Math.round(Math.min(w, 360, plot.w / 3, ((plot.h / 2) * w) / h)));
}

const encode = (canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> => new Promise((done) => canvas.toBlob(done, type, quality));

/** Small enough to send: a WebP, or a JPEG where the browser makes none (Safari), on white where it is see-through. */
export async function shrink(file: Blob): Promise<{ blob: Blob; w: number; h: number }> {
  const whole = await createImageBitmap(file).catch(() => {
    throw new Error('this file is not a picture this browser can read');
  });
  let size = fit(whole.width, whole.height);
  const canvas = document.createElement('canvas');
  try {
    for (let quality = 0.86; ; quality -= 0.12) {
      if (quality < 0.5) {
        quality = 0.74;
        size = fit(size.w, size.h, Math.max(size.w, size.h) * 0.75);
      }
      canvas.width = size.w;
      canvas.height = size.h;
      const ctx = canvas.getContext('2d')!;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(whole, 0, 0, size.w, size.h);
      let blob = await encode(canvas, 'image/webp', quality);
      if (blob?.type !== 'image/webp') {
        ctx.globalCompositeOperation = 'destination-over';
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, size.w, size.h);
        ctx.globalCompositeOperation = 'source-over';
        blob = await encode(canvas, 'image/jpeg', quality);
      }
      if (!blob) throw new Error('this browser will not draw the picture');
      if (blob.size <= MOST_BYTES || size.w * size.h < 10_000) return { blob, ...size };
    }
  } finally {
    whole.close();
    canvas.width = canvas.height = 0;
  }
}

/** Kept on the server: the id its drawing names it by. */
export async function keep(blob: Blob): Promise<string> {
  const res = await fetch('/api/pictures', { method: 'POST', headers: { ...authHeaders(), 'content-type': blob.type }, body: blob }).catch(() => null);
  const body = (await res?.json().catch(() => null)) as { id?: unknown; error?: unknown } | null | undefined;
  if (res && isSignedOut(res.status, body)) startOver(SIGNED_OUT);
  if (typeof body?.id === 'string') return body.id;
  throw new Error(typeof body?.error === 'string' ? body.error : 'the tradoor server is not reachable');
}

/** Why no more go on a chart that holds this many, or null. */
export const full = (held: number): string | null => (held >= MOST_ON_CHART ? tlf('A chart holds {0} pictures at most: delete one first.', MOST_ON_CHART) : null);
