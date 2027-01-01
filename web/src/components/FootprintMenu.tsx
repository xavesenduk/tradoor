// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { createResource, For, type JSX, Show, untrack } from 'solid-js';
import { api } from '../lib/api';
import { shortUsd } from '../lib/flow';
import { sizedMarkets } from '../lib/fp-settings';
import { tl, tlf } from '../lib/i18n';
import { type ChartPanelState, FOOTPRINT_LIMITS, FOOTPRINT_MODES, FOOTPRINT_STATS, type FootprintMore, footprintStatOn, footprintUnder, toggleFootprintStat, toggleFootprintUnder } from '../workspace/model';
import './footprint-menu.css';

type Key = keyof typeof FOOTPRINT_LIMITS;

/** What a row says in each mode, under the modes: the picked one's is always in view, a finger has nothing to hover with. */
const SAYS: Record<string, string> = {
  bidask: 'Sold and bought in one cell, coloured by the side that won',
  delta: 'Bought less sold: who won the row, and by how much',
  split: 'Sold in a cell on the left, bought in one on the right',
  total: 'All that traded there, whichever side',
  cluster: 'A bar as long as the row’s volume',
  ladder: 'The delta added up row by row, from the bar’s low',
  sides: 'Sold out to the left, bought to the right, from the candle',
  deltavolume: 'The delta, and beside it the volume it was won in',
};

/** How far over its line's middle a figure stands in the reader's own font, in ems: a field's text cannot be trimmed to its letters, so it is moved by this. */
function lift(el: HTMLElement): number {
  const c = document.createElement('canvas').getContext('2d')!;
  c.font = `100px ${getComputedStyle(el).fontFamily}`;
  const m = c.measureText('0');
  return (m.actualBoundingBoxAscent - m.fontBoundingBoxAscent + m.fontBoundingBoxDescent) / 200;
}

