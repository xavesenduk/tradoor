// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The history fill's other half (fill-worker): the months of a market the server
 * keeps no files of, straight from its exchange to this browser, never through
 * the tradoor server: an exchange a page reaches only through the server's
 * relay, or that this network blocks, is not filled. Inside a quarter of what
 * each exchange allows this address (fill-limits), stopping at its first
 * refusal. The months that closed since the last visit come first, then the
 * older ones, newest first, until a month comes back empty: the listing, or as
 * far as the exchange keeps. Each is kept only once whole (fill-month).
 *
 * A file of its own, loaded with the first such market: with every exchange's
 * candle pages in it, it is most of the fill.
 */
import { parseMarket } from '../lib/markets';
import { isBinance, listen, quietUntil, throttled } from '../lib/binance-quiet';
import { pageLimit, RELAYED, rowsIn, type Row } from './exchange-rest';
import { held, keyOf, mark, monthAfter, months } from './candle-store';
import { fullStored, makeRoom, openMonth, storeMonth } from './candle-keep';
import { wholeMonth } from './fill-month';
import { gunzip } from './tdc-write';
import { FillLimits, weightOf } from './fill-limits';
import type { FillState, FillStatus } from './fill-worker';

/** The market in hand, and the fill's own means: whether it is still in hand, its sleep, its word to the page, how it is given up. */
export interface Job {
  market: string;
  interval: string;
  /** Bytes kept at most. */
  cap(): number;
  /** Another market chosen meanwhile, the page out of sight, or the fill off. */
  over(): boolean;
  nap(ms: number): Promise<void>;
  tell(status: FillStatus): void;
  stop(state: FillState | null, host?: string): Error;
}

/** Exchanges whose history pages do not go through a page's own call: Nado's through the relay, Hyperliquid's a POST that keeps only its last 5,000 bars. */
const NOT_FILLED = /^(nado|hyperliquid|index)/;

const limits = new FillLimits();

/** A page of the exchange's, asked from this browser only, inside the fill's share. */
function asker(job: Job, report: (until: number, host: string) => void) {
  return async (url: string): Promise<unknown> => {
    const host = new URL(url).host;
    if (RELAYED.has(host)) throw job.stop('relayed', host);
    for (;;) {
      if (job.over()) throw job.stop(null);
      const quiet = Math.max(quietUntil(host), limits.pausedUntil(host));
      if (quiet) {
        report(quiet, host);
        await job.nap(quiet - Date.now());
        continue;
      }
      const wait = limits.reserve(host, weightOf(url));
      if (wait > 5_000) report(Date.now() + wait, host);
      if (wait > 0) await job.nap(wait);
      if (job.over()) throw job.stop(null);
      let res: Response;
      try {
        res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      } catch {
        throw job.stop('unreachable', host);
      }
      limits.heard(host, res.status, (name) => res.headers.get(name));
      if (res.status === 429 || res.status === 418) {
        // The chart's own calls hear it too (binance-quiet): none asks into a ban.
        if (isBinance(host)) throttled(host, res.status);
        void res.body?.cancel();
        continue;
      }
      if (!res.ok) throw new Error(`${host} answered ${res.status}`);
      return res.json();
    }
  };
}

async function fill(job: Job): Promise<void> {
  const { market, interval, cap, tell } = job;
  const ref = parseMarket(market);
  if (!ref || NOT_FILLED.test(ref.venue)) throw job.stop('relayed');
  const key = keyOf(market, interval);
  /** What is kept of the exchange's own: not what is left of the server's files, which it keeps no longer. */
  const own = async () => {
    const now = await held(key);
    return now?.files ? null : now;
  };
  let h = await own();
  const status = (state: FillState, extra: Partial<FillStatus> = {}) => tell({ market, interval, state, from: h?.from, listed: h?.listed, bytes: h?.bytes, ...extra });
  const ask = asker(job, (until, host) => status('waiting', { until, host }));
  const limit = pageLimit(ref);
  const fetchMonth = (month: number): Promise<Row[]> => {
    status('filling');
    return wholeMonth((length, from, to) => rowsIn(ref, length, { start: from, end: to - 1 }, limit, ask), interval, month, limit);
  };
  const save = async (month: number, rows: Row[]) => {
    if (!(await makeRoom(key, rows.length * 10, cap()))) throw job.stop('full');
    const next = await storeMonth(key, month, rows);
    if (!next) throw job.stop('full');
    h = next;
  };
  const open = openMonth();
  // Kept before a month had to be whole: each is looked through, and one with a bar missing fetched anew.
  if (h && !h.whole) {
    for (let m = monthAfter(h.to, -1); m >= h.from; m = monthAfter(m, -1)) {
      const [r] = await months(key, m, m);
      if (r && (r.whole || fullStored(await gunzip(r.data), m, interval))) continue;
      const rows = await fetchMonth(m);
      if (rows.length > 0) await save(m, rows);
    }
    await mark(key, { whole: true });
  }
  // The months that closed since the last visit. One with no bars at all is a market taken off: nothing after it.
  for (let m = h?.to ?? open; m < open; m = monthAfter(m)) {
    const rows = await fetchMonth(m);
    if (rows.length === 0) break;
    await save(m, rows);
  }
  // Then back, newest first, until a month comes back empty.
  for (;;) {
    // A chart may have kept months meanwhile (kept.ts `told`).
    h = (await own()) ?? h;
    if (h?.listed) break;
    const m = monthAfter(h?.from ?? open, -1);
    const rows = await fetchMonth(m);
    if (rows.length === 0) {
      await mark(key, { listed: true });
      if (h) h = { ...h, listed: true };
      break;
    }
    await save(m, rows);
  }
  status('done');
}

listen();
// Bundled as a file of its own (fill-worker), which keeps no exports: the fill finds it here.
(self as unknown as { tradoorFill: typeof fill }).tradoorFill = fill;
export type Fill = typeof fill;
