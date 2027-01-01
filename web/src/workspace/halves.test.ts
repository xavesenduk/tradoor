// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { assertEquals } from 'jsr:@std/assert@1';
import { follows, halvesOf, holdMiddle, keptShare, pickHalf, shareAt, type Halves } from './halves.ts';
import type { PanelType } from './model.ts';

const panels = (...list: [string, PanelType][]) => Object.fromEntries(list.map(([id, type]) => [id, { id, type }]));
const ALL = panels(['c1', 'chart'], ['tape', 'tape'], ['c2', 'chart'], ['dom', 'dom']);

Deno.test('the halves kept are shown, a chart or any panel', () => {
  assertEquals(halvesOf('c1,c2', ALL), ['c1', 'c2']);
  assertEquals(halvesOf('tape,c2', ALL), ['tape', 'c2']);
  assertEquals(halvesOf('c2,dom', ALL), ['c2', 'dom']);
  assertEquals(halvesOf('', ALL), null);
  assertEquals(halvesOf(null, ALL), null);
});

Deno.test('a panel that is gone gives its half to a chart, and one is always a chart', () => {
  assertEquals(halvesOf('gone,c1', ALL), ['c2', 'c1']);
  assertEquals(halvesOf('tape,gone', ALL), ['tape', 'c1']);
  assertEquals(halvesOf('gone,tape', ALL), ['c1', 'tape']);
  assertEquals(halvesOf('tape,dom', ALL), ['tape', 'c1']);
  assertEquals(halvesOf('c1,c1', ALL), ['c1', 'c2']);
  assertEquals(halvesOf('c1,gone', panels(['c1', 'chart'])), null);
  assertEquals(halvesOf('tape,gone', panels(['tape', 'tape'])), null);
});

Deno.test('picking: into its half, places changed, or the only chart moved over', () => {
  assertEquals(pickHalf(['c1', 'c2'], 0, 'tape', ALL), ['tape', 'c2']);
  assertEquals(pickHalf(['c1', 'c2'], 1, 'tape', ALL), ['c1', 'tape']);
  assertEquals(pickHalf(['tape', 'c2'], 0, 'c2', ALL), ['c2', 'tape']);
  assertEquals(pickHalf(['tape', 'c2'], 1, 'tape', ALL), ['c2', 'tape']);
  assertEquals(pickHalf(['tape', 'c2'], 1, 'dom', ALL), ['c2', 'dom']);
  assertEquals(pickHalf(['tape', 'c2'], 0, 'dom', ALL), ['dom', 'c2']);
  assertEquals(pickHalf(['tape', 'c2'], 0, 'tape', ALL), ['tape', 'c2']);
});

Deno.test('whatever is picked, the halves differ, show it, and hold a chart', () => {
  const ids = Object.keys(ALL);
  const seen = new Set<string>(['c1,c2']);
  for (const key of seen) {
    const now = key.split(',') as unknown as Halves;
    for (const at of [0, 1] as const) {
      for (const id of ids) {
        const next = pickHalf(now, at, id, ALL);
        assertEquals(next[at], id);
        assertEquals(next[0] === next[1], false);
        assertEquals(next.some((p) => ALL[p]!.type === 'chart'), true);
        assertEquals(halvesOf(next.join(','), ALL), next, 'kept as picked');
        seen.add(next.join(','));
      }
    }
  }
});

Deno.test('the panel goes to the chart’s ticker, the chart only to one just picked in the panel', () => {
  const at = (chartMarket: string, panelMarket: string, panel = 'tape') => ({ chart: 'c1', panel, chartMarket, panelMarket });
  assertEquals(follows(at('BTC', 'BTC'), null), null);
  assertEquals(follows(at('BTC', 'ETH'), null), 'panel');
  assertEquals(follows(at('ETH', 'BTC'), at('BTC', 'BTC')), 'panel');
  assertEquals(follows(at('BTC', 'ETH'), at('BTC', 'BTC')), 'chart');
  assertEquals(follows(at('BTC', 'ETH', 'dom'), at('BTC', 'BTC')), 'panel', 'another panel put there');
});

Deno.test('a drag holds in the middle, and only there', () => {
  assertEquals([0.481, 0.5, 0.519].map(holdMiddle), [0.5, 0.5, 0.5]);
  assertEquals([0.08, 0.34, 0.479, 0.521, 0.86].map(holdMiddle), [0.08, 0.34, 0.479, 0.521, 0.86]);
});

Deno.test('the divider leaves both halves usable and settles in the middle', () => {
  assertEquals(shareAt(400, 800), 0.5);
  assertEquals(shareAt(410, 800), 0.5);
  assertEquals(shareAt(240, 800), 0.3);
  assertEquals(shareAt(-50, 800), 0.12);
  assertEquals(shareAt(900, 800), 0.88);
  assertEquals(shareAt(0, 100), 0.4);
  assertEquals(keptShare(null), 0.5);
  assertEquals(keptShare('0.3'), 0.3);
  assertEquals(keptShare('x'), 0.5);
  assertEquals(keptShare('0'), 0.5);
});
