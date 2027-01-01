// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
/// <reference lib="dom" />
/** What tables, notes and pictures on a chart are kept as and how large they stand, and the drawing tools' names. */
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { wrap } from '../engine/stickers.ts';
import { firstSize, fit, full, MOST_ON_CHART } from './chart-picture.ts';
import { EMOJI } from './emoji.ts';
import { MAX_COLS, MAX_ROWS, tableCells, tableShape } from './table-shape.ts';

const wide = (t: string) => t.length * 7;

Deno.test('a table: a line a row, a tab between cells, every row as long as the longest', () => {
  assertEquals(tableCells('a\tb\nc'), [['a', 'b'], ['c', '']]);
  assertEquals(tableCells(null).length > 0, true);
  const many = tableCells(Array.from({ length: 99 }, () => Array.from({ length: 30 }, () => 'x').join('\t')).join('\n'));
  assertEquals([many.length, many[0]!.length], [MAX_ROWS, MAX_COLS]);
  const shape = tableShape('Level\tPrice\nResistance\t52,000', wide);
  assertEquals([shape.cells.length, shape.cols.length], [2, 2]);
  assertEquals(shape.w, shape.cols.reduce((a, b) => a + b, 0));
  assert(shape.cols[0]! >= wide('Resistance'), 'a column has room for its longest words');
});

Deno.test('a note breaks where it is full and where the reader broke it', () => {
  assertEquals(wrap('one two three', 50, wide), ['one two', 'three']);
  assertEquals(wrap('a\nb c', 500, wide), ['a', 'b c']);
  assertEquals(wrap('unbreakablylong', 20, wide), ['unbreakablylong']);
});

Deno.test('a picture is kept no larger than it is sent, and first stands within the chart', () => {
  assertEquals(fit(800, 600), { w: 800, h: 600 });
  assertEquals(fit(3200, 1800), { w: 1600, h: 900 });
  assertEquals(fit(20_000, 1), { w: 1600, h: 1 });
  const plot = { w: 1200, h: 600 };
  assertEquals(firstSize(1600, 900, plot), 360);
  assertEquals(firstSize(100, 100, plot), 100, 'a small one as it is');
  const tall = firstSize(400, 4000, plot);
  assert(tall * 10 <= plot.h / 2 + 5, 'no taller than half the plot');
  assertEquals([full(0), full(MOST_ON_CHART - 1)], [null, null]);
  assert(full(MOST_ON_CHART));
});

Deno.test('every emoji is one the server keeps: short, one of each, in a named group', () => {
  const all = EMOJI.flatMap((g) => g.list.split(' '));
  assertEquals(new Set(all).size, all.length);
  assert(all.length > 1000 && all.every((e) => e && e.length <= 16));
  assertEquals(EMOJI.length, 8);
});
