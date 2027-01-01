// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * What an Order Book panel shows: three views to start from — Basic, Standard,
 * Advanced — and every part of them a setting of its own. Stored on the panel
 * as the view and what was changed from it, so a view improved later improves
 * for everyone who kept it. The numbers the worker's Rust reads are put in
 * their order here (crates/book-wasm/src/view.rs, `Cfg`). Solid-free.
 */
import { decimalsOf } from './format';

export type BookView = 'basic' | 'standard' | 'advanced';
export type BookCol = 'price' | 'size' | 'value' | 'total' | 'delta' | 'traded';
export const BOOK_COLS: readonly BookCol[] = ['price', 'size', 'value', 'total', 'delta', 'traded'];

export interface BookSettings {
  /**
   * How it is put together. `facing`: bids on the left and asks on the right,
   * the prices meeting between them. `wings`: a ladder of prices with its
   * numbers close together, what rests growing out of them to one side and what
   * traded to the other. `list`: asks over bids, the columns across the panel.
   */
  shape: 'facing' | 'wings' | 'list';
  /** The columns of numbers, left to right; where the sides face each other, from the middle outwards. */
  cols: string;
  /** Ticks a row spans; 0, picked from the price. */
  group: number;
  /** Rows that hold nothing: shown, as a ladder, or passed over. */
  empty: 'show' | 'skip';
  unit: 'coins' | 'usd';
  /** Decimals of a size; -1, as many as its size calls for. */
  digits: number;
  commas: boolean;
  /** A row's height in pixels, and its letters': 0, as fits the row. */
  row: number;
  text: number;
  /** The last price: large, in a row of its own, in the row it is at, as a line, or not at all. */
  middle: 'band' | 'row' | 'tag' | 'line' | 'off';
  /** Beside the last price, where it is large or has a row of its own: what was bought and sold of late, bar by bar. */
  spark: boolean;
  /** And which side is heavier, three ways: IMB, UPD and WGT. */
  gauges: boolean;
  /** The price kept in the very middle, or the rows still until it nears an edge. */
  follow: 'always' | 'drift';
  /** Bars behind the numbers, in a column of their own, or none. */
  bars: 'behind' | 'column' | 'off';
  barsFrom: 'left' | 'right';
  /** Bars thinner than their rows. */
  slim: boolean;
  /** Bars coloured by how large they are, not by their side. */
  heat: boolean;
  /** Where each size was when the stretch looked back over began, marked on its bar. */
  ghost: boolean;
  /** What traded in each row, as bars on the other wing. */
  wing: boolean;
  /** The rows where the book adds up to a round sum of money, marked with it. */
  sums: boolean;
  /** The size from the price outwards added up: filled, as a stepped line, both, or not drawn. */
  cum: 'fill' | 'line' | 'both' | 'off';
  /** Each bar parted by exchange. */
  split: boolean;
  /** Sizes this many times the average stand out; 0, none. */
  big: number;
  /** Bars measured by the largest on screen, or of 200 rows. */
  fit: boolean;
  colormap: string;
  /** Delta counts how the resting size changed, or what traded. */
  delta: 'book' | 'trades';
  /** How far back delta, the marks and what traded look, in seconds. */
  window: number;
  /** The book added up within this share of the price, in percent; 0, not shown. */
  within: number;
  /** A column for every exchange. */
  matrix: boolean;
  /** What says how large each of its sizes is: a line under it, or a shade. */
  cells: 'line' | 'shade';
  /** Each exchange measured by its own largest size, or by the largest of all. */
  shade: 'own' | 'all';
  /** The depth strip's reach either way, in percent; 0, no strip. */
  strip: number;
  /** Order totals up to the row pointed at. */
  hover: boolean;
  /** Exchanges merged in beside the panel's own market, `venue@QUOTE`. */
  with: string;
  /** Milliseconds between readings of the book. */
  every: number;
  /** Milliseconds a bar takes to its new size; 0, at once. */
  ease: number;
  /** Colours of its own; empty, the theme's. */
  bid: string;
  ask: string;
  bought: string;
  sold: string;
  mark: string;
}

export const MAJORS = 'binance-perp@USDT,okx-perp@USDT,bybit-perp@USDT,hyperliquid-perp@USD,coinbase-spot@USD,binance-spot@USDT';

