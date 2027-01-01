// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** The owl of the moving cards, and the few things about it that more than one design draws. */
import type { Ctx } from './face';

const TAU = Math.PI * 2;
/** Once round for each `n` in a loop: `t` from 0 to 1 ends where it began. */
export const wave = (t: number, n = 1, from = 0): number => Math.sin((t * n + from) * TAU);
/** A number from 0 to 1 that is always the same for `i`. */
export const chance = (i: number): number => {
  const v = Math.sin(i * 127.1 + 11.7) * 43758.5453;
  return v - Math.floor(v);
};
/** Where a thing that comes round `n` times a loop is, from 0 to 1. */
export const round = (t: number, n: number, from: number): number => (((t * n + from) % 1) + 1) % 1;

export function disc(c: Ctx, x: number, y: number, r: number, fill: string, ry = r): void {
  c.beginPath();
  c.ellipse(x, y, Math.max(0, r), Math.max(0, ry), 0, 0, TAU);
  c.fillStyle = fill;
  c.fill();
}
export function shape(c: Ctx, d: string, fill: string): void {
  c.fillStyle = fill;
  c.fill(new Path2D(d));
}
export function line(c: Ctx, d: string, color: string, width: number): void {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.stroke(new Path2D(d));
}
/** A block with its corners rounded. */
export function slab(c: Ctx, x: number, y: number, w: number, h: number, r: number, fill: string): void {
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fillStyle = fill;
  c.fill();
}
/** A candle, its middle at x, y. */
export function candle(c: Ctx, x: number, y: number, w: number, h: number, fill: string, turn = 0): void {
  c.save();
  c.translate(x, y);
  c.rotate(turn);
  slab(c, -w * 0.09, -h * 0.78, w * 0.18, h * 1.56, w * 0.09, fill);
  slab(c, -w / 2, -h / 2, w, h, w * 0.14, fill);
  c.fillStyle = 'rgba(255,255,255,0.28)';
  c.fillRect(-w * 0.32, -h * 0.4, w * 0.16, h * 0.8);
  c.restore();
}
/** A coin turning about its own upright: `spin` once round from 0 to 1. */
export function coin(c: Ctx, x: number, y: number, r: number, spin: number): void {
  const wide = Math.max(0.12, Math.abs(Math.cos(spin * TAU)));
  c.save();
  c.translate(x, y);
  c.scale(wide, 1);
  disc(c, 0, 0, r, '#b8790a');
  disc(c, 0, 0, r * 0.88, '#ffc531');
  disc(c, 0, 0, r * 0.66, '#f2a917');
  if (wide > 0.35) {
    c.fillStyle = '#fff2b8';
    c.font = `700 ${r * 1.15}px sans-serif`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('$', 0, r * 0.06);
  }
  c.restore();
}

export type Mood = 'glad' | 'cool' | 'scared' | 'dizzy' | 'sad';
const [DARK, DEEP, MID, LIME, WHITE, BEAK, BLACK] = ['#2f6b3b', '#1d4527', '#4c9a2a', '#93dc12', '#f4f8f6', '#ffb020', '#10180f'];

const WING = 'M-4 -14C-44 -10 -52 44 -30 86C-20 82 -16 76 -14 68C-8 76 0 74 4 64C10 66 14 60 14 50C18 24 14 -4 -4 -14Z';

/**
 * The owl, some 200 tall at scale 1, its middle at x, y. `wings`: each from 0, at its side, to 1, straight up;
 * `soot`: how burnt its face is.
 */
