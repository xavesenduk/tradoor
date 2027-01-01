// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A trading account's fills as round trips: a position from flat back to
 * flat, or still open. Pure, for the journal sync.
 */
import { isExit, isSpot, type AccountRef, type AccountState, type Fill } from './protocol';

export interface Trip {
  source: string;
  /** What it went by before its account's own number was known: the API key, of which each device may have another. */
  was?: string;
  market: string;
  side: 'long' | 'short';
  entry: number;
  qty: number;
  openedAt: number;
  exit?: number;
  closedAt?: number;
  fees: number;
  leverage: number;
  /** The exchange's ids of the fills that opened it: the same on every device and under every API key, so the server knows it for one trade. */
  opens: string[];
  /** Coins in and out as the exchange filled them, one row a minute and a kind: the journal's fills. */
  fills: TripFill[];
  /** The position's take profit and stop while it is open, as set on the exchange. */
  stop?: number;
  target?: number;
}

/** In at the entry or added; out at a gain on the average entry (take) or at a loss (cut). */
export interface TripFill {
  kind: 'entry' | 'add' | 'take' | 'cut';
  price: number;
  qty: number;
  at: number;
}

/** A trip's fills kept at most: past it, the oldest rows of a kind merge (a long TWAP). */
const MAX_FILLS = 100;

/** The fills of a trip's first second name it, this many at most: a market order is filled in pieces. Every one of the
 *  moment it opened, too: of an order that turned a position round, which piece reached flat goes by the order they were heard in. */
const OPENS = 40;
const OPENING_MS = 1_000;

const EPS = 1e-9;

/**
 * What was held before each fill, by its id, as last worked out: a coin's, and in hedge mode a side's. It is over and
 * done, so where it comes out otherwise the next time, a fill or the position is still on its way.
 */
export interface Before {
  held: Map<string, Map<string, number>>;
  /** Some coin came out otherwise this time, and its trades were left out. */
  doubt: boolean;
}
export const newBefore = (): Before => ({ held: new Map(), doubt: false });

/** Takes this for what was held before each fill, unless it is not what it was before: then false. */
function stands(b: Before, key: string, fills: Fill[], now: number, trust: boolean): boolean {
  const asc = inOrder(fills);
  let pos = startOf(asc, now);
  const at = new Map<string, number>();
  for (const f of asc) {
    if (f.xid) at.set(f.xid, pos);
    pos += signed(f);
  }
  const was = b.held.get(key);
  const known = was && [...at].find(([id]) => was.has(id));
  if (known && !trust && Math.abs(was!.get(known[0])! - known[1]) > 1e-6 * Math.max(1, Math.abs(known[1]))) {
    b.doubt = true;
    return false;
  }
  b.held.set(key, at);
  return true;
}

/**
 * An account's trades for the journal, each named by the account, the coin and when it opened: the same on every
 * device the account is on, so one opened on a laptop and closed on a phone is one trade. With `before`, a coin that is
 * no longer what it was there is left out until it is again, or until `trust`: it has stood so for a while.
 */
export function tradesOf(a: AccountRef, s: AccountState, marketOf: (coin: string) => string | null, before?: Before, trust = false): Trip[] {
  if (before) before.doubt = false;
  const coins = new Set([...s.fills.map((f) => f.coin), ...s.positions.filter((p) => p.size !== 0).map((p) => p.coin)]);
  const name = (who: string, coin: string) => `${a.venue}:${a.network}:${who.toLowerCase()}${a.accountIndex ? `#${a.accountIndex}` : ''}:${coin}`;
  const out: Trip[] = [];
  for (const coin of coins) {
    const market = marketOf(coin);
    if (!market) continue;
    const fills = s.fills.filter((f) => f.coin === coin);
    const held = s.positions.filter((x) => x.coin === coin && x.size !== 0);
    const of = (list: Fill[], p?: { size: number; leverage: number }, side = '') =>
      before && !stands(before, coin + side, list, p?.size ?? 0, trust) ? [] : tripsOf(list, p?.size ?? 0, name(s.uid || a.owner, coin), market, p?.leverage || 1);
    // A long and a short held apart are two positions, each with its own fills: netted, neither is right.
    const trips = s.twoSided && !isSpot(coin)
      ? (['Long', 'Short'] as const).flatMap((side) => of(fills.filter((f) => f.dir.endsWith(side)), held.find((p) => p.size > 0 === (side === 'Long')), side))
      : of(fills, held[0]);
    if (s.uid) for (const t of trips) t.was = `${name(a.owner, coin)}:${t.openedAt}`;
    // The one still open carries the take profit and stop set on it now; the server keeps the last once it closes.
    for (const live of trips.filter((t) => t.closedAt === undefined)) {
      const exits = s.orders.filter((o) => o.coin === coin && isExit(o) && o.trigger !== null && (!s.twoSided || o.buy === (live.side === 'short')));
      live.target = exits.find((o) => /take profit/i.test(o.kind))?.trigger ?? undefined;
      live.stop = exits.find((o) => /stop/i.test(o.kind))?.trigger ?? undefined;
    }
    out.push(...trips);
  }
  return out;
}

/**
 * One coin's fills as round trips. `now` is the position held now (signed):
 * what the fills start from is worked back from it, and fills before the
 * first time it is flat are left out — their trade began before the history
 * reaches, and its entry cannot be known.
 *
 * The two come apart for a moment: a device may be told the position is closed
 * before the fill that closed it, or a piece of an order after the rest. Worked
 * back from that, the fill that closed the trade before would open one the other
 * way that never was, so none is told until the two agree (`agree`).
 */