const SHARED = { commas: true, digits: -1, row: 20, barsFrom: 'left', bars: 'behind', slim: false, heat: false, ghost: false, wing: false, sums: false, split: false, fit: true, colormap: 'viridis', delta: 'book', window: 60, within: 0, matrix: false, cells: 'line', shade: 'own', strip: 0, with: '', hover: true, spark: false, gauges: false, every: 100, ease: 70, bid: '', ask: '', bought: '', sold: '', mark: '', unit: 'coins', group: 0, text: 0 } as const;

export const BOOK_VIEWS: Record<BookView, BookSettings> = {
  basic: { ...SHARED, shape: 'list', cols: 'price,size,total', empty: 'show', middle: 'band', follow: 'always', barsFrom: 'right', cum: 'fill', big: 3, spark: true, gauges: true },
  standard: { ...SHARED, shape: 'wings', cols: 'size,price,traded', empty: 'show', middle: 'tag', follow: 'drift', cum: 'off', big: 3, wing: true },
  advanced: { ...SHARED, unit: 'usd', shape: 'list', cols: 'price,size,value,total', empty: 'show', middle: 'row', follow: 'drift', bars: 'column', slim: true, sums: true, cum: 'fill', big: 0, within: 0.5, matrix: true, strip: 5, with: MAJORS, spark: true, gauges: true },
};
export const VIEWS: readonly BookView[] = ['basic', 'standard', 'advanced'];

/** The choices where a setting is one of a few numbers. */
export const BOOK_WINDOWS = [10, 30, 60, 300, 900] as const;
export const BOOK_WITHIN = [0, 0.1, 0.25, 0.5, 1, 2] as const;
export const BOOK_STRIP = [0, 0.5, 1, 2, 5, 10] as const;
export const BOOK_BIG = [0, 2, 3, 4, 6, 10] as const;
export const BOOK_EVERY = [0, 100, 250, 500, 1000] as const;
export const BOOK_EASE = [0, 70, 160] as const;
export const ROW_PX = [12, 40] as const;
export const TEXT_PX = [9, 18] as const;
/** Ticks a row can span. */
export const BOOK_TICKS = [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000] as const;

