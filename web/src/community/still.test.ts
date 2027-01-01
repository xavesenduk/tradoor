// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
/// <reference lib="dom" />
import { assertEquals } from 'jsr:@std/assert@1';
import { boxOf, NO_COINS, paint, pointsOf, sizeOf, type Lines, type Still } from './still.ts';

const text = (align: CanvasTextAlign, baseline: CanvasTextBaseline): Still['texts'][number] => [-1, 100, 50, '1.00', '#ffffff', align, baseline, 20, 0, '#000000', 0];

Deno.test('a text has its box around it wherever it is anchored', () => {
  assertEquals(boxOf(text('left', 'middle'), 40, 2), [100, 36, 40, 28]);
  assertEquals(boxOf(text('center', 'top'), 40, 2), [80, 46, 40, 28]);
  assertEquals(boxOf(text('right', 'bottom'), 40, 1), [60, 28, 40, 24]);
});

Deno.test('a card is asked for in whole pixels of the screen', () => {
  assertEquals(sizeOf(472.5, 264.9, 1, 2), { w: 472, h: 264, dpr: 1 });
  assertEquals(sizeOf(400, 225, 1.25, 2), { w: 500, h: 281, dpr: 1.25 });
  assertEquals(sizeOf(343, 193, 3, 2), { w: 686, h: 386, dpr: 2 });
});

Deno.test('words behind the candles are drawn before them, the others after', () => {
  const drawn: string[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (o, k: string) => (k === 'fill' ? (path: { d: string }) => drawn.push(path.d) : k === 'fillText' ? (t: string) => drawn.push(t) : k in o ? o[k] : () => ({ width: 10 })),
    set: (o, k: string, v) => ((o[k] = v), true),
  });
  const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement;
  const page = globalThis as { Path2D?: unknown };
  const had = page.Path2D;
  page.Path2D = class {
    constructor(readonly d: string) {}
  };
  const word = (t: string): Still['texts'][number] => [-1, 0, 0, t, '#fff', 'left', 'top', 12, 0, 0, 0];
  const card: Still = { w: 10, h: 10, dpr: 1, ground: '#000', clips: [], shapes: [[-1, '#111', 'grid'], [-1, '#222', 'box'], [-1, '#333', 'candles']], texts: [word('SWEEP'), word('64,000')] };
  try {
    paint(canvas, card);
    assertEquals(drawn.splice(0), ['grid', 'box', 'candles', 'SWEEP', '64,000']);
    paint(canvas, { ...card, back: [2, 1] });
    assertEquals(drawn, ['grid', 'box', 'SWEEP', 'candles', '64,000']);
  } finally {
    page.Path2D = had;
  }
});

Deno.test("a line's points are a bar apart, the last where the newest bar stands", () => {
  assertEquals(pointsOf(['#fff', 2, 0, [1000, -15, 5]], [-3, 12, 19, 2]), [[-3, 100], [9, 98.5], [19, 99]]);
  assertEquals(pointsOf(['#fff', 2, 1, [70, 0]], [0, 10, 14, 2]), [[10, 7], [14, 7]], 'listed since');
});

Deno.test('compared coins go over the chart: their pane covered, lines, names and per cents on the scale', () => {
  const drawn: string[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (o, k: string) =>
      k === 'fillRect' ? (x: number, y: number, w: number, h: number) => drawn.push(`box ${[x, y, w, h].join(' ')}`)
      : k === 'fillText' ? (t: string, x: number, y: number) => drawn.push(`${t} ${x} ${y}`)
      : k === 'stroke' ? () => drawn.push(`line ${o.strokeStyle} ${o.lineWidth}`)
      : k in o ? o[k] : () => ({ width: 20, actualBoundingBoxAscent: 8 }),
    set: (o, k: string, v) => ((o[k] = v), true),
  });
  const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement;
  const lines: Lines = { top: 100, bottom: 300, plot: 340, apart: true, grid: '#232823', text: '#777777', decimals: 0, x: [0, 10, 30, 3], paths: [['#ff0000', 2, 0, [2000, 10, 10, 10]]], ticks: [[150, 0.02], [250, -0.02]], names: [[152, 0.018, 'ETH', 0x8a9bf0], [200, 0, 'BTC', 0xf7931a]] };
  const card: Still = { w: 800, h: 640, dpr: 2, ground: '#0f0f0f', clips: [], shapes: [], texts: [], lines };
  paint(canvas, card);
  assertEquals(drawn.splice(0), [
    'box 0 0 800 640',
    'box 0 101 400 199', 'box 0 150 340 0.5', 'box 0 250 340 0.5',
    'line #ff0000 2',
    '−2% 370 254',
    'box 312 145.5 26 13', 'ETH 335 156', 'box 342 145.5 56 13', '+1.8% 370 156',
    'box 312 193.5 26 13', 'BTC 335 204', 'box 342 193.5 56 13', '0.0% 370 204',
  ], 'the figure at 2% makes way for the tag on it');
  // Over the candles: nothing covered, and the scale is theirs.
  paint(canvas, { ...card, lines: { ...lines, apart: false, names: lines.names.slice(0, 1) } });
  assertEquals(drawn.splice(0).slice(1), ['line #ff0000 2', 'box 312 145.5 26 13', 'ETH +1.8% 335 156']);
  paint(canvas, { ...card, lines: { ...lines, paths: [], ticks: [], names: [] } });
  assertEquals(drawn.at(-1), `${NO_COINS} 170 200`);
});
