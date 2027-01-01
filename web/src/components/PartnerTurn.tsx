// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { createSignal, For, onCleanup } from 'solid-js';
import { EXCHANGES, ExchangeLogo } from '../lib/exchanges';
import { tl, tlf } from '../lib/i18n';

/** The trading partners (trade/protocol's PARTNER_VENUES, not loaded at start-up). */
const PARTNERS = [['bybit', 'Bybit'], ['gate', 'Gate'], ['bitget', 'Bitget']] as const;
/** How long each partner shows before the next. */
const PARTNER_MS = 5000;

/** The partners in turn: one class changed every five seconds, nothing measured and no script between; never in a hidden tab. Held while a pointer or the focus is on it; all at once for a reader who wants less motion. A click opens the exchanges to connect. */
export function PartnerTurn() {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [at, setAt] = createSignal(0);
  let held = false;
  if (!still) {
    const turn = setInterval(() => !held && !document.hidden && setAt((at() + 1) % PARTNERS.length), PARTNER_MS);
    onCleanup(() => clearInterval(turn));
  }
  return (
    <button
      class="partners"
      classList={{ still }}
      data-tip={still ? 'Trading partners of tradoor' : tlf('{0} is live on tradoor as a trading partner: trade there on your own account. Click to connect', PARTNERS[at()]![1])}
      aria-label={`${tl('Trading partners of tradoor')}: Bybit, Gate, Bitget`}
      onPointerEnter={() => (held = true)}
      onPointerLeave={() => (held = false)}
      onFocus={() => (held = true)}
      onBlur={() => (held = false)}
      onClick={() => void import('../trade/AccountSwitcher').then((m) => m.manageAccounts(true))}
    >
      <span class="tag">{tl('Partner')}</span>
      <span class="turn">
        <For each={PARTNERS}>
          {([id, name], i) => (
            <span class="one" classList={{ on: still || at() === i() }}>
              <ExchangeLogo exchange={EXCHANGES[id]} size={13} />
              <span>{name}</span>
            </span>
          )}
        </For>
      </span>
    </button>
  );
}
