// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The journal as a diary: what the trades listed come to at the left, and beside
 * it every trade by the day it closed, the latest first, each a card with the
 * price's way through it, or a thin line where the list is wanted short. Pressed,
 * one opens where it stands. Only those in sight, and a few either side, are
 * there at all: the rest are room of their height, so years of them scroll as a
 * week does.
 */
import { batch, createEffect, createMemo, createSignal, For, type JSX, on, onCleanup, onMount, Show, untrack } from 'solid-js';
import { isTypingTarget } from '../app/ui';
import { useDismiss } from '../lib/dismiss';
import { tl, tlf } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { symbolOf } from '../lib/markets';
import { readPref, writePref } from '../lib/prefs';
import { Calendar } from './Calendar';
import { Card, Line } from './Card';
import { periodName } from './cards';
import { dateOf, dayOf, timeZone } from './clock';
import { shortSum } from './Columns';
import { Curve, curveShape } from './Curve';
import { setupLabel, setupsOf } from './FillIn';
import { equityCurve, groupBy, inFocus, isLive, KEYS, localDay, money, NO_STRATEGY, outcome, pnl, stats, sumText, tagLabel, toFill, when, WEEKDAYS, type Focus, type Side as Way, type Trade } from './model';
import { DeleteTrades, PickBar, Tick } from './PickTrades';
import { dayName, manyTrades, Pick, type PriceText, tone } from './parts';
import { ALL, inPeriod, type Period } from './period';
import { PeriodPick } from './PeriodPick';
import { tradePicture } from './picture';
import { dateText, say } from './say';
import { SESSIONS } from './sessions';
import { spanOf } from './trace';
import { warm } from './trace-store';
import { TradeMore } from './TradeMore';
import type { Said, Words } from './words';

export type View = 'all' | 'fill' | 'open' | 'win' | 'loss' | 'even';
const VIEWS: [View, string][] = [
  ['all', 'All'],
  ['fill', 'To fill in'],
  ['open', 'Open'],
  ['win', 'Won'],
  ['loss', 'Lost'],
  ['even', 'Break-even'],
];
const SIDES = [
  ['all', 'Both'],
  ['long', 'Long'],
  ['short', 'Short'],
] as const;
const LOOK_KEY = 'journal-look';
type Look = 'charts' | 'details';
const LOOKS = [
  ['charts', 'Charts'],
  ['details', 'Details'],
] as const;

const seen = (v: View, t: Trade): boolean => {
  if (v === 'all') return true;
  if (v === 'fill') return toFill(t);
  const o = outcome(t);
  return v === 'open' ? o === 'open' || o === 'planned' : o === v;
};

/** `Breakout`, what a press on the figures narrowed the list to. */
function focusName(f: Focus): string {
  if (f.by === 'day') return dayName(f.value);
  if (f.by === 'tag') return tl(tagLabel(f.value));
  if (f.by === 'in' || f.by === 'out') return `${tl(f.by === 'in' ? 'Entry' : 'Exit')}: ${tl(f.value)}`;
  // Any Monday's name will do: 5 January 2026 was one.
  if (f.by === 'weekday') return dateText('weekday', dateOf(2026, 0, 5 + WEEKDAYS.indexOf(f.value)));
  return f.by === 'strategy' ? (f.value === NO_STRATEGY ? tl('No setup') : setupLabel(f.value)) : tl(f.value);
}

/** Cards there from the start, before the browser has said which are in sight. */
const FIRST = 8;
/** What the box to tick takes of a card's width. */
const TICK_ROOM = 38;
/** How far past the glass a trade is still kept there. */
const MARGIN = '700px 0px';
/** Trades past those whose prices are read before they are come to, below and above; and the pause in scrolling before it is looked at again. */
const [BELOW, ABOVE, LOOK_MS] = [40, 10, 120];

