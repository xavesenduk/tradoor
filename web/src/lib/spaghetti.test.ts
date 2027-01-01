// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { assert, assertEquals } from 'jsr:@std/assert@1';
import { barNumber, coinName, drawnLines, hueOf, inCommon, lineNames, marketFor, MAX_COMPARED, numbering, quoteName, readCompared, readOwn, starts, viewAfter, viewKey, writeOwn, type Compared, type Lists } from './spaghetti.ts';
import { percent } from './spaghetti-scale.ts';
import cases from './spaghetti-cases.json' with { type: 'json' };

const row = (coins: string, more: Partial<Compared> = {}): Compared => ({ coins, color: null, width: 1, from: 0, names: 10, bold: false, ...more });
const lists = (more: Partial<Lists> = {}): Lists => ({ top: ['BTCUSDT', 'ETHUSDT', '1000PEPEUSDT', 'SOLUSDT'], watchlist: ['bybit-perp:HYPEUSDT'], chart: 'binance-perp:BTCUSDT', own: readOwn(''), ...more });
const names = (rows: Compared[], l = lists()) => drawnLines(rows, l, false).lines.map((x) => x.market);

Deno.test('a set, a list, the watchlist and the chart become markets', () => {
  assertEquals(names([row('top 2')]), ['binance-perp:BTCUSDT', 'binance-perp:ETHUSDT']);
  assertEquals(names([row('btc, PEPE  SOLUSDT,okx-perp:ETHUSDT')]), ['binance-perp:BTCUSDT', 'binance-perp:1000PEPEUSDT', 'binance-perp:SOLUSDT', 'okx-perp:ETHUSDT']);
  assertEquals(names([row('watchlist'), row('chart')]), ['bybit-perp:HYPEUSDT', 'binance-perp:BTCUSDT']);
  assertEquals(names([row('<b>'), row('a:b:c')]), []);
  assertEquals(marketFor('usdt', []), 'binance-perp:USDTUSDT');
});

Deno.test('a market asked for twice is one line, as the last asked', () => {
  const { lines } = drawnLines([row('top 4'), row('chart', { color: 0xff0000, width: 3, bold: true })], lists(), false);
  assertEquals(lines.length, 4);
  assertEquals([lines[0]!.color, lines[0]!.width, lines[0]!.bold], [0xff0000, 3, true]);
});

Deno.test('no more lines than a chart draws', () => {
  const top = Array.from({ length: 400 }, (_, i) => `C${i}USDT`);
  assertEquals(names([row('top 200'), row('SOL')], lists({ top })).length, MAX_COMPARED);
});

Deno.test('a coin the script names in bold stays: not taken off, not left out of a full set, and drawn as it says', () => {
  const btc = row('BTC', { bold: true, color: 0xff8800, width: 2 });
  const own = { add: [], off: ['binance-perp:BTCUSDT', 'binance-perp:ETHUSDT'], marks: {} };
  const { lines } = drawnLines([row('top 4'), btc], lists({ own }), false);
  assertEquals(lines.map((l) => [l.market, l.stays]), [['binance-perp:BTCUSDT', true], ['binance-perp:1000PEPEUSDT', false], ['binance-perp:SOLUSDT', false]]);
  assertEquals([lines[0]!.color, lines[0]!.width, lines[0]!.bold], [0xff8800, 2, true]);
  const top = Array.from({ length: 400 }, (_, i) => `C${i}USDT`);
  const full = drawnLines([row('top 200'), btc], lists({ top }), false).lines;
  assertEquals([full.length, full.some((l) => l.market === 'binance-perp:BTCUSDT')], [MAX_COMPARED, true]);
  // A set in bold is a set all the same, and each of it can go.
  assertEquals(drawnLines([row('chart', { bold: true })], lists({ chart: 'binance-perp:ETHUSDT', own }), false).lines, []);
});

Deno.test("the reader's own choices go over the script's, and come back as they were kept", () => {
  const own = { add: ['okx-perp:ETHUSDT'], off: ['binance-perp:BTCUSDT'], marks: { 'binance-perp:ETHUSDT': { color: 0x00ff7f, bold: true }, 'binance-perp:SOLUSDT': { color: undefined, bold: true } } };
  const back = readOwn(writeOwn(own));
  assertEquals(back.add, own.add);
  assertEquals(back.off, own.off);
  assertEquals([back.marks['binance-perp:ETHUSDT']?.color, back.marks['binance-perp:SOLUSDT']?.bold], [0x00ff7f, true]);
  const { lines } = drawnLines([row('top 4'), row('my list')], lists({ own: back }), false);
  assertEquals(lines.map((l) => l.market), ['binance-perp:ETHUSDT', 'binance-perp:1000PEPEUSDT', 'binance-perp:SOLUSDT', 'okx-perp:ETHUSDT']);
  assertEquals([lines[0]!.color, lines[0]!.width], [0x00ff7f, 2]);
  assertEquals(readOwn('+<script>,x;=nonsense;??').add, []);
});

Deno.test('coins are named without what they are traded in', () => {
  assertEquals(['binance-perp:1000PEPEUSDT', 'binance-perp:1INCHUSDT', 'binance-perp:BTCUSDC', 'hyperliquid-perp:HYPEUSD', 'binance-perp:1000000MOGUSDT'].map(coinName), ['PEPE', '1INCH', 'BTC', 'HYPE', 'MOG']);
});

