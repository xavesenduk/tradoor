// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Candle history kept in this browser: closed months of one market at one
 * length, each a TDC1 partition gzipped as the server's files are
 * (docs/format.md) — so the chart worker reads them with the decoder it
 * already has. Of a market the server keeps files of, those files as they are,
 * a month's or a year's, each known by the hash of its contents (`sha`). Of any
 * other, what its exchange sent, holding taker buy volume and neither quote
 * volume nor trade count, which no chart reads (46% smaller).
 *
 * A month is kept only once it is `whole`: every bar there, or the exchange
 * asked again about each one missing (fill-worker). A chart reads no other, so
 * a page that never came is fetched again and not drawn as a gap in the market.
 *
 * `held` says, a market and length, which months are kept: of an exchange's,
 * one unbroken run [from, to); whether it reaches the market's listing, its
 * bytes, and when a chart last read it (the cap lets go of the longest unread
 * first). Where the browser keeps no database — a private window may not —
 * nothing is kept and nothing breaks. The history fill writes it; charts read it.
 */

/** Where the page's settings are kept for the chart worker, which cannot read them (history-settings): not a market. */
export const SETTINGS = '~settings';

/** What is kept of one market at one length. */
export interface Held {
  key: string;
  market: string;
  interval: string;
  /** The oldest month kept, and the month after the newest: [from, to). */
  from: number;
  to: number;
  /** `from` is the market's first month: there is nothing older to fetch. */
  listed: boolean;
  bytes: number;
  usedAt: number;
  /** Every month of the run is known to be whole; what was kept up to 2026-12-27 is looked through first. */
  whole?: boolean;
  /** The server's files, by when each begins: its hash. */
  files?: Record<number, string>;
}

export interface MonthRecord {
  key: string;
  /** When it begins: a year's file of the server's, on its first of January. */
  month: number;
  /** A gzipped TDC1 partition. */
  data: Uint8Array;
  /** Nothing missing from it that the exchange has. */
  whole?: boolean;
  /** One of the server's files: its hash, as the manifest gives it. */
  sha?: string;
}

/** Lengths kept: the server's partition format has a code for each. */
export const STORABLE = new Set(['1m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d']);

export const keyOf = (market: string, interval: string): string => `${market}|${interval}`;

/** The UTC month holding `t`, and the one after or before `month`. */
export const monthOf = (t: number): number => {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};
export const monthAfter = (month: number, by = 1): number => {
  const d = new Date(month);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + by, 1);
};

let opened: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  opened ??= new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    const req = indexedDB.open('tradoor-candles', 3);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      if (e.oldVersion < 1) {
        db.createObjectStore('held', { keyPath: 'key' });
        db.createObjectStore('months', { keyPath: ['key', 'month'] });
        return;
      }
      // What was kept of these up to 2026-12-25 lacks a bar where two pages met, KuCoin's three in five: fetched again.
      for (const venue of e.oldVersion < 2 ? ['bitget-spot', 'bitget-perp', 'bingx-perp', 'kucoin-perp'] : []) {
        const [from, to] = [`${venue}:`, `${venue};`];
        req.transaction!.objectStore('held').delete(IDBKeyRange.bound(from, to));
        req.transaction!.objectStore('months').delete(IDBKeyRange.bound([from], [to]));
      }
      // Up to 2026-12-27 one empty answer was taken for a market's listing: each is asked about again.
      const all = req.transaction!.objectStore('held').openCursor();
      all.onsuccess = () => {
        const at = all.result;
        if (!at) return;
        if ((at.value as Held).listed) at.update({ ...(at.value as Held), listed: false });
        at.continue();
      };
    };
    req.onsuccess = () => {
      // Not in the way of a newer page's next change to it.
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return opened;
}

const done = <T>(req: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => ((req.onsuccess = () => resolve(req.result)), (req.onerror = () => reject(req.error))));

/** What is kept of `key`, or null. */
export async function held(key: string): Promise<Held | null> {
  const db = await open();
  if (!db) return null;
  try {
    return ((await done(db.transaction('held').objectStore('held').get(key))) as Held | undefined) ?? null;
  } catch {
    return null;
  }
}

/** Every market and length kept. */
export async function allHeld(): Promise<Held[]> {
  const db = await open();
  if (!db) return [];
  try {
    return ((await done(db.transaction('held').objectStore('held').getAll())) as Held[]).filter((h) => h.key !== SETTINGS);
  } catch {
    return [];
  }
}

/** `key`'s months from `from` to `to`, both included, oldest first. */
export async function months(key: string, from: number, to: number): Promise<MonthRecord[]> {
  const db = await open();
  if (!db) return [];
  try {
    return (await done(db.transaction('months').objectStore('months').getAll(IDBKeyRange.bound([key, from], [key, to])))) as MonthRecord[];
  } catch {
    return [];
  }
}

