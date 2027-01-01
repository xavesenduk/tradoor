// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * How a kind of panel was last set, kept in this browser: one closed and added
 * again, or a second one, starts there (`lastSet` in lib/prefs) and not from
 * the defaults. Each panel's own settings stay the workspace's; only Reset,
 * which is a setting like any other, takes what is kept back to the defaults.
 */
import { createEffect, onCleanup } from 'solid-js';
import { lastKey, readPref, writePref } from './prefs';

/** Keeps `now` each time it changes. `plain`: as one starts that was never set. */
export function keepLast(kind: string, now: () => object, plain: object): void {
  let last = '';
  createEffect(() => {
    const next = JSON.stringify(now());
    if (last && next !== last) writePref(lastKey(kind), next);
    last = next;
  });
  // One set before any was kept: as it closes, unless it is as they all start.
  onCleanup(() => {
    if (last !== JSON.stringify(plain) && readPref(lastKey(kind)) === null) writePref(lastKey(kind), last);
  });
}
