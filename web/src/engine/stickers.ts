// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Notes, tables, emoji and pictures on a chart: as large on screen as they were made, at any zoom. The engine says
 * where each stands as it draws the chart (chart.rs, `make`); they are drawn here, on a canvas of their own between
 * the chart and its crosshair, made with the first one a chart has. It is drawn again only when one of them moved or
 * changed: a price ticking under a picture costs the picture nothing.
 */
import type { ChartEvent, DrawingShape, FromWorker, ToWorker } from './protocol';
import { tableFont, tableShape, TABLE_FONT } from '../lib/table-shape';

/** What of a chart's slot (worker.ts) this reads. */
export interface StickerSlot {
  readonly id: string;
  /** The drawings it was last given. */
  readonly drawn: readonly DrawingShape[];
  size(): { width: number; height: number; dpr: number };
}

type Ctx = OffscreenCanvasRenderingContext2D;
type Box = { x: number; y: number; w: number; h: number };
/** Where one stands now: its middle and width on the page, its plot, and whether it is picked or under the pointer. */
export interface Sticker {
  kind: string;
  id: number;
  x: number;
  y: number;
  w: number;
  plot: Box;
  picked: boolean;
  over: boolean;
}

const KINDS = ['note', 'table', 'emoji', 'image'];
export const isSticker = (kind: string): boolean => KINDS.includes(kind);
const EMOJI = `'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', sans-serif`;
const WORDS = tableFont();
/** An emoji's own box is about this much of its letters' size. */
const EMOJI_SIZE = 0.84;
/** A note's words wrap at this. */
const NOTE_WIDE = 260;

// ------------------------------------------------------------ pictures

/** A picture as it came, and as it is drawn: made once at its size on screen, so a frame only copies it. */
interface Picture {
  whole?: ImageBitmap;
  sized?: ImageBitmap;
  /** The size asked for last, and the one being made. */
  want?: string;
  making?: string;
  failed?: boolean;
}
const pictures = new Map<string, Picture>();
/** What the reader's pictures are asked for with, as the page has it. */
let auth: Record<string, string> | undefined;

function picture(id: string): Picture {
  let p = pictures.get(id);
  if (p || !auth) return p ?? {};
  pictures.set(id, (p = {}));
  void load(id, p);
  return p;
}

async function load(id: string, p: Picture): Promise<void> {
  try {
    const res = await fetch(`/api/pictures/${encodeURIComponent(id)}`, { headers: auth });
    if (!res.ok) throw new Error(String(res.status));
    p.whole = await createImageBitmap(await res.blob());
  } catch {
    p.failed = true;
  }
  again(id);
}

/** The picture to copy at so many device pixels: its own until one of that size is made, which is asked for once the size has held still for a frame. */
function sized(id: string, p: Picture, w: number, h: number): ImageBitmap | undefined {
  const { whole } = p;
  if (!whole) return undefined;
  if (w >= whole.width) return whole;
  const key = `${w}x${h}`;
  if (p.sized?.width === w && p.sized.height === h) return p.sized;
  if (p.want === key && p.making !== key) {
    p.making = key;
    void createImageBitmap(whole, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' }).then(
      (made) => {
        if (pictures.get(id) !== p || p.making !== key) return made.close();
        p.sized?.close();
        p.sized = made;
        again(id);
      },
      () => {},
    );
  }
  p.want = key;
  return p.sized ?? whole;
}

// ------------------------------------------------------------ layers

interface Layer {
  slot: StickerSlot;
  canvas?: OffscreenCanvas;
  /** What was drawn last, in words, and from which drawings: the same again draws nothing. */
  told: string;
  from?: readonly DrawingShape[];
  last: Sticker[];
  theme: ReadonlyMap<string, string>;
}
const layers = new Map<string, Layer>();
/** Those the engine has placed since the last frame was done. */
let placed: Sticker[] = [];

