// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * How the book looks farther out than an exchange's stream tells: OKX streams
 * 400 levels, some fifty dollars of BTC, and Hyperliquid twenty. Both give a
 * deeper picture when asked — OKX 5,000 levels, Hyperliquid the same twenty of
 * rounded prices, which reach as far as the rounding is coarse. The Order Book
 * reads it only past where the live book ends (crates/book-wasm, `Book::levels`).
 */
import { contractSize, rest } from '../lib/orderflow';
import { coarseFor, stitch, type Coarse, type Levels } from '../lib/book-deep';
import type { Venue } from '../lib/markets';
import { coarseBook } from '../venues/hyperliquid/flow';
import { Connection } from './streams';

export type Picture = (bids: Levels, asks: Levels) => void;

const OKX_MS = 10_000;
const HYPER_MS = 15_000;

/** A picture asked for every so often; what fails is asked for again at the next. */
function repeat(ms: number, ask: () => Promise<void>): () => void {
  const go = () => void ask().catch(() => {});
  go();
  const timer = setInterval(go, ms);
  return () => clearInterval(timer);
}

const pairs = (rows: unknown, size = 1): Levels => (Array.isArray(rows) ? rows.map((r): [number, number] => (Array.isArray(r) ? [Number(r[0]), Number(r[1]) * size] : [Number(r.px), Number(r.sz)])) : []);

function okx(venue: Venue, native: string, tell: Picture): () => void {
  return repeat(OKX_MS, async () => {
    const size = await contractSize(venue, native);
    const { data } = (await rest(`https://www.okx.com/api/v5/market/books-full?instId=${encodeURIComponent(native)}&sz=5000`)) as { data?: { bids: unknown; asks: unknown }[] };
    if (data?.[0]) tell(pairs(data[0].bids, size), pairs(data[0].asks, size));
  });
}

/** A socket for each rounding, whoever asks: one no longer read closes by itself. */
const coarser = new Map<string, Connection>();
function coarseSocket(coarse: Coarse): Connection {
  const key = `${coarse.nSigFigs}|${coarse.mantissa ?? ''}`;
  let conn = coarser.get(key);
  if (!conn) coarser.set(key, (conn = new Connection(coarseBook(coarse))));
  return conn;
}

function hyperliquid(native: string, price: number, step: number, tell: Picture): () => void {
  let near: [Levels, Levels] = [[], []];
  let far: [Levels, Levels] = [[], []];
  const say = () => tell(stitch(near[0], far[0], true), stitch(near[1], far[1], false));
  const offs: (() => void)[] = [];
  const coarse = coarseFor(price, step);
  if (coarse) {
    const conn = coarseSocket(coarse);
    offs.push(
      conn.add(
        conn.topic({ kind: 'book', symbol: native }, 'hyperliquid-perp'),
        {
          message: (m) => {
            if (m.kind !== 'book') return;
            near = [m.bids, m.asks];
            say();
          },
          state: () => {},
        },
        true,
      ),
    );
  }
  const ask = async (nSigFigs: number): Promise<[Levels, Levels]> => {
    const res = await fetch('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'l2Book', coin: native, nSigFigs }), signal: AbortSignal.timeout(7_000) });
    const { levels } = (await res.json()) as { levels?: [unknown, unknown] };
    return [pairs(levels?.[0]), pairs(levels?.[1])];
  };
  offs.push(
    repeat(HYPER_MS, async () => {
      const [a, b] = await Promise.all([ask(3), ask(2)]);
      far = [stitch(a[0], b[0], true), stitch(a[1], b[1], false)];
      say();
    }),
  );
  return () => {
    for (const off of offs) off();
  };
}

/** Keeps telling how `native`'s book looks far out, for rows of `step`; null where the venue has no such picture. */
export function farBook(venue: Venue, native: string, price: number, step: number, tell: Picture): (() => void) | null {
  if (venue === 'okx-perp' || venue === 'okx-spot') return okx(venue, native, tell);
  if (venue === 'hyperliquid-perp' && !native.startsWith('testnet:')) return hyperliquid(native, price, step, tell);
  return null;
}
