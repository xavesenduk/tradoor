// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The Spaghetti Chart's rules, apart from its worker and its panel: which
 * markets a script's `compare(…)` lines ask for, the colours they get, how
 * bars are numbered, and what a chart keeps of the reader's own choices.
 */
import { venueLabel } from './markets';
import { barStart, tfMs } from './timeframes';

/** Lines one chart draws at most. */
export const MAX_COMPARED = 150;
/** Coins of the reader's own on a chart, at most. */
export const MAX_OWN = 60;
/** The markets coins are taken from unless named otherwise. */
const HOME = 'binance-perp';

/** One `compare(…)` of a script, as Frost Script says it. */
export interface Compared {
  /** `top 100`, `watchlist`, `my list`, `chart`, or coins and markets with commas between. */
  coins: string;
  /** Every line of it in one colour; null, each in its own. */
  color: number | null;
  width: number;
  /** What the per cent counts from: 0 the first bar on screen, 1 the day, 2 the week, 3 the month. */
  from: number;
  /** Lines named at the right, the strongest and the weakest. */
  names: number;
  bold: boolean;
}

/** The rows Frost Script gives for a script's `compare(…)` lines. */
export function readCompared(text: string): Compared[] {
  return text.split('\n').flatMap((row) => {
    // The width in tenths, as the module writes every width.
    const [head, coins = '', color = '-', width = '10', from = '0', names = '10', bold = '0'] = row.split('\t');
    return head === 'compare' ? [{ coins, color: color === '-' ? null : Number(color) || 0, width: (Number(width) || 10) / 10, from: Number(from) || 0, names: Number(names) || 0, bold: bold === '1' }] : [];
  });
}

// ---------------------------------------------------------------- the reader's own choices

/** What a chart keeps beside the script's settings. */
export interface SpaghettiOwn {
  /** Markets added, drawn by `my list`. */
  add: string[];
  /** Markets taken off, whatever the script asks for. */
  off: string[];
  /** A colour of its own, and whether it stands out, by market. */
  marks: Record<string, { color?: number; bold?: boolean }>;
}

const MARKET = /^[a-z][a-z-]{1,24}:[A-Za-z0-9_.-]{1,40}$/;

/** `+market,…;-market,…;market=rrggbb!,…`: short, as it is stored with the layout. */
export function writeOwn(o: SpaghettiOwn): string {
  const marks = Object.entries(o.marks).flatMap(([m, v]) => (v.color === undefined && !v.bold ? [] : [`${m}=${v.color === undefined ? '' : v.color.toString(16).padStart(6, '0')}${v.bold ? '!' : ''}`]));
  return [o.add.length ? `+${o.add.join()}` : '', o.off.length ? `-${o.off.join()}` : '', marks.length ? `=${marks.join()}` : ''].filter(Boolean).join(';');
}

export function readOwn(text: string | undefined): SpaghettiOwn {
  const own: SpaghettiOwn = { add: [], off: [], marks: {} };
  for (const part of (text ?? '').split(';')) {
    const items = part.slice(1).split(',').filter(Boolean);
    if (part[0] === '+') own.add = [...new Set(items.filter((m) => MARKET.test(m)))].slice(0, MAX_OWN);
    else if (part[0] === '-') own.off = [...new Set(items.filter((m) => MARKET.test(m)))].slice(0, MAX_COMPARED);
    else if (part[0] === '=') {
      for (const item of items.slice(0, MAX_COMPARED)) {
        const [market = '', mark = ''] = item.split('=');
        const m = /^([0-9a-f]{6})?(!)?$/.exec(mark);
        if (m && MARKET.test(market)) own.marks[market] = { color: m[1] ? Number.parseInt(m[1], 16) : undefined, bold: m[2] === '!' || undefined };
      }
    }
  }
  return own;
}

// ---------------------------------------------------------------- which markets

export interface Lists {
  /** The busiest perpetuals' symbols, busiest first. */
  top: readonly string[];
  watchlist: readonly string[];
  /** The chart's own market. */
  chart: string;
  own: SpaghettiOwn;
}

