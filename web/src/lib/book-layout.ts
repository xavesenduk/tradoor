// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Where everything in an Order Book panel stands across its width: worked out
 * here once for the header, which the page writes, and the rows, which the
 * worker draws, so the two always line up. Too narrow for all of it, the parts
 * go one after another — the depth strip, the matrix, then the lesser columns —
 * and what is left is always readable. Pure.
 */
import type { BookCol, BookSettings } from './book-settings';

/** A column's kind as the Rust numbers it (view.rs, `Kind`). */
export const KIND = { price: 1, size: 2, value: 3, total: 4, delta: 5, bars: 6, traded: 7, wing: 8, cell: 9, strip: 10, book: 11 } as const;
export type Kind = keyof typeof KIND;

export interface Place {
  kind: Kind;
  x: number;
  w: number;
  /** 0 from the left, 1 from the right: letters and bars both. */
  side: 0 | 1;
  /** Of a cell, which of the panel's markets. Of the rest where the sides face each other, whose: 1 the bids', 2 the asks'. */
  market: number;
}

/** The least width of each, in letters of the row's font and pixels around them. */
const LETTERS: Record<BookCol, number> = { price: 0, size: 6, value: 5.5, total: 6, delta: 6, traded: 5.5 };
const PAD = 12;
/** The least of a wing, and of bars in a column of their own. */
const WING = 16;
const BARS = 90;
const GAP = 6;
const CELL = 58;
const STRIP = 112;
/** The first to go where there is no room, then the next. */
const GOES: readonly BookCol[] = ['value', 'delta', 'total', 'traded'];

/** The least a column takes: as many letters as the sizes were asked to have after the point, too. Two to a row where the sides face each other, so closer there. */
function least(s: BookSettings, c: BookCol, letter: number, price: number): number {
  const facing = s.shape === 'facing';
  const more = c !== 'price' && c !== 'value' && s.digits > 0 ? s.digits - 0.5 : 0;
  return Math.ceil((c === 'price' ? price : LETTERS[c] + more - (facing ? 1 : 0)) * letter) + (facing ? 8 : PAD);
}

/** The settings as they fit: too narrow for the sides to stand beside each other, they stand one over the other. */
export function fitted(s: BookSettings, width: number, letter: number, price: number): BookSettings {
  if (s.shape !== 'facing') return s;
  const cols = (s.cols.split(',') as BookCol[]).filter((c, _, all) => all.length <= 2 || !GOES.includes(c));
  return cols.reduce((n, c) => n + least(s, c, letter, price), 0) * 2 > width ? { ...s, shape: 'list' } : s;
}

