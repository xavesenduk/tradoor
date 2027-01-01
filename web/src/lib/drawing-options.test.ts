// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { assert, assertEquals } from 'jsr:@std/assert';
import { parseLevels, recolored } from './drawing-options.ts';

Deno.test('a fib recoloured takes its levels with it, and keeps which are on', () => {
  for (const kind of ['fib', 'fibext']) {
    const out = recolored(kind, { width: 1 }, '#e91e63');
    const levels = parseLevels(out.levels, kind);
    assertEquals(out.color, '#e91e63');
    assert(levels.every((l) => l.color === '#e91e63'), 'the hidden ones too, for when they are shown');
    assertEquals(levels.filter((l) => l.on).map((l) => l.value), [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]);
  }
});

Deno.test('levels set by hand keep their value and line style', () => {
  const [first, second] = parseLevels(recolored('fib', { levels: '0.3,1,#f23645,dashed|0.7,0,#4caf50,dotted' }, '#2962ff').levels, 'fib');
  assertEquals(first, { value: 0.3, on: true, color: '#2962ff', dash: 'dashed' });
  assertEquals(second, { value: 0.7, on: false, color: '#2962ff', dash: 'dotted' });
});

Deno.test('a fib channel follows too, any other drawing changes its colour alone', () => {
  assertEquals(recolored('channel', { tool: 'fibchannel', levels: '0,1,,solid|0.5,1,,solid' }, '#089981'), { color: '#089981', levels: '0,1,#089981,solid|0.5,1,#089981,solid' });
  assertEquals(recolored('channel', {}, '#089981'), { color: '#089981' });
  assertEquals(recolored('trendline', { width: 2 }, '#089981'), { color: '#089981' });
});
