// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The order system's use, sent to tradoor's server for the owner's status
 * page: the trading accounts connected, and the fills of orders tradoor
 * placed (not the account's other trades). The exchange's account is hashed
 * there; no key, price or coin is sent. Nothing is sent while the journal's
 * switch is off (`journalSync`): one switch for all that is told of trades.
 */
import { createEffect, createRoot } from 'solid-js';
import { json } from '../lib/api';
import { accountRow, fillRows, takenOut, type AccountRow } from './counted';
import { journalSync, trade } from './client';

let started = false;

export function startTradeCounts(): void {
  if (started) return;
  started = true;
  const sent = new Set<string>();
  let accountsSent = '';
  // This browser's accounts since the page opened. It speaks for these alone: the keys of another device are not here.
  const had = new Map<string, AccountRow>();
  // After a failed send (server down, or one without the count), a minute before the next try.
  let restUntil = 0;
  createRoot(() => {
    let pending: ReturnType<typeof setTimeout> | undefined;
    let hurried = false;
    // Sent 10 s after the first change, not after 10 s without one: an open position changes the
    // account every few seconds, and a quiet spell never came while one was open.
    createEffect(() => {
      const on = (trade.states(), journalSync());
      // Another tradoor account's open: those before were its owner's, not taken out.
      if (!trade.ready()) return had.clear();
      const now = counted().map(accountRow);
      for (const r of now) had.set(JSON.stringify(r), r);
      if (!on) return;
      // One taken out is said at once: the page may be closed next.
      const out = had.size > now.length;
      if (out && !hurried) pending = void clearTimeout(pending);
      hurried = out;
      pending ??= setTimeout(
        () => {
          pending = undefined;
          void push();
        },
        out ? 300 : 10_000,
      );
    });
  });

  // Real money alone: training's paper account, testnets and demo accounts are not counted.
  function counted() {
    return trade.accounts().filter((a) => a.venue !== 'paper' && a.network === 'mainnet');
  }

  async function push(): Promise<void> {
    if (Date.now() < restUntil || !trade.ready() || !journalSync()) return;
    const list = counted();
    const accounts = list.map(accountRow).slice(0, 50);
    const gone = takenOut(had.values(), list.map(accountRow)).slice(0, 50);
    const fills = list.flatMap((a) => fillRows(a, trade.states()[a.id]?.fills ?? [])).filter((f) => !sent.has(`${f.venue}:${f.network}:${f.account}:${f.tid}`));
    const shown = JSON.stringify(accounts);
    if (!fills.length && !gone.length && shown === accountsSent) return;
    try {
      for (let i = 0; i < Math.max(fills.length, 1); i += 2000) {
        if (!journalSync()) return;
        const part = fills.slice(i, i + 2000);
        await json('/api/trade/counts', { method: 'POST', body: i ? { fills: part } : { accounts, gone, fills: part } });
        for (const f of part) sent.add(`${f.venue}:${f.network}:${f.account}:${f.tid}`);
      }
      accountsSent = shown;
      for (const r of gone) had.delete(JSON.stringify(r));
    } catch {
      // Not now (offline, not the order system's account): a change after a minute tries again.
      restUntil = Date.now() + 60_000;
    }
  }
}
