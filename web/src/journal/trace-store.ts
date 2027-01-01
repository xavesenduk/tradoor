// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The prices on the trades' cards, read and kept: from this browser where it
 * has them, else asked of the exchange, a few requests to each at a time and the
 * cards come to last first; one scrolled past before its turn is not asked for.
 * Trades of a market near each other share a request. The next ones down are
 * asked for ahead of their turn, while none in sight waits (`warm`), and what is
 * kept of the newest is read before the list is drawn (`ready`), so a card comes
 * with its line. A closed trade's are asked for once; where there were none,
 * again a while later, as an exchange that stumbles may answer with nothing.
 * Where the browser keeps no database, a private window say, they last as long
 * as the page.
 */
import { intervalMs, pageLimit, rowsIn } from '../engine/exchange-rest';
import { marketInterval } from '../engine/intervals';
import { parseMarket, type MarketRef } from '../lib/markets';
import { isClosed, when, type Trade } from './model';
import { lengthsFor, paidOf, spanOf, tradedOn, traceOf, type Bar, type Paid, type Span, type Trace } from './trace';

type Show = (trace: Trace | null) => void;
const MINUTE = 60_000;
/** An open trade's line is read again when it is come back to this much later. */
const FRESH_MS = 5 * MINUTE;
const AT_ONCE = 3;
/** Of those, how many may be for cards not in sight yet: the rest are kept for one that is. */
const AHEAD_AT_ONCE = 2;
/** An exchange that did not answer is not asked ahead for this long. */
const REST_MS = MINUTE;
/** Not answered, a card still in sight asks again after each of these. */
const RETRY_MS = [5_000, 20_000, MINUTE, 3 * MINUTE];
/** Of a trade this lately, an exchange has bars: to send none is not to have answered. */
const LATELY_MS = 3 * 24 * 60 * MINUTE;
/** Bars one request brings for several trades together, at most; of Bitget's older ones, 200 come at a time. */
const TOGETHER = 1_000;
const [BITGET_OLD_MS, BITGET_OLD] = [24 * 24 * 60 * MINUTE, 200];
/** Of the newest trades, how many lines are read before the list is drawn, and how long it may wait for them. */
const [FIRST, PATIENCE_MS] = [24, 200];

const memory = new Map<string, Trace | null>();
/** Of those with no prices, when to ask again. */
const again = new Map<string, number>();
/** Exchanges that send nothing of a day now and then have it an hour later: again in ten minutes, and the longer ago it was the later. */
export const askAgainAt = (closed: number, now: number): number => now + Math.max(10 * MINUTE, (now - closed) / 20);
const viewers = new Map<string, Set<Show>>();

/** What is known of a trade's prices; undefined where they are to be asked for. */
function known(key: string): Trace | null | undefined {
  const trace = memory.get(key);
  return trace === null && Date.now() >= (again.get(key) ?? 0) ? undefined : trace;
}