export function Diary(props: {
  trades: Trade[];
  /** How many of all the trades are still to fill in, whatever the list shows. */
  left: number;
  price: PriceText;
  period: Period;
  onPeriod: (p: Period) => void;
  view: View;
  onView: (v: View) => void;
  selected: number | null;
  onSelect: (id: number | null) => void;
  focus: Focus | null;
  onFocus: (f: Focus | null) => void;
  said: (id: number) => Said | undefined;
  onSay: (id: number, words: Words) => void;
  onAgain: () => void;
  onChange: (t: Trade) => void;
  onEdit: (t: Trade) => void;
  onRemove: (ids: number[]) => void;
  onChart: (trades: Trade[]) => void;
  onShare: (t: Trade) => void;
  /** What the page scrolls in. */
  scroller: HTMLElement | undefined;
}) {
  const [side, setSide] = createSignal<'all' | Way>('all');
  const [query, setQuery] = createSignal('');
  const [look, setLook] = createSignal<Look>(readPref(LOOK_KEY) === 'details' ? 'details' : 'charts');
  /** Opened by its Add a note: the box for it is to be typed in. */
  const [noting, setNoting] = createSignal(false);
  const [phone, setPhone] = createSignal(false);
  /** How wide a card's chart is: all of a phone's, or beside the words, or over them on a window too narrow for both. */
  const [room, setRoom] = createSignal(300);
  let feed: HTMLDivElement | undefined;
  // How long the open ones have been held, counting while there is one.
  const [now, setNow] = createSignal(Date.now());
  createEffect(() => {
    if (!props.trades.some((t) => t.status === 'open')) return;
    const timer = setInterval(() => !document.hidden && setNow(Date.now()), 15_000);
    onCleanup(() => clearInterval(timer));
  });
  const asOpened = untrack(() => setupsOf(props.trades));
  /** As they stood when the journal opened, and any named since after them. */
  const setups = createMemo(() => ({ known: asOpened.known, own: [...asOpened.own, ...setupsOf(props.trades).own.filter((s) => !asOpened.own.includes(s))] }));
  // The period, the focus, the side and the search narrow everything, the counts too; the view picks among what is left.
  const within = (f: Focus | null) => {
    const q = query().trim().toUpperCase();
    // A day pressed on the calendar is that day, whatever the period.
    return (f?.by === 'day' ? props.trades : inPeriod(props.trades, props.period)).filter(
      (t) => (!f || inFocus(t, f)) && (side() === 'all' || t.side === side()) && (!q || [t.market, t.strategy, t.notes, ...t.tags.map(tagLabel)].some((s) => s.toUpperCase().includes(q))),
    );
  };
  const pool = createMemo(() => within(props.focus));
  const counts = createMemo(() => {
    const c: Record<View, number> = { all: 0, fill: 0, open: 0, win: 0, loss: 0, even: 0 };
    for (const t of pool()) for (const [v] of VIEWS) if (seen(v, t)) c[v]++;
    return c;
  });
  /** Filled in since the list was narrowed to those to fill in: they stay until it is changed, not gone from under the finger. */
  const [done, setDone] = createSignal<ReadonlySet<number>>(new Set());
  createEffect(on(() => props.view, () => setDone(new Set<number>()), { defer: true }));
  const tell = (id: number, words: Words) => {
    if (props.view === 'fill' && !done().has(id)) setDone((s) => new Set(s).add(id));
    props.onSay(id, words);
  };
  const kept = (t: Trade) => seen(props.view, t) || (props.view === 'fill' && (t.id === props.selected || done().has(t.id)));
  const shown = createMemo(() => pool().filter(kept));
  const live = createMemo(() => shown().filter(isLive).sort((a, b) => (b.openedAt ?? b.startAt) - (a.openedAt ?? a.startAt)));
  const days = createMemo(() => {
    const byDay = new Map<string, Trade[]>();
    const zone = timeZone();
    for (const t of shown()) {
      if (isLive(t)) continue;
      const day = localDay(when(t), zone);
      const same = byDay.get(day);
      if (same) same.push(t);
      else byDay.set(day, [t]);
    }
    return [...byDay.entries()].sort(([a], [b]) => (a < b ? 1 : -1)).map(([day, trades]) => ({ day, trades: trades.sort((a, b) => when(b) - when(a)) }));
  });
  const listed = createMemo(() => [...live(), ...days().flatMap((d) => d.trades)]);
  const byId = createMemo(() => new Map(props.trades.map((t) => [t.id, t])));
  /** The trades ticked, while some are being picked. */
  const [ticked, setTicked] = createSignal<ReadonlySet<number> | null>(null);
  /** Of those, the ones the list shows: what is out of sight behind a filter is never deleted with the rest. */
  const picked = createMemo(() => (ticked() ? listed().filter((t) => ticked()!.has(t.id)) : []));
  const [sure, setSure] = createSignal(false);
  const picking = (on: boolean) =>
    batch(() => {
      props.onSelect(null);
      setSure(false);
      setTicked(on ? new Set<number>() : null);
    });
  const tick = (id: number) =>
    setTicked((was) => {
      const now = new Set(was);
      if (!now.delete(id)) now.add(id);
      return now;
    });
  const s = createMemo(() => stats(shown()));
  const curve = createMemo(() => curveShape(equityCurve(shown()).map((p) => p.total)));
  /** Whether what is listed is one pair's with something entered to draw. */
  const drawable = createMemo(() => new Set(listed().map((t) => symbolOf(t.market))).size === 1 && tradePicture(listed(), Date.now()) !== null);
  const at = createMemo(() => listed().findIndex((t) => t.id === props.selected));
  const see = (id: number) => requestAnimationFrame(() => feed?.querySelector(`[data-trade="${id}"]`)?.scrollIntoView({ block: 'nearest' }));
  const open = (id: number | null, note = false) =>
    batch(() => {
      setNoting(note);
      props.onSelect(id);
    });
  const go = (t: Trade | undefined) => {
    if (!t) return;
    open(t.id);
    // Its top in sight: it is taller than the glass on a phone.
    requestAnimationFrame(() => feed?.querySelector(`[data-trade="${t.id}"]`)?.scrollIntoView({ block: 'start' }));
  };
  /** The others still to fill in, the next one down first and round again from the top. */
  const waiting = createMemo(() => {
    const here = at();
    const all = listed();
    const next = [...all.slice(here + 1), ...all.slice(0, Math.max(0, here))].filter(toFill);
    return next.length > 0 ? next : pool().filter((t) => toFill(t) && t.id !== props.selected);
  });
  // Escape calls off the asking first, then the picking, and only then what the journal makes of it.
  const onEscape = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !ticked() || isTypingTarget(e.target)) return;
    e.stopPropagation();
    if (sure()) setSure(false);
    else picking(false);
  };
  const onKey = (e: KeyboardEvent) => {
    if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target) || document.querySelector('.backdrop') || props.selected === null) return;
    const next = listed()[at() < 0 ? 0 : at() + (e.key === 'ArrowUp' ? -1 : 1)];
    if (!next) return;
    e.preventDefault();
    go(next);
  };

  // Which trades are in sight, or nearly: one watcher for all of them.
  const near = new Map<Element, (inSight: boolean, high: number) => void>();
  /** The numbers of those in sight, or nearly. */
  const inSight = new Set<number>();
  let looking: ReturnType<typeof setTimeout> | undefined;
  const lookAhead = () => {
    looking ??= setTimeout(() => {
      looking = undefined;
      const all = untrack(listed);
      const [first, last] = [all.findIndex((t) => inSight.has(t.id)), all.findLastIndex((t) => inSight.has(t.id))];
      void warm(untrack(look) === 'details' || first < 0 ? [] : [...all.slice(last + 1, last + 1 + BELOW), ...all.slice(Math.max(0, first - ABOVE), first).reverse()]);
    }, LOOK_MS);
  };
  onCleanup(() => (clearTimeout(looking), void warm([])));
  const watcher = new IntersectionObserver((seen) => (batch(() => seen.forEach((e) => near.get(e.target)?.(e.isIntersecting, e.boundingClientRect.height))), lookAhead()), { root: untrack(() => props.scroller) ?? null, rootMargin: MARGIN });
  onMount(() => {
    const measure = () => {
      if (!feed) return;
      const narrow = matchMedia('(max-width: 700px)').matches;
      batch(() => {
        setPhone(narrow);
        setRoom(narrow ? Math.max(200, feed!.clientWidth - 32) : matchMedia('(max-width: 1040px)').matches ? Math.max(300, feed!.clientWidth - 230) : 300);
      });
    };
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(feed!);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keydown', onEscape, true);
    onCleanup(() => {
      sizes.disconnect();
      watcher.disconnect();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keydown', onEscape, true);
    });
  });

  /** One trade's place in the list: its room always, itself while it is in sight. */
  const Slot = (slot: { id: number; first: boolean }) => {
    const t = () => byId().get(slot.id)!;
    const isOpen = () => props.selected === slot.id;
    const [there, setThere] = createSignal(untrack(() => slot.first));
    let [high, was]: [number, Look] = [0, untrack(look)];
    const place = (el: HTMLElement) => {
      near.set(el, (seen, height) => {
        // Kept as tall as it was, so what is under it does not move.
        if (!seen && untrack(there)) [high, was] = [height, untrack(look)];
        if (seen) inSight.add(slot.id);
        else inSight.delete(slot.id);
        setThere(seen);
      });
      watcher.observe(el);
      onCleanup(() => {
        near.delete(el);
        inSight.delete(slot.id);
        watcher.unobserve(el);
      });
    };
    /** On a line where the list is of lines, and where the trade never went in: there is no way through it to draw. */
    const thin = () => look() === 'details' || (byId().has(slot.id) && spanOf(t(), 0) === null);
    const guess = () => (thin() ? (phone() ? 74 : 44) : phone() ? 310 : 148);
    const toggle = () => {
      open(isOpen() ? null : slot.id);
      if (isOpen()) see(slot.id);
    };
    const shared = () => ({ trade: t(), price: props.price, now: now(), open: isOpen(), still: ticked() !== null, onToggle: toggle });
    return (
      <article class="jy-slot" classList={{ thin: thin(), open: isOpen(), ticked: ticked()?.has(slot.id) }} data-trade={slot.id} ref={place} style={there() || isOpen() ? undefined : { height: `${was === look() && high > 0 ? high : guess()}px` }}>
        <Show when={(there() || isOpen()) && byId().has(slot.id)}>
          <Show when={!thin() || isOpen()} fallback={<Line {...shared()} phone={phone()} />}>
            <Card {...shared()} setups={setups()} width={room() - (ticked() && room() !== 300 ? TICK_ROOM : 0)} phone={phone()} onSay={(words) => tell(slot.id, words)} onMore={() => open(slot.id)} onNote={() => open(slot.id, true)} />
          </Show>
          <Show when={ticked()}>
            {(on) => (
              <button class="jy-tick" role="checkbox" aria-checked={on().has(slot.id)} aria-label={tlf('Select {0}', symbolOf(t().market))} onClick={() => tick(slot.id)}>
                <Tick on={on().has(slot.id)} />
              </button>
            )}
          </Show>
          <Show when={isOpen()}>
            <TradeMore
              trade={t()}
              setups={setups()}
              price={props.price}
              said={props.said(slot.id)}
              left={waiting().length > 0 ? props.left : 0}
              notes={untrack(noting)}
              onNext={() => go(waiting()[0])}
              onSay={tell}
              onAgain={props.onAgain}
              onChange={props.onChange}
              onEdit={props.onEdit}
              onRemove={(id) => props.onRemove([id])}
              onChart={props.onChart}
              onShare={() => props.onShare(t())}
            />
          </Show>
        </Show>
      </article>
    );
  };
  /** By their numbers: a trade changed keeps its place, and what is open in it. */
  const Slots = (of: { trades: Trade[]; from: number }) => {
    const ids = createMemo(() => of.trades.map((t) => t.id), undefined, { equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]) });
    return <For each={ids()}>{(id, i) => <Slot id={id} first={untrack(() => of.from + i() < FIRST)} />}</For>;
  };
  const dayKeys = createMemo(() => days().map((d) => d.day), undefined, { equals: (a, b) => a.length === b.length && a.every((d, i) => d === b[i]) });
  const byDay = createMemo(() => new Map(days().map((d) => [d.day, d.trades])));
  /** How many stand over each day: what is there from the start is the first few of all of them. */
  const over = createMemo(() => {
    let n = live().length;
    return new Map(days().map((d) => [d.day, (n += d.trades.length) - d.trades.length]));
  });

  const figures = (): [string, string, string?][] => [
    ['Win rate', s().closed > 0 ? `${s().winRate.toFixed(0)}%` : '—'],
    ['Average win', s().wins > 0 ? sumText(s().avgWin) : '—', s().wins > 0 ? 'bull' : ''],
    ['Average loss', s().losses > 0 ? sumText(-s().avgLoss) : '—', s().losses > 0 ? 'bear' : ''],
    ['Profit factor', s().profitFactor === null ? '—' : s().profitFactor!.toFixed(2)],
    ['Deepest fall', s().maxDrawdown > 0 ? sumText(-s().maxDrawdown) : '—', s().maxDrawdown > 0 ? 'bear' : ''],
    ['Fees paid', s().fees === 0 ? '—' : money(s().fees).replace('+', '')],
  ];
  /** What the trades entered in each session made; with one pressed the others keep theirs, a press away. */
  const sessions = createMemo(() => {
    const by = new Map(groupBy(props.focus?.by === 'in' ? within(null).filter(kept) : shown(), KEYS.in).map((g) => [g.key, g]));
    // The weekend's own row is there for who trades it, and then whatever is picked, so that nothing under it moves.
    return SESSIONS.filter((id) => id !== 'Weekend' || props.trades.some((t) => KEYS.in(t) === id)).map((id) => ({ id, group: by.get(id) }));
  });
  const toFillIn = () => {
    batch(() => {
      props.onFocus(null);
      props.onPeriod(ALL);
      setSide('all');
      setQuery('');
      props.onView('fill');
    });
    go(listed().find(toFill));
  };

  return (
    <div class="jy">
      <aside class="jy-rail">
        <div class="jy-net" data-tip="What the closed trades listed made together, fees off">
          <span>{tl('Net P&L')}</span>
          <b class={`num ${tone(s().totalPnl)}`} style={{ '--n': money(s().totalPnl).length }}>
            {money(s().totalPnl)}
          </b>
        </div>
        <Show when={s().closed > 1}>
          <div class="jy-curve">
            <Curve shape={curve()} />
          </div>
        </Show>
        <dl class="jy-figures num">
          <For each={figures()}>
            {([k, v, c]) => (
              <div>
                <dt>{tl(k)}</dt>
                <dd class={c}>{v}</dd>
              </div>
            )}
          </For>
        </dl>
        <Show when={sessions().some((x) => x.group)}>
          <div class="jy-sessions num" role="group" aria-label={tl('By the session each was entered in')}>
            <For each={sessions()}>
              {(x) => (
                <button
                  classList={{ wide: x.id === 'Weekend' }}
                  disabled={!x.group}
                  aria-pressed={props.focus?.by === 'in' && props.focus.value === x.id}
                  data-tip={x.group ? tlf('Entered in this session: {0}, {1}% won', manyTrades(x.group.trades), x.group.winRate.toFixed(0)) : undefined}
                  onClick={() => props.onFocus(props.focus?.by === 'in' && props.focus.value === x.id ? null : { by: 'in', value: x.id })}
                >
                  <span>{tl(x.id)}</span>
                  <b class={x.group ? tone(x.group.pnl) : ''}>{x.group ? shortSum(x.group.pnl) : '—'}</b>
                </button>
              )}
            </For>
          </div>
        </Show>
        <Calendar small trades={props.trades} day={props.focus?.by === 'day' ? props.focus.value : ''} onDay={(value) => props.onFocus(props.focus?.by === 'day' && props.focus.value === value ? null : { by: 'day', value })} />
        <Show when={props.left > 0}>
          <button class="jx-go jy-todo" onClick={toFillIn}>
            <span>{props.left === 1 ? tl('1 trade to fill in') : tlf('{0} trades to fill in', props.left)}</span>
            <Icon name="chevron" size={12} />
          </button>
        </Show>
      </aside>
      <div class="jy-feed" classList={{ picking: ticked() !== null }} ref={feed}>
        <div class="jy-bar">
          <Which view={props.view} counts={counts()} side={side()} trades={props.trades} period={props.period} onView={props.onView} onSide={setSide} onPeriod={props.onPeriod} />
          <Show when={props.focus}>
            {(f) => (
              <button class="jx-btn jy-focus" aria-label={tlf('Show every trade, not only {0}', focusName(f()))} data-tip="Show every trade again" onClick={() => props.onFocus(null)}>
                <span>{focusName(f())}</span>
                <Icon name="close" size={10} />
              </button>
            )}
          </Show>
          <label class="jt-search">
            <Icon name="search" size={12} />
            <input placeholder={tl('Search')} aria-label={tl('Search market, setup, tags and notes')} value={query()} onInput={(e) => setQuery(e.currentTarget.value)} />
          </label>
          <Show when={drawable()}>
            <button class="jx-btn" data-tip="Draw these trades on the chart, each where it was entered and closed" onClick={() => props.onChart(listed())}>
              <Icon name="linechart" size={12} />
              <span>{tl('All on the chart')}</span>
            </button>
          </Show>
          <Show when={!ticked() && listed().length > 0}>
            <button class="jx-btn jy-select" aria-label={tl('Select')} data-tip="Pick trades to delete together" onClick={() => picking(true)}>
              <i class="jy-box-tick on"><Icon name="check" size={11} /></i>
              <span>{tl('Select')}</span>
            </button>
          </Show>
          <Pick items={LOOKS} value={look()} label="Each trade as" onChange={(l) => (setLook(l), writePref(LOOK_KEY, l))} class="looks" />
        </div>
        <Show when={ticked()}>
          <PickBar
            picked={picked().length}
            of={listed().length}
            onAll={() => setTicked(new Set(picked().length === listed().length ? [] : listed().map((t) => t.id)))}
            onDelete={() => setSure(true)}
            onDone={() => picking(false)}
          />
        </Show>
        <Show when={live().length > 0}>
          <section class="jy-day">
            <h2 classList={{ leaf: phone(), thin: phone() }}>
              <span>{tl('Open and planned')}</span>
            </h2>
            <Slots trades={live()} from={0} />
          </section>
        </Show>
        <For each={dayKeys()}>
          {(day) => {
            const trades = () => byDay().get(day) ?? [];
            return (
              <section class="jy-day">
                <DayHead day={day} trades={trades()} phone={phone()} thin={look() === 'details'} />
                <Slots trades={trades()} from={untrack(() => over().get(day) ?? 0)} />
              </section>
            );
          }}
        </For>
        <Show when={listed().length === 0}>
          <p class="jh-none dim">{props.view === 'fill' ? tl('Every trade is filled in.') : tl('No trades match.')}</p>
        </Show>
      </div>
      <Show when={sure()}>
        <DeleteTrades
          trades={picked()}
          onClose={() => setSure(false)}
          onGone={(ids) =>
            batch(() => {
              picking(false);
              props.onRemove(ids);
            })
          }
        />
      </Show>
    </div>
  );
}

