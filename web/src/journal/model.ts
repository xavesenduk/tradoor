// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The trading journal's trades and what they add up to — the figures of
 * rsalianto's journal (components/apps/trading-journal/types.ts), over trades
 * the server keeps: every long or short position drawn on a chart, and those
 * added by hand. Price decides how each went until a status is set by hand.
 */
import { ApiError, isSignedOut, json } from '../lib/api';
import { authHeaders, SIGNED_OUT, startOver } from '../lib/owner';
import { symbolOf } from '../lib/markets';
import { read } from '../lib/read';
import { dateOf, instant, timeZone, wall } from './clock';
import { sessionOf } from './sessions';

export type Side = 'long' | 'short';
export type Status = 'planned' | 'open' | 'win' | 'loss' | 'closed' | 'breakeven' | 'cancelled';

/** Part taken off on the way to the target, part cut on the way to the stop, or more added. */
export type LegKind = 'take' | 'cut' | 'add';

/** A level drawn with a position: its price and the share of the entry's size it moves (half is 0.5). */
export interface Leg {
  kind: LegKind;
  price: number;
  share: number;
}

/** Coins into or out of a trade: at its entry, a leg, the stop, the target, or by hand. */
export interface Fill {
  kind: 'entry' | 'add' | 'take' | 'cut' | 'stop' | 'target' | 'hand';
  price: number;
  qty: number;
  at: number;
  /** The leg it filled, by its place in `legs`. */
  leg?: number;
}

export interface Trade {
  id: number;
  /** The position drawing it follows; null once that is deleted, or for one added by hand. */
  drawingId: number | null;
  /** Whether the server reads this market's minutes, so price can decide the trade. */
  tracked: boolean;
  market: string;
  side: Side;
  timeframe: string;
  startAt: number;
  entry: number;
  stop: number;
  target: number;
  /** What the position risks, in the quote. */
  risk: number;
  /** The coins its entry buys. */
  qty: number;
  /** Its margin is what those coins are worth at the entry, over this. */
  leverage: number;
  /** Synced from a trading account, `venue:network`; what the exchange filled, with no stop or target of its own. */
  synced?: string | null;
  status: Status;
  openedAt: number | null;
  closedAt: number | null;
  exit: number | null;
  fees: number;
  /** Price decides the status; false once one was set by hand. */
  auto: boolean;
  strategy: string;
  notes: string;
  /** How it was taken: ids of `TAGS`. */
  tags: string[];
  createdAt: number;
  updatedAt: number;
  legs: Leg[];
  /** What price, or the hand, has filled so far; empty for a trade that kept none. */
  fills: Fill[];
}

export interface Review {
  week: string;
  answers: Partial<Record<AnswerKey, string>>;
  savedAt: number;
}

export interface NewTrade {
  market: string;
  side: Side;
  entry: number;
  /** Neither has to be set: price then does not follow it, and it stays open until closed by hand. */
  stop?: number;
  target?: number;
  qty?: number;
  leverage?: number;
  startAt?: number;
  status?: Status;
  exit?: number;
  closedAt?: number;
  /** Each step by hand, the entry first: in at more than one price, out in parts. It says how the trade stands. */
  fills?: Fill[];
  /** The steps still planned: parts out before the stop or the target, more in between them. */
  legs?: Leg[];
  fees?: number;
  strategy?: string;
  notes?: string;
  tags?: string[];
}

export type TradePatch = Partial<Pick<Trade, 'strategy' | 'notes' | 'tags' | 'fees' | 'qty' | 'leverage' | 'entry' | 'stop' | 'target'>> & { status?: 'open' | 'closed' | 'breakeven' | 'cancelled'; exit?: number; closedAt?: number; auto?: true; fills?: Fill[]; legs?: Leg[] };

/** The list last read, and the tag the server gave it. */
let held: { tag: string; trades: Trade[] } | null = null;

/** Every trade, newest first: the array read last time while none has changed
 *  (the server answers the tag it gave 304), so nothing is drawn again. */