/** A coin as a script writes it, as a market: `BTC`, `ETHUSDT`, `bybit-perp:HYPEUSDT`. */
export function marketFor(word: string, top: readonly string[]): string | null {
  if (word.includes(':')) return MARKET.test(word) ? word : null;
  const coin = word.toUpperCase();
  if (!/^[A-Z0-9]{1,30}$/.test(coin)) return null;
  const symbol = /.USD[TC]$/.test(coin) ? coin : `${coin}USDT`;
  // Listed by the thousand, where the coin costs next to nothing.
  const listed = [symbol, `1000${symbol}`, `1000000${symbol}`].find((s) => top.includes(s));
  return `${HOME}:${listed ?? symbol}`;
}

const LISTS = /^(top\s*\d{1,3}|watchlist|my list|chart)$/i;

function marketsOf(coins: string, lists: Lists): string[] {
  const name = coins.trim().toLowerCase();
  const top = /^top\s*(\d{1,3})$/.exec(name);
  if (top) return lists.top.slice(0, Number(top[1])).map((s) => `${HOME}:${s}`);
  if (name === 'watchlist') return [...lists.watchlist];
  if (name === 'my list') return lists.own.add;
  if (name === 'chart') return MARKET.test(lists.chart) ? [lists.chart] : [];
  return coins.split(/[\s,]+/).filter(Boolean).flatMap((w) => marketFor(w, lists.top) ?? []);
}

export interface Drawn {
  market: string;
  color: number;
  width: number;
  from: number;
  bold: boolean;
  /** Named by the script itself, in bold: what the others are read against, and not to be taken off. */
  stays: boolean;
}

/**
 * The lines a script's `compare(…)`s make, the reader's choices laid over
 * them: a market asked for twice is drawn once, as the last asked. Those that
 * stay come first, so that a full set never leaves them out.
 */
export function drawnLines(rows: readonly Compared[], lists: Lists, light: boolean): { lines: Drawn[]; names: number } {
  const lines = new Map<string, Drawn>();
  const named = rows.filter((r) => r.bold && !LISTS.test(r.coins.trim()));
  const kept = new Set(named.flatMap((r) => marketsOf(r.coins, lists)));
  const off = new Set(lists.own.off.filter((m) => !kept.has(m)));
  for (const r of [...named, ...rows]) {
    for (const market of marketsOf(r.coins, lists)) {
      if (off.has(market) || (!lines.has(market) && lines.size >= MAX_COMPARED)) continue;
      const mark = lists.own.marks[market];
      const bold = r.bold || mark?.bold === true;
      lines.set(market, { market, color: mark?.color ?? r.color ?? hueOf(market, light), width: bold ? Math.max(r.width, 2) : r.width, from: r.from, bold, stays: kept.has(market) });
    }
  }
  return { lines: [...lines.values()], names: Math.max(0, ...rows.map((r) => r.names)) };
}

/** `ETH` of `binance-perp:ETHUSDT`; the thousands a small coin is listed by left out, as a per cent is the same. */
export function coinName(market: string): string {
  const symbol = market.slice(market.indexOf(':') + 1).replace(/[-_].*$/, '');
  return symbol.replace(/^10{3,}(?=[A-Za-z])/, '').replace(/(?<=.)(USDT|USDC|USD)$/, '');
}

/** What it is priced in: `USDC` of `binance-perp:BTCUSDC`; nothing where the market's name does not say. */
export function quoteName(market: string): string {
  if (market.startsWith('hyperliquid-perp:')) return 'USDC';
  return /.[-_]?(USDT|USDC|USD|EUR|KRW)(?:[-_].*)?$/.exec(market.slice(market.indexOf(':') + 1))?.[1] ?? '';
}

