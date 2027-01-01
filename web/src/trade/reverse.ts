// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A position turned round: closed at the market with its TP / SL, and once it is gone as much opened the other way.
 * Two orders, never one of double the size: where an account holds a long and a short apart that one opens a second
 * position beside the first, and anywhere it leaves the old side's TP / SL behind.
 */
import { roundDown } from './basket-plan';
import { LEFT, type Books, type Guards, type MarketInfo, type OrderRequest, type Position } from './protocol';
import { guard, unanswered } from './venues/common';

/** What is known of the coin: its market, its book, and what the person holds an order to. */
interface Known {
  market?: MarketInfo;
  book?: Books[string];
  guards: Guards;
}

/** Whether the position closed all the same, though not all of it went through. */
export const closedAnyway = (no: string): boolean => no.startsWith('Closed, but');

/**
 * Why it did not go through, or null. What would refuse the order that opens is asked before the position closes,
 * and that order goes only once `close` says nothing of the position is left.
 */
export async function turnRound(
  p: Pick<Position, 'coin' | 'size' | 'value' | 'entry'> | undefined,
  at: Known,
  close: () => Promise<string | null>,
  open: (req: Omit<OrderRequest, 'guards'>) => Promise<string | null>,
): Promise<string | null> {
  if (!p || !p.size) return 'There is no position to reverse';
  const buy = p.size < 0;
  const held = Math.abs(p.size);
  const size = at.market ? roundDown(held, at.market.szDecimals) : held;
  if (at.market) {
    const no = guard(at.market, undefined, buy, size, (buy ? at.book?.ask : at.book?.bid) || Math.abs(p.value) / held || p.entry, at.guards, false);
    if (no) return no;
  }
  const no = await close();
  if (no) return no.startsWith(LEFT) ? `${no}. Nothing was opened the other way` : no;
  const not = await open({ coin: p.coin, buy, size, kind: 'market' });
  return not && (unanswered(not) ? `Closed, but it is not known whether the other side opened: ${not}` : `Closed, but nothing opened the other way: ${not}`);
}