async function trades(): Promise<Trade[]> {
  const headers = authHeaders();
  if (held) headers['if-none-match'] = held.tag;
  const res = await read('/api/journal', headers).catch(() => {
    throw new ApiError(0, 'the tradoor server is not reachable');
  });
  if (res.status === 304 && held) return held.trades;
  const body = (await res.json().catch(() => null)) as { trades?: Trade[]; error?: unknown } | null;
  if (isSignedOut(res.status, body)) startOver(SIGNED_OUT);
  if (!res.ok || !body?.trades) throw new ApiError(res.status, typeof body?.error === 'string' ? body.error : res.status >= 500 ? 'the tradoor server is not reachable' : `request failed (${res.status})`);
  const tag = res.headers.get('etag');
  held = tag ? { tag, trades: body.trades } : null;
  return body.trades;
}

export const journalApi = {
  trades,
  create: (t: NewTrade) => json<{ trade: Trade }>('/api/journal', { method: 'POST', body: t }).then((r) => r.trade),
  update: (id: number, patch: TradePatch) => json<{ trade: Trade }>(`/api/journal/${id}`, { method: 'PATCH', body: patch }).then((r) => r.trade),
  remove: (id: number) => json<{ id: number }>(`/api/journal/${id}`, { method: 'DELETE' }),
  /** Trades chosen together, all of them gone for good or none. */
  removeMany: (ids: number[]) => json<{ ids: number[] }>('/api/journal/delete', { method: 'POST', body: { ids } }),
  /** Every trade the exchanges' fills wrote, gone and left out from then on. */
  removeSynced: () => json<{ deleted: number }>('/api/journal/synced', { method: 'DELETE' }),
  reviews: () => json<{ reviews: Review[] }>('/api/journal/reviews').then((r) => r.reviews),
  saveReview: (week: string, answers: Review['answers']) => json<{ week: string; savedAt: number }>(`/api/journal/reviews/${week}`, { method: 'PUT', body: { answers } }),
};

// ---------------------------------------------------------------- one trade

/** Whether the server reads this market's minutes, so price can decide a trade on it: bins/server journal, `tracked`. */
export const tracked = (market: string): boolean => /^(binance|bybit|hyperliquid|okx|bitget)-/.test(market);

const DONE: ReadonlySet<Status> = new Set(['win', 'loss', 'closed', 'breakeven']);
/** Played out, with an exit to weigh it by. */
export const isClosed = (t: Trade): boolean => DONE.has(t.status) && t.exit !== null;
export const isLive = (t: Trade): boolean => t.status === 'planned' || t.status === 'open';
const way = (t: Pick<Trade, 'side'>): number => (t.side === 'long' ? 1 : -1);

/** A trade's coins in and out: what is held, at what average entry, and what those out made. */
export interface Book {
  bought: number;
  sold: number;
  held: number;
  /** Of every coin that went in, the later ones too. */
  avgEntry: number;
  /** Of the coins held now: more put in moves it, some taken out does not. */
  at: number;
  /** What the coins out made, each against what was held as it went: more put in later never changes it. */
  realized: number;
  /** The same for each fill, null for one in. */
  made: (number | null)[];
}

export function book(t: Pick<Trade, 'side' | 'fills'>): Book {
  let bought = 0;
  let cost = 0;
  let sold = 0;
  let at = 0;
  let realized = 0;
  const made = t.fills.map((f) => {
    if (f.kind === 'entry' || f.kind === 'add') {
      const held = Math.max(0, bought - sold);
      at = held + f.qty > 0 ? (at * held + f.price * f.qty) / (held + f.qty) : 0;
      bought += f.qty;
      cost += f.price * f.qty;
      return null;
    }
    const v = (f.price - at) * f.qty * (t.side === 'long' ? 1 : -1);
    sold += f.qty;
    realized += v;
    return v;
  });
  return { bought, sold, held: Math.max(0, bought - sold), avgEntry: bought > 0 ? cost / bought : 0, at, realized, made };
}

/** Where it stands in: the average entry once an add has filled, else the entry. */
export const entryOf = (t: Pick<Trade, 'side' | 'entry' | 'fills'>): number => (t.fills.some((f) => f.kind === 'add') ? book(t).avgEntry : t.entry);

/** Every coin it bought, adds too; its entry's size where it kept no fills. */
export const sizeOf = (t: Pick<Trade, 'side' | 'qty' | 'fills'>): number => (t.fills.length > 0 ? book(t).bought : t.qty);

/** What all that was put in took up, before leverage. */
export const marginOf = (t: Trade): number => (sizeOf(t) * entryOf(t)) / (t.leverage > 0 ? t.leverage : 1);

