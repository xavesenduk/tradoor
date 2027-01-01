// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A stretch of trading as a set of cards to share, one thing said on each: its
 * figures, its curve, its months or weeks or days, its setups, its sessions and its
 * weekdays. What was made is said in R, in money, or not at all; whichever it is,
 * it is so for every card, and only `amount` ever writes one down.
 */
import { tl, tlf } from '../lib/i18n';
import { dateOf, wall } from './clock';
import { equityCurve, groupBy, heldFor, isClosed, KEYS, NO_STRATEGY, outcome, pnl, rMultiple, rText, stats, sumText, when, WEEKDAYS, type Trade } from './model';
import { type Period, type Stretch, stretchesOf } from './period';
import { dateText } from './say';
import { SESSIONS } from './sessions';
import { held, manyTrades, tone } from './texts';

/** What was made: in what was risked, in the quote's money, or left off. */
export type Unit = 'r' | 'usd' | 'none';
export type CardId = 'numbers' | 'curve' | 'stretches' | 'setups' | 'sessions' | 'weekdays';
export type Tone = 'text' | 'muted' | 'bull' | 'bear' | 'even';

export interface Bar {
  label: string;
  /** Under its name: how many, and how many of them won. */
  sub: string;
  /** How far it stands from nothing, and which way. */
  value: number;
  /** What it made, in words; empty where that is left off, or nothing closed. */
  text: string;
}
export interface Row {
  name: string;
  /** The setup its sketch is of, where it is one. */
  setup: string | null;
  cells: string[];
  dim: boolean;
}
export type Body =
  | { kind: 'tiles'; tiles: { label: string; value: string; tone: Tone }[] }
  | { kind: 'bars'; bars: Bar[] }
  | { kind: 'rows'; head: string[]; rows: Row[] }
  | { kind: 'curve'; totals: number[] };
export interface CardFace {
  title: string;
  /** What it all came to, at the other end of the title's line. */
  sum: { text: string; label: string; tone: Tone };
  /** What it is of, in small under it. */
  note: string;
  body: Body;
}

/** The figure a trade counts with: none in R where it had no stop. */
const worth = (t: Trade, unit: Unit): number | null => (unit === 'r' ? rMultiple(t) : pnl(t));
/** The one place a sum is put in words. */
const amount = (v: number | null, unit: Unit): string => (unit === 'none' || v === null ? '' : unit === 'r' ? rText(v) : sumText(v));
const total = (trades: readonly Trade[], unit: Unit): number | null => trades.reduce<number | null>((sum, t) => { const v = worth(t, unit); return v === null ? sum : (sum ?? 0) + v; }, null);
const inked = (v: number | null): Tone => (tone(v) || 'text') as Tone;
const share = (trades: readonly Trade[]): number => Math.round((trades.filter((t) => outcome(t) === 'win').length / trades.length) * 100);
const pct = (trades: readonly Trade[]): string => (trades.length > 0 ? `${share(trades)}%` : '—');
const factor = (v: number | null): string => (v === null ? '—' : v.toFixed(2));

/** `2026`, `December 2026`, `21 Dec – 27 Dec`, or the whole journal. */
export function periodName(p: Period): string {
  if (p.reach === 'all') return tl('All time');
  if (p.reach === 'year') return String(wall(p.from).getUTCFullYear());
  if (p.reach === 'month') return dateText('month', wall(p.from));
  return `${dateText('short', wall(p.from))} – ${dateText('short', wall(p.to - 1))}`;
}
/** `Mon`, `7–13`, `Dec`, `2026`: a stretch under its bar. */
export function stretchName(s: Stretch, p: Period): string {
  const [a, b] = [wall(s.from), wall(s.to - 1)];
  if (s.reach === 'day') return tl(WEEKDAYS[(a.getUTCDay() + 6) % 7]!);
  if (s.reach === 'week') return p.reach === 'month' ? (a.getUTCDate() === b.getUTCDate() ? String(a.getUTCDate()) : `${a.getUTCDate()}–${b.getUTCDate()}`) : dateText('short', a);
  return s.reach === 'month' ? dateText('brief', a) : String(a.getUTCFullYear());
}
export const STRETCHES: Record<Stretch['reach'], string> = { day: 'Day by day', week: 'Week by week', month: 'Month by month', year: 'Year by year' };
const GREEN: Record<Stretch['reach'], string> = { day: 'Green days', week: 'Green weeks', month: 'Green months', year: 'Green years' };

