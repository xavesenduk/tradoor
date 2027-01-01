// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * What the trades add up to, on one page read from the top: what was made and the
 * curve that led there, as wide as the page, five figures in one strip, then the
 * months, weeks or days it is made of and the hours it was traded in, the month day
 * by day, what makes the money and how it was traded. All of it is of the week, month
 * or year picked. Green and red are money's alone. Every row and every day opens in
 * the diary.
 */
import { createMemo, createSignal, For, type JSX, Show, untrack } from 'solid-js';
import { tl, tlf } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { symbolOf } from '../lib/markets';
import { zoneLabel } from '../lib/timezone';
import { Calendar } from './Calendar';
import { Columns } from './Columns';
import { Curve, curveShape } from './Curve';
import { setupLabel } from './FillIn';
import { wall } from './clock';
import { byTag, deepestFall, equityCurve, groupBy, holdRank, KEYS, money, niceTicks, NO_STRATEGY, pnl, stamp, stats, sumText, tagLabel, WEEKDAYS, type Focus, type Group, type Trade } from './model';
import { clock, held, manyTrades, Pick, tone } from './parts';
import { inPeriod, type Period } from './period';
import { PeriodPick } from './PeriodPick';
import { dateText } from './say';
import { hoursOf, type Session, SESSIONS } from './sessions';

const dayMonth = (ms: number): string => dateText('short', wall(ms));
/** `41 closed, 3 open, 6 planned`: figures one after another in a sentence, said in the catalog with dots between. */
const listed = (line: string): string => line.split(' · ').join(tl(', '));

/** A part of the page: its name, what goes with it at the end of that line, and what it holds. */
const Part = (props: { title: string; zone?: boolean; side?: JSX.Element; children: JSX.Element }) => (
  <section class="jx-part">
    <header>
      <h3>{tl(props.title)}</h3>
      <Show when={props.zone}>
        <small class="jx-zone num" data-tip="Times in the zone set in Settings">
          <span>{zoneLabel()}</span>
        </small>
      </Show>
      {props.side}
    </header>
    {props.children}
  </section>
);