/** `s`: as `fitted` gives them; `letter`: how wide a digit is; `price`: the letters in a price; `markets`: how many books. */
export function bookLayout(s: BookSettings, width: number, letter: number, price: number, markets: number): Place[] {
  const out: Place[] = [];
  let cols = s.cols.split(',') as BookCol[];
  const wide = (c: BookCol) => least(s, c, letter, price);
  const facing = s.shape === 'facing';
  const rests = s.bars !== 'off' || s.cum !== 'off';
  const wings = s.shape === 'wings' ? { left: rests, right: s.wing } : null;
  // What traded is written over its own bars, where they are next to it: the room goes to the bars of what waits.
  const written = () => !!wings?.right && cols.length > 1 && cols.at(-1) === 'traded';
  const own = () => (wings ? (Number(wings.left) + Number(wings.right && !written())) * WING : s.shape === 'list' && s.bars === 'column' ? BARS : 0);
  const need = () => cols.reduce((n, c) => n + wide(c), own()) * (facing ? 2 : 1);

  // Two prices to a row, facing each other: no column can stand for both.
  const wantsMatrix = s.matrix && markets > 1 && !facing;
  const cells = (w: number) => w >= need() + GAP + markets * CELL;
  let strip = s.strip > 0 ? STRIP : 0;
  let matrix = wantsMatrix;
  if (strip && matrix && !cells(width - strip - GAP)) strip = 0;
  if (matrix && !cells(width)) {
    matrix = false;
    strip = s.strip > 0 ? STRIP : 0;
  }
  if (strip && width - strip - GAP < need()) strip = 0;
  let room = width - (strip ? strip + GAP : 0);
  for (const c of GOES) if (need() > room && cols.length > 2) cols = cols.filter((k) => k !== c);

  // The matrix takes the larger half, in cells all of a width.
  const cell = matrix ? Math.min(116, Math.floor(Math.max(CELL, Math.min((room - GAP) * 0.52, room - GAP - need()) / markets))) : 0;
  if (matrix) room -= cell * markets + GAP;

  out.push({ kind: 'book', x: 0, w: room, side: 0, market: 0 });
  const numbers: Place[] = [];
  const spare = Math.max(0, room - need());
  const at = cols.indexOf('price');
  const last = cols.length - 1;
  if (facing) {
    const half = room / 2;
    if (rests) out.push({ kind: 'bars', x: 0, w: half, side: 1, market: 1 }, { kind: 'bars', x: half, w: half, side: 0, market: 2 });
    // Close to the price, but for the last of several, which stands at the edge.
    const each = Math.min(14, spare / 2 / cols.length);
    let from = 0;
    for (const [i, c] of cols.entries()) {
      const w = wide(c) + each;
      if (i === last && last > 1) from = half - w;
      const side = c === 'price' && i === 0 ? 0 : 1;
      numbers.push({ kind: c, x: half - from - w, w, side: side ? 0 : 1, market: 1 }, { kind: c, x: half + from, w, side, market: 2 });
      from += w;
    }
  } else if (wings) {
    // The numbers close together, what is left to the wings: most of it to what waits, the larger and the first looked at.
    const over = written();
    const block = over ? cols.slice(0, -1) : cols;
    const each = wings.left || wings.right ? Math.min(12, (spare * 0.1) / block.length) : spare / cols.length;
    const rest = Math.max(0, room - block.reduce((n, c) => n + wide(c) + each, 0));
    const right = !wings.right ? 0 : !wings.left ? rest : Math.max(over ? wide('traded') : WING, rest * 0.3);
    const left = wings.left ? rest - right : 0;
    let x = left;
    if (wings.left) out.push({ kind: 'bars', x: 0, w: left, side: 1, market: 0 });
    // Clear of the last price, which fills its column.
    const clear = Math.min(4, right);
    const traded = { x: room - right + clear, w: right - clear, side: 0, market: 0 } as const;
    if (wings.right) out.push({ kind: 'wing', ...traded });
    if (over) numbers.push({ kind: 'traded', ...traded });
    for (const [i, c] of block.entries()) {
      const w = wide(c) + each;
      numbers.push({ kind: c, x, w, side: i < at ? 1 : 0, market: 0 });
      x += w;
    }
  } else if (s.bars === 'column') {
    // The numbers close together, the bars after them with all the rest.
    const each = Math.min(18, (spare * 0.35) / cols.length);
    let x = 0;
    for (const c of cols) {
      const w = wide(c) + each;
      numbers.push({ kind: c, x, w, side: c === 'price' ? 0 : 1, market: 0 });
      x += w;
    }
    out.push({ kind: 'bars', x: x + GAP, w: Math.max(0, room - x - GAP), side: s.barsFrom === 'right' ? 1 : 0, market: 0 });
  } else {
    if (rests) out.push({ kind: 'bars', x: 0, w: room, side: s.barsFrom === 'right' ? 1 : 0, market: 0 });
    // Spread over the bars: the first column from the left, the last up to the right.
    // What is spare goes by the price, whose neighbours would otherwise be a long way off.
    const gapAfter = at === last ? last - 1 : at;
    let x = 0;
    for (const [i, c] of cols.entries()) {
      const w = wide(c) + (last === 0 ? spare : 0);
      const side = c === 'price' ? (i === last && last > 0 ? 1 : 0) : at === last ? 0 : 1;
      numbers.push({ kind: c, x, w, side, market: 0 });
      x += w + (i === gapAfter ? spare : 0);
    }
  }
  out.push(...numbers);
  if (matrix) for (let m = 0; m < markets; m++) out.push({ kind: 'cell', x: room + GAP + m * cell, w: cell, side: 1, market: m });
  if (strip) out.push({ kind: 'strip', x: width - strip, w: strip, side: 0, market: 0 });
  return out;
}

/** The places as numbers, five each, in the order the Rust reads them. */
export const placeNumbers = (places: readonly Place[]): number[] => places.flatMap((p) => [KIND[p.kind], p.x, p.w, p.side, p.market]);