/** What the trade made, in the quote, fees off; null until it is closed. From its fills, or a
 *  trade that kept none, from its exit. */
export function pnl(t: Trade): number | null {
  if (!isClosed(t)) return null;
  if (t.fills.some((f) => f.kind !== 'entry' && f.kind !== 'add')) return book(t).realized - t.fees;
  return (t.exit! - t.entry) * way(t) * t.qty - t.fees;
}

/** How a trade stands, for its colour: won, lost, even, or still to play out. */
export type Outcome = 'win' | 'loss' | 'even' | 'open' | 'planned' | 'cancelled';

/** Even is by hand, or a result no bigger than the trade's own fees, either way: out where it went in, it is
 *  down by those and nothing else. The one rule for its colour, the win rate and every other sum. */
export function outcome(t: Trade): Outcome {
  if (t.status === 'planned' || t.status === 'open' || t.status === 'cancelled') return t.status;
  const p = pnl(t);
  return t.status === 'breakeven' || p === null || Math.abs(p) <= Math.abs(t.fees) ? 'even' : p > 0 ? 'win' : 'loss';
}

/** What it made in units of what it risked. */
export function rMultiple(t: Trade): number | null {
  const p = pnl(t);
  return p === null || !(t.risk > 0) ? null : p / t.risk;
}

/** The reward the plan aims for over what it risks. */
export const plannedRR = (t: Trade): number => Math.abs(t.target - t.entry) / Math.abs(t.entry - t.stop);

/** What it makes now, at `price`, while open: what was taken off, and what is held. */
export function openPnl(t: Trade, price: number): number {
  if (t.fills.length === 0) return (price - t.entry) * way(t) * t.qty;
  const b = book(t);
  return b.realized + (price - b.at) * way(t) * b.held;
}

/** When it counts: closed, else opened, else drawn. */
export const when = (t: Trade): number => t.closedAt ?? t.openedAt ?? t.startAt;

/** How long it was held, or has been so far; null where it never went in, or nothing says when it came out. */
export function heldFor(t: Pick<Trade, 'status' | 'openedAt' | 'closedAt'>, now: number): number | null {
  if (t.openedAt === null || t.status === 'planned' || t.status === 'cancelled') return null;
  const until = t.status === 'open' ? now : t.closedAt;
  return until === null ? null : Math.max(0, until - t.openedAt);
}

/** Holds as the figures group them, the shortest first. */
const HOLDS: readonly (readonly [number, string])[] = [
  [5 * 60_000, 'Under 5 min'],
  [30 * 60_000, '5 to 30 min'],
  [2 * 3_600_000, '30 min to 2 h'],
  [8 * 3_600_000, '2 to 8 h'],
  [24 * 3_600_000, '8 to 24 h'],
  [7 * 86_400_000, '1 to 7 days'],
  [Infinity, 'Over a week'],
];
export const holdOf = (t: Pick<Trade, 'status' | 'openedAt' | 'closedAt'>): string => {
  const ms = t.status === 'open' ? null : heldFor(t, 0);
  return ms === null ? '' : HOLDS.find(([most]) => ms < most)![1];
};
/** A hold's place among them. */
export const holdRank = (key: string): number => HOLDS.findIndex(([, label]) => label === key);

/** A stop or a target of its own: one not set sits at the entry. */
export const hasStop = (t: Pick<Trade, 'entry' | 'stop'>): boolean => t.stop !== t.entry;
export const hasTarget = (t: Pick<Trade, 'entry' | 'target'>): boolean => t.target !== t.entry;

// ---------------------------------------------------------------- filling one in

/** How a trade was taken, a tap each: by the plan, or what slipped. */
export const TAGS: { id: string; label: string; tip: string }[] = [
  { id: 'plan', label: 'By the plan', tip: 'Taken, held and closed as planned, whatever it made' },
  { id: 'fomo', label: 'FOMO', tip: 'Chased a move already on its way' },
  { id: 'revenge', label: 'Revenge', tip: 'Taken to win back a loss' },
  { id: 'size', label: 'Too big', tip: 'More size than the plan allows' },
  { id: 'early', label: 'In too early', tip: 'Entered before the signal' },
  { id: 'late', label: 'In too late', tip: 'Entered after the good price was gone' },
  { id: 'stop', label: 'Moved the stop', tip: 'Gave it more room once it went wrong' },
  { id: 'cut', label: 'Out too early', tip: 'Closed before the target or the stop, for no reason in the plan' },
  { id: 'held', label: 'Held too long', tip: 'Stayed past where the plan said to go' },
];
export const PLAN = 'plan';
export const tagLabel = (id: string): string => TAGS.find((t) => t.id === id)?.label ?? id;

