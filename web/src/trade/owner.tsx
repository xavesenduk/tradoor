// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { VENUE_NAME, type AccountRef } from './protocol';
import { VenueLogo } from './venue-logo';

/** Whose a row is: its exchange's own mark, then the account's name. */
export function Owner(props: { a: AccountRef; size?: number }) {
  return (
    <span class="om-owner" data-tip={`${VENUE_NAME[props.a.venue] ?? props.a.venue} · ${props.a.label}`}>
      <VenueLogo venue={props.a.venue} size={props.size ?? 14} />
      <span>{props.a.label}</span>
    </span>
  );
}
