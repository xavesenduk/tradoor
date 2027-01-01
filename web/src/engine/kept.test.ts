// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
/// <reference lib="dom" />
/**
 * The candles kept in this browser: a month kept is the exchange's month to the
 * last bar, whatever its answers left out on the way, and a chart taken about
 * anywhere gets every bar there is once, from here or from the exchange. A
 * pretend exchange with halts of its own and answers that go wrong, and a
 * pretend database; nothing here touches a network.
 */
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { fakeDatabase } from './idb-pretend.ts';
import { decode_partition, initSync } from '../wasm/pkg/tradoor_wasm.js';
import type { Cols } from './history.ts';
import type { Row } from './exchange-rest.ts';
import { dice, market, MONTH, sameTimes, times } from './candles-pretend.ts';
import type { Source } from './kept.ts';

initSync({ module: await Deno.readFile(new URL('../wasm/pkg/tradoor_wasm_bg.wasm', import.meta.url)) });
(globalThis as unknown as { self: unknown }).self = globalThis;
const wipe = fakeDatabase();
const { wholeMonth } = await import('./fill-month.ts');
const { full, fullStored, holes, makeRoom, storeMonth } = await import('./candle-keep.ts');
const { allHeld, forget, held, keep, mark, monthAfter, monthOf, months, prune, touch } = await import('./candle-store.ts');
const { encodeTdc, gzip, gunzip, STEP } = await import('./tdc-write.ts');
const { kept } = await import('./kept.ts');

const decode = (b: Uint8Array) => decode_partition(b) as unknown as Cols;
const DAY = 864e5;
const HOUR = 3_600e3;
const colsOf = (rows: Row[]): Cols => {
  const col = (k: number) => Float64Array.from(rows, (r) => r[k]!);
  return { time: col(0), open: col(1), high: col(2), low: col(3), close: col(4), volume: col(5), buy: col(6) };
};
const same = (got: Cols, rows: Row[], what: string) => {
  sameTimes(got.time, times(rows), what);
  const want = colsOf(rows);
  for (const k of ['open', 'high', 'low', 'close', 'volume', 'buy'] as const) for (let i = 0; i < rows.length; i++) assert(Math.abs(got[k][i]! - want[k][i]!) < 1e-9, `${what}: ${k} of bar ${i}`);
};

Deno.test('holes are found wherever they are, and a day opening at another hour is none', () => {
  const at = (...t: number[]) => t.map((x) => x * HOUR);
  assertEquals(holes(at(0, 1, 2, 3), 0, 4 * HOUR, HOUR), []);
  assertEquals(holes(at(1, 3), 0, 6 * HOUR, HOUR), [at(0, 1), at(2, 3), at(4, 6)]);
  assertEquals(holes([], 0, 6 * HOUR, HOUR), [at(0, 6)]);
  const days = Array.from({ length: 31 }, (_, i) => MONTH + 16 * HOUR + i * DAY);
  assertEquals(full(days, MONTH, '1d'), true);
  assertEquals(full(days.slice(1), MONTH, '1d'), false);
  assertEquals(full(days.slice(0, -1), MONTH, '1d'), false);
  assertEquals(full(days.filter((_, i) => i !== 9), MONTH, '1d'), false);
});

Deno.test('a month as it is stored says whether it is full without its bars being read', async () => {
  const all = market(9e5, 0, Infinity).rows(MONTH, monthAfter(MONTH));
  const stored = async (rows: Row[]) => fullStored(await gunzip(await gzip(encodeTdc('15m', colsOf(rows))!)), MONTH, '15m');
  assertEquals(await stored(all), true);
  for (const gone of [0, 1, 1_500, all.length - 1]) assertEquals(await stored(all.filter((_, i) => i !== gone)), false, `without bar ${gone}`);
});

const KEY = 'pretend-perp:X|15m';
const MS = STEP['15m']!;
const rowsOf = (m: ReturnType<typeof market>, month: number) => m.rows(month, monthAfter(month)) as number[][];

/** What a chart reads far back from, on a pretend exchange whose requests are counted. */
function source(m: ReturnType<typeof market>, over: Partial<Source> = {}) {
  const asked: [number, number][] = [];
  const s: Source = { key: KEY, ms: MS, limit: 200, files: [], decode, file: () => Promise.reject(new Error('no files')), page: (a, b) => (asked.push([a, b]), Promise.resolve(colsOf(m.rows(a, b + 1).slice(-200)))), ...over };
  return { s, asked };
}

Deno.test('a jump into months kept asks the exchange nothing, and gives every bar', async () => {
  wipe();
  const m = market(MS, 0, Infinity);
  for (const by of [0, -1, -2]) assert(await storeMonth(KEY, monthAfter(MONTH, by), rowsOf(m, monthAfter(MONTH, by))));
  const { s, asked } = source(m);
  for (const [a, b] of [[MONTH - 9 * DAY, MONTH + 9 * DAY], [MONTH, monthAfter(MONTH)], [MONTH + 3 * MS, MONTH + 4 * MS], [monthAfter(MONTH, -2), monthAfter(MONTH)]] as const) same(await kept.between(s, a, b), m.rows(a, b), 'kept');
  assertEquals(asked, []);
});