export function Dashboard(props: { trades: Trade[]; left: number; period: Period; onPeriod: (p: Period) => void; onFocus: (f: Focus) => void; onFill: () => void; onShare: (trades: Trade[]) => void }) {
  const list = createMemo(() => inPeriod(props.trades, props.period));
  const s = createMemo(() => stats(list()));
  const curve = createMemo(() => equityCurve(list()));
  /** `23 Dec to 26 Dec`: from the high to the bottom of the deepest fall. */
  const fell = () => {
    const [c, f] = [curve(), deepestFall(curve())];
    if (!f) return tl('none yet');
    const [a, b] = [dayMonth(f.from < 0 ? Math.min(c[0]!.trade.openedAt ?? c[0]!.trade.startAt, c[0]!.at) : c[f.from]!.at), dayMonth(c[f.to]!.at)];
    return a === b ? a : tlf('{0} to {1}', a, b);
  };
  /** Said as one line in the catalog; none for what there is none of. */
  const counts = () => {
    const n = [s().closed, s().open, s().planned];
    return tl('{0} closed · {1} open · {2} planned')
      .split(' · ')
      .filter((said, i) => i === 0 || !said.includes(`{${i}}`) || n[i]! > 0)
      .map((said) => said.replace(/\{(\d)\}/g, (_, i: string) => String(n[+i])))
      .join(tl(', '));
  };
  const hold = (ms: number | null) => (ms === null ? '' : tlf('Held {0}', held(ms)));
  const figures = (): [string, string, string, string, string?][] => [
    ['Win rate', 'Trades that made money, of those closed', `${s().winRate.toFixed(0)}%`, s().breakEven > 0 ? listed(tlf('{0} won · {1} lost · {2} even', s().wins, s().losses, s().breakEven)) : tlf('{0} of {1} trades', s().wins, s().closed)],
    ['Average win', 'What a winner makes on average, and how long it is held', s().wins > 0 ? sumText(s().avgWin) : '—', hold(s().avgHoldWin), s().wins > 0 ? 'bull' : ''],
    ['Average loss', 'What a loser costs on average, and how long it is held', s().losses > 0 ? sumText(-s().avgLoss) : '—', hold(s().avgHoldLoss), s().losses > 0 ? 'bear' : ''],
    ['Profit factor', 'What the winners made for each dollar the losers lost; above 1 is making money', s().profitFactor === null ? '—' : s().profitFactor!.toFixed(2), tlf('{0} a trade', sumText(s().expectancy))],
    ['Deepest fall', 'The deepest the running total has fallen from a high', s().maxDrawdown > 0 ? sumText(-s().maxDrawdown) : '—', fell(), s().maxDrawdown > 0 ? 'bear' : ''],
  ];
  return (
    <div class="jx">
      <section class="jx-hero">
        <header>
          <div class="jx-made" data-tip="What every closed trade made together, fees off">
            <span>{tl('Net P&L')}</span>
            <b class={`num ${tone(s().totalPnl)}`} style={{ '--n': money(s().totalPnl).length }}>
              {money(s().totalPnl)}
            </b>
            <small class="num">{counts()}</small>
          </div>
          <span class="jx-when">
            <PeriodPick period={props.period} trades={props.trades} onPeriod={props.onPeriod} />
            <Show when={s().closed > 0}>
              <button class="jx-btn" onClick={() => props.onShare(list())}>
                <Icon name="camera" size={12} />
                <span>{tl('Share')}</span>
              </button>
            </Show>
          </span>
        </header>
        <Show when={s().closed > 0} fallback={<p class="jh-none dim">{tl('Nothing closed in this period.')}</p>}>
          <Equity curve={curve()} />
        </Show>
      </section>
      <Show when={s().closed > 0}>
        <dl class="jx-figures num">
          <For each={figures()}>
            {([name, tip, value, sub, c]) => (
              <div data-tip={tip}>
                <dt>{tl(name)}</dt>
                <dd class={c} style={{ '--n': value.length }}>
                  {value}
                </dd>
                <dd class="sub">{sub}</dd>
              </div>
            )}
          </For>
        </dl>
        <div class="jx-parts two">
          <Columns trades={list()} period={props.period} onPeriod={props.onPeriod} onDay={(day) => props.onFocus({ by: 'day', value: day })} />
          <Breakdown trades={list()} onFocus={props.onFocus} title="When you trade" ways={WHENS} />
        </div>
        <div class="jx-parts">
          {/* Another period opens its own last month. */}
          <Show when={props.period} keyed>
            <Calendar trades={list()} onDay={(day) => props.onFocus({ by: 'day', value: day })} />
          </Show>
          <Breakdown trades={list()} onFocus={props.onFocus} title="What makes money" ways={WHATS} />
          <Slips trades={list()} left={props.left} onFocus={props.onFocus} onFill={props.onFill} />
        </div>
      </Show>
    </div>
  );
}

/** How many groups stand in view before the rest are asked for. */
const GROUPS = 7;

/** Each group on a line: its name, its trades and its share won, then its net either side of one zero, and in figures. */
function Bars(props: { groups: Group[]; label: (key: string) => string; more?: (key: string) => string; onOpen: (key: string) => void }) {
  const [all, setAll] = createSignal(false);
  // One alone is not worth a press to see.
  const more = () => props.groups.length > GROUPS + 1;
  const shown = () => (more() && !all() ? props.groups.slice(0, GROUPS) : props.groups);
  /** From the most lost to the most made, and where nothing stands between them. */
  const span = createMemo(() => {
    const [lo, hi] = [Math.min(0, ...props.groups.map((g) => g.pnl)), Math.max(0, ...props.groups.map((g) => g.pnl))];
    return { all: Math.max(0.01, hi - lo), zero: (-lo / Math.max(0.01, hi - lo)) * 100 };
  });
  return (
    <>
      <div class="jx-groups" style={{ '--rows': shown().length, '--zero': `${span().zero}%` }}>
        <For each={shown()}>
          {(g) => (
            <button class="jx-group" data-tip="See these trades" onClick={() => props.onOpen(g.key)}>
              <span class="name" classList={{ timed: !!props.more?.(g.key) }}>
                {props.label(g.key)}
                <Show when={props.more?.(g.key)}>
                  {(more) => (
                    <>
                      {' '}
                      <small>{more()}</small>
                    </>
                  )}
                </Show>
              </span>
              <span class="of num">{listed(tlf('{0} · {1}% won', manyTrades(g.trades), g.winRate.toFixed(0)))}</span>
              <span class="track">
                <i class={g.pnl >= 0 ? 'up' : 'down'} style={{ width: `${(Math.abs(g.pnl) / span().all) * 100}%` }} />
              </span>
              <span class={`made num ${tone(g.pnl)}`}>{sumText(g.pnl)}</span>
            </button>
          )}
        </For>
      </div>
      <Show when={more()}>
        <button class="jx-link jx-more" aria-expanded={all()} onClick={() => setAll(!all())}>
          <span>{all() ? tl('Less') : tlf('All {0}', props.groups.length)}</span>
        </button>
      </Show>
    </>
  );
}

