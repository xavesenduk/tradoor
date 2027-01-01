// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The chart's reader of the candles this browser keeps (candle-store), and of a
 * stretch far back, put together of them and of what must still be fetched: a
 * file of its own, loaded by the chart worker the first time a chart goes back
 * past its first bars — every visitor's worker would carry it otherwise.
 *
 * Only what is known to be whole is read from here. A month with a bar missing
 * that the exchange was not asked about again is left to the exchange, as one
 * not kept is, so nothing kept puts a hole in a chart.
 */
import { held, months, monthAfter, monthOf, STORABLE, touch } from './candle-store';
import { full, keepSettings, makeRoom, openMonth, storeMonth } from './candle-keep';
import { gunzip, STEP } from './tdc-write';
import { emptyCols, KEYS } from './cols';
import type { Cols } from './history';

type Decode = (bytes: Uint8Array) => Cols;

/** What a series (history.ts) reads its bars from, for `between`. */
export interface Source {
  key: string;
  /** How long its bars are, and how many the exchange answers at once. */
  ms: number;
  limit: number;
  /** The server's files of it, oldest first, none overlapping another; none where the exchange is asked. */
  files: { firstOpen: number; lastOpen: number; sha256?: string; period: string }[];
  file(i: number): Promise<Cols>;
  /** The exchange's closed bars opening from one time to another. */
  page(start: number, end: number): Promise<Cols>;
  decode: Decode;
}

/** Months read last, unzipped: gone back to, or scrolled on in, one costs nothing. By their key and hash, or key and start. */
const open = new Map<string, Promise<Cols | null>>();
const OPEN = 8;
function once(id: string, get: () => Promise<Cols | null>): Promise<Cols | null> {
  let it = open.get(id);
  open.delete(id);
  it ??= get();
  open.set(id, it);
  const drop = () => open.get(id) === it && open.delete(id);
  // Not there now, it may be soon: kept meanwhile, or the network back.
  it.then((c) => c || drop(), drop);
  if (open.size > OPEN) open.delete(open.keys().next().value!);
  return it;
}

/** When each was last said to be read: the cap goes by days, not by each month scrolled past. */
const said = new Map<string, number>();
function used(key: string): void {
  if (Date.now() - (said.get(key) ?? 0) < 60_000) return;
  said.set(key, Date.now());
  void touch(key);
}

/** One of the server's files as this browser keeps it, if it is that very one: the same hash, unzipped without fault, as many bars as the manifest says. */
async function file(key: string, { period, sha256, rows }: { period: string; sha256?: string; rows: number }, decode: Decode): Promise<Cols | null> {
  const start = Date.parse(period);
  const [r] = sha256 ? await months(key, start, start) : [];
  if (!r || r.sha !== sha256) return null;
  const cols = await gunzip(r.data).then(decode).catch(() => null);
  if (cols?.time.length !== rows) return null;
  used(key);
  return cols;
}

/** A month of the exchange's bars, if it is kept whole. */
const month = (key: string, m: number, decode: Decode): Promise<Cols | null> =>
  once(`${key}|${m}`, async () => {
    const interval = key.split('|')[1]!;
    if (!STORABLE.has(interval)) return null;
    const [r] = await months(key, m, m);
    if (!r || r.sha) return null;
    const cols = await gunzip(r.data).then(decode).catch(() => null);
    // Up to 2026-12-25 a price under 0.0000001 was kept as 0 (tdc-write scaleOf); and no month was looked through for holes till 2026-12-27.
    if (!cols?.time.length || cols.close[0] === 0 || !(r.whole || full(cols.time, m, interval))) return null;
    used(key);
    return cols;
  });

/** Each market's oldest month a chart has fetched only part of so far: the rest comes with its next page. */
const partial = new Map<string, number[][]>();
let saving: Promise<unknown> = Promise.resolve();

/**
 * The bars a chart fetched back from the exchange before `before`, each once,
 * newest first: their whole closed months
 * kept beside the history fill's (fill-worker), where they join what is kept
 * already. A market looked at once opens from this browser next time, instead
 * of being fetched again by the chart, and once more by the fill.
 */
function told(key: string, before: number, cols: Cols): Promise<unknown> {
  const month = openMonth();
  const rows: number[][] = [];
  for (let i = 0; i < cols.time.length && cols.time[i]! < before; i++) {
    if (cols.time[i]! < month) rows.push([cols.time[i]!, cols.open[i]!, cols.high[i]!, cols.low[i]!, cols.close[i]!, cols.volume[i]!, cols.buy[i]!]);
  }
  return (saving = saving.then(() => keepFetched(key, rows)).catch(() => undefined));
}