/** A tag tapped: on or off. By the plan and a slip do not go together, so one takes the other's place. */
export function tapTag(tags: readonly string[], id: string): string[] {
  if (tags.includes(id)) return tags.filter((t) => t !== id);
  return id === PLAN ? [PLAN] : [...tags.filter((t) => t !== PLAN), id];
}

/** What is still to be said of a closed trade, the first to ask first: why it was taken, how it was traded, what came of it. */
export type Missing = 'setup' | 'how' | 'note';
export function missing(t: Trade): Missing[] {
  if (!isClosed(t)) return [];
  return ([['setup', t.strategy === ''], ['how', t.tags.length === 0], ['note', t.notes.trim() === '']] as const).flatMap(([m, not]) => (not ? [m] : []));
}
/** Over, and not yet said why it was taken or how. A note alone may be left out, or the count of these would never end. */
export const toFill = (t: Trade): boolean => missing(t).some((m) => m !== 'note');

/** The trades of one row, or one day, of the figures: what a press there lists. */
export interface Focus {
  by: 'pair' | 'side' | 'strategy' | 'hold' | 'in' | 'out' | 'weekday' | 'tag' | 'day';
  value: string;
}
export const NO_STRATEGY = 'No strategy';
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const KEYS: Record<Exclude<Focus['by'], 'tag'>, (t: Trade) => string> = {
  pair: (t) => symbolOf(t.market),
  side: (t) => (t.side === 'long' ? 'Long' : 'Short'),
  strategy: (t) => t.strategy || NO_STRATEGY,
  hold: holdOf,
  // The session it was entered in, and the one it was closed in; none where nothing says when.
  in: (t) => (t.openedAt === null || t.status === 'planned' ? '' : sessionOf(t.openedAt)),
  out: (t) => (isClosed(t) && t.closedAt !== null ? sessionOf(t.closedAt) : ''),
  // Of the day it closed, as the calendar counts it.
  weekday: (t) => (isClosed(t) ? WEEKDAYS[(wall(when(t)).getUTCDay() + 6) % 7]! : ''),
  day: (t) => (isClosed(t) ? localDay(when(t)) : ''),
};
export const inFocus = (t: Trade, f: Focus): boolean => (f.by === 'tag' ? t.tags.includes(f.value) : KEYS[f.by](t) === f.value);

/** The strategies as the form offers them: the known ones, then the reader's own, the most used first in each. */
export function strategiesOf(trades: readonly Trade[], known: readonly string[], own = 6): { known: string[]; own: string[] } {
  const uses = new Map<string, number>();
  for (const t of trades) if (t.strategy) uses.set(t.strategy, (uses.get(t.strategy) ?? 0) + 1);
  const most = (a: string, b: string) => (uses.get(b) ?? 0) - (uses.get(a) ?? 0);
  return { known: [...known].sort(most), own: [...uses.keys()].filter((s) => !known.includes(s)).sort(most).slice(0, own) };
}

// ---------------------------------------------------------------- many trades

export interface Stats {
  total: number;
  closed: number;
  wins: number;
  losses: number;
  breakEven: number;
  open: number;
  planned: number;
  longs: number;
  shorts: number;
  totalPnl: number;
  totalR: number;
  avgR: number;
  /** Closed trades with a stop, so an R: the ones the two above speak of. */
  withR: number;
  winRate: number;
  grossProfit: number;
  grossLoss: number;
  avgWin: number;
  avgLoss: number;
  expectancy: number;
  /** Null while nothing has lost: there is no ratio to speak of. */
  profitFactor: number | null;
  best: number;
  worst: number;
  maxDrawdown: number;
  streak: number;
  streakKind: 'win' | 'loss' | null;
  /** From opened to closed, on average, in ms: of all of them, of those won, and of those lost. */
  avgHold: number | null;
  avgHoldWin: number | null;
  avgHoldLoss: number | null;
  /** The trades that made and lost the most; null while none has. */
  bestTrade: Trade | null;
  worstTrade: Trade | null;
  /** Paid on all of them, the open ones too. */
  fees: number;
}

