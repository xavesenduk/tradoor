// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Hyperliquid: perpetuals, and trade.xyz's stocks and indices. Its API takes
 * POSTed JSON alone.
 *
 * Here: every trade and the order book (`FLOW`), for the DOM, the tape and
 * footprints.
 */
import type { Coarse } from '../../lib/book-deep';
import { num, relay, type Json, type Protocol } from '../kit';
import { book } from '../kit-frames';

/** Hyperliquid: the twenty best levels a side, whole every time. `coarse`: of prices rounded so, for a book that reaches farther. */
function flowSocket(urls: string[], coarse?: Coarse): Protocol {
  return {
    urls,
    topic: (spec) => `${spec.kind === 'book' ? 'l2Book' : 'trades'}|${spec.symbol}`,
    frames: (method, topics) =>
      topics.map((t) => {
        const [type, coin] = t.split('|');
        return { method, subscription: { type, coin, ...coarse } };
      }),
    read(m, emit) {
      if (m.channel === 'trades' && Array.isArray(m.data)) {
        // `B`: the aggressor bought; `A`: it sold into the bid.
        for (const t of m.data as Json[]) emit(`trades|${t.coin}`, { kind: 'print', time: num(t.time), price: num(t.px), qty: num(t.sz), buy: t.side === 'B' });
      } else if (m.channel === 'l2Book' && m.data && typeof m.data === 'object') {
        const d = m.data as Json;
        const [bids, asks] = Array.isArray(d.levels) ? (d.levels as unknown[]) : [];
        const side = (rows: unknown) => (Array.isArray(rows) ? rows.map((r) => [(r as Json).px, (r as Json).sz]) : []);
        emit(`l2Book|${d.coin}`, book(true, side(bids), side(asks)));
      }
    },
    heartbeat: { method: 'ping' },
  };
}

/** A coarser book, on a socket of its own: what comes does not say how coarse it is. */
export const coarseBook = (coarse: Coarse): Protocol => flowSocket(['wss://api.hyperliquid.xyz/ws', ...relay('hyperliquid')], coarse);

/** Every trade and the book: sockets for the DOM, the tape and footprints, by name. */
export const FLOW: Record<string, () => Protocol> = {
  hyperliquid: () => flowSocket(['wss://api.hyperliquid.xyz/ws', ...relay('hyperliquid')]),
};