/** What each line is called beside it: its coin, and where two are of one coin, what sets them apart as well. */
export function lineNames(markets: readonly string[]): string[] {
  const alike = new Map<string, string[]>();
  for (const m of markets) alike.set(coinName(m), [...(alike.get(coinName(m)) ?? []), m]);
  return markets.map((m) => {
    const name = coinName(m);
    const others = alike.get(name)!.filter((o) => o !== m);
    if (others.length === 0) return name;
    const quote = quoteName(m);
    return `${name} ${quote && others.every((o) => quoteName(o) !== quote) ? quote : venueLabel(m)}`;
  });
}

/** What all of them are priced in and where they trade, as far as they have it in common: `USDT · Binance Perp`. */
export function inCommon(markets: readonly string[]): string {
  const quotes = new Set(markets.map(quoteName));
  const venues = new Set(markets.map(venueLabel));
  return [quotes.size < 4 && !quotes.has('') ? [...quotes].join(', ') : '', venues.size === 1 ? [...venues][0]! : ''].filter(Boolean).join(' · ');
}

// ---------------------------------------------------------------- colours

/** A coin's colour: always the same one for it, whatever stands beside it. */
export function hueOf(market: string, light: boolean): number {
  const name = coinName(market);
  // The two everyone looks for, as they are known.
  if (name === 'BTC') return light ? 0xd97a06 : 0xf7931a;
  if (name === 'ETH') return light ? 0x4a5fc4 : 0x8a9bf0;
  let h = 2_166_136_261;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16_777_619) >>> 0;
  const tone = (h >>> 16) & 3;
  return hsl((h % 360) / 360, 0.55 + tone * 0.08, (light ? 0.36 : 0.6) + ((h >>> 20) & 3) * 0.035);
}

export function hsl(h: number, s: number, l: number): number {
  const a = s * Math.min(l, 1 - l);
  const part = (n: number) => {
    const k = (n + h * 12) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return (part(0) << 16) | (part(8) << 8) | part(4);
}

export const cssOf = (rgb: number): string => `#${rgb.toString(16).padStart(6, '0')}`;

// ---------------------------------------------------------------- bars by number

/** The lengths the server keeps closes at. */
const KEPT = [['1d', 86_400_000], ['4h', 14_400_000], ['1h', 3_600_000], ['30m', 1_800_000], ['15m', 900_000], ['5m', 300_000], ['1m', 60_000]] as const;

export interface Numbering {
  /** One bar, in milliseconds, and when bar 0 opened. */
  ms: number;
  origin: number;
  /** The length asked for, how many of it make a bar, and how many of it bar 0 opened at. */
  interval: string;
  intervalMs: number;
  by: number;
  shift: number;
}

/** How a timeframe's bars are numbered; null for one with no even length (months, ticks) or under a minute. */
export function numbering(tf: string): Numbering | null {
  const ms = tfMs(tf);
  const kept = /^\d+[mhdw]$/.test(tf) ? KEPT.find(([, k]) => ms % k === 0) : undefined;
  if (!kept) return null;
  const origin = ((barStart(Date.UTC(2026, 0, 1), tf) % ms) + ms) % ms;
  return { ms, origin, interval: kept[0], intervalMs: kept[1], by: ms / kept[1], shift: origin / kept[1] };
}

export const barNumber = (n: Numbering, time: number): number => Math.floor((time - n.origin) / n.ms);

/** The numbers of the first bars of today, this week and this month, UTC. */
export function starts(n: Numbering, now: number): [number, number, number] {
  return [barNumber(n, barStart(now, '1d')), barNumber(n, barStart(now, '1w')), barNumber(n, barStart(now, '1M'))];
}

/**
 * Where the chart stands, after what its engine says: all nine numbers after each frame it drew, or, as a drag or a
 * zoom moves it, the first four alone (the bars on screen), over the rest as last told. Null before the first whole one.
 */
export const viewAfter = (was: number[] | null, said: number[]): number[] | null => (said.length > 4 ? said : was && [...said, ...was.slice(4)]);
/** What of it moves these lines: the bars on screen and the plot's width, not the candles' prices. */
export const viewKey = (v: readonly number[]): string => [...v.slice(0, 4), v[7]].join();