let opened: Promise<IDBDatabase | null> | null = null;
/** Its name is in lib/owner too, which lets go of it as the account signs out. */
function open(): Promise<IDBDatabase | null> {
  opened ??= new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    const req = indexedDB.open('tradoor-journal', 1);
    req.onupgradeneeded = () => void req.result.createObjectStore('traces');
    req.onsuccess = () => {
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return opened;
}

/** Seconds from the first point, and prices in single precision: more than a card can show. Or that there were none, and when to
 *  ask again. Null is from before that was kept, when one empty answer stood for good: asked for anew. */
type Kept = { from: number; at: Uint32Array; price: Float32Array } | { again: number } | null;

/** What the browser has kept of these, into memory: all in one go, as each on its own stands in the page's way. */
async function read(keys: string[]): Promise<void> {
  const db = await open();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction('traces');
      const traces = tx.objectStore('traces');
      for (const key of keys) {
        const req = traces.get(key);
        req.onsuccess = () => {
          const k = req.result as Kept | undefined;
          if (!k || memory.has(key)) return;
          if ('again' in k) (memory.set(key, null), again.set(key, k.again));
          else memory.set(key, { at: Array.from(k.at, (s) => k.from + s * 1000), price: Array.from(k.price) });
        };
      }
      tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}
let gathering: { keys: string[]; done: Promise<void> } | null = null;
/** One more to read from the browser, with all the others asked for in the same breath. */
function recall(key: string): Promise<void> {
  if (!gathering) {
    const keys: string[] = [];
    gathering = { keys, done: Promise.resolve().then(() => ((gathering = null), read(keys))) };
  }
  gathering.keys.push(key);
  return gathering.done;
}

async function store(key: string, trace: Trace | null): Promise<void> {
  const db = await open();
  const from = trace?.at[0] ?? 0;
  const kept: Kept = trace ? { from, at: Uint32Array.from(trace.at, (ms) => Math.round((ms - from) / 1000)), price: Float32Array.from(trace.price) } : { again: again.get(key) ?? 0 };
  try {
    db?.transaction('traces', 'readwrite').objectStore('traces').put(kept, key);
  } catch {
    // Full or closed: asked for again next time.
  }
}

const isAsked = (ref: MarketRef | null): ref is MarketRef => ref !== null && ref.venue !== 'index';
/** The exchange's own lengths of bar for a trade, the best first. */
function lengthsOf(market: string, ref: MarketRef, span: Span): string[] {
  const own = (length: string) => marketInterval(market, ref.venue, length);
  return [...new Set(lengthsFor(span, pageLimit(ref), (l) => intervalMs(own(l))).map(own))];
}
function barsOf(ref: MarketRef, length: string, { from, to }: { from: number; to: number }): Promise<Bar[]> {
  const ms = intervalMs(length);
  const start = Math.floor(from / ms) * ms;
  return rowsIn(ref, length, { start, end: Math.min(Date.now(), to) }, Math.min(pageLimit(ref), Math.ceil((to - start) / ms) + 1));
}

/** What bars make of a trade: its line, null where it was not at their prices, undefined where they do not cover it. */
function lineIn(rows: readonly Bar[], ms: number, span: Span, paid: readonly Paid[]): Trace | null | undefined {
  const trace = traceOf(rows, ms, span);
  return trace ? (tradedOn(rows, ms, paid) ? trace : null) : undefined;
}

/** From the exchange: the shortest bars it still has of then, where the trade was at their prices. Throws where it did not answer,
 *  which is not to have none. */
export async function ask(market: string, span: Span, paid: readonly Paid[]): Promise<Trace | null> {
  const ref = parseMarket(market);
  if (!isAsked(ref)) return null;
  for (const length of lengthsOf(market, ref, span)) {
    const line = lineIn(await barsOf(ref, length, span), intervalMs(length), span, paid);
    // Longer bars are for a time the exchange has no short ones of, not for prices that are another market's.
    if (line !== undefined) return line;
  }
  return null;
}

interface Job {
  key: string;
  trade: Trade;
  span: Span;
  /** The lengths of bar still to try, the best first. */
  lengths: string[];
  /** Of cards come to together, the first is asked for first. */
  batch: number;
}
/** A trade to ask for; of a market no exchange has, with nothing to try. */
function jobOf(key: string, trade: Trade, span: Span): Job {
  const ref = parseMarket(trade.market);
  return { key, trade, span, lengths: isAsked(ref) ? lengthsOf(trade.market, ref, span) : [], batch: batches };
}
interface Line {
  busy: number;
  waiting: Job[];
  /** Those not in sight yet, the nearest first. */
  ahead: Job[];
  restUntil: number;
}
const lines = new Map<string, Line>();
const lineOf = (t: Trade): Line => {
  const venue = t.market.split(/[-:]/)[0]!;
  const line = lines.get(venue) ?? { busy: 0, waiting: [], ahead: [], restUntil: 0 };
  lines.set(venue, line);
  return line;
};
/** Being asked for now: a card come to meanwhile is told with it, not asked for twice. */
const going = new Set<string>();
/** Not answered so far, and how many times. */
const failed = new Map<string, number>();
let batches = 0;
let pushed = false;
/** Once all the cards come to together are in their lines. */
function soon(): void {
  if (pushed) return;
  pushed = true;
  queueMicrotask(() => {
    pushed = false;
    batches++;
    for (const line of lines.values()) next(line);
  });
}
function next(line: Line): void {
  while (line.busy < AT_ONCE) {
    // Scrolled past before its turn: asked for again if it is come back to.
    line.waiting = line.waiting.filter((j) => viewers.get(j.key)?.size);
    const last = line.waiting.at(-1)?.batch;
    const job = line.waiting.find((j) => j.batch === last) ?? (line.busy < AHEAD_AT_ONCE && Date.now() >= line.restUntil ? line.ahead[0] : undefined);
    if (!job) return;
    const jobs = alongWith(job, [...line.waiting, ...line.ahead]);
    const taken = new Set(jobs.map((j) => j.key));
    line.waiting = line.waiting.filter((j) => !taken.has(j.key));
    line.ahead = line.ahead.filter((j) => !taken.has(j.key));
    line.busy++;
    void bring(line, jobs).finally(() => (line.busy--, next(line)));
  }
}

/** Those of its market that one request can bring with it: near enough in time, on bars of the same length. */
function alongWith(job: Job, others: readonly Job[]): Job[] {
  const [ref, length] = [parseMarket(job.trade.market), job.lengths[0]];
  if (!ref || !length) return [job];
  const most = (from: number) => Math.min(pageLimit(ref), ref.venue.startsWith('bitget') && from < Date.now() - BITGET_OLD_MS ? BITGET_OLD : TOGETHER);
  const all = new Map([[job.key, job]]);
  let { from, to } = job.span;
  for (const j of others) {
    if (all.has(j.key) || j.trade.market !== job.trade.market || j.lengths[0] !== length) continue;
    const [a, b] = [Math.min(from, j.span.from), Math.max(to, j.span.to)];
    if ((b - a) / intervalMs(length) + 2 > most(a)) continue;
    [from, to] = [a, b];
    all.set(j.key, j);
  }
  return [...all.values()];
}

/** Trades' prices, in one request: bars of the first length each still has to try. Those they do not cover go on to the next. */
async function bring(line: Line, all: readonly Job[]): Promise<void> {
  const jobs = all.filter((j) => !going.has(j.key));
  const [ref, length] = [parseMarket(jobs[0]?.trade.market ?? ''), jobs[0]?.lengths[0]];
  if (!ref || !length) return jobs.forEach((j) => settle(j, null));
  for (const j of jobs) going.add(j.key);
  const ms = intervalMs(length);
  const bars = await barsOf(ref, length, { from: Math.min(...jobs.map((j) => j.span.from)), to: Math.max(...jobs.map((j) => j.span.to)) }).catch(() => null);
  for (const j of jobs) going.delete(j.key);
  if (!bars || (bars.length === 0 && jobs.some((j) => j.span.to > Date.now() - LATELY_MS))) {
    line.restUntil = Date.now() + REST_MS;
    return jobs.forEach(refused);
  }
  for (const j of jobs) {
    const trace = lineIn(bars.filter((b) => b[0]! > j.span.from - ms && b[0]! <= j.span.to), ms, j.span, paidOf(j.trade));
    if (trace !== undefined || j.lengths.length === 1) settle(j, trace ?? null);
    else (viewers.get(j.key)?.size ? line.waiting : line.ahead).unshift({ ...j, lengths: j.lengths.slice(1) });
  }
}

/** What came of a trade's asking: kept, and shown to whoever looks at it. */
function settle({ key, trade, span }: Job, trace: Trace | null): void {
  memory.set(key, trace);
  failed.delete(key);
  if (trace === null) again.set(key, askAgainAt(span.closed, Date.now()));
  // Not an open one's, which is out of date in minutes, nor while the market is still on its way through what the card shows.
  if (isClosed(trade) && Date.now() > span.to) void store(key, trace);
  tell(key, trace);
}

/** Not answered: the way from step to step for now, and asked again in a while if it is still looked at, or the next time it is. */
function refused({ key, trade, span }: Job): void {
  if (!viewers.get(key)?.size) return;
  for (const show of viewers.get(key)!) show(null);
  const times = failed.get(key) ?? 0;
  const wait = RETRY_MS[times];
  const letGo = () => (viewers.delete(key), failed.delete(key));
  if (wait === undefined) return void letGo();
  failed.set(key, times + 1);
  setTimeout(() => (viewers.get(key)?.size ? void load(key, trade, span) : letGo()), wait);
}

let warming = 0;
/** Reads the prices of trades soon to be in sight, the nearest first; those named before and not begun are let go. */
export async function warm(trades: readonly Trade[]): Promise<void> {
  const turn = ++warming;
  for (const line of lines.values()) line.ahead = [];
  const jobs = jobsOf(trades).filter((j) => !memory.has(j.key) && !going.has(j.key));
  if (jobs.length === 0) return;
  await Promise.all(jobs.map((j) => recall(j.key)));
  if (turn !== warming) return;
  for (const j of jobs) if (known(j.key) === undefined && !going.has(j.key)) lineOf(j.trade).ahead.push(j);
  soon();
}
const jobsOf = (trades: readonly Trade[]): Job[] =>
  trades.flatMap((trade) => {
    const span = isClosed(trade) ? spanOf(trade, 0) : null;
    return span ? [jobOf(keyOf(trade, span), trade, span)] : [];
  });

/** What the browser has kept of the newest of them is read, so the cards first seen are drawn with their lines. With none, the
 *  database is opened for it. */
export async function ready(trades: readonly Trade[]): Promise<void> {
  void open();
  const newest = trades.length > FIRST ? [...trades].sort((a, b) => when(b) - when(a)).slice(0, FIRST) : trades;
  const keys = jobsOf(newest).map((j) => j.key).filter((k) => !memory.has(k));
  if (keys.length > 0) await Promise.race([Promise.all(keys.map(recall)), new Promise((resolve) => setTimeout(resolve, PATIENCE_MS))]);
}

function tell(key: string, trace: Trace | null): void {
  for (const show of viewers.get(key) ?? []) show(trace);
  viewers.delete(key);
}

async function load(key: string, trade: Trade, span: Span): Promise<void> {
  if (!memory.has(key)) await recall(key);
  const had = known(key);
  if (had !== undefined) return tell(key, had);
  lineOf(trade).waiting.push(jobOf(key, trade, span));
  soon();
}

/** Shows a trade's prices as soon as they are had, null where there are none. Called back, it is not looked at any more. */
export function watchTrace(t: Trade, now: number, show: Show): () => void {
  const span = spanOf(t, now);
  const key = span && keyOf(t, span);
  const had = key ? known(key) : null;
  if (!span || !key || had !== undefined) {
    show(had ?? null);
    return () => {};
  }
  const all = viewers.get(key);
  if (all?.size) {
    all.add(show);
    if (failed.has(key)) show(null);
  } else {
    viewers.set(key, new Set([show]));
    void load(key, t, span);
  }
  return () => void viewers.get(key)?.delete(show);
}
const keyOf = (t: Trade, span: Span): string => [t.market, span.opened, t.status === 'open' ? `open${Math.floor(span.closed / FRESH_MS)}` : span.closed, t.entry].join('|');