Deno.test('what a line is priced in is said, and two of one coin are told apart', () => {
  assertEquals(['binance-perp:BTCUSDC', 'okx-perp:SOL-USDT-SWAP', 'hyperliquid-perp:HYPE', 'binance-perp:USDCUSDT', 'x-perp:ABC'].map(quoteName), ['USDC', 'USDT', 'USDC', 'USDT', '']);
  assertEquals(lineNames(['binance-perp:BTCUSDT', 'binance-perp:BTCUSDC', 'binance-perp:ETHUSDT']), ['BTC USDT', 'BTC USDC', 'ETH']);
  assertEquals(lineNames(['binance-perp:BTCUSDT', 'bybit-perp:BTCUSDT']), ['BTC Binance Perp', 'BTC Bybit Perp']);
  assertEquals(inCommon(['binance-perp:BTCUSDT', 'binance-perp:ETHUSDT']), 'USDT · Binance Perp');
  assertEquals(inCommon(['binance-perp:BTCUSDT', 'bybit-perp:ETHUSDC']), 'USDT, USDC');
  assertEquals(inCommon(['x-perp:ABC', 'binance-perp:BTCUSDT']), '');
});

Deno.test('a coin keeps its colour, and the colours differ', () => {
  assertEquals(hueOf('binance-perp:SOLUSDT', false), hueOf('okx-perp:SOLUSDT', false));
  const seen = new Set(Array.from({ length: 100 }, (_, i) => hueOf(`binance-perp:C${i}USDT`, false)));
  assert(seen.size > 90, `${seen.size}`);
});

Deno.test("bars are numbered one after another, as the chart's own open", () => {
  for (const tf of ['1m', '3m', '45m', '2h', '12h', '1d', '3d', '1w', '2w']) {
    const n = numbering(tf)!;
    const t = Date.UTC(2026, 11, 28, 13, 7);
    const b = barNumber(n, t);
    const open = n.origin + b * n.ms;
    assert(open <= t && t < open + n.ms, tf);
    // The same bar told from the shorter ones it is folded from.
    assertEquals(Math.floor((Math.floor(t / n.intervalMs) - n.shift) / n.by), b, tf);
  }
  assertEquals(new Date(numbering('1w')!.origin + barNumber(numbering('1w')!, Date.UTC(2026, 11, 28)) * 604_800_000).getUTCDay(), 1);
  assertEquals(['1M', '30s', '100T', '10R'].map(numbering), [null, null, null, null]);
  assertEquals([numbering('45m')!.interval, numbering('45m')!.by, numbering('1w')!.interval, numbering('1w')!.shift], ['15m', 3, '1d', 4]);
});

Deno.test('the day, the week and the month start where they do', () => {
  const n = numbering('1h')!;
  const [day, week, month] = starts(n, Date.UTC(2026, 11, 30, 5));
  assertEquals([day, week, month].map((b) => new Date(b * n.ms).toISOString().slice(0, 13)), ['2026-12-30T00', '2026-12-28T00', '2026-12-01T00']);
});

Deno.test("a script's rows are read, and per cents written", () => {
  assertEquals(readCompared('pane\t1\ncompare\ttop 50\t-\t15\t1\t12\t0\ncompare\tBTC\t16711680\t30\t0\t0\t1'), [
    { coins: 'top 50', color: null, width: 1.5, from: 1, names: 12, bold: false },
    { coins: 'BTC', color: 0xff0000, width: 3, from: 0, names: 0, bold: true },
  ]);
  assertEquals([percent(0.0324, 1), percent(-0.5, 0), percent(-0.00001, 1)], ['+3.2%', '−50%', '0.0%']);
});

Deno.test('a view told before the frame is drawn moves the lines, and the same one after it draws nothing again', () => {
  const whole = [10, 5, 1000, 2000, 49_300, 48_800, 48_300, 900, 400];
  assertEquals(viewAfter(null, [12, 5, 1100, 2000]), null, 'no width known yet');
  const early = viewAfter(whole, [12, 5, 1100, 2000])!;
  assertEquals(early, [12, 5, 1100, 2000, 49_300, 48_800, 48_300, 900, 400]);
  const after = [12, 5, 1100, 2000, 49_500, 48_900, 48_400, 900, 400];
  assertEquals(viewAfter(early, after), after);
  assertEquals(viewKey(early), viewKey(after), 'only the prices differ');
  assertEquals(viewKey(whole) === viewKey(early), false, 'moved');
  assertEquals(viewKey(after) === viewKey(after.with(7, 880)), false, 'a wider scale');
});

Deno.test("the server's cards and this page draw the same lines: both are held to spaghetti-cases.json", () => {
  for (const c of cases.lines) {
    const top = c.many ? Array.from({ length: c.many }, (_, i) => `C${i}USDT`) : cases.top;
    const rows = c.rows.map(([coins, color, width, from, names, bold]) => ({ coins, color, width, from, names, bold: bold === 1 }) as Compared);
    const got = drawnLines(rows, lists({ top, watchlist: [], chart: c.chart }), false);
    const said = got.lines.map((l) => [l.market, l.color, l.width, l.from, l.bold ? 1 : 0]);
    assertEquals([got.names, said.length, said.slice(0, 12), said.at(-1)], [c.names, c.count, c.first, c.last] as unknown[]);
  }
  for (const m of cases.markets) assertEquals([m[0], coinName(m[0] as string), quoteName(m[0] as string), hueOf(m[0] as string, false)], m);
  assertEquals(lineNames(cases.alike.map((m) => m[0]!)), cases.alike.map((m) => m[1]!));
  for (const [tf, said] of cases.bars as [string, unknown[] | null][]) {
    const n = numbering(tf);
    assertEquals(n && [n.interval, n.by, n.shift, barNumber(n, cases.now), ...starts(n, cases.now)], said as never, tf);
  }
});
