// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The trading accounts' trades kept in the journal: each account's fills
 * worked into round trips — a position from flat back to flat, or still
 * open — and written to the journal, by where each came from, whenever they
 * change: their fills, and an open one's take profit and stop. Only for a
 * browser signed in with Telegram: the journal is an account's. Fills,
 * prices and sizes go to tradoor's server for the journal; no key ever does.
 */
import { createEffect, createMemo, createRoot } from 'solid-js';
import { catalog, json, type Product } from '../lib/api';
import { session } from '../lib/owner';
import { journalSync, trade } from './client';
import { type AccountRef, type AccountState, isExit } from './protocol';
import { keepSent } from './keep-sent';
import { chartFor } from './names';
import { type Before, newBefore, tradesOf } from './trips';

/** After a change, for the rest of what came with it: a position and the fill that made it, a TWAP's slices. */
const SETTLE_MS = 2_000;
const RETRY_MS = 30_000;

/** An account's fills and what it holds, for whether anything came since. */
const stood = (s: AccountState): string => `${s.fills.length}:${s.fills[0]?.tid ?? ''}:${s.positions.map((p) => `${p.coin}${p.size}`).join()}`;

let started = false;

export function startJournalSync(): void {
  if (started || !session()) return;
  started = true;
  let markets: Promise<Product[]> | undefined;
  const sent = new Map<string, string>();
  /** By account: what was held before each fill, and how the account stood when that last came out otherwise. */
  const before = new Map<string, { of: Before; unsure?: string }>();
  const later = keepSent(push, SETTLE_MS, RETRY_MS);
  // A phone locked just after a trade is closed sends nothing more: what waits goes now.
  document.addEventListener('visibilitychange', () => document.hidden && later.now());
  createRoot(() => {
    // What a trip is made of: each account's fills, the size it holds of each coin, and its take profits and
    // stops. Not its PnL, which moves with every tick of the price and would hold the push off for ever.
    const made = createMemo(() =>
      trade
        .accounts()
        .map((a) => {
          const s = trade.states()[a.id];
          return `${a.id}:${s ? stood(s) : ''}:${s?.uid ?? ''}:${s?.orders.filter(isExit).map((o) => `${o.oid}${o.trigger}`).join() ?? ''}`;
        })
        .join('|'),
    );
    createEffect(() => {
      // Read here so the effect runs again when any of them changes.
      void [made(), journalSync()];
      later.changed();
    });
  });

  /** False when an account's trades did not get there, or wait for a fill or a position still on its way. */
  async function push(): Promise<boolean> {
    if (!session() || !journalSync()) return true;
    let all = true;
    // Not read (the server away as the page opened), it is asked for again with the next try.
    const products = await (markets ??= catalog().then((c) => c.products)).catch(() => (markets = undefined));
    if (!products) return false;
    const marketOf = (a: AccountRef, coin: string) => chartFor(products, a.venue, coin)?.market ?? null;
    // Training's trades are its own statistics, never the journal's.
    for (const a of trade.accounts().filter((x) => x.venue !== 'paper')) {
      const s = trade.states()[a.id];
      if (!s || !journalSync()) continue;
      const b = before.get(a.id) ?? { of: newBefore() };
      before.set(a.id, b);
      // Unsure of a coin, and nothing more has come since the last try: it is as it now stands.
      const trips = tradesOf(a, s, (coin) => marketOf(a, coin), b.of, b.unsure === stood(s));
      b.unsure = b.of.doubt ? stood(s) : undefined;
      if (b.of.doubt) all = false;
      // Sent again only when they changed.
      const body = JSON.stringify(trips);
      if (!trips.length || sent.get(a.id) === body) continue;
      try {
        await json('/api/journal/sync', { method: 'POST', body: { trades: trips.slice(-2000) } });
        sent.set(a.id, body);
      } catch {
        // Not now (offline, the server away): tried again in a while, or with the next change.
        all = false;
      }
    }
    return all;
  }
}
