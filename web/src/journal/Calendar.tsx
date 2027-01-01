// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A month of days, each shaded by what its closed trades made; a press on one
 * lists them. Beside the diary it is small, a colour a day; on the dashboard each
 * day has its figure, in money, in R, or in pips where any of the trades is on a
 * market counted so, and each week its total.
 */
import { createMemo, createSignal, For, Show } from 'solid-js';
import { tl, tlf } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { readPref, writePref } from '../lib/prefs';
import { dateOf, wall } from './clock';
import { dailyPnl, isClosed, localDay, money, plus, rText, sumText, when, WEEKDAYS, type Trade } from './model';
import { manyTrades, Pick, pipsText, tone } from './parts';
import { dailyPips, pipsNumber } from './pips';
import { dateText } from './say';

const CAL_UNIT_KEY = 'journal-calendar-unit';
type Unit = 'usd' | 'r' | 'pips';
const UNITS: readonly (readonly [Unit, string])[] = [
  ['usd', '$'],
  ['r', 'R'],
];

/** `+1.2K`, `−85`, `+4.5`: a day's figure, short. */
function compact(v: number): string {
  const a = Math.abs(v);
  if (a < 999.5) return pipsNumber(a < 10 ? Number(v.toFixed(1)) : Math.round(v));
  const [n, unit] = a < 999_500 ? [a / 1000, 'K'] : [a / 1_000_000, 'M'];
  return `${v < 0 ? '−' : '+'}${n < 9.95 ? n.toFixed(1) : Math.round(n)}${unit}`;
}

