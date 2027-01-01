// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { assertEquals } from 'jsr:@std/assert@1';
import { coarseFor, stitch } from './book-deep.ts';

Deno.test('the coarsest rounding whose steps make up the rows', () => {
  assertEquals(coarseFor(48_700, 100), { nSigFigs: 3 });
  assertEquals(coarseFor(48_700, 10), { nSigFigs: 4 });
  assertEquals(coarseFor(48_700, 25), { nSigFigs: 5, mantissa: 5 }, 'tens do not make 25');
  assertEquals(coarseFor(48_700, 5), { nSigFigs: 5, mantissa: 5 });
  assertEquals(coarseFor(48_700, 2), { nSigFigs: 5, mantissa: 2 });
  assertEquals(coarseFor(48_700, 1), null);
  assertEquals(coarseFor(0.012345, 0.0001), { nSigFigs: 3 });
  assertEquals(coarseFor(0, 1), null);
});

Deno.test('a coarser picture goes on where the nearer one ends, nothing counted twice', () => {
  const near: [number, number][] = [[99, 1], [98, 2], [97, 3]];
  assertEquals(stitch(near, [[90, 10], [80, 20]], true), [[99, 1], [98, 2], [97, 3], [90, 4], [80, 20]]);
  assertEquals(stitch([[101, 1], [102, 2]], [[110, 5], [120, 7]], false), [[101, 1], [102, 2], [110, 2], [120, 7]]);
  assertEquals(stitch(near, [], true), near);
  assertEquals(stitch([], [[90, 1]], true), [[90, 1]]);
  assertEquals(stitch(near, [[98, 9]], true), near);
});