/** One the engine places (`v` as in figures.ts). */
export function place(kind: string, v: ArrayLike<number>): void {
  const [left, top, w, h, , size, marks, id, on, x, y] = Array.from(v) as [number, number, number, number, number, number, number, number, number, number, number];
  placed.push({ kind, id, x: on + x, y, w: size, plot: { x: on + left, y: top, w, h }, picked: (marks & 8) !== 0, over: (marks & 16) !== 0 });
}

const post = (id: string, event: ChartEvent) => (self as unknown as { postMessage(m: FromWorker): void }).postMessage({ t: 'event', id, event });

/** After a chart's frame: its layer, where anything on it changed. With `into`, drawn there instead at `px` device pixels to a CSS one: a picture of the chart. */
export function paintStickers(slot: StickerSlot, theme: ReadonlyMap<string, string>, into?: Ctx | null, px = 1): void {
  const now = placed;
  placed = [];
  if (into) return draw(into, px, slot, now.map((s) => ({ ...s, picked: false, over: false })), theme);
  let layer = layers.get(slot.id);
  if (layer?.slot !== slot) {
    if (!now.length) return;
    layers.set(slot.id, (layer = { slot, told: '', last: [], theme }));
    post(slot.id, { type: 'layer' });
  }
  Object.assign(layer, { last: now, theme });
  refresh(layer);
}

function refresh(layer: Layer, anew = false): void {
  const { canvas, slot, last, theme } = layer;
  if (!canvas) return;
  const { width, height, dpr } = slot.size();
  // None left: the canvas is kept, for it can be handed over once, but not its pixels.
  const [w, h] = last.length ? [Math.round(width * dpr), Math.round(height * dpr)] : [1, 1];
  const told = `${w} ${h} ${dpr} ${['text', 'background', 'border', 'drawing', 'drawingSelected'].map((k) => theme.get(k)).join()} ${last.map((s) => [s.id, s.x, s.y, s.w, +s.picked, +s.over, ...Object.values(s.plot)].join()).join(';')}`;
  if (!anew && told === layer.told && slot.drawn === layer.from && canvas.width === w) return;
  if (slot.drawn !== layer.from) letGo();
  Object.assign(layer, { told, from: slot.drawn });
  if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  draw(ctx, dpr, slot, last, theme);
}

/** A picture came, or is ready at its size: the layers it is on. */
function again(id: string): void {
  for (const layer of layers.values()) {
    const ids = new Set(layer.slot.drawn.filter((d) => d.style.image === id).map((d) => d.id));
    if (layer.last.some((s) => ids.has(s.id))) refresh(layer, true);
  }
}

/** Pictures no chart has any more. */
function letGo(): void {
  const held = new Set([...layers.values()].flatMap((l) => l.slot.drawn.filter((d) => d.kind === 'image').map((d) => d.style.image)));
  for (const [id, p] of pictures) {
    if (held.has(id)) continue;
    p.whole?.close();
    p.sized?.close();
    pictures.delete(id);
  }
}

/** The page's word on a chart: the canvas asked for, out of sight, or gone. */
export function hear(msg: ToWorker): void {
  if (msg.t !== 'layer' && msg.t !== 'visible' && msg.t !== 'destroy') return;
  const layer = layers.get(msg.id);
  if (!layer) return;
  if (msg.t === 'layer') {
    layer.canvas = msg.canvas;
    auth = msg.auth;
    refresh(layer, true);
  } else if (msg.t === 'destroy') {
    layers.delete(msg.id);
    letGo();
  } else if (!msg.value && layer.canvas) {
    // Out of sight it keeps no pixels, as the chart's own canvases do (worker.ts, `show`).
    layer.canvas.width = layer.canvas.height = 1;
  }
}

// ------------------------------------------------------------ drawing

const text = (v: unknown, otherwise: string): string => (typeof v === 'string' && v ? v : otherwise);

/** Words in lines no wider than `wide`, kept where the reader broke them. */
export function wrap(words: string, wide: number, measure: (t: string) => number): string[] {
  return words.split('\n').flatMap((line) => {
    const out: string[] = [];
    let now = '';
    for (const word of line.split(' ')) {
      const next = now ? `${now} ${word}` : word;
      if (now && measure(next) > wide) out.push(now), (now = word);
      else now = next;
    }
    return [...out, now];
  });
}