async function keepFetched(key: string, fetched: number[][]): Promise<void> {
  const interval = key.split('|')[1]!;
  const { on, cap } = await keepSettings();
  if (!on || !STORABLE.has(interval)) return void partial.delete(key);
  const rows = [...fetched, ...(partial.get(key) ?? []).filter((r) => r[0]! > (fetched[fetched.length - 1]?.[0] ?? -Infinity))];
  if (rows.length === 0) return;
  // The oldest month is never taken as whole, even where the chart says the
  // market starts in it: a short page has read as the listing (Bitget's days,
  // 90 to a request). The fill asks again before it says so (fill-month).
  const whole = monthAfter(monthOf(rows[0]![0]!));
  partial.set(key, rows.filter((r) => r[0]! < whole));
  const h = await held(key);
  if (h?.files) return;
  const save = async (m: number) => {
    const bars = rows.filter((r) => r[0]! >= m && r[0]! < monthAfter(m));
    // One bar missing, the exchange's own or a page's that did not come: the fill finds out which, and keeps it.
    return full(bars.map((r) => r[0]!), m, interval) && (await makeRoom(key, bars.length * 10, cap)) && !!(await storeMonth(key, m, bars));
  };
  const end = openMonth();
  // On from what is kept, then back from it: one unbroken run.
  if (h) for (let m = h.to; m < end && m >= whole; m = monthAfter(m)) if (!(await save(m))) return;
  for (let m = monthAfter(h?.from ?? end, -1); m >= whole; m = monthAfter(m, -1)) if (!(await save(m))) return;
}

/** The months kept of `key` before `before`, newest last, enough for `want` bars; `all` when the oldest is the market's listing. Null when none kept reaches back from `before`. */
async function read(key: string, before: number, want: number, decode: Decode): Promise<{ parts: Cols[]; all: boolean } | null> {
  const h = await held(key);
  // Kept, and reaching up to the chart's oldest bar: nothing left between them.
  if (!h || h.files || before > h.to || before <= h.from) return null;
  const parts: Cols[] = [];
  let rows = 0;
  let first = Infinity;
  for (let m = monthOf(before - 1); m >= h.from && rows < want; m = monthAfter(m, -1)) {
    const cols = await month(key, m, decode);
    if (!cols) break;
    parts.unshift(cols);
    rows += cols.time.length;
    first = m;
  }
  return parts.length === 0 ? null : { parts, all: h.listed && first <= h.from };
}

/** The bars of `cols` opening from `from` and before `to`. */
function cut(cols: Cols, from: number, to: number): Cols {
  const { time } = cols;
  let [a, b] = [0, time.length];
  while (a < b && time[a]! < from) a++;
  while (b > a && time[b - 1]! >= to) b--;
  const out = emptyCols();
  for (const k of KEYS) out[k] = cols[k].subarray(a, b);
  return out;
}

/**
 * The closed bars opening from `from` and before `to`, apart from those a chart
 * holds: of the server's files, then of the months this browser keeps, and of
 * the exchange whatever neither has, page beside page. Each is cut to the time
 * it was read for, so where two meet nothing is twice and nothing left out; and
 * one that does not come fails it all, for the chart to stay where it was.
 */
async function between(s: Source, from: number, to: number): Promise<Cols> {
  const { key, ms } = s;
  const parts: Promise<Cols>[] = [];
  let at = from;
  for (const [i, f] of s.files.entries()) {
    if (f.lastOpen < from || f.firstOpen >= to) continue;
    parts.push(once(`${key}|${f.period}|${f.sha256}`, () => s.file(i)).then((c) => cut(c!, from, to)));
    at = f.lastOpen + ms;
  }
  // How far each page goes is known. Each ends on the bar the next begins with, for some send the last bar of a range and some the first.
  const wide = s.limit * ms;
  const page = async (a: number, b: number) => cut(await s.page(a - ms, Math.min(b, a - ms + wide)), a, b);
  const fetched = (a: number, b: number) => {
    const from: number[] = [];
    for (let t = a; t < b; t += wide - ms) from.push(t);
    const ask = (t: number) => page(t, Math.min(b, t + wide - ms));
    parts.push(
      Promise.all(from.map(ask)).then(async (got) => {
        // None in one, though there are before it and after: asked again, before it is taken for the market's own silence.
        const has = got.map((c) => c.time.length > 0);
        for (let i = has.indexOf(true) + 1; i < has.lastIndexOf(true); i++) if (!has[i]) got[i] = await ask(from[i]!);
        return join(got);
      }),
    );
  };
  // Where the exchange is still to be asked from; months kept whole are passed over.
  let since = at;
  if (s.files.length === 0) {
    const kept = await Promise.all(monthsIn(from, Math.min(to, openMonth())).map(async (m) => [m, await month(key, m, s.decode)] as const));
    for (const [m, cols] of kept) {
      if (!cols) continue;
      if (since < m) fetched(since, m);
      parts.push(Promise.resolve(cut(cols, from, to)));
      since = monthAfter(m);
    }
  }
  if (since < to) fetched(since, to);
  return join(await Promise.all(parts));
}

function monthsIn(from: number, to: number): number[] {
  const out: number[] = [];
  for (let m = monthOf(from); m < to; m = monthAfter(m)) out.push(m);
  return out;
}

function join(parts: Cols[]): Cols {
  const out = emptyCols();
  for (const k of KEYS) {
    out[k] = new Float64Array(parts.reduce((n, p) => n + p.time.length, 0));
    let at = 0;
    for (const p of parts) {
      out[k].set(p[k], at);
      at += p.time.length;
    }
  }
  return out;
}

// Bundled as a file of its own (worker.ts), which keeps no exports: the engine finds it here.
export const kept = { read, told, file, between };
(self as unknown as { tradoorKept: typeof kept }).tradoorKept = kept;