/** A day over its trades: on a phone a leaf of the calendar, its number large, kept in sight while its trades are. */
function DayHead(props: { day: string; trades: readonly Trade[]; phone: boolean; thin: boolean }) {
  const made = () => props.trades.reduce((sum, t) => sum + (pnl(t) ?? 0), 0);
  const Made = () => <b class={`num ${tone(made())}`}>{sumText(made())}</b>;
  const date = () => dayOf(props.day);
  const month = (led: boolean) => dateText(props.day.slice(0, 4) === localDay(Date.now()).slice(0, 4) ? 'alone' : 'month', date(), led);
  const near = () => props.day >= localDay(Date.now() - 86_400_000);
  return (
    <Show
      when={props.phone}
      fallback={
        <h2>
          <span>{dayName(props.day)}</span>
          <Made />
        </h2>
      }
    >
      <h2 class="leaf" classList={{ thin: props.thin }}>
        <b class="n num">{date().getUTCDate()}</b>
        <span class="d">
          <span>{near() ? dayName(props.day) : dateText('weekday', date())}</span>
          <small>{!near() ? month(true) : props.thin ? dateText('weekday', date()) : [dateText('weekday', date()), month(false)].join(tl(', '))}</small>
        </span>
        {/* One trade's own result is right under it. */}
        <Show when={props.trades.length > 1}>
          <span class="s">
            <Made />
            <Show when={!props.thin}>
              <small class="num">{tlf('{0} trades', props.trades.length)}</small>
            </Show>
          </span>
        </Show>
      </h2>
    </Show>
  );
}