const run = (tx: IDBTransaction): Promise<void> => new Promise((resolve, reject) => ((tx.oncomplete = () => resolve()), (tx.onerror = tx.onabort = () => reject(tx.error))));

/** What is held of `key` changed as it stands now, whatever another tab has made of it since it was read: null to leave it, or where none is. */
async function change(key: string, to: (h: Held) => Held | null): Promise<void> {
  const db = await open();
  if (!db) return;
  try {
    const tx = db.transaction('held', 'readwrite');
    const h = (await done(tx.objectStore('held').get(key))) as Held | undefined;
    const next = h && to(h);
    if (next) tx.objectStore('held').put(next);
    await run(tx);
  } catch {
    // Nothing kept.
  }
}

/**
 * A month kept, up to `to`, and what is held counted with it, in one step.
 * Null where it was not: no room, no database, or a month that does not join on
 * to the run kept already — a hole would be left between them.
 */
export async function keep(record: MonthRecord, to: number): Promise<Held | null> {
  const db = await open();
  if (!db) return null;
  const { key, month } = record;
  const [market, interval] = key.split('|') as [string, string];
  try {
    const tx = db.transaction(['months', 'held'], 'readwrite');
    const [months, helds] = [tx.objectStore('months'), tx.objectStore('held')];
    let h = (await done(helds.get(key))) as Held | undefined;
    // The server keeps this market's files now, or does no longer: the one kind is not mixed with the other.
    if (h && !h.files !== !record.sha) {
      months.delete(IDBKeyRange.bound([key, -Infinity], [key, Infinity]));
      h = undefined;
    }
    h ??= { key, market, interval, from: Infinity, to: -Infinity, listed: false, bytes: 0, usedAt: Date.now(), whole: true, ...(record.sha && { files: {} }) };
    if (!record.sha && h.from < h.to && (month > h.to || to < h.from)) return null;
    const was = (await done(months.get([key, month]))) as MonthRecord | undefined;
    const next: Held = { ...h, from: Math.min(h.from, month), to: Math.max(h.to, to), bytes: h.bytes + record.data.length - (was?.data.length ?? 0) };
    if (record.sha) next.files = { ...h.files, [month]: record.sha };
    months.put(record);
    helds.put(next);
    await run(tx);
    return next;
  } catch {
    // Full, or gone: the chart still has what the exchange sent.
    return null;
  }
}

/** The page's settings, for the chart worker. */
export async function put(settings: Held): Promise<void> {
  const db = await open();
  try {
    await done(db!.transaction('held', 'readwrite').objectStore('held').put(settings));
  } catch {
    // Nothing kept.
  }
}

/** `key`'s run is known to reach the listing, or to be whole. */
export const mark = (key: string, known: Pick<Partial<Held>, 'listed' | 'whole'>): Promise<void> => change(key, (h) => ({ ...h, ...known }));

/** A chart read `key` now: the cap lets go of it last. */
export const touch = (key: string): Promise<void> => change(key, (h) => ({ ...h, usedAt: Date.now() }));

/** The server's files of `key` that begin at none of `starts`: replaced by others since (a year's by its months'), and gone. */
export async function prune(key: string, starts: ReadonlySet<number>): Promise<void> {
  const db = await open();
  if (!db) return;
  try {
    const tx = db.transaction(['months', 'held'], 'readwrite');
    const [months, helds] = [tx.objectStore('months'), tx.objectStore('held')];
    const h = (await done(helds.get(key))) as Held | undefined;
    const gone = Object.keys(h?.files ?? {}).map(Number).filter((m) => !starts.has(m));
    if (h && gone.length > 0) {
      const files = { ...h.files };
      let { bytes } = h;
      for (const m of gone) {
        bytes -= ((await done(months.get([key, m]))) as MonthRecord | undefined)?.data.length ?? 0;
        months.delete([key, m]);
        delete files[m];
      }
      helds.put({ ...h, files, bytes });
    }
    await run(tx);
  } catch {
    // As it was.
  }
}

/** One market's history, every length, or every market's; or what `which` says of them: gone. */
export async function forget(which?: string | ((h: Held) => boolean)): Promise<void> {
  const db = await open();
  if (!db) return;
  try {
    const tx = db.transaction(['months', 'held'], 'readwrite');
    for (const h of (await done(tx.objectStore('held').getAll())) as Held[]) {
      if (h.key === SETTINGS || !(typeof which === 'function' ? which(h) : which === undefined || h.market === which)) continue;
      tx.objectStore('held').delete(h.key);
      tx.objectStore('months').delete(IDBKeyRange.bound([h.key, -Infinity], [h.key, Infinity]));
    }
    await run(tx);
  } catch {
    // Nothing kept.
  }
}