export function tripsOf(fills: Fill[], now: number, key: string, market: string, leverage: number): Trip[] {
  let asc = inOrder(fills);
  let pos = startOf(asc, now);
  const out: Trip[] = [];
  let open: { side: 'long' | 'short'; cost: number; qty: number; exitCost: number; exitQty: number; fees: number; at: number; opens: string[]; fills: TripFill[] } | null = null;
  /** A row of the trip's fills, merged into the last one of its kind in the same minute. */
  const note = (kind: TripFill['kind'], price: number, qty: number, at: number) => {
    const list = open!.fills;
    const last = list[list.length - 1];
    if (last && last.kind === kind && Math.floor(last.at / 60_000) === Math.floor(at / 60_000)) {
      last.price = (last.price * last.qty + price * qty) / (last.qty + qty);
      last.qty += qty;
    } else list.push({ kind, price, qty, at });
  };
  const tol = (x: number) => Math.abs(x) < EPS * Math.max(1, Math.abs(now));
  if (!agree(asc, pos, tol)) {
    // Told in the one moment, an order that turns a position round closes before it opens, whichever was heard first.
    const opens = (f: Fill) => +f.dir.startsWith('Open');
    asc = asc.sort((a, b) => a.time - b.time || opens(a) - opens(b) || a.tid - b.tid);
    if (!agree(asc, pos, tol)) return [];
  }
  for (const f of asc) {
    const s = signed(f);
    if (open === null && !tol(pos)) {
      // Still in a trade from before the history: wait for flat.
      pos += s;
      continue;
    }
    let left = Math.abs(s);
    let fee = f.fee;
    while (left > EPS) {
      if (open === null) {
        open = { side: s > 0 ? 'long' : 'short', cost: 0, qty: 0, exitCost: 0, exitQty: 0, fees: 0, at: f.time, opens: asc.filter((x) => x.xid && x.time === f.time && x.buy === f.buy).map((x) => x.xid!), fills: [] };
      }
      const adds = (open.side === 'long') === s > 0;
      if (adds) {
        // The entry is its first minute's buys (a market order fills in pieces); later ones are adds.
        const opening = open.fills.every((x) => x.kind === 'entry') && Math.floor(f.time / 60_000) === Math.floor(open.at / 60_000);
        note(opening ? 'entry' : 'add', f.price, left, f.time);
        if (f.xid && f.time - open.at <= OPENING_MS) open.opens.push(f.xid);
        open.cost += f.price * left;
        open.qty += left;
        open.fees += fee;
        pos += open.side === 'long' ? left : -left;
        left = 0;
      } else {
        // Takes off what is held; past flat, the rest opens the other way.
        const held = Math.abs(pos);
        const take = Math.min(left, held);
        const share = left > 0 ? take / left : 1;
        const avg = open.cost / open.qty;
        note((f.price - avg) * (open.side === 'long' ? 1 : -1) >= 0 ? 'take' : 'cut', f.price, take, f.time);
        open.exitCost += f.price * take;
        open.exitQty += take;
        open.fees += fee * share;
        fee *= 1 - share;
        pos += open.side === 'long' ? -take : take;
        left -= take;
        if (tol(pos)) {
          out.push({ source: `${key}:${open.at}`, market, side: open.side, entry: open.cost / open.qty, qty: open.qty, openedAt: open.at, exit: open.exitCost / open.exitQty, closedAt: f.time, fees: open.fees, leverage, opens: named(open.opens), fills: capped(open.fills) });
          pos = 0;
          open = null;
        }
      }
    }
  }
  if (open && open.qty > EPS) out.push({ source: `${key}:${open.at}`, market, side: open.side, entry: open.cost / open.qty, qty: open.qty, openedAt: open.at, fees: open.fees, leverage, opens: named(open.opens), fills: capped(open.fills) });
  return out;
}

/** Whether each fill did what the exchange says it did, from what was held before the first: none opens a long while a
 *  short is held, none closes what is not there. One only called a buy or a sell says nothing. */
function agree(asc: Fill[], before: number, none: (x: number) => boolean): boolean {
  let pos = before;
  for (const f of asc) {
    const [, does, side] = /^(Open|Close) (Long|Short)$/.exec(f.dir) ?? [];
    const held = side === 'Short' ? -pos : pos;
    if (does && (does === 'Open' ? held < 0 && !none(held) : held < 0 || none(held))) return false;
    pos += signed(f);
  }
  return true;
}

/** The same few of them on every device, whatever order its fills came in. */
const named = (ids: string[]): string[] => [...new Set(ids)].sort().slice(0, OPENS);

const signed = (f: Fill): number => (f.buy ? f.size : -f.size);
const inOrder = (fills: Fill[]): Fill[] => [...fills].sort((a, b) => a.time - b.time || a.tid - b.tid);

/** What was held before the first of these fills, worked back from what is held now. Spot is never short: nothing, or
 *  what it has sold of more than it bought. */
function startOf(asc: Fill[], now: number): number {
  if (!isSpot(asc[0]?.coin ?? '')) return now - asc.reduce((s, f) => s + signed(f), 0);
  let [run, low] = [0, 0];
  for (const f of asc) low = Math.min(low, (run += signed(f)));
  return -low;
}

/** At most MAX_FILLS rows where it can: neighbours of a kind merged, oldest first, till it fits. Rows that
 *  alternate kinds stay apart, every one, so the trip's totals hold. */
function capped(list: TripFill[]): TripFill[] {
  const out = list.map((f) => ({ ...f }));
  for (let i = 0; out.length > MAX_FILLS && i < out.length - 1; ) {
    const [a, b] = [out[i]!, out[i + 1]!];
    if (a.kind === b.kind || (a.kind === 'entry' && b.kind === 'add')) {
      a.price = (a.price * a.qty + b.price * b.qty) / (a.qty + b.qty);
      a.qty += b.qty;
      out.splice(i + 1, 1);
    } else i++;
  }
  return out;
}