/** Which trades are listed, said on one button; the ways to narrow them under it. */
function Which(props: { view: View; counts: Record<View, number>; side: 'all' | Way; trades: Trade[]; period: Period; onView: (v: View) => void; onSide: (s: 'all' | Way) => void; onPeriod: (p: Period) => void }) {
  const [open, setOpen] = createSignal(false);
  useDismiss(open, () => setOpen(false));
  const words = (): string =>
    [
      props.view === 'all' ? null : say(VIEWS.find(([v]) => v === props.view)![1]),
      props.side === 'all' ? null : tl(props.side === 'long' ? 'Long' : 'Short'),
      props.period.reach === 'all' ? null : periodName(props.period),
    ]
      .filter((w) => w !== null)
      .join(tl(', ')) || tl('All trades');
  const part = (name: string, children: JSX.Element) => (
    <div>
      <h3>{tl(name)}</h3>
      {children}
    </div>
  );
  return (
    <div class="jy-which" onPointerDown={(e) => open() && e.stopPropagation()}>
      <button aria-haspopup="dialog" aria-expanded={open()} onClick={() => setOpen(!open())}>
        <span>{words()}</span>
        <Icon name="chevron" size={12} />
      </button>
      <Show when={open()}>
        <div class="jy-menu" role="dialog" aria-label={tl('Which trades')}>
          {part('Trades', <Pick items={VIEWS.filter(([v]) => (v !== 'even' && v !== 'fill') || props.counts[v] > 0 || props.view === v).map(([v, l]) => [v, say(l), props.counts[v]] as const)} value={props.view} label="Trades" onChange={props.onView} class="wrap" />)}
          {part('Side', <Pick items={SIDES} value={props.side} label="Side" onChange={props.onSide} class="wrap" />)}
          {part('Period', <PeriodPick period={props.period} trades={props.trades} onPeriod={props.onPeriod} class="wrap" />)}
        </div>
      </Show>
    </div>
  );
}