export function owl(c: Ctx, x: number, y: number, s: number, o: { mood: Mood; t: number; wings?: readonly [number, number]; lean?: number; chef?: boolean; soot?: boolean; feet?: boolean }): void {
  const { mood, t } = o;
  const [left, right] = o.wings ?? [0, 0];
  c.save();
  c.translate(x, y);
  c.rotate(o.lean ?? 0);
  c.scale(s, s);
  if (o.feet !== false)
    for (const fx of [-22, 22]) {
      disc(c, fx - 9, 97, 9, BEAK, 7);
      disc(c, fx + 9, 97, 9, BEAK, 7);
      disc(c, fx, 98, 9, BEAK, 8);
    }
  // The body, its belly, and the feathers on it.
  shape(c, 'M0 -62C64 -62 78 24 58 72C44 104 -44 104 -58 72C-78 24 -64 -62 0 -62Z', DARK);
  disc(c, 0, 48, 41, LIME, 43);
  for (const [vx, vy] of [[-18, 26], [0, 26], [18, 26], [-9, 44], [9, 44], [-26, 44], [26, 44], [-18, 62], [0, 62], [18, 62]] as const) line(c, `M${vx - 6} ${vy - 4}L${vx} ${vy + 3}L${vx + 6} ${vy - 4}`, MID, 3.4);
  // The wings, about the shoulders.
  for (const [side, up] of [[1, left], [-1, right]] as const) {
    c.save();
    c.scale(side, 1);
    c.translate(-54, 6);
    c.rotate(up * 2.55);
    shape(c, WING, DEEP);
    line(c, 'M-26 20C-30 38 -28 54 -22 66M-10 24C-12 40 -10 48 -6 56', MID, 3.4);
    c.restore();
  }
  // The head: the face's two rounds, and over them the crown that ends in ears.
  disc(c, 0, -38, 74, DARK, 56);
  disc(c, -28, -32, 32, WHITE);
  disc(c, 28, -32, 32, WHITE);
  if (o.soot) for (const [sx, sy, r] of [[-44, -16, 11], [38, -46, 12], [48, -18, 8], [-20, -56, 9]] as const) disc(c, sx, sy, r, 'rgba(30,24,20,0.55)');
  eyes(c, mood, t);
  shape(c, 'M0 -34C-5 -56 -22 -68 -46 -73C-66 -78 -82 -92 -92 -116C-60 -96 -30 -98 0 -92C30 -98 60 -96 92 -116C82 -92 66 -78 46 -73C22 -68 5 -56 0 -34Z', LIME);
  shape(c, 'M-92 -116C-82 -92 -66 -78 -46 -73C-62 -72 -76 -78 -84 -88C-90 -96 -92 -106 -92 -116ZM92 -116C82 -92 66 -78 46 -73C62 -72 76 -78 84 -88C90 -96 92 -106 92 -116Z', DEEP);
  // The beak, open where it has something to say.
  if (mood === 'scared' || mood === 'glad') {
    shape(c, 'M-15 -20C-8 -28 8 -28 15 -20C14 0 7 11 0 13C-7 11 -14 0 -15 -20Z', '#5b1320');
    disc(c, 0, 4, 7, '#ff7b8d', 5);
    shape(c, 'M-16 -20C-8 -31 8 -31 16 -20C8 -15 4 -10 0 -6C-4 -10 -8 -15 -16 -20Z', BEAK);
  } else shape(c, 'M-13 -20C-7 -29 7 -29 13 -20C11 -8 5 0 0 5C-5 0 -11 -8 -13 -20Z', BEAK);
  if (mood === 'cool') {
    shape(c, 'M-66 -50H66V-42H60C58 -22 50 -12 34 -12C18 -12 10 -22 8 -40H-8C-10 -22 -18 -12 -34 -12C-50 -12 -58 -22 -60 -42H-66Z', BLACK);
    line(c, 'M-48 -40L-36 -24M-36 -41L-28 -30M20 -40L32 -24M32 -41L40 -30', 'rgba(255,255,255,0.55)', 4);
  }
  if (o.chef) {
    slab(c, -36, -124, 72, 34, 4, '#dfe5e1');
    for (const [hx, hy, r] of [[-32, -140, 24], [32, -140, 24], [0, -150, 30]] as const) disc(c, hx, hy, r, '#f7faf8');
    slab(c, -34, -134, 68, 18, 4, '#f7faf8');
    line(c, 'M-14 -120V-102M0 -120V-102M14 -120V-102', '#c3ccc6', 3);
  }
  c.restore();
}

function eyes(c: Ctx, mood: Mood, t: number): void {
  if (mood === 'cool') return;
  for (const side of [-1, 1]) {
    const x = side * 27;
    if (mood === 'glad') line(c, `M${x - 15} -28C${x - 11} -46 ${x + 11} -46 ${x + 15} -28`, BLACK, 7);
    else if (mood === 'scared') {
      disc(c, x + wave(t, 5) * 1.6, -34, 8, BLACK);
      disc(c, x - 2, -37, 2.6, WHITE);
    } else if (mood === 'dizzy') {
      // A coil, turning.
      c.beginPath();
      for (let a = 0; a <= 30; a++) {
        const [r, turn] = [a * 0.7, side * (a * 0.42 + t * TAU)];
        c.lineTo(x + Math.cos(turn) * r, -32 + Math.sin(turn) * r);
      }
      c.strokeStyle = BLACK;
      c.lineWidth = 4;
      c.lineCap = 'round';
      c.stroke();
    } else {
      // Half shut, looking down, and a tear from one.
      disc(c, x, -26, 14, BLACK);
      disc(c, x - 4, -31, 4.4, WHITE);
      c.save();
      c.beginPath();
      c.ellipse(side * 28, -32, 33, 33, 0, 0, TAU);
      c.clip();
      shape(c, side < 0 ? 'M-64 -70H4V-48L-64 -26Z' : 'M64 -70H-4V-48L64 -26Z', DARK);
      c.restore();
      const drop = round(t, 1, side < 0 ? 0 : 0.5);
      const y = -10 + drop * 62;
      c.globalAlpha = Math.min(1, (1 - drop) * 3);
      shape(c, `M${x + side * 10} ${y - 13}C${x + side * 10 + 10} ${y + 2} ${x + side * 10 + 7} ${y + 9} ${x + side * 10} ${y + 9}C${x + side * 10 - 7} ${y + 9} ${x + side * 10 - 10} ${y + 2} ${x + side * 10} ${y - 13}Z`, '#6fc6ff');
      c.globalAlpha = 1;
    }
  }
}