export function stats(trades: readonly Trade[]): Stats {
  const closed = trades.filter(isClosed);
  const pnls = closed.map((t) => pnl(t)!);
  const [won, lost] = [closed.filter((t) => outcome(t) === 'win'), closed.filter((t) => outcome(t) === 'loss')];
  const [wins, losses] = [won.map((t) => pnl(t)!), lost.map((t) => pnl(t)!)];
  const rs = closed.map(rMultiple).filter((r): r is number => r !== null);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const grossProfit = sum(wins);
  const grossLoss = Math.abs(sum(losses));
  const totalPnl = sum(pnls);
  // The equity curve in the order trades closed: its deepest fall from a high.
  const byClose = [...closed].sort((a, b) => when(a) - when(b));
  let running = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const t of byClose) {
    running += pnl(t)!;
    peak = Math.max(peak, running);
    maxDrawdown = Math.max(maxDrawdown, peak - running);
  }
  // The current run of wins or losses, back from the latest close.
  let streak = 0;
  let streakKind: 'win' | 'loss' | null = null;
  for (let i = byClose.length - 1; i >= 0; i--) {
    const kind = outcome(byClose[i]!);
    if ((kind !== 'win' && kind !== 'loss') || (streakKind !== null && kind !== streakKind)) break;
    streakKind = kind;
    streak++;
  }
  const holding = (of: Trade[]): number | null => {
    const held = of.map((t) => heldFor(t, 0)).filter((ms): ms is number => ms !== null);
    return held.length > 0 ? sum(held) / held.length : null;
  };
  const most = (of: Trade[], dir: 1 | -1): Trade | null => of.reduce<Trade | null>((top, t) => (pnl(t)! * dir > (top ? pnl(top)! * dir : 0) ? t : top), null);
  return {
    total: trades.length,
    closed: closed.length,
    wins: wins.length,
    losses: losses.length,
    breakEven: closed.length - wins.length - losses.length,
    open: trades.filter((t) => t.status === 'open').length,
    planned: trades.filter((t) => t.status === 'planned').length,
    longs: trades.filter((t) => t.side === 'long').length,
    shorts: trades.filter((t) => t.side === 'short').length,
    totalPnl,
    totalR: sum(rs),
    avgR: rs.length > 0 ? sum(rs) / rs.length : 0,
    withR: rs.length,
    winRate: closed.length > 0 ? (wins.length / closed.length) * 100 : 0,
    grossProfit,
    grossLoss,
    avgWin: wins.length > 0 ? grossProfit / wins.length : 0,
    avgLoss: losses.length > 0 ? grossLoss / losses.length : 0,
    expectancy: closed.length > 0 ? totalPnl / closed.length : 0,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null,
    best: pnls.length > 0 ? Math.max(...pnls) : 0,
    worst: pnls.length > 0 ? Math.min(...pnls) : 0,
    maxDrawdown,
    streak,
    streakKind,
    avgHold: holding(closed),
    avgHoldWin: holding(won),
    avgHoldLoss: holding(lost),
    bestTrade: most(won, 1),
    worstTrade: most(lost, -1),
    fees: sum(trades.map((t) => t.fees)),
  };
}

export interface Group {
  key: string;
  trades: number;
  wins: number;
  winRate: number;
  pnl: number;
  totalR: number;
}

/** Closed trades by some key of theirs — the pair, the side, the strategy — the most made first. */
export function groupBy(trades: readonly Trade[], key: (t: Trade) => string): Group[] {
  const out = new Map<string, Group>();
  for (const t of trades.filter(isClosed)) {
    const k = key(t) || '—';
    const g = out.get(k) ?? { key: k, trades: 0, wins: 0, winRate: 0, pnl: 0, totalR: 0 };
    g.trades++;
    g.pnl += pnl(t)!;
    g.totalR += rMultiple(t) ?? 0;
    if (outcome(t) === 'win') g.wins++;
    out.set(k, g);
  }
  return [...out.values()].map((g) => ({ ...g, winRate: (g.wins / g.trades) * 100 })).sort((a, b) => b.pnl - a.pnl);
}