/** What trading by the plan made beside what slips cost, and each slip's own bill: what filling trades in is for. */
function Slips(props: { trades: Trade[]; left: number; onFocus: (f: Focus) => void; onFill: () => void }) {
  const tags = createMemo(() => byTag(props.trades));
  const side = (label: string, g: Group | null) => (
    <div>
      <span>{tl(label)}</span>
      <b class={`num ${g ? tone(g.pnl) : 'dim'}`}>{g ? sumText(g.pnl) : '—'}</b>
      <small class="num">{g ? listed(tlf('{0} · {1}% won', manyTrades(g.trades), g.winRate.toFixed(0))) : tl('none yet')}</small>
    </div>
  );
  return (
    <Part
      title="How you traded"
      side={
        <Show when={props.left > 0}>
          <button class="jx-link" onClick={() => props.onFill()}>
            <span>{tlf('{0} to fill in', props.left)}</span>
          </button>
        </Show>
      }
    >
      <Show
        when={tags().plan !== null || tags().slipped !== null}
        fallback={<p class="jx-none muted">{tl('Say how each trade was taken as you fill it in. This then shows what trading by the plan makes you, and what each slip, such as FOMO or a moved stop, costs.')}</p>}
      >
        <div class="jx-sides">
          {side('By the plan', tags().plan)}
          {side('With a slip', tags().slipped)}
        </div>
        <Show when={tags().slips.length > 0}>
          <Bars groups={tags().slips} label={(k) => tl(tagLabel(k))} onOpen={(k) => props.onFocus({ by: 'tag', value: k })} />
        </Show>
      </Show>
    </Part>
  );
}

type Way = Exclude<Focus['by'], 'tag' | 'day'>;
type Ways = readonly (readonly [Way, string])[];
/** By what was traded. */
const WHATS: Ways = [
  ['strategy', 'Setup'],
  ['pair', 'Pair'],
  ['side', 'Side'],
];
/** By when: the session it was entered in or closed in, the day of the week, and how long it was held. */
const WHENS: Ways = [
  ['in', 'Entry'],
  ['out', 'Exit'],
  ['weekday', 'Weekday'],
  ['hold', 'Hold time'],
];
/** What has an order of its own keeps it; the rest go the most made first. */
const ORDER: Partial<Record<Way, (key: string) => number>> = {
  hold: holdRank,
  in: (key) => SESSIONS.indexOf(key as Session),
  out: (key) => SESSIONS.indexOf(key as Session),
  weekday: (key) => WEEKDAYS.indexOf(key),
};

/** Where it was made, or when: the closed trades by one thing or another of theirs. */
function Breakdown(props: { trades: Trade[]; title: string; ways: Ways; onFocus: (f: Focus) => void }) {
  const [by, setBy] = createSignal<Way>(untrack(() => props.ways[0]![0]));
  const label = (k: string) => (by() === 'strategy' ? (k === NO_STRATEGY ? tl('No setup') : setupLabel(k)) : tl(k));
  const groups = createMemo(() => {
    const [all, rank] = [groupBy(props.trades, KEYS[by()]), ORDER[by()]];
    // Those with no place in the order are the ones nothing says it of.
    return rank ? all.filter((g) => rank(g.key) >= 0).sort((a, b) => rank(a.key) - rank(b.key)) : all;
  });
  const session = () => by() === 'in' || by() === 'out';
  /** A session's hours today, or the days and hours the weekend is from and to, by the journal's clock. */
  const hours = (k: string) => {
    if (!session()) return '';
    const h = hoursOf(k as Session, Date.now());
    const at = (ms: number) => (k === 'Weekend' ? `${tl(WEEKDAYS[(wall(ms).getUTCDay() + 6) % 7]!)} ${clock(ms)}` : clock(ms));
    return tlf('{0} to {1}', at(h.from), at(h.to));
  };
  return (
    <Part title={props.title} zone={session()} side={<Pick items={props.ways} value={by()} label="By" onChange={setBy} class="by" />}>
      <Show when={groups().length > 0} fallback={<p class="jx-none muted">{tl('none yet')}</p>}>
        <Bars groups={groups()} label={label} more={hours} onOpen={(value) => props.onFocus({ by: by(), value })} />
      </Show>
    </Part>
  );
}

