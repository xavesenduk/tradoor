// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { writeWords } from '../lib/spaghetti-scale';

/**
 * A chart as the server drew it (bins/server showcase): its shapes and its words,
 * in the screen's own pixels. Filled in here as the engine fills its own on a 2D
 * canvas (crates/wasm gl.rs and text.rs), so a card looks as the chart would, with
 * no engine, no bars and no script run — and no image either.
 */
export interface Still {
  /** The canvas, in the screen's pixels, and how many of them make one of the page's. */
  w: number;
  h: number;
  dpr: number;
  ground: string;
  clips: [x: number, y: number, w: number, h: number][];
  /** Runs of one colour: the clip they are drawn within (-1: none), the colour, the path. */
  shapes: [clip: number, color: string, path: string][];
  /** Words that stand behind the candles: drawn after this many of the shapes, the first this many of the texts. */
  back?: [shapes: number, texts: number];
  texts: [clip: number, x: number, y: number, text: string, color: string, align: CanvasTextAlign, baseline: CanvasTextBaseline, size: number, bold: 0 | 1, box: string | 0, soft: 0 | 1][];
  /** The coins a script compares, over the chart. */
  lines?: Lines;
}

/**
 * Other coins as lines of per cent, as the server lays them out (bins/server spaghetti.rs) and the app's own worker
 * draws them: in the page's pixels, but for the lines' own points, which are in the screen's.
 */
export interface Lines {
  top: number;
  bottom: number;
  /** The plot's width: the scale is the rest. */
  plot: number;
  /** The pane is theirs, and the empty one the chart drew there is covered. */
  apart: boolean;
  grid: string;
  text: string;
  decimals: number;
  /** Where the points stand: the first bar on screen, how far apart they are, the last one, and how many come before it. */
  x: [first: number, apart: number, last: number, parts: number];
  /** Colour, width, the first point it has, and its heights in tenths: a whole one, then steps. */
  paths: [color: string, width: number, from: number, heights: number[]][];
  ticks: [y: number, value: number][];
  names: [y: number, value: number, name: string, color: number][];
}

const FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';

/** The box behind a text `width` wide: left, top, width and height. */
export function boxOf([, x, y, , , align, baseline, size]: Still['texts'][number], width: number, dpr: number): [number, number, number, number] {
  const left = align === 'left' ? x : align === 'center' ? x - width / 2 : x - width;
  const height = size + 4 * dpr;
  const top = baseline === 'top' ? y - 2 * dpr : baseline === 'middle' ? y - height / 2 : y - height + 2 * dpr;
  return [left, top, width, height];
}

export function paint(canvas: HTMLCanvasElement, s: Still): void {
  canvas.width = s.w;
  canvas.height = s.h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('this browser will not draw');
  ctx.fillStyle = s.ground;
  ctx.fillRect(0, 0, s.w, s.h);
  let clip = -1;
  const within = (next: number) => {
    if (next === clip) return;
    if (clip >= 0) ctx.restore();
    if (next >= 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(...s.clips[next]!);
      ctx.clip();
    }
    clip = next;
  };
  const fill = ([at, color, path]: Still['shapes'][number]) => {
    within(at);
    ctx.fillStyle = color;
    ctx.fill(new Path2D(path));
  };
  const write = (t: Still['texts'][number]) => {
    const [at, x, y, text, color, align, baseline, size, bold, box, soft] = t;
    within(at);
    ctx.font = `${bold ? 'bold ' : ''}${size}px ${FONT}`;
    ctx.textAlign = align;
    ctx.textBaseline = baseline;
    if (box) {
      const [l, top, w, h] = boxOf(t, ctx.measureText(text).width, s.dpr);
      const d = s.dpr;
      ctx.fillStyle = box;
      if (soft) {
        ctx.fillRect(l - 5 * d, top - 2 * d, w + 10 * d, h + 4 * d);
        ctx.fillRect(l - 7 * d, top, w + 14 * d, h);
      } else ctx.fillRect(l - 3 * d, top, w + 6 * d, h);
    }
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  };
  const [under, words] = s.back ?? [0, 0];
  s.shapes.slice(0, under).forEach(fill);
  s.texts.slice(0, words).forEach(write);
  s.shapes.slice(under).forEach(fill);
  s.texts.slice(words).forEach(write);
  within(-1);
  if (s.lines) join(ctx, s, s.lines);
}

/** A line's points, in the screen's pixels. */
export function pointsOf([, , from, heights]: Lines['paths'][number], [first, apart, last, parts]: Lines['x']): [number, number][] {
  let y = 0;
  return heights.map((step, i) => [from + i < parts ? first + (from + i) * apart : last, (y += step) / 10]);
}

/** The compared coins over the chart: their pane, the figures' lines, their own, and what is written beside them. */
function join(ctx: CanvasRenderingContext2D, s: Still, l: Lines): void {
  const { dpr } = s;
  const wide = s.w / dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (l.apart) {
    ctx.fillStyle = s.ground;
    ctx.fillRect(0, l.top + 1, wide, l.bottom - l.top - 1);
    ctx.fillStyle = l.grid;
    for (const [y] of l.ticks) ctx.fillRect(0, Math.round(y * dpr) / dpr, l.plot, 1 / dpr);
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, l.top, l.plot, l.bottom - l.top);
  ctx.clip();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.lineCap = ctx.lineJoin = 'round';
  for (const path of l.paths) {
    [ctx.strokeStyle, ctx.lineWidth] = path;
    ctx.beginPath();
    for (const [x, y] of pointsOf(path, l.x)) ctx.lineTo(x, y);
    ctx.stroke();
  }
  ctx.restore();
  const names = l.names.map(([y, value, name, color]) => ({ y, value, name, color, faint: false }));
  writeWords(ctx, ctx, { ...l, left: 0, room: wide - l.plot, side: l.plot, axisLeft: false, corner: 0, dpr, font: FONT, bg: s.ground, names });
  if (l.paths.length === 0) {
    // A reader's own list, or coins that are listed no more.
    ctx.textAlign = 'center';
    ctx.fillStyle = l.text;
    ctx.fillText(NO_COINS, l.plot / 2, Math.round((l.top + l.bottom) / 2));
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}
export const NO_COINS = 'No coins to show here';

/** A size on the page in whole pixels of the screen, and the zone its times are written in. */
export interface Size {
  w: number;
  h: number;
  dpr: number;
}
export function sizeOf(width: number, height: number, density: number, most: number): Size {
  const dpr = Math.min(most, Math.max(1, Math.round(density * 100) / 100));
  return { w: Math.floor(width * dpr), h: Math.floor(height * dpr), dpr };
}

/** How wide a letter of the font is, of its size: the server lays the price scale out by it, and has no font to measure. */
let letter = 0;
function letterWidth(): number {
  if (letter === 0) {
    const ctx = document.createElement('canvas').getContext('2d');
    if (ctx) ctx.font = `100px ${FONT}`;
    letter = Math.min(1, Math.max(0.3, Math.round((ctx?.measureText('0').width ?? 60) * 10) / 1000));
  }
  return letter;
}

/** The script's chart from the server, or null where it does not draw it: a reader's own engine does then. */
export async function still(id: string, updated: number, size: Size): Promise<Still | null> {
  const tz = -new Date().getTimezoneOffset();
  const r = await fetch(`/api/community/${encodeURIComponent(id)}/drawing?w=${size.w}&h=${size.h}&dpr=${size.dpr}&tz=${tz}&cw=${letterWidth()}&v=${updated}`).catch(() => null);
  return r?.ok ? ((await r.json().catch(() => null)) as Still | null) : null;
}
