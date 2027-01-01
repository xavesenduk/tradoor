// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { assert, assertEquals } from 'jsr:@std/assert@1';
import { BOOK_COLS, BOOK_VIEWS, bookNumbers, bookSettings, bookStep, bookText, bookView, movedCol, stepDecimals, toggledCol, VIEWS, withBook, type BookSettings } from './book-settings.ts';
import { COLORMAPS } from './heatmap.ts';

const of = (view: (typeof VIEWS)[number], patch: Partial<BookSettings> = {}): BookSettings => bookSettings(view, patch);

Deno.test('every view passes its own checks', () => {
  for (const v of VIEWS) {
    assertEquals(bookSettings(v, BOOK_VIEWS[v]), BOOK_VIEWS[v]);
    assert(BOOK_VIEWS[v].colormap in COLORMAPS);
    assert(BOOK_VIEWS[v].cols.split(',').every((c) => (BOOK_COLS as readonly string[]).includes(c)));
  }
});

Deno.test('what makes no sense is left as the view has it', () => {
  const junk = { cols: 'price,<b>', row: 4000, group: -1, middle: 'sideways', split: 'yes', bid: 'red', with: 'javascript:alert(1)', window: Number.NaN, every: null, extra: 1 };
  assertEquals(bookSettings('standard', junk), BOOK_VIEWS.standard);
  assertEquals(bookSettings('nothing', 'nothing'), BOOK_VIEWS.basic);
  assertEquals(bookView(undefined), 'basic');
  assertEquals(bookSettings('basic', { cols: 'price,size,price' }).cols, 'price,size');
  assertEquals(bookSettings('basic', { bid: '#aabbcc80', ask: '#AABBCC' }).bid, '#aabbcc80');
});

Deno.test('a change is kept, and forgotten once put back', () => {
  const one = withBook('basic', {}, { row: 30, unit: 'usd' });
  assertEquals(one, { row: 30, unit: 'usd' });
  assertEquals(withBook('basic', one, { row: BOOK_VIEWS.basic.row }), { unit: 'usd' });
  assertEquals(withBook('basic', { ...one, junk: 1 } as never, {}), one);
});

Deno.test('a row spans a round step, a tick where empty rows are passed over', () => {
  assertEquals(bookStep(of('basic', { empty: 'skip' }), 0.1, 48_700), 0.1);
  assertEquals(bookStep(of('basic'), 0.1, 48_700), 5);
  assertEquals(bookStep(of('standard'), 0.1, 48_700), 5);
  assertEquals(bookStep(of('advanced'), 0.1, 48_700), 10);
  assertEquals(bookStep(of('standard', { group: 25 }), 0.1, 48_700), 2.5);
  assertEquals(bookStep(of('standard'), 0.0000001, 0.0123), 0.0000025);
  assertEquals(bookStep(of('standard'), 0, 48_700), 0, 'no step before the tick is known');
  assertEquals([stepDecimals(0.1), stepDecimals(5), stepDecimals(0.00002), stepDecimals(2.5)], [1, 0, 5, 1]);
});

Deno.test('letters fit the row unless a size is chosen', () => {
  assertEquals([12, 20, 40].map((row) => bookText(of('basic', { row }))), [9, 12, 14]);
  assertEquals(bookText(of('basic', { text: 16 })), 16);
  assertEquals(bookText(of('basic', { text: 3 })), 9);
});

Deno.test('columns move and toggle, the price always there', () => {
  assertEquals(movedCol(['price', 'size', 'total'], 'size', -1), ['size', 'price', 'total']);
  assertEquals(movedCol(['price', 'size'], 'size', 1), ['price', 'size']);
  assertEquals(toggledCol(['price', 'size'], 'price'), ['price', 'size']);
  assertEquals(toggledCol(['price', 'size'], 'size'), ['price']);
  assertEquals(toggledCol(['price'], 'delta'), ['price', 'delta']);
});

Deno.test('the numbers stand where the Rust reads them', async () => {
  // Cfg::read in crates/book-wasm/src/view.rs, by place.
  const n = bookNumbers(of('advanced', { group: 0, big: 3, window: 30, unit: 'usd', digits: 2 }), 10);
  assertEquals(n.length, 31);
  assertEquals(n, [10, 0, 20, 0, 2, 0, 1, 2, 1, 1, 1, 0, 0, 0, 3, 0, 30_000, 1, 1, 0.05, 0.005, 70, 0, 0, 1, 1, 1, 1, 1, 1, 1]);
  const rust = await Deno.readTextFile(new URL('../../../crates/book-wasm/src/view.rs', import.meta.url));
  assert(rust.includes(`pub const CFG: usize = ${n.length};`));
});