/** `$1.2K`, `−$85`: a figure on an axis, short. */
function axisMoney(v: number): string {
  const a = Math.abs(v);
  return `${v < 0 ? '−' : ''}$${a >= 1_000_000 ? `${Number((a / 1_000_000).toFixed(1))}M` : a >= 1000 ? `${Number((a / 1000).toFixed(1))}K` : Number(a.toFixed(2))}`;
}

/** The running total after each closed trade, read under the pointer or with the arrow keys. */
function Equity(props: { curve: ReturnType<typeof equityCurve> }) {
  const curve = () => props.curve;
  const plot = createMemo(() => {
    const c = curve();
    const totals = c.map((p) => p.total);
    const [min, max] = [Math.min(0, ...totals), Math.max(0, ...totals)];
    const round = niceTicks(min, max);
    // A little room past the curve either way; the round figures within it are its lines.
    const room = Math.max(max - min, 1e-9) * 0.06;
    const [lo, hi] = [min < 0 ? min - room : 0, max + room];
    const ticks = round.filter((v) => v >= lo && v <= hi);
    const dates = c[c.length - 1]!.at - c[0]!.at < 36 * 3_600_000 ? (at: number) => stamp(at).slice(6) : dayMonth;
    // Each date under its own trade: the trades are evenly apart, the days between them are not.
    const under = [...new Set([0.25, 0.5, 0.75].map((f) => Math.round(f * (c.length - 1))))];
    return { shape: curveShape(totals, lo, hi), ticks, days: c.length > 3 ? under.map((i) => ({ x: ((i + 1) / c.length) * 100, label: dates(c[i]!.at) })) : [] };
  });
  const [hover, setHover] = createSignal<number | null>(null);
  const nearest = (e: PointerEvent & { currentTarget: HTMLElement }) => {
    const r = e.currentTarget.getBoundingClientRect();
    setHover(Math.min(curve().length - 1, Math.max(0, Math.round(((e.clientX - r.left) / r.width) * curve().length) - 1)));
  };
  const keys = (e: KeyboardEvent) => {
    const n = curve().length;
    if (e.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? n) - 1));
    else if (e.key === 'ArrowRight') setHover((h) => Math.min(n - 1, (h ?? -1) + 1));
    else return;
    e.preventDefault();
  };
  const at = () => {
    const i = hover();
    const p = i === null ? undefined : curve()[i];
    return p ? { ...plot().shape.points[i!]!, ...p } : null;
  };
  return (
    <div class="jx-eq">
      <div class="jx-eq-plot" tabIndex={0} role="img" aria-label={tlf('Equity: {0}. Arrow keys read each trade.', money(curve()[curve().length - 1]!.total))} onPointerMove={nearest} onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)} onKeyDown={keys}>
        <Curve shape={plot().shape} ticks={plot().ticks} end={!at()}>
          <Show when={at()}>
            {(p) => (
              <>
                <i class="jx-cross" style={{ left: `${p().x}%` }} />
                <i class="jv-dot" classList={{ down: p().total < 0 }} style={{ left: `${p().x}%`, top: `${p().y}%` }} />
                <div class="jx-tip num" classList={{ flip: p().x > 60 }} style={{ left: `${p().x}%` }}>
                  <b class={tone(p().total)}>{money(p().total)}</b>
                  <span class="dim">
                    {dayMonth(p().at)} {stamp(p().at).slice(6)}
                  </span>
                  <span class="muted">
                    {symbolOf(p().trade.market)} {p().trade.side === 'long' ? tl('Long') : tl('Short')} {money(pnl(p().trade))}
                  </span>
                  <Show when={p().down > 0}>
                    <span class="bear">{tlf('{0} from the high', money(-p().down))}</span>
                  </Show>
                </div>
              </>
            )}
          </Show>
        </Curve>
      </div>
      <div class="jx-eq-y num">
        <For each={plot().ticks}>{(v) => <span style={{ top: `${plot().shape.y(v)}%` }}>{axisMoney(v)}</span>}</For>
      </div>
      <div class="jx-eq-x num">
        <For each={plot().days}>{(d) => <span style={{ left: `${d.x}%` }}>{d.label}</span>}</For>
      </div>
    </div>
  );
}
