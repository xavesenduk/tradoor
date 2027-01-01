// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * What every venue in the trade worker shares: a hub per venue and network
 * (one socket, the markets, the best bids and asks, however many accounts
 * there are), an account's connection on it, and the guards every order is
 * held to before it is signed.
 */
import type { AccountRef, AccountState, AlgoSpec, AlgoState, Books, FromWorker, FundingPay, Guards, Link, MarketInfo, OpenOrder, OrderRequest, PastOrder, ProtectAsk } from '../protocol';

/** What the worker gives a venue. */
export interface Env {
  say(m: FromWorker): void;
  /** An account's key for one use, wiped by the caller; throws `locked` while the keys are locked. `quiet`: for a
   *  read tradoor makes by itself, which does not count as using them, so the auto-lock still comes. */
  secret(account: string, quiet?: boolean): Promise<Uint8Array | null>;
  /** Notes an order on its way: called again with how it went. `late`: the exchange undid it after taking it, so the page says so aloud. */
  activity(account: string, what: string): (state: 'sent' | 'ok' | 'refused', detail: string, late?: boolean) => void;
  /** The day the exchange stops taking an account's key, where it moved: a key can be renewed there and stay the same. */
  expires?(account: string, until: number): void;
  /** The algorithms the order core runs on an exchange (`of`), each time one of them changes. */
  algos?(of: string, list: AlgoState[]): void;
  /** The headers tradoor's server knows this browser by: for the relay to an exchange's private REST API. */
  auth(): Record<string, string>;
}

export interface Hub {
  markets: Map<string, MarketInfo>;
  books: Books;
  link: Link;
  start(): Promise<void>;
  add(conn: Conn): void;
  remove(id: string): void;
  follow(coins: string[], tickets: { account: string; coin: string }[], ladders: string[]): void;
  /** Coins an algorithm watches, followed beside the panels' own. */
  want(owner: string, coins: string[]): void;
  /** Where its algorithms run here (`ChildConn`): the latest candles, oldest first, with their start, prices and volume in dollars. */
  candles?(coin: string, tf: string, count: number): Promise<Candle[]>;
  /** And the best bid and ask now, asked for when the stream has none yet. */
  best?(coin: string): Promise<{ bid: number; ask: number }>;
  /** On the order core, which runs its own algorithms: one of them stopped, by its id; and all of an account's, or everyone's. */
  algoStop?(id: string): Promise<void>;
  algosOff?(account: string | null): Promise<void>;
  /** On the order core, which protects its accounts from liquidation itself (trade/protect has the others). */
  protect?(ask: ProtectAsk): void;
  close(): void;
}

export interface Conn {
  ref: AccountRef;
  state: AccountState;
  /** Called on the hub's socket opening: subscribe what this account needs. */
  subscribe(): void;
  unsubscribe(): void;
  place(req: OrderRequest): Promise<string | null>;
  cancel(orders: { coin: string; oid: number }[]): Promise<string | null>;
  move(order: OpenOrder, price: number): Promise<string | null>;
  leverage(coin: string, leverage: number, cross: boolean): Promise<string | null>;
  /** The position's take profit or stop (or both): for all of it, replacing the one there; or, with a `share`
   *  under 1, a part of it besides the others (one of each at a time). */
  exits(coin: string, tp: number | null, sl: number | null, share?: number): Promise<string | null>;
  /** USD added to an isolated position's margin; absent where tradoor cannot do it on that exchange. */
  margin?(coin: string, usd: number): Promise<string | null>;
  /** `long`: that side alone, where a coin is held both ways (hedge mode). */
  flatten(coin: string | null, guards: Guards, long?: boolean): Promise<string | null>;
  history(): Promise<PastOrder[]>;
  /** Funding paid and taken since a time, newest first; what the exchange keeps (Bitget 90 days, others more). */
  fundingHistory(since: number): Promise<FundingPay[]>;
  /** An algorithm on the order core, which runs it itself: the reason it may not, or null. Absent, `Runner` runs it (algos.ts). */
  algoStart?(spec: AlgoSpec, guards: Guards): Promise<string | null>;
}

