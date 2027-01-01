// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The history fill: a market's candles fetched back to its listing, a closed
 * month at a time, and kept in this browser (candle-store) for the charts to
 * read. One market at a time, the one the page says a chart shows; only while
 * the page is on screen.
 *
 * Of a market the server keeps files of, those files, newest first, each checked
 * against the hash its manifest gives. Of any other — every ticker but a few —
 * what its exchange has, by a file loaded then (fill-exchange). What it is doing
 * is told to the page.
 */
import { forget, held, keep, keyOf, monthAfter, monthOf, prune } from './candle-store';
import { makeRoom, storeSettings } from './candle-keep';
import { STEP } from './tdc-write';
import exchangeUrl from './fill-exchange.ts?worker&url';
import type { Fill } from './fill-exchange';

export type FillState =
  /** Fetching: back to `from` so far. */
  | 'filling'
  /** The exchange asked to wait, or its share is spent: going on at `until`. */
  | 'waiting'
  /** Back to the listing, or as far as the exchange keeps. */
  | 'done'
  /** The server keeps this market's files: nothing to fill. */
  | 'server'
  /** The exchange reaches a page only through the tradoor server, or its history does not suit a fill. */
  | 'relayed'
  /** This network does not reach the exchange. */
  | 'unreachable'
  /** The space set aside is full of this market alone. */
  | 'full'
  | 'failed';

export interface FillStatus {
  market: string;
  interval: string;
  state: FillState;
  /** The oldest bar kept, when any is. */
  from?: number;
  listed?: boolean;
  bytes?: number;
  until?: number;
  /** The exchange, for `waiting` and `unreachable`. */
  host?: string;
}

export type FillMessage =
  | { t: 'want'; market: string; interval: string }
  | { t: 'drop' }
  | { t: 'visible'; on: boolean }
  | { t: 'settings'; on: boolean; cap: number }
  | { t: 'forgot' };

let target: { market: string; interval: string } | null = null;
let visible = true;
let on = true;
let cap = 500e6;
let wake: (() => void) | null = null;

/** Sleeps `ms`, or until a message changes what to do. */
const nap = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, Math.min(ms, 2 ** 31 - 1)));
    wake = () => {
      clearTimeout(timer);
      resolve();
    };
  });
const rouse = () => {
  const w = wake;
  wake = null;
  w?.();
};

const tell = (status: FillStatus) => postMessage(status);

/** Thrown to give up the market in hand: what to do changed, or it cannot be filled. */
class Stop extends Error {
  constructor(
    readonly state: FillState | null,
    readonly host?: string,
  ) {
    super(state ?? 'changed');
  }
}

/** One of the server's files, as its manifest lists it. */
interface ServerFile {
  /** `2024`, `2026-11` or `2026-12-26`. */
  period: string;
  sha256: string;
  bytes: number;
}

/** The files the server keeps of a market, by length; null for none. Throws where it does not say: a market of its is not to be filled from the exchange for one lost answer. */
async function serverFiles(market: string): Promise<Record<string, ServerFile[] | undefined> | null> {
  const res = await fetch(`/data/${market.replace(':', '/')}/manifest.json`, { cache: 'no-cache' });
  if (res.status >= 500) throw new Error(`the server answered ${res.status}`);
  if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) return null;
  return ((await res.json()) as { bases: Record<string, ServerFile[] | undefined> }).bases;
}

/** The length of its files a chart asking for `interval` reads: that one, else what it is folded from (history.ts `openSeries`). */
const servedAt = (bases: Record<string, ServerFile[] | undefined>, interval: string): string | undefined =>
  [interval, STEP[interval]! < 3_600e3 ? '1m' : STEP[interval]! < 86_400e3 ? '1h' : '1d'].find((b) => bases[b]?.length);

/** A pause between two of the server's files: a visitor gone in a minute has not been sent years of them. */
const FILE_PAUSE_MS = 1_000;

