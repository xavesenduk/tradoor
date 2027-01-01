// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** A chart drawn once more for a picture of it: a file of its own, fetched by the chart worker with the first one taken. */
import type { Calls } from './protocol';
import type { paintStickers, StickerSlot } from './stickers';
import type { ChartEngine } from '../wasm/pkg/tradoor_wasm';

/** What of a chart's slot (worker.ts) this reads. */
interface Shown extends StickerSlot {
  readonly engine: Pick<ChartEngine, 'draw_into'>;
  flushLive(): void;
  tree(ctx: OffscreenCanvasRenderingContext2D | null, px: number): void;
}

/** The most a picture is blown up: past this it is pixels, not detail. */
const MAX_SCALE = 6;

/**
 * The chart as it stands, drawn again into canvases of its own at `wide`
 * pixels across. Nothing on screen changes: the engine goes back to the size it
 * was at the moment it is done.
 */
function take(slot: Shown | undefined, wide: number, theme: ReadonlyMap<string, string>): Calls['capture']['result'] {
  if (!slot) throw new Error('that chart is not open');
  const { width, height, dpr } = slot.size();
  if (!(width > 0 && height > 0)) throw new Error('that chart has no size yet');
  const scale = Math.min(MAX_SCALE, Math.max(1, wide / (width * dpr)));
  const [w, h] = [Math.round(width * dpr * scale), Math.round(height * dpr * scale)];
  const shapes = new OffscreenCanvas(w, h);
  const labels = new OffscreenCanvas(w, h);
  slot.flushLive();
  slot.engine.draw_into(shapes, labels, scale, Date.now());
  const words = labels.getContext('2d');
  slot.tree(words, dpr * scale);
  (self as unknown as { tradoorStickers?: typeof paintStickers }).tradoorStickers?.(slot, theme, words, dpr * scale);
  const out = new OffscreenCanvas(w, h);
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('this browser will not draw the picture');
  ctx.drawImage(shapes, 0, 0);
  ctx.drawImage(labels, 0, 0);
  // Made a PNG on the page, once its title is on.
  return { picture: out.transferToImageBitmap(), px: dpr * scale };
}

(self as unknown as { tradoorPicture: typeof take }).tradoorPicture = take;
export type { take };
