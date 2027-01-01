// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A period's parts side by side, each as high as what it made: a year's months, a
 * month's weeks, a week's days. A press opens that one, down to a day's own trades.
 */
import { createMemo, For, Show } from 'solid-js';
import { tl, tlf } from '../lib/i18n';
import { stretchName, STRETCHES } from './cards';
import { groupBy, localDay, money, pnl, type Trade } from './model';
import { manyTrades, tone } from './parts';
import { type Period, periodAt, type Stretch, stretchesOf } from './period';

/** `+1.2K`, `−85`, `+4.5`: a sum, short. */
export function shortSum(v: number): string {
  const a = Math.abs(v);
  const text = a < 9.95 ? a.toFixed(1).replace(/\.0$/, '') : a < 999.5 ? String(Math.round(a)) : a < 9_950 ? `${(a / 1000).toFixed(1)}K` : a < 999_500 ? `${Math.round(a / 1000)}K` : `${(a / 1_000_000).toFixed(1)}M`;
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}$${text}`;
}

export function Columns(props: { trades: Trade[]; period: Period; onPeriod: (p: Period) => void; onDay: (day: string) => void }) {
  const parts = createMemo(() => stretchesOf(props.period, props.trades).map((s) => ({ s, made: s.trades.reduce((sum, t) => sum + pnl(t)!, 0), won: groupBy(s.trades, () => 'all')[0]?.winRate ?? 0 })));
  const ends = createMemo(() => {
    const [lo, hi] = [Math.min(0, ...parts().map((p) => p.made)), Math.max(0, ...parts().map((p) => p.made))];
    return { lo, hi, all: Math.max(0.01, hi - lo) };
  });
  const long = () => parts().some((p) => stretchName(p.s, props.period).length > 3);
  const open = (s: Stretch) => (s.reach === 'day' ? props.onDay(localDay(s.from)) : props.onPeriod(periodAt(s.reach, s.from)));
  return (
    <Show when={parts().length > 0}>
      <section class="jx-part">
        <header>
          <h3>{tl(STRETCHES[parts()[0]!.s.reach])}</h3>
        </header>
        <div class="jx-cols num" classList={{ many: parts().length > 8, long: long(), under: ends().lo < 0 }} style={{ '--zero': `${(ends().hi / ends().all) * 100}%` }}>
          <For each={parts()}>
            {(p) => (
              <button
                class={`jx-col ${p.made < 0 ? 'down' : 'up'}`}
                classList={{ peak: p.s.trades.length > 0 && (p.made === ends().hi || p.made === ends().lo) }}
                disabled={p.s.trades.length === 0}
                aria-label={`${stretchName(p.s, props.period)}: ${money(p.made)}`}
                data-tip={p.s.trades.length > 0 ? `${money(p.made)}, ${tlf('{0} · {1}% won', manyTrades(p.s.trades.length), p.won.toFixed(0)).split(' · ').join(tl(', '))}` : undefined}
                onClick={() => open(p.s)}
              >
                <span class="stand">
                  <Show when={p.s.trades.length > 0}>
                    <i style={{ height: `${(Math.abs(p.made) / ends().all) * 100}%` }} />
                    <b class={tone(p.made)} style={{ '--h': `${(Math.abs(p.made) / ends().all) * 100}%` }}>
                      {shortSum(p.made)}
                    </b>
                  </Show>
                </span>
                <span class="of">{stretchName(p.s, props.period)}</span>
              </button>
            )}
          </For>
        </div>
      </section>
    </Show>
  );
}