Deno.test('jumps back and forth between what is kept, what is not and what was kept with a hole: no bar missing, none twice', async () => {
  let local = 0;
  for (let seed = 1; seed <= 60; seed++) {
    wipe();
    const random = dice(seed * 104_729);
    const halt = MONTH - 40 * DAY + random() * 60 * DAY;
    const m = market(MS, monthAfter(MONTH, -5) + 3 * DAY, Infinity, (t) => t >= halt && t < halt + random() * 0 + 2 * DAY);
    const page = (i: string, a: number, b: number) => Promise.resolve(m.page(i, a, b));
    const key = `pretend-perp:S${seed}|15m`;
    const { s, asked } = source(m, { key });
    for (let step = 0; step < 14; step++) {
      const roll = random();
      const mo = monthAfter(MONTH, -Math.floor(random() * 5));
      if (roll < 0.25) {
        // The fill, going on from what is kept.
        const h = await held(key);
        const next = h ? monthAfter(h.from, -1) : MONTH;
        const rows = await wholeMonth(page, '15m', next, 200);
        if (rows.length > 0) await storeMonth(key, next, rows as number[][]);
      } else if (roll < 0.4) {
        // A page of a chart's own that never came: seen by it, and not kept.
        const rows = m.rows(mo, monthAfter(mo, 2)).filter((r) => r[0]! < mo + 5 * DAY || r[0]! >= mo + 6 * DAY);
        await kept.told(key, Infinity, colsOf(rows));
      } else if (roll < 0.5) {
        // Kept by an older version, with bars missing it does not know of.
        const rows = rowsOf(m, mo).filter((_, i) => i < 700 || i > 720);
        await keep({ key, month: mo, data: await gzip(encodeTdc('15m', colsOf(rows))!) }, monthAfter(mo));
      }
      const a = monthAfter(MONTH, -5) + Math.floor((random() * 150 * DAY) / MS) * MS;
      const b = a + Math.ceil(random() * 2_300) * MS;
      const before = asked.length;
      same(await kept.between(s, a, b), m.rows(a, b), `seed ${seed}, step ${step}`);
      if (asked.length === before) local++;
    }
    // Whatever was marked as whole is so.
    for (const h of await allHeld()) for (let x = h.from; x < h.to; x = monthAfter(x)) {
      const [r] = await months(h.key, x, x);
      if (r?.whole) same(decode(await gunzip(r.data)), m.rows(x, monthAfter(x)), `seed ${seed}, kept`);
    }
  }
  assert(local > 60, `${local} jumps from this browser alone`);
});

Deno.test('an answer with nothing amid others with bars is asked for again; one that fails fails the jump', async () => {
  wipe();
  const m = market(MS, 0, Infinity);
  const { s } = source(m);
  let n = 0;
  const flaky = { ...s, page: (a: number, b: number) => (++n === 3 ? Promise.resolve(colsOf([])) : s.page(a, b)) };
  same(await kept.between(flaky, MONTH, MONTH + 1_500 * MS), m.rows(MONTH, MONTH + 1_500 * MS), 'asked again');
  n = 0;
  await assertRejects(() => kept.between({ ...s, page: (a, b) => (++n === 3 ? Promise.reject(new Error('offline')) : s.page(a, b)) }, MONTH, MONTH + 1_500 * MS));
});

Deno.test('scrolled back, a chart stops reading at a month kept with a hole, and at one not there', async () => {
  wipe();
  const m = market(MS, 0, Infinity);
  const [a, b, c] = [MONTH, monthAfter(MONTH, -1), monthAfter(MONTH, -2)];
  await storeMonth(KEY, a, rowsOf(m, a));
  await keep({ key: KEY, month: b, data: await gzip(encodeTdc('15m', colsOf(rowsOf(m, b).toSpliced(900, 5)))!) }, a);
  await storeMonth(KEY, c, rowsOf(m, c));
  await mark(KEY, { listed: true });
  const got = await kept.read(KEY, monthAfter(a), 1e9, decode);
  assertEquals([got?.parts.length, got?.all, got?.parts[0]!.time[0]], [1, false, a]);
  assertEquals(await kept.read(KEY, a, 1e9, decode), null, 'the holed month is the exchange\'s to tell');
  assertEquals((await kept.read(KEY, b, 1e9, decode))?.all, true);
});

Deno.test('what a chart fetched is kept from what is kept already on, and only whole months', async () => {
  wipe();
  const now = monthOf(Date.now());
  const m = market(MS, 0, Date.now());
  const before = [monthAfter(now, -1), monthAfter(now, -2), monthAfter(now, -3)] as const;
  await kept.told(KEY, Infinity, colsOf(m.rows(before[1] - 3 * DAY, Date.now())));
  assertEquals([(await held(KEY))?.from, (await held(KEY))?.to], [before[1], now], 'the oldest, a part of it, waits');
  await kept.told(KEY, before[1] - 3 * DAY, colsOf(m.rows(before[2] - DAY, before[1] - 3 * DAY)));
  assertEquals((await held(KEY))?.from, before[2], 'and is joined of the two');
  same(decode(await gunzip((await months(KEY, before[2], before[2]))[0]!.data)), m.rows(before[2], before[1]), 'joined');
});