function draw(ctx: Ctx, px: number, slot: StickerSlot, list: readonly Sticker[], theme: ReadonlyMap<string, string>): void {
  const of = new Map(slot.drawn.map((d) => [d.id, d]));
  for (const s of list) {
    const d = of.get(s.id);
    if (!d) continue;
    const ratio = Number(d.style.ratio) || 1;
    const box = { x: s.x - s.w / 2, y: s.y - (s.w * ratio) / 2, w: s.w, h: s.w * ratio };
    const { plot } = s;
    // Out of its plot, or only under its edge: nothing to draw. A note's words stand over it.
    const over = s.kind === 'note' ? 400 : 0;
    if (box.x > plot.x + plot.w || box.x + box.w + over < plot.x || box.y - 0 > plot.y + plot.h + over || box.y + box.h + over < plot.y) continue;
    ctx.save();
    ctx.setTransform(px, 0, 0, px, 0, 0);
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.w, plot.h);
    ctx.clip();
    ctx.globalAlpha = Math.min(1, Math.max(0.1, Number(d.style.opacity ?? 1) || 1));
    if (s.kind === 'image') drawImage(ctx, px, d, box, theme);
    else if (s.kind === 'emoji') {
      ctx.font = `${box.w * EMOJI_SIZE}px ${EMOJI}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = theme.get('text') ?? '#d0d0d0';
      ctx.fillText(d.label ?? '', s.x, s.y + box.w * 0.04);
    } else if (s.kind === 'table') drawTable(ctx, d, box, theme);
    else drawNote(ctx, d, s, box, theme);
    ctx.globalAlpha = 1;
    if ((s.picked || s.over) && s.kind !== 'note') frame(ctx, px, box, s.picked, theme);
    ctx.restore();
  }
}

/** Its edge, and the corners it is sized by once picked: over the chart's own, which the picture covers. */
function frame(ctx: Ctx, px: number, { x, y, w, h }: Box, picked: boolean, theme: ReadonlyMap<string, string>): void {
  const line = theme.get('drawingSelected') ?? '#ffa8e6';
  ctx.strokeStyle = ctx.fillStyle = line;
  ctx.lineWidth = 1;
  const snap = (v: number) => (Math.round(v * px) + 0.5) / px;
  ctx.strokeRect(snap(x), snap(y), Math.round(w * px) / px, Math.round(h * px) / px);
  if (!picked) return;
  for (const [cx, cy] of [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] as const) {
    for (const [r, fill] of [[5, line], [3.5, theme.get('handle') ?? '#ffffff']] as const) {
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, 7);
      ctx.fill();
    }
  }
}

function drawImage(ctx: Ctx, px: number, d: DrawingShape, { x, y, w, h }: Box, theme: ReadonlyMap<string, string>): void {
  const id = String(d.style.image ?? '');
  const p = picture(id);
  const [dw, dh] = [Math.max(1, Math.round(w * px)), Math.max(1, Math.round(h * px))];
  const made = sized(id, p, dw, dh);
  if (made) {
    // On whole device pixels, one of its own size is copied as it is.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(made, Math.round(x * px), Math.round(y * px), dw, dh);
    ctx.setTransform(px, 0, 0, px, 0, 0);
    return;
  }
  // On its way, or not to be had: its place, and a cross where it will not come.
  ctx.strokeStyle = theme.get('text') ?? '#7c847d';
  ctx.globalAlpha *= 0.5;
  ctx.setLineDash([4, 3]);
  ctx.strokeRect(x, y, w, h);
  ctx.setLineDash([]);
  if (!p.failed) return;
  ctx.beginPath();
  for (const s of [-1, 1]) ctx.moveTo(x + w / 2 - 8, y + h / 2 - 8 * s), ctx.lineTo(x + w / 2 + 8, y + h / 2 + 8 * s);
  ctx.stroke();
}

function drawTable(ctx: Ctx, d: DrawingShape, { x, y, w, h }: Box, theme: ReadonlyMap<string, string>): void {
  ctx.font = WORDS;
  const shape = tableShape(d.label, (t) => ctx.measureText(t).width);
  ctx.translate(x, y);
  ctx.scale(w / shape.w, h / shape.h);
  ctx.fillStyle = text(d.style.textBg, theme.get('background') ?? '#101010');
  ctx.fillRect(0, 0, shape.w, shape.h);
  ctx.strokeStyle = text(d.style.color, theme.get('drawing') ?? '#8c8c8c');
  ctx.lineWidth = Number(d.style.width) || 1;
  ctx.beginPath();
  for (let i = 0; i <= shape.cells.length; i++) ctx.moveTo(0, i * shape.row), ctx.lineTo(shape.w, i * shape.row);
  const lefts = [0];
  for (const c of shape.cols) lefts.push(lefts.at(-1)! + c);
  for (const at of lefts) ctx.moveTo(at, 0), ctx.lineTo(at, shape.h);
  ctx.stroke();
  ctx.fillStyle = text(d.style.textColor, theme.get('text') ?? '#d0d0d0');
  ctx.textBaseline = 'middle';
  // A canvas's middle is its em box's: capitals and figures sit about 0.09 of the size under it in the box's.
  shape.cells.forEach((r, i) => r.forEach((cell, j) => cell && ctx.fillText(cell, lefts[j]! + shape.pad, (i + 0.5) * shape.row + TABLE_FONT * 0.09)));
  ctx.scale(shape.w / w, shape.h / h);
  ctx.translate(-x, -y);
}

/** A sheet with its corner turned; its words in a box over it while it is pointed at or picked, or kept open. */
function drawNote(ctx: Ctx, d: DrawingShape, s: Sticker, { x, y, w, h }: Box, theme: ReadonlyMap<string, string>): void {
  const color = text(d.style.color, theme.get('drawing') ?? '#8c8c8c');
  const fold = w * 0.3;
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [i, [px, py]] of [[x, y], [x + w, y], [x + w, y + h - fold], [x + w - fold, y + h], [x, y + h]].entries()) i ? ctx.lineTo(px!, py!) : ctx.moveTo(px!, py!);
  ctx.fill();
  ctx.strokeStyle = theme.get('background') ?? '#101010';
  ctx.lineWidth = Math.max(1, w * 0.075);
  ctx.beginPath();
  for (const [at, to] of [[0.28, 0.78], [0.5, 0.78], [0.72, 0.52]] as const) ctx.moveTo(x + w * 0.22, y + h * at), ctx.lineTo(x + w * to, y + h * at);
  ctx.stroke();
  if (!d.label || !(s.picked || s.over || d.style.alwaysStats)) return;
  const size = Number(d.style.textSize) || TABLE_FONT;
  ctx.font = tableFont(size);
  const lines = wrap(d.label, NOTE_WIDE, (t) => ctx.measureText(t).width);
  const [pad, leading] = [8, size + 5];
  const wide = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 2 * pad;
  const tall = lines.length * leading + 2 * pad - 5;
  const { plot } = s;
  // Over it, or under where there is no room, and inside the plot's sides.
  const top = y - 8 - tall >= plot.y ? y - 8 - tall : y + h + 8;
  const left = Math.max(plot.x + 2, Math.min(s.x - wide / 2, plot.x + plot.w - wide - 2));
  ctx.fillStyle = text(d.style.textBg, theme.get('background') ?? '#101010');
  ctx.fillRect(left, top, wide, tall);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.strokeRect(left, top, wide, tall);
  ctx.fillStyle = text(d.style.textColor, theme.get('text') ?? '#d0d0d0');
  ctx.textBaseline = 'middle';
  lines.forEach((line, i) => ctx.fillText(line, left + pad, top + pad + size / 2 + i * leading + size * 0.09));
}
