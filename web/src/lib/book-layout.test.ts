// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { assert, assertEquals } from 'jsr:@std/assert@1';
import { bookLayout, fitted, KIND, placeNumbers, type Place } from './book-layout.ts';
import { BOOK_VIEWS, bookSettings, VIEWS } from './book-settings.ts';

const LETTER = 7.2;
const kinds = (places: readonly Place[]) => places.map((p) => p.kind);
const at = (width: number, view: (typeof VIEWS)[number], markets: number, patch = {}) => bookLayout(fitted(bookSettings(view, patch), width, LETTER, 8), width, LETTER, 8, markets);

Deno.test('nothing stands outside the panel or on another column, at any width', () => {
  for (const [view, shape] of VIEWS.flatMap((v) => [undefined, 'facing', 'wings', 'list'].map((s) => [v, s] as const))) {
    for (const markets of [1, 2, 6, 12]) {
      for (let width = 180; width < 2_400; width += 13) {
        const places = at(width, view, markets, shape ? { shape } : {});
        for (const p of places) assert(p.x >= -0.01 && p.w >= 0 && p.x + p.w <= width + 0.5, `${view} ${shape} ${markets} ${width}: ${p.kind} ${p.x} ${p.w}`);
        const over = places.some((p) => p.kind === 'wing' && places.some((q) => q.kind === 'traded' && q.x === p.x && q.w === p.w));
        const apart = places.filter((p) => p.kind !== 'book' && !(over && p.kind === 'wing') && (p.kind !== 'bars' || (shape ?? BOOK_VIEWS[view].shape) === 'wings' || (BOOK_VIEWS[view].bars === 'column' && !places.some((q) => q.market === 2 && q.kind === 'price')))).sort((a, b) => a.x - b.x);
        for (let i = 1; i < apart.length; i++) assert(apart[i]!.x >= apart[i - 1]!.x + apart[i - 1]!.w - 0.5, `${view} ${shape} ${markets} ${width}: ${apart[i - 1]!.kind} over ${apart[i]!.kind}`);
      }
    }
  }
});

Deno.test('as it narrows the strip goes, then the matrix, then the lesser columns; the price stays', () => {
  assert(kinds(at(1_100, 'advanced', 6)).includes('strip') && kinds(at(1_100, 'advanced', 6)).includes('cell'));
  const mid = kinds(at(780, 'advanced', 6));
  assert(mid.includes('cell') && !mid.includes('strip'));
  const small = kinds(at(560, 'advanced', 6));
  assert(!small.includes('cell') && small.includes('strip') && small.includes('value'));
  const least = kinds(at(200, 'advanced', 6));
  assert(least.includes('price') && least.includes('size') && !least.includes('value') && !least.includes('strip'));
});

Deno.test('a column for each exchange only where there are several', () => {
  assertEquals(at(1_400, 'advanced', 1).filter((p) => p.kind === 'cell').length, 0);
  const cells = at(1_400, 'advanced', 4).filter((p) => p.kind === 'cell');
  assertEquals(cells.map((c) => c.market), [0, 1, 2, 3]);
  assertEquals(new Set(cells.map((c) => c.w)).size, 1);
});

Deno.test('the columns keep the order asked for', () => {
  const order = (cols: string) => kinds(at(600, 'basic', 1, { shape: 'list', cols })).filter((k) => cols.includes(k));
  assertEquals(order('size,total,price'), ['size', 'total', 'price']);
  assertEquals(order('price,delta'), ['price', 'delta']);
});

Deno.test('facing each other, the bids are the asks seen in a mirror', () => {
  assertEquals(at(200, 'basic', 1, { shape: 'facing' }).find((p) => p.kind === 'bars')!.market, 0, 'too narrow for two: one over the other');
  for (const width of [230, 301, 480, 900]) {
    const places = at(width, 'basic', 1, { shape: 'facing' });
    const half = width / 2;
    const [bids, asks] = [1, 2].map((m) => places.filter((p) => p.market === m));
    assertEquals(kinds(bids!), kinds(asks!));
    for (const [i, a] of asks!.entries()) {
      const b = bids![i]!;
      assert(a.kind === 'bars' || (Math.abs(half - (b.x + b.w) - (a.x - half)) < 0.01 && a.w === b.w), `${width} ${a.kind}`);
      assertEquals(a.side + b.side, 1);
    }
    assertEquals(asks!.find((p) => p.kind === 'price')!.x, half, 'the prices meet in the middle');
  }
  assert(!kinds(at(1_400, 'basic', 6, { shape: 'facing', matrix: true })).includes('cell'));
});

Deno.test('what waits has the wider wing, what traded is written over its own, and one alone has all the room', () => {
  const wings = (width: number, patch = {}) => (['bars', 'wing', 'traded'] as const).map((k) => at(width, 'standard', 1, patch).find((p) => p.kind === k)!);
  for (const width of [280, 315, 400, 600, 1_000]) {
    const [left, right, traded] = wings(width);
    assertEquals([left!.side, right!.side, right!.x + right!.w], [1, 0, width]);
    assertEquals([traded!.x, traded!.w], [right!.x, right!.w]);
    assert(left!.w > right!.w * 1.3 && left!.w >= width * 0.3, `${width}: ${left!.w} ${right!.w}`);
  }
  // Not next to its bars, it stands in a column of its own.
  const [, right, traded] = wings(600, { cols: 'traded,size,price' });
  assert(traded!.x + traded!.w <= right!.x);
  const one = at(600, 'standard', 1, { wing: false });
  assert(!kinds(one).includes('wing') && one.find((p) => p.kind === 'bars')!.w > wings(600)[0]!.w);
  const none = at(600, 'standard', 1, { wing: false, bars: 'off' });
  assertEquals(none.at(-1)!.x + none.at(-1)!.w, 600);
});

Deno.test('five numbers each, the kind as the Rust counts them', async () => {
  const places = at(1_400, 'advanced', 2);
  const n = placeNumbers(places);
  assertEquals(n.length, places.length * 5);
  assertEquals(n.slice(0, 5), [KIND.book, 0, places[0]!.w, 0, 0]);
  const rust = await Deno.readTextFile(new URL('../../../crates/book-wasm/src/view.rs', import.meta.url));
  const names = /const KINDS: \[Kind; \d+\] = \[([^\]]+)\]/.exec(rust)?.[1]?.split(',').map((k) => k.trim().replace('Kind::', '').toLowerCase());
  assertEquals(names, Object.keys(KIND));
});