/** One whose algorithms are run here, by `Runner` (algos.ts): training's paper account. */
export interface ChildConn extends Conn {
  /** The smallest step a price may move at that price. */
  tick(coin: string, price: number): number;
  /** An algo's own orders, by tradoor's id for each: placed (several at once), changed, cancelled, and how each stands. */
  childPlace(children: Child[], what: string | null): Promise<string | null>;
  childMove(child: Child, what: string | null): Promise<string | null>;
  /** A move here could add to an order what filled on the way: an algo takes it off and places another instead. */
  readonly childAnew?: boolean;
  childCancel(children: Child[], what: string | null): Promise<string | null>;
  /** `known`: the exchange has shown it at all — open, done, or a fill. An order just placed may not be shown yet. */
  childState(child: Child): ChildNow;
  /**
   * The exchange asked what became of an algo's order, for `childState` to know: `absent`, it has none by that name;
   * `refused`, it would not say; `unanswered`, no word came.
   */
  childLook?(child: Child): Promise<Look>;
  /** A new id for a child order of that coin; `market`, for one to fill at once whatever the price. */
  childId(coin: string, market?: boolean): string;
}

export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  usd: number;
}

export const TF_MS: Record<string, number> = { '1m': 60_000, '5m': 300_000, '15m': 900_000, '30m': 1_800_000, '1h': 3_600_000, '4h': 14_400_000, '1d': 86_400_000 };

/** The panels' coins and the algorithms', followed as one: what `follow` and `want` share. */
export class Follows {
  private last: [string[], { account: string; coin: string }[], string[]] = [[], [], []];
  private wanted = new Map<string, string[]>();
  constructor(private apply: (coins: string[], tickets: { account: string; coin: string }[], ladders: string[]) => void) {}
  panels(coins: string[], tickets: { account: string; coin: string }[], ladders: string[]) {
    this.last = [coins, tickets, ladders];
    this.run();
  }
  want(owner: string, coins: string[]) {
    if (coins.length) this.wanted.set(owner, coins);
    else this.wanted.delete(owner);
    this.run();
  }
  /** The same panels again: for a venue whose list of markets has grown. */
  refresh() {
    this.run();
  }
  private run() {
    const [coins, tickets, ladders] = this.last;
    this.apply([...new Set([...coins, ...[...this.wanted.values()].flat()])], tickets, ladders);
  }
}

export type Look = 'open' | 'over' | 'absent' | 'refused' | 'unanswered';

/** An order an algo places and looks after. */
export interface Child {
  id: string;
  coin: string;
  buy: boolean;
  size: number;
  price: number;
  /** Post-only, resting, or immediate-or-cancel (a market slice when its price is past the book). */
  tif: 'Alo' | 'Gtc' | 'Ioc';
  reduceOnly: boolean;
}

/** What is known of an algo's order. `sure`: not only what has been heard of it so far, but how it ended, or that it is open. */
export interface ChildNow {
  open: boolean;
  remaining: number;
  filled: number;
  avg: number;
  known: boolean;
  sure?: boolean;
}

export const emptyState = (): AccountState => ({ value: 0, marginUsed: 0, notional: 0, withdrawable: 0, positions: [], orders: [], fills: [], assetData: {}, at: 0 });

/**
 * An error that leaves it open whether the exchange took the order: no answer came, or the exchange does not know
 * itself. Such an order is kept and looked for, as one placed, until the account shows it or the wait runs out:
 * sent again unseen, a TWAP slice or a chase's order whose answer was lost could fill twice.
 */
