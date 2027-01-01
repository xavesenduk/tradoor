// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="webworker" />
/**
 * A card's files made off the page's thread, which has the market to draw: a PNG packed, a GIF's frames
 * drawn and written, several workers a run of them each, and a GIF of yours read into its pictures.
 */
import { DESIGNS, drawOwn } from './designs';
import { type Ctx, type Face, sizeOf } from './face';
import { coloursOf, type Colours, gifMaker } from './gif';
import { momentsOf, readGif } from './gif-read';

/** What a GIF is of: one of the designs, or a loop of yours with those of its pictures this worker needs, by their number. */
export type Of = { design: string } | { pictures: Map<number, ImageBitmap>; w: number; h: number; x: number; y: number };
export interface Card {
  of: Of;
  face: Face;
  /** The GIF's own size, and how many frames it has. */
  w: number;
  h: number;
  frames: number;
}
export type Ask =
  | { kind: 'read'; file: ArrayBuffer; w: number; h: number }
  | { kind: 'png'; is: ImageBitmap }
  | { kind: 'small'; design: string; face: Face; w: number; h: number }
  | { kind: 'card'; card: Card }
  | { kind: 'colours'; at: number[] }
  | { kind: 'frames'; colours: Colours; from: number; to: number; ms: number };
export type Told =
  | { kind: 'read'; w: number; h: number; ms: number; frames: ImageBitmap[] }
  | { kind: 'png'; file: Blob }
  | { kind: 'small'; is: ImageBitmap }
  | { kind: 'ready' }
  | { kind: 'colours'; colours: Colours }
  | { kind: 'one' }
  | { kind: 'part'; part: Uint8Array<ArrayBuffer> }
  | { kind: 'no' };

declare const self: DedicatedWorkerGlobalScope;
const tell = (t: Told, with_: Transferable[] = []) => self.postMessage(t, with_);

/** At most this many pictures of a GIF, over at most this long: what a phone holds, and what a post takes. */
const [MOST, LONGEST] = [60, 8000];

/** Its frames, as large as covers `w` × `h` and no larger than they are. */
function read(file: ArrayBuffer, w: number, h: number): void {
  const gif = readGif(new Uint8Array(file));
  if (!gif) return tell({ kind: 'no' });
  const usual = [...gif.times].sort((a, b) => a - b)[gif.times.length >> 1]!;
  const { step, pick } = momentsOf(gif.times, Math.min(200, Math.max(60, usual)), MOST, LONGEST);
  const whole = new OffscreenCanvas(gif.w, gif.h);
  const on = whole.getContext('2d')!;
  const k = Math.min(1, Math.max(w / gif.w, h / gif.h));
  const wanted = new Set(pick);
  const made = new Map<number, ImageBitmap>();
  let i = 0;
  for (const f of gif.frames()) {
    if (wanted.has(i)) {
      on.putImageData(new ImageData(f.px, gif.w, gif.h), 0, 0);
      const small = new OffscreenCanvas(Math.max(1, Math.round(gif.w * k)), Math.max(1, Math.round(gif.h * k)));
      const c = small.getContext('2d')!;
      c.imageSmoothingQuality = 'high';
      c.drawImage(whole, 0, 0, small.width, small.height);
      made.set(i, small.transferToImageBitmap());
    }
    if (++i > pick.at(-1)!) break;
  }
  // A frame that stands long is one picture, shown at several moments.
  const frames = pick.map((p) => made.get(p)!);
  tell({ kind: 'read', w: gif.w, h: gif.h, ms: step * pick.length, frames }, [...made.values()]);
}

let card: Card | undefined;
let canvas: Ctx | undefined;
/** Frame `i` as the card's design draws it, `small` times as large as the GIF. */
function shoot(i: number, small = 1): Uint8ClampedArray<ArrayBuffer> {
  const { of, face, w, h, frames } = card!;
  canvas ??= new OffscreenCanvas(w, h).getContext('2d', { alpha: false, willReadFrequently: true }) as unknown as Ctx;
  const [sw, sh] = [Math.round(w * small), Math.round(h * small)];
  const [W, H] = sizeOf(face.tall);
  canvas.setTransform(sw / W, 0, 0, sh / H, 0, 0);
  if ('design' in of) DESIGNS.find((d) => d.id === of.design)!.draw(canvas, face, i / frames);
  else drawOwn(canvas, face, { of: of.pictures.get(i)!, w: of.w, h: of.h }, of);
  return canvas.getImageData(0, 0, sw, sh).data as Uint8ClampedArray<ArrayBuffer>;
}

/** Its colours are picked from a few of its frames at half their size: it has the same ones. */
const HALF = 0.5;

async function answer(data: Ask): Promise<void> {
  if (data.kind === 'read') return read(data.file, data.w, data.h);
  if (data.kind === 'png') {
    const whole = new OffscreenCanvas(data.is.width, data.is.height);
    whole.getContext('2d', { alpha: false })!.drawImage(data.is, 0, 0);
    data.is.close();
    return tell({ kind: 'png', file: await whole.convertToBlob({ type: 'image/png' }) });
  }
  if (data.kind === 'small') {
    const sheet = new OffscreenCanvas(data.w, data.h);
    const c = sheet.getContext('2d') as unknown as Ctx;
    const k = data.w / sizeOf(data.face.tall)[0];
    c.setTransform(k, 0, 0, k, 0, 0);
    const d = DESIGNS.find((o) => o.id === data.design)!;
    d.draw(c, data.face, d.pose);
    const is = sheet.transferToImageBitmap();
    return tell({ kind: 'small', is }, [is]);
  }
  if (data.kind === 'card') {
    [card, canvas] = [data.card, undefined];
    return tell({ kind: 'ready' });
  }
  if (data.kind === 'colours') return tell({ kind: 'colours', colours: coloursOf(data.at.map((i) => shoot(i, HALF))) });
  const { w, h, of } = card!;
  const gif = gifMaker(w, h, data.colours, 'design' in of ? {} : { grain: 14, calm: 10 });
  if (data.from) gif.after(shoot(data.from - 1));
  for (let i = data.from; i < data.to; i++) {
    gif.add(shoot(i), data.ms);
    tell({ kind: 'one' });
  }
  const part = gif.end();
  tell({ kind: 'part', part }, [part.buffer]);
}
self.onmessage = ({ data }: MessageEvent<Ask>) => void answer(data).catch(() => tell({ kind: 'no' }));
