// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The card over a flow mark, in the footprint's and heatmap's lens style: the
 * market it was counted on (exchange, perp or spot), the minute and price, a
 * bar of who took it, and what was bought, sold and the balance; of a single
 * order, its time, average price and size. Loaded the first time a mark is hovered.
 */
import { Show } from 'solid-js';
import { digitsFor } from '../lib/alerts';
import type { FlowMinute } from '../lib/api';
import { ExchangeLogo, exchangeOfVenue } from '../lib/exchanges';
import { formatPrice, formatTurnover, formatVolume } from '../lib/format';
import { tl } from '../lib/i18n';
import { parseMarket, symbolOf, venueLabel } from '../lib/markets';
import { formatClock } from '../lib/timezone';

export default function FlowLens(props: { mark: FlowMinute; x: number; y: number; box: HTMLDivElement; market: string; coins: boolean; order: boolean }) {
  const m = () => props.mark;
  /** In dollars, or in coins at the price the minute ended on, as the marks are. */
  const size = (v: number) => (props.coins ? formatVolume(Math.abs(v) / m().price) : `$${formatTurnover(Math.abs(v))}`);
  const signed = (v: number) => `${v < 0 ? '-' : v > 0 ? '+' : ''}${size(v)}`;
  const up = () => m().deltaUsd > 0;
  /** Beside each figure of the split: over them, it would push the line onto a second. */
  const coin = () => (props.coins ? ` ${symbolOf(props.market).replace(/(USDT|USDC|USD)$/, '')}` : '');
  return (
    <div class="heat-lens fp-lens flow-lens" style={{ left: `${Math.min(props.x + 16, props.box.clientWidth - 216)}px`, top: `${Math.max(4, Math.min(props.y + 12, props.box.clientHeight - 150))}px` }}>
      <div class="heat-lens-head">
        <span class="flow-lens-where">
          <ExchangeLogo exchange={exchangeOfVenue(parseMarket(props.market)?.venue ?? '')} size={13} />
          <b>{symbolOf(props.market)}</b>
          <span class="dim">{venueLabel(props.market)}</span>
        </span>
        <span class="dim">
          {formatClock(m().at)} · {formatPrice(m().price, digitsFor(props.market, m().price))}
        </span>
      </div>
      <div class="flow-lens-big" classList={{ up: up(), down: !up() }}>
        {signed(m().deltaUsd)} <span class="dim">{tl(props.order ? (up() ? 'bought by one order' : 'sold by one order') : up() ? 'net bought in a minute' : 'net sold in a minute')}</span>
      </div>
      <Show when={m().buyUsd !== undefined && m().sellUsd !== undefined}>
        <div class="fp-split">
          <i class="up" style={{ flex: m().buyUsd }} />
          <i class="down" style={{ flex: m().sellUsd }} />
        </div>
        <div class="heat-lens-foot">
          <span class="dim">{tl('Bought')}</span>
          <b class="up">{size(m().buyUsd!) + coin()}</b>
          <span class="dim">{tl('Sold')}</span>
          <b class="down">{size(m().sellUsd!) + coin()}</b>
          <span class="dim">{tl('Delta')}</span>
          <b classList={{ up: up(), down: !up() }}>{signed(m().deltaUsd) + coin()}</b>
        </div>
      </Show>
    </div>
  );
}