export function Calendar(props: { trades: Trade[]; onDay: (day: string) => void; small?: boolean; day?: string }) {
  const kept = readPref(CAL_UNIT_KEY);
  const [picked, setPicked] = createSignal<Unit>(!props.small && (kept === 'r' || kept === 'pips') ? kept : 'usd');
  const pips = createMemo(() => dailyPips(props.trades));
  const unit = (): Unit => (picked() === 'pips' && pips().size === 0 ? 'usd' : picked());
  const pick = (u: Unit) => {
    setPicked(u);
    writePref(CAL_UNIT_KEY, u);
  };
  /** What a day or a week shows: its money, its R, or its pips; null where nothing in it is counted so, which is not a 0. */
  const measure = (d: { pnl: number; r: number | null; pips: number | null } | undefined): number | null => (!d ? null : unit() === 'r' ? d.r : unit() === 'pips' ? d.pips : d.pnl);
  const figure = (v: number | null, short: boolean) => (v === null ? '—' : unit() === 'r' ? (short ? rText(v).slice(0, -1) : rText(v)) : unit() === 'pips' ? (short ? compact(v) : pipsText(v)) : short ? compact(v) : sumText(v));
  // It opens on the last month anything closed in, not on an empty one.
  const last = wall(Math.max(0, ...props.trades.filter(isClosed).map(when)) || Date.now());
  const [month, setMonth] = createSignal({ y: last.getUTCFullYear(), m: last.getUTCMonth() });
  const days = createMemo(() => new Map([...dailyPnl(props.trades)].map(([day, d]) => [day, { ...d, pips: pips().get(day) ?? null }])));
  const cells = createMemo(() => {
    const { y, m } = month();
    const lead = (dateOf(y, m, 1).getUTCDay() + 6) % 7;
    const count = dateOf(y, m + 1, 0).getUTCDate();
    const days = [...Array<null>(lead).fill(null), ...Array.from({ length: count }, (_, i) => dateOf(y, m, i + 1).toISOString().slice(0, 10))];
    return [...days, ...Array<null>((7 - (days.length % 7)) % 7).fill(null)];
  });
  const sum = (of: (string | null)[]) =>
    of.reduce(
      (all, day) => {
        const d = day ? days().get(day) : undefined;
        return d ? { pnl: all.pnl + d.pnl, r: plus(all.r, d.r), pips: plus(all.pips, d.pips), trades: all.trades + d.trades } : all;
      },
      { pnl: 0, r: null as number | null, pips: null as number | null, trades: 0 },
    );
  /** Monday to Sunday, a row each: the days of this month in it, and what they made together. */
  const weeks = createMemo(() =>
    Array.from({ length: cells().length / 7 }, (_, i) => {
      const row = cells().slice(i * 7, i * 7 + 7);
      return { row, ...sum(row), first: row.find((day) => day !== null)! };
    }),
  );
  const inMonth = createMemo(() => sum(cells()));
  const total = () => measure(inMonth());
  // The shade is by what is shown: the day that made the most in R need not be the one that made the most money.
  const biggest = createMemo(() => Math.max(unit() === 'r' ? 0.01 : 0.1, ...cells().map((day) => Math.abs((day ? measure(days().get(day)) : null) ?? 0))));
  const step = (n: number) => setMonth(({ y, m }) => ({ y: m + n < 0 ? y - 1 : m + n > 11 ? y + 1 : y, m: (m + n + 12) % 12 }));
  const now = localDay(Date.now());
  return (
    <section class="jk" classList={{ small: props.small }}>
      <header class="jk-head">
        <h3 class="jk-month">{dateText('month', dateOf(month().y, month().m, 1))}</h3>
        <span class="jk-turn">
          <button class="iconbtn prev" aria-label={tl('Previous month')} onClick={() => step(-1)}>
            <Icon name="chevron" size={12} />
          </button>
          <button class="iconbtn next" aria-label={tl('Next month')} onClick={() => step(1)}>
            <Icon name="chevron" size={12} />
          </button>
        </span>
        <span class={`jk-made num ${tone(total())}`}>{inMonth().trades > 0 ? figure(total(), false) : ''}</span>
        <Show when={!props.small}>
          <Pick items={pips().size > 0 ? [...UNITS, ['pips', 'Pips'] as const] : UNITS} value={unit()} label="Each day in" onChange={pick} />
        </Show>
      </header>
      <div class="jk-grid">
        <For each={WEEKDAYS}>{(d) => <span class="jk-wd"><span>{tl(d)}</span></span>}</For>
        <Show when={!props.small}>
          <span class="jk-wd wk"><span>{tl('Week')}</span></span>
        </Show>
        <For each={weeks()}>
          {(week) => (
            <>
              <For each={week.row}>
                {(day) => {
                  const d = () => (day ? days().get(day) : undefined);
                  const v = () => measure(d());
                  const strength = () => Math.min(1, Math.abs(v() ?? 0) / biggest());
                  return (
                    <button
                      class="jk-day"
                      disabled={!d()}
                      onClick={() => props.onDay(day!)}
                      classList={{ blank: !day, up: (v() ?? 0) > 0, down: (v() ?? 0) < 0, today: day === now, on: !!day && day === props.day }}
                      aria-pressed={props.day === undefined ? undefined : day === props.day}
                      style={{ '--s': String(0.12 + strength() * 0.33) }}
                      data-tip={d() ? tlf('{0}: {1} from {2}', day, money(d()!.pnl), manyTrades(d()!.trades)) : undefined}
                    >
                      <Show when={day}>
                        <span class="jk-date num">{Number(day!.slice(8))}</span>
                        <Show when={!props.small && v() !== null}>
                          <span class="jk-fig num">{figure(v(), true)}</span>
                        </Show>
                      </Show>
                    </button>
                  );
                }}
              </For>
              <Show when={!props.small}>
                <span class={`jk-week num ${week.trades > 0 && measure(week) !== null ? tone(measure(week)) : 'dim'}`} data-tip={week.trades > 0 ? tlf('Week of {0}: {1} from {2}', week.first, money(week.pnl), manyTrades(week.trades)) : undefined}>
                  <span>{week.trades > 0 ? figure(measure(week), true) : '—'}</span>
                </span>
              </Show>
            </>
          )}
        </For>
      </div>
    </section>
  );
}
