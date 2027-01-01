// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
// A position turned round: what goes, in which order, and what it says when half of it does not.
import { assertEquals } from 'jsr:@std/assert@1';
import { DEFAULT_GUARDS, LEFT, type MarketInfo } from './protocol.ts';
import { closedAnyway, turnRound } from './reverse.ts';

const market: MarketInfo = { coin: 'BTC', szDecimals: 4, pxDecimals: 1, maxLeverage: 40, minUsd: 10 };
const book = { bid: 50_000, ask: 50_010 };
const LONG = { coin: 'BTC', size: 0.01, value: 500, entry: 49_000 };

/** What was asked, in its order, and what it said. */
async function run(p: typeof LONG | undefined, more: { market?: MarketInfo; book?: typeof book; guards?: typeof DEFAULT_GUARDS } = {}, close: string | null = null, open: string | null = null) {
  const went: unknown[] = [];
  const no = await turnRound(
    p,
    { market, book, guards: DEFAULT_GUARDS, ...more },
    async () => (went.push('close'), await new Promise((r) => setTimeout(r, 5)), went.push('closed'), close),
    async (req) => (went.push(req), open),
  );
  return { went, no };
}

Deno.test('a long closes first, and as much opens short; a short the other way', async () => {
  assertEquals(await run(LONG), { went: ['close', 'closed', { coin: 'BTC', buy: false, size: 0.01, kind: 'market' }], no: null });
  assertEquals(await run({ ...LONG, size: -0.01, value: -500 }), { went: ['close', 'closed', { coin: 'BTC', buy: true, size: 0.01, kind: 'market' }], no: null });
});

Deno.test('nothing opens where the close did not go through', async () => {
  assertEquals(await run(LONG, {}, 'BTC: 0.004 still open, the book had too little near the price'), { went: ['close', 'closed'], no: 'BTC: 0.004 still open, the book had too little near the price' });
  const left = await run(LONG, {}, `${LEFT}: BTC: refused`);
  assertEquals([left.went, left.no, closedAnyway(left.no!)], [['close', 'closed'], `${LEFT}: BTC: refused. Nothing was opened the other way`, true]);
});

Deno.test('what would refuse the order that opens is said before anything closes', async () => {
  const over = await run(LONG, { guards: { ...DEFAULT_GUARDS, maxUsd: 400 } });
  assertEquals(over, { went: [], no: 'Worth $500, over your limit of $400 an order' });
  assertEquals((await run({ ...LONG, size: 0.0001 })).went, [], 'under the smallest order in dollars');
  assertEquals(await run({ ...LONG, size: 0.00004 }), { went: [], no: "Below BTC's smallest size, 0.0001" });
  assertEquals((await run({ ...LONG, value: 380 }, { book: undefined, guards: { ...DEFAULT_GUARDS, maxUsd: 400 } })).no, null, 'with no book, by what it is worth');
  assertEquals((await run(undefined)).went, []);
  assertEquals((await run({ ...LONG, size: 0 })).went, []);
});

Deno.test('a fraction the exchange does not take opens cut down, never up', async () => {
  assertEquals((await run({ ...LONG, size: -0.01239 })).went[2], { coin: 'BTC', buy: true, size: 0.0123, kind: 'market' });
});

Deno.test('closed and not opened says so, and one never answered is not called unopened', async () => {
  const no = await run(LONG, {}, null, 'Not enough margin');
  assertEquals([no.no, closedAnyway(no.no!)], ['Closed, but nothing opened the other way: Not enough margin', true]);
  const lost = await run(LONG, {}, null, 'No answer from Bybit: check the order before sending it again');
  assertEquals([lost.no, closedAnyway(lost.no!)], ['Closed, but it is not known whether the other side opened: No answer from Bybit: check the order before sending it again', true]);
});