/** Closed trades by how they were taken, one of several slips under each; and all those with a slip as one. */
export function byTag(trades: readonly Trade[]): { plan: Group | null; slips: Group[]; slipped: Group | null } {
  const tagged = trades.filter((t) => isClosed(t) && t.tags.length > 0);
  const one = (key: string, list: Trade[]): Group | null => (list.length > 0 ? { ...groupBy(list, () => key)[0]!, key } : null);
  const slips = TAGS.filter((t) => t.id !== PLAN).map((g) => one(g.id, tagged.filter((t) => t.tags.includes(g.id))));
  return {
    plan: one(PLAN, tagged.filter((t) => t.tags.includes(PLAN))),
    slips: slips.filter((g) => g !== null).sort((a, b) => a.pnl - b.pnl),
    slipped: one('slipped', tagged.filter((t) => t.tags.some((g) => g !== PLAN))),
  };
}

/** `2026-10-19`: the day it is by the journal's clock. Over many trades the zone is asked for once, and given. */
export const localDay = (ms: number, zone = timeZone()): string => wall(ms, zone).toISOString().slice(0, 10);

/** Two figures together, where either may be missing: null only when both are. */
export const plus = (a: number | null, b: number | null): number | null => (a === null ? b : a + (b ?? 0));

/** Each local day's closed trades: what they made, in money and in R (null where none of them had a risk set), and how many. */
export function dailyPnl(trades: readonly Trade[]): Map<string, { pnl: number; r: number | null; trades: number }> {
  const out = new Map<string, { pnl: number; r: number | null; trades: number }>();
  const zone = timeZone();
  for (const t of trades.filter(isClosed)) {
    const day = localDay(when(t), zone);
    const d = out.get(day) ?? { pnl: 0, r: null, trades: 0 };
    d.pnl += pnl(t)!;
    d.r = plus(d.r, rMultiple(t));
    d.trades++;
    out.set(day, d);
  }
  return out;
}

/** The running total of closed trades, in the order they closed, and how far under its highest it stood each time. */
export function equityCurve(trades: readonly Trade[]): { at: number; total: number; down: number; trade: Trade }[] {
  let total = 0;
  let peak = 0;
  return trades
    .filter(isClosed)
    .sort((a, b) => when(a) - when(b))
    .map((t) => {
      total += pnl(t)!;
      peak = Math.max(peak, total);
      return { at: when(t), total, down: peak - total, trade: t };
    });
}

/** Where a curve fell the furthest from a high: the point it fell from, −1 for its start before any trade, and the one it fell to. Null where it never fell. */
export function deepestFall(curve: readonly { total: number; down: number }[]): { from: number; to: number } | null {
  let to = -1;
  curve.forEach((p, i) => {
    if (p.down > (to < 0 ? 0 : curve[to]!.down)) to = i;
  });
  if (to < 0) return null;
  const high = curve[to]!.total + curve[to]!.down;
  let from = to - 1;
  while (from >= 0 && curve[from]!.total < high - 1e-9) from--;
  return { from, to };
}

/** Round figures for an axis from `lo` to `hi`, covering both, about `count` steps apart. */
export function niceTicks(lo: number, hi: number, count = 4): number[] {
  const rough = (hi - lo || Math.abs(hi) || 1) / count;
  const scale = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].find((m) => m * scale >= rough)! * scale;
  const out: number[] = [];
  for (let i = Math.floor(lo / step); i <= Math.ceil(hi / step); i++) out.push(Number((i * step).toFixed(10)));
  return out;
}

// ---------------------------------------------------------------- weeks

export interface Week {
  key: string;
  /** Monday's and Sunday's local days. */
  start: string;
  end: string;
}

/** The ISO week a moment falls in, by the journal's days. */
export function weekOf(ms: number): Week {
  const d = wall(ms);
  const day = (n: number) => dateOf(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + n);
  const thursday = day(3);
  const year = thursday.getUTCFullYear();
  const n = Math.ceil(((thursday.getTime() - Date.UTC(year, 0, 1)) / 86_400_000 + 1) / 7);
  return { key: `${year}-W${String(n).padStart(2, '0')}`, start: day(0).toISOString().slice(0, 10), end: day(6).toISOString().slice(0, 10) };
}

/** The last `n` weeks, oldest first, this one last. */
export function lastWeeks(n: number, now = Date.now()): Week[] {
  return Array.from({ length: n }, (_, i) => weekOf(now - (n - 1 - i) * 7 * 86_400_000));
}