/** Everything a footprint chart can be told, in one place: what a row says, what is marked on the bars, and the figures under them. */
export default function FootprintMenu(props: { ref: (el: HTMLDivElement) => void; left: number; top: number; panel: ChartPanelState; market: string; tick: number; onChange(patch: Partial<ChartPanelState>): void }) {
  const more = () => props.panel.footprintMore ?? {};
  const set = (patch: FootprintMore) => props.onChange({ footprintMore: { ...more(), ...patch } });
  const mode = () => props.panel.footprintMode;
  const usd = () => props.panel.footprintUnit === 'usd';
  const [kept] = createResource(() => api.footprintMarkets().catch(() => null));
  const sized = () => sizedMarkets.has(props.market);
  /** The modes with two columns, which the candle may stand beside or between. */
  const either = () => ['bidask', 'split', 'deltavolume'].includes(mode());
  const Row = (p: { label: string; tip?: string; off?: boolean; children: JSX.Element }) => (
    <label class="fpm-row" classList={{ off: p.off }} data-tip={p.tip}>
      <span>{tl(p.label)}</span>
      {p.children}
    </label>
  );
  const Pick = (p: { label: string; tip?: string; of: readonly [string, boolean, () => void][] }) => (
    <div class="fpm-row" role="radiogroup" aria-label={tl(p.label)} data-tip={p.tip}>
      <span>{tl(p.label)}</span>
      <div class="fpm-seg">
        <For each={p.of}>
          {([label, on, pick]) => (
            <button role="radio" aria-checked={on} classList={{ cur: on }} onClick={pick}>
              <span>{tl(label)}</span>
            </button>
          )}
        </For>
      </div>
    </div>
  );
  /** A number as it is typed; emptied, or out of range, the default. */
  const Figure = (p: { of: Key; label: string; tip: string; none: string }) => (
    <Row label={p.label} tip={p.tip}>
      <input
        class="box num"
        inputmode="decimal"
        // Not followed while it is typed in: "2." would lose its point.
        value={untrack(() => more()[p.of] ?? '')}
        placeholder={p.none}
        onInput={(e) => {
          const typed = Number(e.currentTarget.value.replace(',', '.') || NaN);
          const [least, most] = FOOTPRINT_LIMITS[p.of];
          set({ [p.of]: typed >= least && typed <= most && typed > 0 ? (p.of === 'stack' ? Math.round(typed) : typed) : undefined });
        }}
        onBlur={(e) => (e.currentTarget.value = `${more()[p.of] ?? ''}`)}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
    </Row>
  );
  const Switch = (p: { label: string; tip: string; on: boolean; disabled?: boolean; flip(): void }) => (
    <button class="fpm-row" role="switch" aria-checked={p.on} disabled={p.disabled} data-tip={p.tip} onClick={() => p.flip()}>
      <span>{tl(p.label)}</span>
      <i class="switch" classList={{ on: p.on && !p.disabled }} />
    </button>
  );
  /** The figures shown in one of the two places they can stand. */
  const Figures = (p: { on(i: number): boolean; flip(i: number): void }) => (
    <div class="fpm-chips">
      <For each={FOOTPRINT_STATS}>
        {(s, i) => (
          <button aria-pressed={p.on(i())} classList={{ cur: p.on(i()) }} onClick={() => p.flip(i())}>
            <span>{tl(s.label)}</span>
          </button>
        )}
      </For>
    </div>
  );
  return (
    <div class="menu fpm" role="dialog" aria-label={tl("The footprint's options")} ref={(el) => (props.ref(el), queueMicrotask(() => el.style.setProperty('--lift', `${lift(el) * 2}em`)))} style={{ left: `${props.left}px`, top: `${props.top}px` }} onPointerDown={(e) => e.stopPropagation()}>
      <div class="fpm-cols">
        <div>
          <div class="menu-head">{tl('Each row shows')}</div>
          <div class="fpm-chips two" role="radiogroup" aria-label={tl('Each row shows')}>
            <For each={FOOTPRINT_MODES}>
              {(m) => (
                <button role="radio" aria-checked={mode() === m.value} classList={{ cur: mode() === m.value }} data-tip={SAYS[m.value]} onClick={() => props.onChange({ footprintMode: m.value })}>
                  <span>{tl(m.label)}</span>
                </button>
              )}
            </For>
          </div>
          <p class="fpm-say">{tl(SAYS[mode()] ?? '')}</p>
          <Pick
            label="Counted in"
            tip="Counted in coins, or in dollars at the price each level traded at"
            of={[
              ['USD', usd(), () => props.onChange({ footprintUnit: 'usd' })],
              ['Coins', !usd(), () => props.onChange({ footprintUnit: 'coins' })],
            ]}
          />
          <Row label="Orders counted" tip="Large market orders alone, whichever trades each was filled in: kept a month for BTC, ETH and XAU on Binance, Bybit and Bitget" off={!sized()}>
            <select class="box" disabled={!sized()} onChange={(e) => set({ orders: Number(e.currentTarget.value) || undefined })}>
              <option value="0">{tl('All trades')}</option>
              <For each={kept()?.sizes}>
                {(least) => (
                  <option value={least} selected={sized() && more().orders === least}>
                    {tlf('{0} and up', `$${shortUsd(least)}`)}
                  </option>
                )}
              </For>
            </select>
          </Row>
          <Row label="Ticks per row" tip={tlf('Ticks a row covers — empty fits the rows to the zoom, so every row carries its number. One tick is {0}', props.tick)}>
            <input
              class="box num"
              inputmode="numeric"
              value={props.panel.footprintTicks || ''}
              placeholder={tl('auto')}
              onChange={(e) => {
                const ticks = Number(e.currentTarget.value);
                props.onChange({ footprintTicks: Number.isFinite(ticks) && ticks >= 0 ? Math.min(1_000, Math.round(ticks)) : 0 });
              }}
            />
          </Row>
          {/* Last, so that the rows over it stay where they are as a mode with no such choice is picked. */}
          <Show when={either()}>
            <Pick
              label="Candle"
              of={[
                ['Left', !more().centre, () => set({ centre: undefined })],
                ['Middle', more().centre === true, () => set({ centre: true })],
              ]}
            />
          </Show>
        </div>
        <div>
          <div class="menu-head">{tl('Marked on the bars')}</div>
          <Switch label="Value area" tip="Outline the rows holding 70% of a bar’s volume" on={props.panel.footprintValueArea} flip={() => props.onChange({ footprintValueArea: !props.panel.footprintValueArea })} />
          <Switch label="POC" tip="Outline each bar’s busiest row" on={!more().pocOff} flip={() => set({ pocOff: !more().pocOff || undefined })} />
          <Switch label="Imbalances" tip="A side that traded several times what the other side did one row away" on={!more().imbalancesOff} flip={() => set({ imbalancesOff: !more().imbalancesOff || undefined })} />
          <Show when={!more().imbalancesOff}>
            <div class="fpm-sub">
              <Figure of="ratio" label="Ratio" tip="How many times the other side’s volume, one row away, a side must reach" none="2.5" />
              <Figure of={usd() ? 'minUsd' : 'minCoins'} label={usd() ? 'Minimum, USD' : 'Minimum, coins'} tip="The least that side must have traded. Empty leaves out rows under 4% of the bar’s loudest" none={tl('auto')} />
              <Figure of="stack" label="Rows in a stack" tip="Imbalances one over another, on the same side, that are marked as a stack" none="3" />
            </div>
          </Show>
          <div class="menu-head">{tl('Across the chart')}</div>
          <Switch label="Volume profile" tip="Every visible bar summed by price, against the right edge" on={props.panel.footprintProfile} flip={() => props.onChange({ footprintProfile: !props.panel.footprintProfile })} />
          <Switch label="Naked POC" tip="Each bar’s busiest row runs right until price trades back in it" on={more().nakedPoc === true} flip={() => set({ nakedPoc: !more().nakedPoc || undefined })} />
          <Switch label="Naked stacks" tip="Each stack of imbalances runs right until price trades back in it" disabled={more().imbalancesOff} on={more().nakedStacks === true} flip={() => set({ nakedStacks: !more().nakedStacks || undefined })} />
        </div>
      </div>
      <hr />
      <Switch
        label="Table under the chart"
        tip="A table under the bars: each one’s volume, delta, delta %, and the most and least its delta reached, read at each minute’s close. Drag its top edge to make it taller or shorter"
        on={props.panel.footprintStats}
        flip={() => props.onChange({ footprintStats: !props.panel.footprintStats })}
      />
      <Show when={props.panel.footprintStats}>
        <Figures on={(i) => footprintStatOn(props.panel, FOOTPRINT_STATS[i]!.key)} flip={(i) => props.onChange(toggleFootprintStat(props.panel, FOOTPRINT_STATS[i]!.key))} />
      </Show>
      <div class="fpm-row">
        <span>{tl('Under each candle')}</span>
      </div>
      <Figures on={(i) => footprintUnder(props.panel, i)} flip={(i) => props.onChange(toggleFootprintUnder(props.panel, i))} />
      <hr />
      <button class="fpm-reset" onClick={() => props.onChange({ footprintUnit: 'usd', footprintTicks: 0, footprintValueArea: true, footprintStats: true, footprintStatsOff: undefined, footprintProfile: true, footprintMore: undefined })}>
        <span>{tl('Reset settings')}</span>
      </button>
    </div>
  );
}