const COLOUR = /^(#[0-9a-f]{6}([0-9a-f]{2})?)?$/i;
/** What a stored setting may be, by name: a list of words, a range, `true` for a switch, or a shape. */
const RULES: Record<keyof BookSettings, readonly string[] | readonly [number, number] | true | RegExp> = {
  shape: ['facing', 'wings', 'list'],
  cols: /^(price|size|value|total|delta|traded)(,(price|size|value|total|delta|traded)){0,5}$/,
  group: [0, 100_000],
  empty: ['show', 'skip'],
  unit: ['coins', 'usd'],
  digits: [-1, 6],
  commas: true,
  row: ROW_PX,
  text: [0, TEXT_PX[1]],
  middle: ['band', 'row', 'tag', 'line', 'off'],
  spark: true,
  gauges: true,
  follow: ['always', 'drift'],
  bars: ['behind', 'column', 'off'],
  barsFrom: ['left', 'right'],
  slim: true,
  heat: true,
  ghost: true,
  wing: true,
  sums: true,
  cum: ['fill', 'line', 'both', 'off'],
  split: true,
  big: [0, 100],
  fit: true,
  colormap: /^[a-z]{1,16}$/,
  delta: ['book', 'trades'],
  window: [1, 900],
  within: [0, 10],
  matrix: true,
  cells: ['line', 'shade'],
  shade: ['own', 'all'],
  strip: [0, 20],
  hover: true,
  with: /^([a-z]+-(spot|perp)@[A-Z0-9]{2,8}(,|$)){0,24}$/,
  every: [0, 5000],
  ease: [0, 1000],
  bid: COLOUR,
  ask: COLOUR,
  bought: COLOUR,
  sold: COLOUR,
  mark: COLOUR,
};
const allowed = (key: keyof BookSettings, v: unknown): boolean => {
  const rule = RULES[key];
  if (rule === true) return typeof v === 'boolean';
  if (rule instanceof RegExp) return typeof v === 'string' && rule.test(v);
  if (typeof rule[0] === 'number') return typeof v === 'number' && v >= rule[0] && v <= (rule[1] as number);
  return (rule as readonly string[]).includes(v as string);
};

export type BookChanges = Partial<BookSettings>;
/** What was changed from each view, kept apart: a view left and come back to is as it was. */
export type BookSets = Partial<Record<BookView, BookChanges>>;

/** The view a panel has open, whatever was stored. */
export const bookView = (v: unknown): BookView => (VIEWS.includes(v as BookView) ? (v as BookView) : 'basic');

/** A panel's settings: its view, and over it whatever was changed and still makes sense. */
export function bookSettings(view: unknown, changes: unknown): BookSettings {
  const out: Record<string, unknown> = { ...BOOK_VIEWS[bookView(view)] };
  if (changes && typeof changes === 'object') for (const key of Object.keys(RULES) as (keyof BookSettings)[]) if (allowed(key, (changes as Record<string, unknown>)[key])) out[key] = (changes as Record<string, unknown>)[key];
  // Once each, however they were written.
  out.cols = [...new Set((out.cols as string).split(','))].join(',');
  return out as unknown as BookSettings;
}

/** The changes with one more: a setting put back as its view has it is forgotten. */
export function withBook(view: BookView, changes: BookChanges, patch: BookChanges): BookChanges {
  const next = { ...changes, ...patch } as Record<string, unknown>;
  for (const [key, v] of Object.entries(next)) if (!(key in RULES) || v === undefined || v === BOOK_VIEWS[view][key as keyof BookSettings]) delete next[key];
  return next as BookChanges;
}

/** A row's step in price: the ticks asked for, or a round step picked from the price — a tick where empty rows are passed over. */
export function bookStep(s: BookSettings, tick: number, price: number): number {
  if (!(tick > 0)) return 0;
  const want = price * (s.matrix ? 0.0002 : 0.0001);
  const ticks = s.group || (s.empty === 'skip' ? 1 : (BOOK_TICKS.find((m) => m * tick >= want * 0.99) ?? BOOK_TICKS.at(-1)!));
  // Clear of float noise: 3 × 0.1.
  return Number((ticks * tick).toPrecision(12));
}

/** The height of a row's letters. */
export const bookText = (s: BookSettings): number => (s.text ? Math.max(TEXT_PX[0], s.text) : Math.max(TEXT_PX[0], Math.min(14, Math.round(s.row * 0.4 + 4))));

export const stepDecimals = (step: number): number => decimalsOf(Number(step.toPrecision(8)));

/** A column one place left or right. */
export function movedCol(cols: readonly BookCol[], key: BookCol, by: -1 | 1): BookCol[] {
  const out = [...cols];
  const [from, to] = [out.indexOf(key), out.indexOf(key) + by];
  if (from >= 0 && to >= 0 && to < out.length) [out[from], out[to]] = [out[to]!, out[from]!];
  return out;
}

/** A column shown or left out; the price always stays. */
export const toggledCol = (cols: readonly BookCol[], key: BookCol): BookCol[] => (key === 'price' ? [...cols] : cols.includes(key) ? cols.filter((c) => c !== key) : [...cols, key]);

const MIDDLE = { off: 0, line: 1, row: 2, band: 3, tag: 4 } as const;

/** The settings as numbers, in the order the Rust reads them; `dollars`: whether the market is priced in them. */
export const bookNumbers = (s: BookSettings, step: number, dollars = true): number[] => {
  const on = (v: boolean) => (v ? 1 : 0);
  return [
    step, step > 0 ? stepDecimals(step) : 0, s.row, on(s.empty === 'skip'), MIDDLE[s.middle], on(s.follow === 'always' || s.middle === 'band'), on(s.unit === 'usd'), s.digits, on(s.commas),
    on(s.bars !== 'off'), on(s.cum === 'fill' || s.cum === 'both'), on(s.cum === 'line' || s.cum === 'both'), on(s.split), on(s.shape === 'facing'), s.big, on(s.delta === 'trades'), s.window * 1000,
    on(s.fit), on(s.shade === 'own'), s.strip / 100, s.within / 100, s.ease, on(s.ghost), on(s.heat), on(s.hover), on(s.slim), on(s.sums), on(s.cells === 'line'), on(dollars), on(s.spark), on(s.gauges),
  ];
};