/** The trades of a week, by the day each counts on. */
export function inWeek(trades: readonly Trade[], w: Week): Trade[] {
  const zone = timeZone();
  return trades.filter((t) => {
    const day = localDay(when(t), zone);
    return day >= w.start && day <= w.end;
  });
}

export type AnswerKey = 'q1' | 'q2' | 'q3' | 'q4' | 'q5' | 'q6' | 'q7' | 'q8' | 'q9';

/** rsalianto's weekly review, its nine questions as they are. */
export const QUESTIONS: { id: AnswerKey; badge: string; question: string; prompt: string }[] = [
  { id: 'q1', badge: 'Plan', question: 'What were my 2 main goals this week, and did I hit them?', prompt: 'If not — what specifically got in the way?' },
  { id: 'q2', badge: 'Win', question: 'What did I execute correctly this week — even if the trade lost?', prompt: 'Name one good habit or decision that followed my process.' },
  { id: 'q3', badge: 'Struggle', question: 'Where did I fumble, hesitate, or react emotionally?', prompt: "Is this the same pattern as last week? If yes, it's a habit — name it." },
  { id: 'q4', badge: 'Discipline', question: 'Did I break my trade plan, risk rules, or take more trades than planned?', prompt: 'What triggered it — boredom, FOMO, revenge, or something else?' },
  { id: 'q5', badge: 'Damage', question: 'What did those mistakes cost me — in dollars and in mental energy?', prompt: "Put a number on it. Vague regret doesn't change behavior." },
  { id: 'q6', badge: 'Risk', question: 'Did I respect my max loss limit and position sizing all week?', prompt: 'Did any single trade dictate the tone of my whole week? Should it have?' },
  { id: 'q7', badge: 'Market', question: 'Was there a move I missed, mistimed, or misread this week?', prompt: 'What does that tell me about my read on market conditions right now?' },
  { id: 'q8', badge: 'Conditions', question: "Was this week's market favorable or hostile for my trading style?", prompt: 'Did my results reflect my skill, or just the environment? Be honest.' },
  { id: 'q9', badge: 'Fix', question: 'What is the one concrete thing I will do differently on Monday?', prompt: 'One thing only. Be specific — not "trade better", but a precise rule.' },
];

// ---------------------------------------------------------------- words and numbers

export const STATUS_LABEL: Record<Status, string> = {
  planned: 'Planned',
  open: 'Open',
  win: 'Win',
  loss: 'Loss',
  closed: 'Closed',
  breakeven: 'Break-even',
  cancelled: 'Cancelled',
};

/** `+$1,234.50`, `−$12.00`. */
export function money(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  const sign = v > 0 ? '+' : v < 0 ? '−' : '';
  return `${sign}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** The same beside others: from a hundred thousand up without its cents, which say nothing there and take the room. */
export const sumText = (v: number | null): string => (v === null || Math.abs(v) < 100_000 ? money(v) : money(Math.round(v)).slice(0, -3));

/** A number as people write one: `84052.9`, `84,052.9`, `$1 200`, and `0,5` where the comma is the decimal's. NaN if it is none. */
export function typed(text: string): number {
  const t = text.trim().replace(/[$%\s_]/g, '').replace('−', '-');
  if (t === '') return NaN;
  const thousands = /^-?\d{1,3}(,\d{3})+(\.\d*)?$/.test(t);
  return Number(thousands ? t.replaceAll(',', '') : /^-?\d*,\d+$/.test(t) ? t.replace(',', '.') : t);
}

/** `+1.25R`. */
export function rText(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}R`;
}

/** What each fill was. */
export const FILL_LABEL: Record<Fill['kind'], string> = {
  entry: 'Entry',
  add: 'Added',
  take: 'Took profit',
  cut: 'Cut loss',
  stop: 'Stopped',
  target: 'Target',
  hand: 'Closed by hand',
};

/** `2026-10-19T14:05` for a datetime-local input, by the journal's clock. */
export const localInput = (ms: number): string => wall(ms).toISOString().slice(0, 16);
/** The moment such an input says; not a number while it says none. */
export const typedTime = (text: string): number => instant(Date.parse(`${text}Z`));

/** `10-19 14:05` by the journal's clock. */
export const stamp = (ms: number | null): string => (ms === null ? '—' : localInput(ms).slice(5).replace('T', ' '));
