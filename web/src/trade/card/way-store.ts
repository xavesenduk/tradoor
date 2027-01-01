// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The prices a share card draws (card/way), from the exchange, by the journal's own reader of a trade's.
 * Only of the market it was traded on: none is better than another's.
 */
import { ask } from '../../journal/trace-store';
import type { Way } from './face';
import type { Shot } from './shot';
import { passes, spanOf } from './way';

/** A position's is read again when its card is opened this much later. */
const FRESH = 120_000;

const read = new Map<string, { at: number; way: Promise<Way | null> }>();
/** Null where the exchange has none of then. Throws where it did not answer. */
export function wayOf(s: Shot, market: string, now = Date.now()): Promise<Way | null> {
  const key = [market, s.entry, s.opened, s.closed ? s.at : 'held'].join('|');
  const had = read.get(key);
  if (had && (s.closed || now - had.at < FRESH)) return had.way;
  const { span, opened, said } = spanOf(s, now);
  const way = ask(market, span, []).then((trace) => (trace && passes(trace, [s.last ?? s.entry, ...(opened === null ? [] : [s.entry])]) ? { trace, opened, closed: span.closed, said } : null));
  read.set(key, { at: now, way });
  way.catch(() => read.delete(key));
  return way;
}