/** Whether this browser pays for what it is sent, as far as it says: files a chart may never read are left then. */
const metered = (): boolean => {
  const c = (navigator as unknown as { connection?: { saveData?: boolean; type?: string } }).connection;
  return c?.saveData === true || c?.type === 'cellular';
};

/** The server's files of the months and years over, kept as they are. The days of this month come with each chart: a month's file takes their place soon. */
async function keepFiles(job: NonNullable<typeof target>, bases: Record<string, ServerFile[] | undefined>, at: string): Promise<void> {
  const key = keyOf(job.market, at);
  // From its exchange, before the server had them: read by no chart now.
  await forget((h) => h.market === job.market && !h.files && !!servedAt(bases, h.interval));
  const files = bases[at]!.filter((f) => f.period.length < 8 && f.sha256).map((f) => ({ ...f, start: Date.parse(f.period) })).sort((a, b) => b.start - a.start);
  for (const f of files) {
    if ((await held(key))?.files?.[f.start] === f.sha256) continue;
    if (metered()) return;
    if (!(await makeRoom(key, f.bytes, cap))) throw new Stop('full');
    const res = await fetch(`/data/${job.market.replace(':', '/')}/${at}/${f.period}.tdc.gz?v=${f.sha256.slice(0, 12)}`, { cache: 'no-store', signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`history file ${at}/${f.period} answered ${res.status}`);
    const data = new Uint8Array(await res.arrayBuffer());
    const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map((b) => b.toString(16).padStart(2, '0')).join('');
    // Not the file the manifest means: cut short, or unzipped on the way.
    if (sha !== f.sha256) throw new Error(`history file ${at}/${f.period} is not what the server lists`);
    if (target !== job || !visible || !on) throw new Stop(null);
    const to = f.period.length === 4 ? Date.UTC(Number(f.period) + 1, 0, 1) : monthAfter(f.start);
    if (!(await keep({ key, month: f.start, data, sha }, to))) throw new Stop('full');
    await nap(FILE_PAUSE_MS);
    if (target !== job || !visible || !on) throw new Stop(null);
  }
  await prune(key, new Set(files.map((f) => f.start)));
}

async function fill(job: NonNullable<typeof target>): Promise<void> {
  const { market, interval } = job;
  const bases = market.startsWith('index:') ? null : await serverFiles(market);
  const at = bases && servedAt(bases, interval);
  if (at) {
    await keepFiles(job, bases, at);
    throw new Stop('server');
  }
  await import(/* @vite-ignore */ exchangeUrl);
  const over = () => target !== job || !visible || !on;
  await (self as unknown as { tradoorFill: Fill }).tradoorFill({ market, interval, cap: () => cap, over, nap, tell, stop: (state, host) => new Stop(state, host) });
}

async function run(): Promise<void> {
  for (;;) {
    const job = target;
    if (!job || !visible || !on) {
      await nap(3_600_000);
      continue;
    }
    try {
      await fill(job);
      // Done: looked at again when a month closes (candle-keep `openMonth`), or when told.
      await nap(monthAfter(monthOf(Date.now())) - Date.now() + 360_000);
    } catch (e) {
      if (e instanceof Stop && e.state === null) continue;
      if (e instanceof Stop) tell({ market: job.market, interval: job.interval, state: e.state!, host: e.host });
      else tell({ market: job.market, interval: job.interval, state: 'failed' });
      // Not this market again until the page says another, or in an hour.
      if (target === job) await nap(e instanceof Stop ? 3_600_000 : 300_000);
    }
  }
}

onmessage = (e: MessageEvent<FillMessage>) => {
  const m = e.data;
  if (m.t === 'want') {
    if (target?.market !== m.market || target.interval !== m.interval) target = { market: m.market, interval: m.interval };
  } else if (m.t === 'drop') target = null;
  else if (m.t === 'visible') visible = m.on;
  else if (m.t === 'settings') {
    ({ on, cap } = m);
    // For the charts, which keep what they fetch (kept.ts).
    void storeSettings(on, cap);
  }
  else if (m.t === 'forgot') target = target && { ...target };
  rouse();
};

void run();