Deno.test('a month that does not join on to those kept is not kept beside them', async () => {
  wipe();
  const m = market(MS, 0, Infinity);
  assert(await storeMonth(KEY, MONTH, rowsOf(m, MONTH)));
  assertEquals(await storeMonth(KEY, monthAfter(MONTH, -2), rowsOf(m, monthAfter(MONTH, -2))), null);
  assertEquals([(await held(KEY))!.from, (await months(KEY, 0, Infinity)).length], [MONTH, 1]);
  // The same month again is counted once.
  const { bytes } = (await held(KEY))!;
  await storeMonth(KEY, MONTH, rowsOf(m, MONTH));
  assertEquals((await held(KEY))!.bytes, bytes);
});

Deno.test("the server's files are read only as the manifest names them: another hash, a damaged one or a count that differs is fetched", async () => {
  wipe();
  const m = market(6e4 * 60, 0, Infinity);
  const key = 'pretend-perp:F|1h';
  const [y, mo] = [Date.UTC(2024, 0, 1), Date.UTC(2025, 0, 1)];
  const year = m.rows(y, mo);
  const month = m.rows(mo, monthAfter(mo));
  const put = async (rows: Row[], start: number, to: number, sha: string) => {
    const data = await gzip(encodeTdc('1h', colsOf(rows))!);
    assert(await keep({ key, month: start, data, sha }, to));
    return data;
  };
  await put(year, y, mo, 'aa');
  const data = await put(month, mo, monthAfter(mo), 'bb');
  same((await kept.file(key, { period: '2024', sha256: 'aa', rows: year.length }, decode))!, year, 'a year');
  same((await kept.file(key, { period: '2025-01', sha256: 'bb', rows: month.length }, decode))!, month, 'a month');
  assertEquals(await kept.file(key, { period: '2025-01', sha256: 'cc', rows: month.length }, decode), null, 'rebuilt since');
  assertEquals(await kept.file(key, { period: '2025-01', sha256: 'bb', rows: month.length + 1 }, decode), null, 'not as many bars');
  assertEquals(await kept.file(key, { period: '2025-02', sha256: 'bb', rows: 1 }, decode), null, 'not kept');
  assertEquals(await kept.read(key, monthAfter(mo), 1e9, decode), null, 'and never as an exchange\'s months');
  const bad = data.slice();
  bad[bad.length >> 1] = bad[bad.length >> 1]! ^ 0xff;
  await keep({ key, month: mo, data: bad, sha: 'bb' }, monthAfter(mo));
  assertEquals(await kept.file(key, { period: '2025-01', sha256: 'bb', rows: month.length }, decode), null, 'damaged');
  // The year's file took the place of its months.
  const { bytes } = (await held(key))!;
  await prune(key, new Set([y]));
  assertEquals([Object.keys((await held(key))!.files!), (await months(key, 0, Infinity)).length, (await held(key))!.bytes], [[String(y)], 1, bytes - bad.length]);
});

Deno.test("a market the server came to keep loses what was fetched of it, and the other way round", async () => {
  wipe();
  const m = market(MS, 0, Infinity);
  await storeMonth(KEY, MONTH, rowsOf(m, MONTH));
  await keep({ key: KEY, month: monthAfter(MONTH, -9), data: new Uint8Array(9), sha: 'aa' }, monthAfter(MONTH, -8));
  assertEquals([(await months(KEY, 0, Infinity)).length, (await held(KEY))!.bytes, (await held(KEY))!.from], [1, 9, monthAfter(MONTH, -9)]);
  await storeMonth(KEY, MONTH, rowsOf(m, MONTH));
  assertEquals([(await months(KEY, 0, Infinity)).length, (await held(KEY))!.files, (await held(KEY))!.from], [1, undefined, MONTH]);
});

Deno.test('room is made by the length read longest ago, never by another of the market being kept', async () => {
  wipe();
  const m = market(MS, 0, Infinity);
  for (const key of ['v:A|15m', 'v:B|15m', 'v:B|30m']) await storeMonth(key, MONTH, key.endsWith('30m') ? market(2 * MS, 0, Infinity).rows(MONTH, monthAfter(MONTH)) : rowsOf(m, MONTH));
  await new Promise((r) => setTimeout(r, 3));
  await touch('v:A|15m');
  const total = (await allHeld()).reduce((n, h) => n + h.bytes, 0);
  assertEquals(await makeRoom('v:B|15m', 1, total), true);
  assertEquals((await allHeld()).map((h) => h.key).sort(), ['v:A|15m', 'v:B|15m']);
  assertEquals((await months('v:B|15m', 0, Infinity)).length, 1, 'what is being kept is all there');
  await forget('v:B');
  assertEquals((await allHeld()).map((h) => h.key), ['v:A|15m']);
  await touch('v:B|15m');
  assertEquals((await allHeld()).length, 1, 'read a moment ago, a deleted one is not brought back');
});
