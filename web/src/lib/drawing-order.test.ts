// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { assertEquals } from 'jsr:@std/assert';
import { painted, type Place, placed, reorder } from './drawing-order.ts';

type D = { id: number; style: Record<string, string | number | boolean> };
const d = (id: number, order?: number, behind = false): D => ({ id, style: { ...(order === undefined ? {} : { order }), ...(behind ? { behind } : {}) } });
const move = (list: D[], changes: Map<number, Place>): D[] => list.map((x) => (changes.has(x.id) ? { ...x, style: placed(x.style, changes.get(x.id)!) } : x));
/** As painted, from the back, the candles where they stand. */
const stack = (list: D[]): string => {
  const all = painted(list);
  return [...all.filter((x) => x.style.behind).map((x) => x.id), '|', ...all.filter((x) => !x.style.behind).map((x) => x.id)].join(' ');
};
const after = (list: D[], id: number, ...moves: Parameters<typeof reorder>[2][]): string => stack(moves.reduce((l, m) => move(l, reorder(l, id, m)), list));

Deno.test('drawings are painted by their order, then as made, those behind the candles first', () => {
  assertEquals(stack([d(1), d(2, -1), d(3), d(4, 2)]), '| 2 1 3 4');
  assertEquals(stack([d(1), d(2, 9, true), d(3, -5), d(4, 2, true)]), '4 2 | 3 1');
});

Deno.test('to the front takes one value, to the back goes under the candles', () => {
  const list = [d(1), d(2), d(3)];
  assertEquals(reorder(list, 1, 'front'), new Map([[1, { order: 1, behind: false }]]));
  assertEquals(after(list, 1, 'front'), '| 2 3 1');
  assertEquals(after(list, 3, 'back'), '3 | 1 2');
  assertEquals(reorder(list, 3, 'front').size, 0, 'already there');
  assertEquals(reorder([d(1), d(2, 0, true)], 2, 'back').size, 0, 'already there');
  // One alone on the chart still has the candles to go under, and to come back over.
  assertEquals(after([d(1)], 1, 'back'), '1 |');
  assertEquals(after([d(1)], 1, 'back', 'front'), '| 1');
  assertEquals(after(list, 1, 'back', 'front'), '| 2 3 1');
});

Deno.test('back over the candles, a style says nothing of having been behind', () => {
  assertEquals(placed({ color: '#fff', behind: true, order: 3 }, { order: 1, behind: false }), { color: '#fff', order: 1 });
});

Deno.test('a step crosses the candles as it does a drawing', () => {
  const list = [d(1), d(2), d(3)];
  assertEquals(after(list, 1, 'backward'), '1 | 2 3');
  assertEquals(after(list, 1, 'backward', 'forward'), '| 1 2 3');
  assertEquals(after(list, 2, 'backward'), '| 2 1 3');
  assertEquals(after(list, 2, 'backward', 'backward'), '2 | 1 3');
  const two = [d(1, 0, true), d(2, 1, true), d(3)];
  assertEquals(after(two, 3, 'backward'), '1 2 3 |');
  assertEquals(after(two, 2, 'forward'), '1 | 2 3');
});

Deno.test('a step among equals numbers them afresh, a step between two orders one value', () => {
  const list = [d(1), d(2), d(3), d(4)];
  assertEquals(after(list, 1, 'forward'), '| 2 1 3 4');
  assertEquals(after(list, 4, 'backward'), '| 1 2 4 3');
  const spaced = [d(1, 0), d(2, 1), d(3, 2)];
  assertEquals(reorder(spaced, 1, 'forward'), new Map([[1, { order: 1.5, behind: false }]]));
  assertEquals(after(spaced, 1, 'forward'), '| 2 1 3');
});

Deno.test('any run of moves leaves what a list of cards moved by hand would', () => {
  const kinds = ['front', 'forward', 'backward', 'back'] as const;
  let seed = 7;
  const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  let list = [1, 2, 3, 4, 5].map((id) => d(id));
  const cards: (number | string)[] = ['|', 1, 2, 3, 4, 5];
  for (let k = 0; k < 2000; k++) {
    const id = 1 + next(5);
    const m = kinds[next(997) % 4]!;
    const from = cards.indexOf(id);
    const to = m === 'front' ? 5 : m === 'back' ? 0 : Math.max(0, Math.min(5, from + (m === 'forward' ? 1 : -1)));
    cards.splice(to, 0, cards.splice(from, 1)[0]!);
    list = move(list, reorder(list, id, m));
    assertEquals(stack(list), cards.join(' '), `after move ${k}, ${id} ${m}`);
  }
});