export const unanswered = (no: string): boolean =>
  // Each venue's words for it: the API-key exchanges' "check the order before sending it again", Hyperliquid's socket
  // "No answer … in 10 s" and "The connection closed", a gateway's 5xx ("Hyperliquid answered 502"), the browser's own
  // failed fetch (Chrome "Failed to fetch", Safari "Load failed" and "The network connection was lost", Firefox "NetworkError").
  /check the order before|could not be reached|did not answer|no answer|connection closed|answered 5\d\d|timed? ?out|failed to fetch|load failed|networkerror|network connection/i.test(no);

export const num = (v: unknown): number => (v === null || v === undefined || v === '' ? 0 : Number(v));

/** Why an order may not go, or null: its size, the venue's smallest order, the person's limits. */
export function guard(m: MarketInfo, book: Books[string] | undefined, buy: boolean, size: number, price: number, g: Guards, reduceOnly: boolean): string | null {
  if (!(size > 0)) return `Below ${m.coin}'s smallest size, ${10 ** -m.szDecimals}`;
  if (!(price > 0)) return 'No price to order at';
  const worth = size * price;
  if (!reduceOnly && worth < m.minUsd) return `Worth $${worth.toFixed(2)}: the smallest order here is $${m.minUsd}`;
  if (g.maxUsd > 0 && worth > g.maxUsd) return `Worth $${Math.round(worth).toLocaleString('en-US')}, over your limit of $${g.maxUsd.toLocaleString('en-US')} an order`;
  if (book && book.bid > 0 && book.ask > 0 && g.band > 0) {
    if (buy && price > book.ask * (1 + g.band)) return `A buy ${(g.band * 100).toFixed(1)}% or more over the best ask: refused by your price guard`;
    if (!buy && price < book.bid * (1 - g.band)) return `A sell ${(g.band * 100).toFixed(1)}% or more under the best bid: refused by your price guard`;
  }
  return null;
}

export const SPOT_REDUCE = 'Reduce only is for perpetuals: a spot sell only ever sells what you own';

/** The kill switch pressed after an order was asked for, and before it went out: it stays here. */
export const HALTED = 'Not sent: the kill switch was pressed before it went out';

/**
 * A client order id of tradoor's own: letters and digits, 32 at most, `prefix` before it where an exchange counts a
 * partner by it. A market order's has an x after the mark: it goes as a limit that fills at once or not at all, and the
 * exchange calls it a limit; this is how tradoor knows it again, after a refresh too. No time starts with x before 2051.
 */
export const clientId = (prefix = '', market = false): string => `${prefix}td${market ? 'x' : ''}${Date.now().toString(36)}${crypto.getRandomValues(new Uint32Array(1))[0]!.toString(36)}`;

/** Whether this id is a market order tradoor sent (see clientId). */
export const isMarketId = (id: string | null | undefined): boolean => /^(?:t-|x-\w+?)?td(x?)/.exec(id ?? '')?.[1] === 'x';

/** A trigger's kind: a stop moves against the side it buys or sells, a take profit with it. */
export function tpslOf(buy: boolean, trigger: number, book: Books[string] | undefined): 'tp' | 'sl' {
  const mid = book && book.bid > 0 && book.ask > 0 ? (book.bid + book.ask) / 2 : trigger;
  return buy === trigger >= mid ? 'sl' : 'tp';
}

/** Calls `run` at most every `ms`, the last call always made. */
export function throttle(ms: number, run: () => void): () => void {
  let timer = 0;
  return () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = 0;
      run();
    }, ms) as unknown as number;
  };
}

/** A partial exit's size: `share` of the position, no more than what the other partial exits of its kind leave,
 *  rounded down by `round`. Zero where they already cover it. */
export function partialSize(position: number, share: number, taken: number, round: (size: number) => number): number {
  const left = Math.max(0, Math.abs(position) - taken);
  return Math.max(0, round(Math.min(Math.abs(position) * share, left)));
}

/** A closing order for less than the position: a partial take profit or stop, one of several. */
export const isPartial = (o: { size: number; positionTpsl: boolean }, position: number): boolean => !o.positionTpsl && o.size < Math.abs(position) * 0.999;