const bar = (label: string, trades: readonly Trade[], unit: Unit): Bar => {
  const made = total(trades, unit);
  return { label, sub: trades.length > 0 ? `${manyTrades(trades.length)}, ${pct(trades)}` : '', value: made ?? 0, text: amount(made, unit) };
};
/** The furthest fall of a running total from its highest. */
const fall = (totals: readonly number[]): number => {
  let [peak, most] = [0, 0];
  for (const v of totals) [peak, most] = [Math.max(peak, v), Math.max(most, Math.max(peak, v) - v)];
  return most;
};
const running = (trades: readonly Trade[], unit: Unit): number[] => {
  let sum = 0;
  return equityCurve(trades).flatMap(({ trade }) => {
    const v = worth(trade, unit);
    return v === null ? [] : [(sum += v)];
  });
};
/** The most won one after another, an even one between them no matter. */
const longestRun = (trades: readonly Trade[]): number => {
  let [run, most] = [0, 0];
  for (const { trade } of equityCurve(trades)) {
    const o = outcome(trade);
    if (o === 'win') most = Math.max(most, ++run);
    else if (o === 'loss') run = 0;
  }
  return most;
};

/** Rows of setups there is room for, the rest of them together on the last. */
const ROWS = 6;

export interface Cards {
  /** Those there is something to say on, in order. */
  ids: CardId[];
  face: (id: CardId) => CardFace;
}
/** `setupName` puts a setup in the page's words. */
export function cardsOf(trades: readonly Trade[], p: Period, unit: Unit, setupName: (setup: string) => string = (s) => s): Cards {
  const closed = trades.filter(isClosed);
  const s = stats(closed);
  const parts = stretchesOf(p, closed);
  const traded = parts.filter((x) => x.trades.length > 0);
  const green = `${traded.filter((x) => (total(x.trades, unit) ?? 0) > 0).length}/${traded.length}`;
  const reach = parts[0]?.reach ?? 'month';
  const of = (key: (t: Trade) => string, value: string) => closed.filter((t) => key(t) === value);
  const curve = running(closed, unit);
  const ids: CardId[] = [
    'numbers',
    ...(curve.length > 1 ? ['curve' as const] : []),
    ...(parts.length > 1 ? ['stretches' as const] : []),
    ...(closed.some((t) => t.strategy !== '') ? ['setups' as const] : []),
    ...(closed.some((t) => KEYS.in(t) !== '') ? ['sessions' as const] : []),
    // A week's days are its weekdays.
    ...(p.reach !== 'week' && closed.length > 0 ? ['weekdays' as const] : []),
  ];
  const sum: CardFace['sum'] = unit === 'none' ? { text: pct(closed), label: tl('Win rate'), tone: 'text' } : { text: amount(total(closed, unit) ?? 0, unit), label: tl('Net P&L'), tone: inked(total(closed, unit)) };
  const all = manyTrades(closed.length);
  /** How many of them the figures in R are of, where that is not all. */
  const base = unit === 'r' && s.withR < closed.length ? tlf('R from the {0} of {1} trades with a stop', s.withR, closed.length) : all;
  const note = (more?: string) => (more ? [base, more].join(tl(', ')) : base);

  const numbers = (): CardFace => {
    const [won, lost] = [closed.filter((t) => outcome(t) === 'win'), closed.filter((t) => outcome(t) === 'loss')].map((list) => list.map((t) => worth(t, unit)).filter((v) => v !== null));
    const mean = (list: number[]) => (list.length > 0 ? list.reduce((a, b) => a + b, 0) / list.length : null);
    const [win, loss, deep] = [mean(won!), mean(lost!), fall(curve)];
    const holds = closed.map((t) => heldFor(t, 0)).filter((ms) => ms !== null);
    const sums: [string, string, Tone?][] =
      unit === 'none'
        ? [['Wins in a row', String(longestRun(closed))], ['Average hold', holds.length > 0 ? held(mean(holds)!) : '—'], ['Long trades', `${Math.round((s.longs / closed.length) * 100)}%`]]
        : [['Average win', amount(win, unit) || '—', win === null ? 'muted' : 'bull'], ['Average loss', amount(loss, unit) || '—', loss === null ? 'muted' : 'bear'], ['Deepest fall', deep > 0 ? amount(-deep, unit) : '—', deep > 0 ? 'bear' : 'muted']];
    const tiles: [string, string, Tone?][] = [['Closed trades', String(closed.length)], ['Win rate', pct(closed)], ...sums.slice(0, 2), ['Profit factor', factor(s.profitFactor)], sums[2]!, [GREEN[reach], green], ['Pairs traded', String(new Set(closed.map(KEYS.pair)).size)]];
    return { title: tlf('{0} in numbers', p.reach === 'all' ? tl('My journal') : periodName(p)), sum, note: note(), body: { kind: 'tiles', tiles: tiles.map(([label, value, t]) => ({ label: tl(label), value, tone: t ?? 'text' })) } };
  };
  /** The best of them by name, where any made something. */
  const best = (bars: Bar[], names: string[], said: string, none: string): string => {
    const top = bars.reduce((m, b, i) => (b.value > bars[m]!.value ? i : m), 0);
    return (bars[top]?.value ?? 0) > 0 ? tlf(said, names[top]!) : tl(none);
  };
  const faces: Record<CardId, () => CardFace> = {
    numbers,
    curve: () => ({ title: tl('Trade by trade'), sum, note: note(), body: { kind: 'curve', totals: curve } }),
    stretches: () => ({ title: `${tl(GREEN[reach])}: ${green}`, sum, note: note(), body: { kind: 'bars', bars: parts.map((x) => bar(stretchName(x, p), x.trades, unit)) } }),
    setups: () => {
      const groups = groupBy(closed, KEYS.strategy).map((g) => ({ key: g.key, trades: of(KEYS.strategy, g.key) })).map((g) => ({ ...g, made: total(g.trades, unit) }));
      // The most made first; those with no setup last, whatever they made.
      groups.sort((a, b) => Number(a.key === NO_STRATEGY) - Number(b.key === NO_STRATEGY) || (b.made ?? 0) - (a.made ?? 0));
      const [none, named] = [groups.filter((g) => g.key === NO_STRATEGY), groups.filter((g) => g.key !== NO_STRATEGY)];
      const room = ROWS - none.length;
      const shown = named.length > room ? named.slice(0, room - 1) : named;
      const rest = named.slice(shown.length).flatMap((g) => g.trades);
      const row = (name: string, setup: string | null, list: Trade[], dim = false): Row => {
        const [made, counted] = [total(list, unit), list.filter((t) => worth(t, unit) !== null).length];
        return { name, setup, dim, cells: [String(list.length), ...(unit === 'none' ? [] : [amount(made, unit) || '—', made === null ? '—' : amount(made / counted, unit)]), pct(list), ...(unit === 'none' ? [factor(stats(list).profitFactor)] : [])] };
      };
      return {
        title: tl('What I trade'),
        sum,
        note: note(),
        body: {
          kind: 'rows',
          head: ['Setup', 'Trades', ...(unit === 'none' ? [] : ['Net P&L', 'Average']), 'Win rate', ...(unit === 'none' ? ['Profit factor'] : [])].map((h) => tl(h)),
          rows: [...shown.map((g) => row(setupName(g.key), g.key, g.trades)), ...(rest.length > 0 ? [row(tl('Other'), null, rest, true)] : []), ...none.map((g) => row(tl('No setup'), null, g.trades, true))],
        },
      };
    },
    sessions: () => {
      // The weekend only where it was traded: many never do.
      const bars = SESSIONS.map((x) => ({ x, list: of(KEYS.in, x) })).filter(({ x, list }) => x !== 'Weekend' || list.length > 0).map(({ x, list }) => bar(tl(x), list, unit));
      return { title: best(bars, bars.map((b) => b.label), 'Best session: {0}', 'By session'), sum, note: note(tl('by when each was entered')), body: { kind: 'bars', bars } };
    },
    weekdays: () => {
      const bars = WEEKDAYS.map((x) => bar(tl(x), of(KEYS.weekday, x), unit));
      // Any Monday's name will do: 5 January 2026 was one.
      return { title: best(bars, WEEKDAYS.map((_, i) => dateText('weekday', dateOf(2026, 0, 5 + i))), 'Best day: {0}', 'By weekday'), sum, note: note(tl('by the day each was closed')), body: { kind: 'bars', bars } };
    },
  };
  return { ids, face: (id) => faces[id]() };
}

/** Whether any of them had a stop, so an R to say. */
export const hasR = (trades: readonly Trade[]): boolean => trades.some((t) => isClosed(t) && rMultiple(t) !== null);
/** From the first close to the last. */
export const spanText = (trades: readonly Trade[], text: (ms: number) => string): string => {
  const times = trades.filter(isClosed).map(when);
  const [a, b] = [times.reduce((x, y) => Math.min(x, y), Infinity), times.reduce((x, y) => Math.max(x, y), -Infinity)].map(text);
  return a === b ? a! : `${a} – ${b}`;
};
