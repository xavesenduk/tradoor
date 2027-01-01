// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Aggregated open interest for a chart that shows it: the server's summed
 * candles, fetched when the chart or the study's venues change and topped up
 * every half minute. The engine folds the steps into the chart's bars.
 */

/** The server's venues, in the order the study's `venues` bits count them. */
export const OI_VENUES = ['binance-usdt', 'bybit-usdt', 'okx-usdt', 'deribit-usd', 'hyperliquid-usd', 'binance-usd', 'bybit-usd', 'okx-usd', 'blofin-usdt', 'binance-usdc', 'bybit-usdc', 'bitfinex-usdt', 'kraken-usd', 'htx-usdt', 'htx-usd', 'gate-usdt', 'bitget-usdt', 'bitget-usdc'] as const;
/** Those every total is made of, the server's `OiVenue::TOTAL`: Binance, Bybit, OKX, Hyperliquid, Gate and Bitget. The rest can be ticked. */
export const OI_ALL = 0x386f7;
/** All there were when a study was saved with them all (8, 9, 12, then 15) is that total now. */
export const oiBits = (bits: number): number => ([255, 511, 4095, 32767].includes(bits) ? OI_ALL : bits);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const REFRESH_MS = 30_000;
/** How far back to ask (the server keeps closed days for good), and the most steps it answers with. */
const KEPT_MS = 20 * 365 * 24 * HOUR;
const MAX_STEPS = 19_000;

const FIELDS = ['time', 'open', 'high', 'low', 'close'] as const;
type Fields<T> = Record<(typeof FIELDS)[number], T>;
export type OiSteps = Fields<Float64Array>;
type Response = Fields<number[]>;

const each = <T>(of: (field: (typeof FIELDS)[number]) => T) => Object.fromEntries(FIELDS.map((f) => [f, of(f)])) as Fields<T>;

/** The `oi` study's venue bits, or null when the chart does not show it. */
export function oiVenues(studies: string): number | null {
  for (const token of studies.split(',')) {
    const [kind, venues] = token.trim().split(':');
    // Every venue there was when it was saved with them all (the first 8, then 9, then 12) is every venue now.
    if (kind === 'oi') return oiBits(Number(venues ?? OI_ALL)) || OI_ALL;
  }
  return null;
}

/** The coin behind a symbol: `BTCUSDT` → `BTC`, `1000PEPEUSDT` → `1000PEPE`. */
export function coinOf(symbol: string): string {
  return symbol.replace(/(USDT|USDC|FDUSD|BUSD|USD)$/, '') || symbol;
}

/** Steps as long as a bar up to an hour; an hour divides every longer bar. */
export function stepFor(barMs: number): number {
  if (barMs >= 24 * HOUR) return 24 * HOUR;
  for (const step of [MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE]) if (barMs <= step) return step;
  return HOUR;
}

export class OpenInterestFeed {
  private key = '';
  private steps: Response = each(() => []);
  private timer: ReturnType<typeof setInterval> | undefined;
  private request = 0;

  constructor(private readonly apply: (steps: OiSteps) => void) {}

  /** Follow `coin` from `firstBar` on, or stop when `venues` is null. */
  follow(coin: string, barMs: number, firstBar: number, venues: number | null): void {
    if (venues === null || !Number.isFinite(firstBar)) {
      this.stop();
      return;
    }
    const step = stepFor(barMs);
    // Floored to the hour, so the moving edge of what is kept does not refetch every refold.
    const edge = Math.max(Date.now() - KEPT_MS, Date.now() - step * MAX_STEPS);
    const from = Math.max(firstBar, Math.ceil(edge / HOUR) * HOUR);
    // Hyperliquid's gold is traded on trade.xyz, which is Hyperliquid too and has no box of its own.
    const list = OI_VENUES.filter((_, i) => venues & (1 << i)).join().replace('hyperliquid-usd', '$&,hyperliquid-xyz');
    const key = `${coin}|${step}|${list}|${Math.floor(from / step)}`;
    if (key === this.key) return;
    this.stop();
    this.key = key;
    const query = (since: number) => `/api/open-interest?coin=${encodeURIComponent(coin)}&step=${step}&from=${since}&venues=${list}`;
    const load = async (since: number, tail: boolean) => {
      const req = ++this.request;
      try {
        const res = await fetch(query(since));
        if (!res.ok || req !== this.request || key !== this.key) return;
        const got = (await res.json()) as Response;
        this.steps = tail ? merge(this.steps, got) : got;
        this.apply(each((f) => Float64Array.from(this.steps[f])));
      } catch {
        // The server away: the study keeps what it had and tries again next time.
      }
    };
    void load(from, false);
    this.timer = setInterval(() => {
      const t = this.steps.time;
      // From the newest step: it is still filling.
      void load(t.length > 0 ? t[t.length - 1]! : from, t.length > 0);
    }, REFRESH_MS);
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.key = '';
    this.request += 1;
    this.steps = each(() => []);
  }
}

/** `newer` replaces `older` from its first step on. */
export function merge(older: Response, newer: Response): Response {
  if (newer.time.length === 0) return older;
  const cut = older.time.findIndex((t) => t >= newer.time[0]!);
  const keep = cut === -1 ? older.time.length : cut;
  return each((f) => [...older[f].slice(0, keep), ...newer[f]]);
}
