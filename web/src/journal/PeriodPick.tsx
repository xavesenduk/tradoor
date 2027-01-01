// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** The stretch of time shown: a week, a month, a year or all of it, and the one before and after it a press away. */
import { Show } from 'solid-js';
import { tl } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { periodName } from './cards';
import type { Trade } from './model';
import { Pick } from './parts';
import { type Period, REACHES, stepped, turns, turnTo } from './period';

export function PeriodPick(props: { period: Period; trades: Trade[]; onPeriod: (p: Period) => void; class?: string }) {
  const can = () => turns(props.period, props.trades);
  return (
    <span class="jx-period">
      <Pick items={REACHES} value={props.period.reach} label="Period" onChange={(r) => r !== props.period.reach && props.onPeriod(turnTo(r, props.period, props.trades))} class={props.class} />
      <Show when={props.period.reach !== 'all'}>
        <span class="jx-step">
          <button class="iconbtn prev" aria-label={tl('Previous')} disabled={!can().back} onClick={() => props.onPeriod(stepped(props.period, -1))}>
            <Icon name="chevron" size={12} />
          </button>
          <b class="num" aria-live="polite">{periodName(props.period)}</b>
          <button class="iconbtn next" aria-label={tl('Next')} disabled={!can().on} onClick={() => props.onPeriod(stepped(props.period, 1))}>
            <Icon name="chevron" size={12} />
          </button>
        </span>
      </Show>
    </span>
  );
}
