// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A trade added by hand, or one changed: the same form for both, all of it in
 * sight at once. Its steps are a line each (`StepLines.tsx`); an entry and a size
 * are all it needs. No exit leaves it open; a stop and a target let price follow
 * it. Beside them the trade is drawn on the market's own prices as it is typed
 * (`Draw.tsx`), with what it makes, and why it was taken is asked at the same time.
 */
import { batch, createMemo, createSignal, For, type JSX, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import { setDrawingsChanged } from '../app/ui';
import { SymbolSearch } from '../components/SymbolSearch';
import { errorText } from '../lib/api';
import { rememberSize } from '../lib/drawing-options';
import { defaultStyle } from '../lib/drawing-style';
import { VenueTag } from '../lib/exchanges';
import { tl, tlf } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { symbolOf } from '../lib/markets';
import { readPref, writePref } from '../lib/prefs';
import { marketOf, targetChart } from '../workspace/store';
import { Draw } from './Draw';
import { SetupChips, TagChips, type Setups } from './FillIn';
import { cents, marginFor } from './legs';
import { book, isClosed, journalApi, localInput, money, pnl, rText, sumText, tracked, typed, typedTime, type Leg, type Side as Way, type Trade, type TradePatch } from './model';
import { Box, coinOf, fromEntry, Pick, pipsText, type PriceText, sizeText, tone } from './parts';
import { pipsBetween } from './pips';
import { say } from './say';
import { StepBox, type StepHint, withOneMore } from './StepBox';
import { StepLines, When } from './StepLines';
import { coinsOf, fillsOf, inUnit, isNone, levelsOf, priceOf, sharesOf, step, stepsOf, stepsProblem, timeOf, whole, type In, type Step, type Unit } from './steps';

const UNIT_KEY = 'journal-size-unit';
export const sizeUnit = (): Unit => (readPref(UNIT_KEY) === 'coins' ? 'coins' : 'margin');
export const keepUnit = (u: Unit): void => writePref(UNIT_KEY, u);
/** The rate fees were last typed as, in per cent of each fill; none where they were typed in dollars. */
const RATE_KEY = 'journal-fee-rate';
const SIDES = [
  ['long', 'Long'],
  ['short', 'Short'],
] as const;

/** Who says how a trade went: price, or its owner, step by step; or it was evened, or never taken. */
type Mode = 'auto' | 'hand' | 'breakeven' | 'cancelled';
const modeOf = (t: Trade): Mode => (t.auto ? 'auto' : t.status === 'breakeven' || t.status === 'cancelled' ? t.status : 'hand');
const MODE_HINT: Record<Mode, string> = {
  auto: 'Price opens it at the entry and closes it at the stop or the target.',
  hand: 'You say where it went in and out.',
  breakeven: 'Out at the entry: no gain, no loss.',
  cancelled: 'Left out of every figure.',
};

/** A box of the form: its name, what stands at the end of that line, the figure typed, and what it comes to. A component, so its field stays the same one while it is typed in. */
const Figure = (props: { label: string; value: string; onInput: (v: string) => void; blank?: string; hint?: StepHint; end?: JSX.Element; unit?: string }) => (
  <label class="tf-box">
    <span class="name">
      <span>{say(props.label)}</span>
      {props.end}
    </span>
    <span class="sb-size" classList={{ pct: props.unit === '%' }}>
      <input class="jr-in num" inputmode="decimal" autocomplete="off" placeholder={props.blank} value={props.value} onInput={(e) => props.onInput(e.currentTarget.value)} onFocus={(e) => e.currentTarget.select()} />
    </span>
    <small class={`num ${props.hint?.tone || 'muted'}`}>{props.hint?.text ?? ''}</small>
  </label>
);

export function TradeForm(props: { trade?: Trade; setups: Setups; price: PriceText; digits: (market: string, v: number) => number; onClose: () => void; onDone: (t: Trade) => void }) {
  const was = props.trade;
  const chart = targetChart();
  const [market, setMarket] = createSignal(was?.market ?? (chart ? marketOf(chart) : 'binance-perp:BTCUSDT'));
  const [picking, setPicking] = createSignal(false);
  const [side, setSide] = createSignal<Way>(was?.side ?? 'long');
  const [unit, setUnit] = createSignal<Unit>(sizeUnit());
  const [mode, setMode] = createSignal<Mode>(was ? modeOf(was) : 'hand');
  // As the last position was sized, or the factory's.
  const last = defaultStyle('long');
  // A price to the market's decimals, as its chart quotes it: not the float's tail an average leaves.
  const plain = (v: number) => String(Number(v.toFixed(props.digits(market(), v))));
  const read = (done: boolean) => stepsOf(was!, { done, unit: unit(), plain, clock: localInput });
  const start = was ? read(mode() !== 'auto') : { ins: [step('', unit() === 'margin' ? String(cents(Number(last.margin)) || 100) : '')], outs: [step()], stops: [step()], targets: [step()] };
  const [ins, setIns] = createSignal<Step[]>(start.ins);
  const [outs, setOuts] = createSignal<Step[]>(start.outs);
  const [stops, setStops] = createSignal<Step[]>(start.stops);
  const [targets, setTargets] = createSignal<Step[]>(start.targets);
  const [leverage, setLeverage] = createSignal(String(was ? (was.leverage > 0 ? was.leverage : 1) : Number(last.leverage) || 1));
  const keptRate = was ? '' : (readPref(RATE_KEY) ?? '');
  const [feeIn, setFeeIn] = createSignal<'usd' | 'pct'>(keptRate ? 'pct' : 'usd');
  const [fees, setFees] = createSignal(was?.fees ? String(was.fees) : keptRate);
  // Why it was taken and how it was traded: asked of a new one, for a trade already kept has them in the diary.
  const [setup, setSetup] = createSignal('');
  const [tags, setTags] = createSignal<string[]>([]);
  const [note, setNote] = createSignal('');
  const first = { opened: was?.openedAt ?? was?.startAt ?? Date.now(), closed: was?.closedAt ?? Date.now() };
  const shown = { opened: localInput(first.opened), closed: localInput(first.closed) };
  const [openedAt, setOpenedAt] = createSignal(shown.opened);
  const [closedAt, setClosedAt] = createSignal(shown.closed);
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  /** Typed in: a press beside it does not throw that away. */
  const [touched, setTouched] = createSignal(false);

  const dir = () => (side() === 'long' ? 1 : -1);
  const lever = () => (typed(leverage()) > 0 ? typed(leverage()) : 1);
  /** A time left as it was filled in is still the moment it was, not the minute it reads. */
  const opened = () => (openedAt() === shown.opened ? first.opened : typedTime(openedAt()));
  const closed = () => (closedAt() === shown.closed ? first.closed : typedTime(closedAt()));

  const entry = () => priceOf(ins()[0]!);
  const went = createMemo((): In[] => ins().map((s, i) => ({ price: priceOf(s), coins: coinsOf(s, unit(), lever()), at: i === 0 ? opened() : timeOf(s, opened()) })));
  const all = createMemo(() => whole(went()));
  const times1 = () => all().coins / went()[0]!.coins;
  const stop = createMemo(() => levelsOf(stops(), 'cut', entry(), times1()));
  const target = createMemo(() => levelsOf(targets(), 'take', entry(), times1()));
  /** Price follows a trade with a stop and a target nobody has said more of, on a market it is read on. */
  const followed = () => (was ? mode() === 'auto' : isNone(outs()) && stop().end !== null && target().end !== null && tracked(market()));
  const told = createMemo(() => fillsOf(went(), outs(), side() === 'long', closed()));
  /** The same in the order it happened: what each part out made is against what was held as it went. */
  const inOrder = createMemo(() => [...told()].sort((a, b) => a.at - b.at));
  const so = createMemo(() => book({ side: side(), fills: inOrder() }));
  const out = createMemo(() => (isNone(outs()) ? 0 : sharesOf(outs()).reduce((a, b) => a + b, 0)));
  const done = () => out() > 99.99;
  /** What steps out at these prices make against the average, all that is to go in being in. */
  /** What every fill was worth together: fees are a part of that. */
  const traded = () => told().reduce((n, f) => (f.price > 0 && f.qty > 0 ? n + f.price * f.qty : n), 0);
  const fee = () => (fees().trim() === '' ? 0 : feeIn() === 'usd' ? typed(fees()) : Number(((typed(fees()) / 100) * traded()).toPrecision(6)));
  const makes = (steps: Step[]) => sharesOf(steps).map((share, i) => (priceOf(steps[i]!) - all().average) * dir() * all().coins * (share / 100));
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const risk = () => (isNone(stops()) ? 0 : Math.max(0, -sum(makes(stops()))));
  const reward = () => (isNone(targets()) ? 0 : sum(makes(targets())));

  /** The same sizes, in the other unit. */
  const measure = (u: Unit) => {
    batch(() => {
      setIns(inUnit(ins(), unit(), u, lever()));
      setUnit(u);
    });
    keepUnit(u);
  };
  /** Its plan where price decides, what was filled where the hand does: whichever it is, as the trade has it. */
  const decide = (m: Mode) => {
    if (!was) return;
    if ((m === 'auto') !== (mode() === 'auto')) {
      const s = read(m !== 'auto');
      batch(() => {
        setIns(s.ins);
        setOuts(s.outs);
      });
    }
    setMode(m);
  };

  const problem = createMemo((): string | null => {
    const more = ins().length > 1;
    if (went().some((x) => !(x.price > 0))) return more ? tl('Give every entry a price, or take it out.') : tl('Give it an entry price.');
    if (went().some((x) => !(x.coins > 0))) return more ? tl('Give every entry a size.') : tl('Give it a size.');
    if (!(typed(leverage()) > 0)) return tl('Leverage is an amount above 0.');
    for (const [title, steps, shown] of [['Exit', outs(), mode() === 'hand'], ['Stop loss', stops(), true], ['Take profit', targets(), true]] as const) {
      const wrong = shown ? stepsProblem(steps) : null;
      if (wrong) return `${say(title)}: ${tl(wrong)}`;
    }
    const past = (steps: Step[], way: number) => !isNone(steps) && steps.some((s) => !((priceOf(s) - entry()) * way * dir() > 0));
    if (past(stops(), -1)) return side() === 'long' ? tl('A long’s stop goes below its entry.') : tl('A short’s stop goes above its entry.');
    if (past(targets(), 1)) return side() === 'long' ? tl('A long’s target goes above its entry.') : tl('A short’s target goes below its entry.');
    const [low, high] = [stop().end, target().end];
    if ((mode() === 'auto' || (was && was.drawingId !== null)) && (low === null || high === null)) return tl('Price needs both a stop and a target to follow a trade by.');
    if (followed() && went().slice(1).some((x) => x.price === entry() || x.price <= Math.min(low!, high!) || x.price >= Math.max(low!, high!))) return tl('Another entry goes between the stop and the target, at a price of its own.');
    if (Number.isNaN(fee())) return tl('Fees are an amount, or nothing.');
    if (Number.isNaN(opened()) || (out() > 0 && Number.isNaN(closed()))) return tl('Give it a date and a time.');
    if (mode() === 'hand' && told().some((f, i) => Number.isNaN(f.at) || (i > 0 && f.at < opened())) ) return tl('Give every step a time.');
    if (mode() !== 'auto' && (out() > 0 || mode() !== 'hand') && closed() < opened()) return tl('It cannot close before it opened.');
    return null;
  });

  const legs = (): Leg[] => [...stop().legs, ...target().legs];
  /** What the form says, as the server takes it. */
  const payload = createMemo((): TradePatch => {
    if (problem() !== null) return {};
    const plan = { stop: stop().end ?? entry(), target: target().end ?? entry(), leverage: lever(), fees: fee() };
    if (mode() === 'cancelled') return { status: 'cancelled', closedAt: closed() };
    if (mode() === 'breakeven') return { ...plan, entry: entry(), qty: went()[0]!.coins, legs: legs(), status: 'breakeven', closedAt: closed() };
    if (followed()) return { ...plan, entry: entry(), qty: went()[0]!.coins, legs: [...legs(), ...went().slice(1).map((x): Leg => ({ kind: 'add', price: x.price, share: x.coins / went()[0]!.coins }))], ...(was ? { auto: true } : {}) };
    return { ...plan, legs: legs(), fills: told() };
  });
  const base = was ? { mode: mode(), now: payload() } : null;
  /** What is to be sent of a change: only what is not as it was. */
  const change = createMemo((): TradePatch => {
    const now = payload() as Record<string, unknown>;
    if (!base) return now;
    // Another way of deciding it is all of it again.
    if (base.mode !== mode()) return now;
    const before = base.now as Record<string, unknown>;
    return Object.fromEntries(Object.entries(now).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(before[k])));
  });
  const dirty = () => Object.keys(change()).length > 0;

  const submit = async (ev: Event) => {
    ev.preventDefault();
    setError(problem());
    if (problem() !== null) return;
    setBusy(true);
    try {
      if (was) {
        const t = await journalApi.update(was.id, change());
        // Its position on the chart moved, or was resized, with it.
        if (was.drawingId !== null) setDrawingsChanged({ market: was.market });
        props.onDone(t);
      } else {
        rememberSize({ margin: cents(marginFor(went()[0]!.coins, entry(), lever())), leverage: lever() });
        // One not set is left out: the server keeps none at the entry.
        const { stop: s, target: g, status: _, ...rest } = payload();
        writePref(RATE_KEY, feeIn() === 'pct' ? fees().trim() : '');
        props.onDone(await journalApi.create({ ...rest, strategy: setup(), tags: tags(), notes: note().trim(), market: market(), side: side(), entry: entry(), qty: went()[0]!.coins, startAt: opened(), ...(s !== entry() ? { stop: s } : {}), ...(g !== entry() ? { target: g } : {}) }));
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const made = (steps: Step[], i: number): StepHint | undefined => {
    const v = isNone(steps) || !(priceOf(steps[i]!) > 0) || !(all().coins > 0) ? null : makes(steps)[i]!;
    return v === null ? undefined : { text: money(v), tone: tone(v) };
  };
  const got = (i: number): StepHint | undefined => {
    const f = told()[ins().length + i];
    const v = f && f.price > 0 && f.qty > 0 ? so().made[inOrder().indexOf(f)]! : NaN;
    return Number.isNaN(v) ? undefined : { text: money(v), tone: tone(v) };
  };
  const away = (steps: Step[], i: number): StepHint | undefined => {
    const [price, from, v] = [priceOf(steps[i]!), all().average > 0 ? all().average : entry(), made(steps, i)];
    const pips = pipsBetween(market(), from, price);
    const far = pips === null ? fromEntry(price, from) : pipsText(Math.abs(pips), false);
    return far === undefined ? undefined : { text: v ? `${far} · ${v.text}` : far, tone: v?.tone };
  };
  const worth = (coins: number, price: number) => money(coins * price).replace('+', '');
  const inHint = (i: number): StepHint | undefined => {
    const x = went()[i]!;
    return x.coins > 0 && x.price > 0 ? { text: unit() === 'margin' ? `${sizeText(x.coins)} ${coinOf(market())}` : worth(x.coins, x.price) } : undefined;
  };
  const margin = () => (all().coins > 0 ? (all().coins * all().average) / lever() : 0);
  const pct = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}%`;
  /** The fees both ways of one that ends at `at`: those paid already, and the way out at the same rate. */
  const feesTo = (at: number) => fee() + (traded() > 0 ? (fee() / traded()) * at * so().held : 0);

  /** What the form comes to: a line said large, and the figures behind it. */
  interface Sum {
    said: string;
    big?: string;
    tone?: string;
    /** What it loses at its stop, and makes at its target, where that is still to come. */
    either?: (number | null)[];
    rows: [string, string, string?][];
    under?: string;
  }
  const outcome = createMemo((): Sum | null => {
    if (mode() === 'cancelled') return { said: tl('Never taken'), rows: [], under: tl('Left out of every figure.') };
    if (problem() !== null) return null;
    if (mode() === 'breakeven') return { said: say('Break-even'), big: money(-fee()), rows: [['Fees', money(-fee())]], under: tl(MODE_HINT.breakeven) };
    if (mode() === 'hand' && out() > 0) {
      const v = so().realized - fee();
      const rows: Sum['rows'] = [['Price moved', sumText(so().realized)], ['Fees', fee() === 0 ? '$0.00' : money(-fee())]];
      if (margin() > 0) rows.push(['On margin', pct((v / margin()) * 100)]);
      if (risk() > 0) rows.push(['Against risk', rText(v / risk())]);
      return { said: done() ? tl('You made') : tlf('So far, {0}% still held', String(Number((100 - out()).toFixed(1)))), big: money(v), tone: tone(v), rows };
    }
    // Decided already, and nothing it was decided by has changed.
    if (was && mode() === 'auto' && isClosed(was) && !dirty()) return { said: tl('You made'), big: money(pnl(was)), tone: tone(pnl(was)), rows: [], under: tl(MODE_HINT.auto) };
    const [low, high] = [stop().end, target().end];
    const lose = low === null ? null : -risk() - feesTo(low);
    const win = high === null ? null : reward() - feesTo(high);
    const rows: Sum['rows'] = [];
    if (low !== null) rows.push(['At the stop', props.price(market(), low)]);
    if (high !== null) rows.push(['At the target', props.price(market(), high)]);
    if (fee() > 0) rows.push(['Fees, in and out', money(-feesTo(high ?? low ?? all().average))]);
    if (lose !== null && win !== null && lose < 0) rows.push(['Aims for', `${(win / -lose).toFixed(1)}R`]);
    return { said: tl('Still open'), either: [lose, win].filter((v) => v !== null), rows, under: followed() ? tl('Price opens and closes it.') : tl('Open until you close it.') };
  });
  /** The sum said large; two of them, either side of `or`, while it can still go both ways. */
  const Total = (x: { of: Sum }) => (
    <Show
      when={x.of.either}
      fallback={
        <Show when={x.of.big}>
          <b class={`num ${x.of.tone ?? ''}`} style={{ '--n': x.of.big!.length }}>
            {x.of.big}
          </b>
        </Show>
      }
    >
      {(two) => (
        <Show when={two().length > 0}>
          <b class="num two">
            <For each={two()}>
              {(v, i) => (
                <>
                  {i() > 0 && <small>{tl('or')}</small>}
                  <span class={tone(v)}>{sumText(v!)}</span>
                </>
              )}
            </For>
          </b>
        </Show>
      )}
    </Show>
  );
  /** The trade as it stands in the form, for its drawing. */
  const typedTrade = createMemo((): Trade | null => {
    const e = entry();
    if (!(e > 0) || mode() === 'cancelled' || Number.isNaN(opened())) return null;
    const over = mode() === 'breakeven' || (mode() === 'hand' && done());
    const good = (f: { price: number; qty: number; at: number }) => f.price > 0 && !Number.isNaN(f.at);
    const plan = mode() === 'auto' || followed();
    const at = plan && was ? { openedAt: was.openedAt ?? was.startAt, closedAt: was.closedAt } : { openedAt: opened(), closedAt: over ? Math.max(opened(), ...(mode() === 'hand' ? inOrder().filter(good).map((f) => f.at) : [closed()])) : null };
    const exit = mode() === 'breakeven' ? e : over ? so().sold > 0 ? (inOrder().at(-1)?.price ?? null) : null : plan && was ? was.exit : null;
    return {
      id: 0, drawingId: null, tracked: true, market: market(), side: side(), timeframe: '', startAt: opened(), entry: e, stop: stop().end ?? e, target: target().end ?? e, risk: risk(), qty: all().coins || 1, leverage: lever(),
      status: exit !== null && at.closedAt !== null ? (mode() === 'breakeven' ? 'breakeven' : 'closed') : 'open', ...at, exit, fees: fee() || 0, auto: false, strategy: '', notes: '', tags: [], createdAt: 0, updatedAt: 0, legs: [],
      fills: mode() === 'hand' && !plan && all().coins > 0 ? inOrder().filter(good) : [],
    };
  });
  const modes = (): [Mode, string][] => [
    ...(was && (was.tracked || was.auto) ? [['auto', 'Price decides'] as [Mode, string]] : []),
    ['hand', 'By hand'],
    ['breakeven', 'Break-even'],
    ['cancelled', 'Never taken'],
  ];
  const parts = (tip: string, list: () => Step[], set: (s: Step[]) => void) => (
    <button type="button" class="iconbtn" aria-label={tl('In parts')} data-tip={tip} onClick={() => (set(withOneMore(list())), setTouched(true))}>
      <Icon name="plus" size={11} />
    </button>
  );
  const CUT = 'Cut in parts: the furthest stop closes what is left';
  const TAKE = 'Taken in parts: the furthest target closes what is left';
  const feeRate = () => (traded() > 0 && fee() > 0 ? `${Number(((fee() / traded()) * 100).toFixed(3))}%` : '');
  const said = () => error() ?? (was && touched() ? problem() : null);
  const button = () => (
    <button class="jx-go tf-save" type="submit" disabled={busy() || (was !== undefined && !dirty() && problem() === null)}>
      <span>{busy() ? tl('Saving…') : was ? tl('Save') : tl('Add the trade')}</span>
    </button>
  );
  return (
    <div class="backdrop tf-back" onClick={(ev) => ev.target === ev.currentTarget && !touched() && props.onClose()}>
      <form class="dialog tf" onSubmit={submit} onInput={() => setTouched(true)} noValidate>
        <header>
          <h2>{was ? tl('Change the trade') : tl('Add a trade')}</h2>
          <button type="button" class="iconbtn" aria-label={tl('Close')} onClick={() => props.onClose()}>
            <Icon name="close" size={15} />
          </button>
        </header>
        <div class="tf-all">
          <div class="tf-left">
            <div class="tf-where">
              <Show
                when={!was}
                fallback={
                  <>
                    <Box kind={side()} />
                    <b>{symbolOf(market())}</b>
                    <VenueTag market={market()} name />
                  </>
                }
              >
                <button type="button" class="jr-in tf-market" aria-label={tlf('Market: {0}', symbolOf(market()))} data-tip="Search every market" onClick={() => setPicking(true)}>
                  <b>{symbolOf(market())}</b>
                  <VenueTag market={market()} name />
                  <span class="grow" />
                  <Icon name="search" size={13} />
                </button>
                <Pick items={SIDES} value={side()} label="Side" onChange={setSide} class="ways" />
              </Show>
            </div>
            <Show when={picking()}>
              {/* In a portal: closing the search on a press outside must not land that click on this dialog's backdrop. */}
              <Portal>
                <SymbolSearch
                  initial=""
                  title={say('Market')}
                  current={market()}
                  onClose={() => setPicking(false)}
                  onSelect={(m) => {
                    setMarket(m);
                    setPicking(false);
                  }}
                />
              </Portal>
            </Show>
            <Show when={was}>
              <div class="tf-mode">
                <Pick items={modes()} value={mode()} label="Outcome" onChange={(m) => (decide(m), setTouched(true))} class="wrap" />
                <p class="jd-hint dim">{mode() === 'auto' && !tracked(market()) ? tl('This market’s prices are not read here: say by hand how it went.') : tl(MODE_HINT[mode()])}</p>
              </div>
            </Show>
            <Show
              when={mode() !== 'cancelled'}
              fallback={
                <label class="tf-box tf-off">
                  <span class="name">
                    <span>{tl('Called off')}</span>
                  </span>
                  <When label={tl('Called off')} value={closedAt()} onInput={setClosedAt} />
                </label>
              }
            >
              <StepLines
                ins={ins()}
                outs={mode() === 'hand' ? outs() : null}
                onIns={setIns}
                onOuts={setOuts}
                unit={unit()}
                onUnit={measure}
                coin={coinOf(market())}
                opened={openedAt()}
                closed={closedAt()}
                onOpened={setOpenedAt}
                onClosed={setClosedAt}
                timed={was === undefined || mode() === 'hand'}
                planned={followed()}
                focus={!was}
                inHint={inHint}
                outHint={got}
              />
              <Show when={ins().length > 1 && all().coins > 0 && all().average > 0}>
                <p class="tf-average num" aria-live="polite">
                  {tl('Average')} <b>{props.price(market(), all().average)}</b> {sizeText(all().coins)} {coinOf(market())}, {worth(all().coins, all().average)}
                </p>
              </Show>
              <Show when={mode() === 'breakeven'}>
                <label class="tf-box tf-off">
                  <span class="name">
                    <span>{say('Closed')}</span>
                  </span>
                  <When label={say('Closed')} value={closedAt()} onInput={setClosedAt} />
                </label>
              </Show>
              <div class="tf-four">
                <Figure label="Leverage" value={leverage()} onInput={setLeverage} hint={margin() > 0 ? { text: tlf('{0} margin', money(margin()).replace('+', '')) } : undefined} />
                <Figure
                  label="Fees"
                  value={fees()}
                  onInput={setFees}
                  blank="0"
                  unit={feeIn() === 'pct' ? '%' : undefined}
                  end={<Pick items={[['usd', '$'], ['pct', '%']] as const} value={feeIn()} label="Fees in" onChange={(u) => batch(() => (setFees(u === feeIn() || !(fee() > 0) ? fees() : u === 'usd' ? String(Number(fee().toFixed(4))) : feeRate().replace('%', '')), setFeeIn(u)))} class="units" />}
                  hint={fee() > 0 ? { text: feeIn() === 'pct' ? money(fee()).replace('+', '') : tlf('{0} of each fill', feeRate()) } : undefined}
                />
                <Show when={stops().length === 1}>
                  <Figure label="Stop loss" value={stops()[0]!.price} onInput={(v) => setStops([{ ...stops()[0]!, price: v }])} blank={tl('None')} hint={away(stops(), 0)} end={parts(CUT, stops, setStops)} />
                </Show>
                <Show when={targets().length === 1}>
                  <Figure label="Take profit" value={targets()[0]!.price} onInput={(v) => setTargets([{ ...targets()[0]!, price: v }])} blank={tl('None')} hint={away(targets(), 0)} end={parts(TAKE, targets, setTargets)} />
                </Show>
              </div>
              <Show when={stops().length > 1}>
                <StepBox title="Stop loss" tip={CUT} steps={stops()} onSteps={setStops} tone="bear" hint={(i) => away(stops(), i)} />
              </Show>
              <Show when={targets().length > 1}>
                <StepBox title="Take profit" tip={TAKE} steps={targets()} onSteps={setTargets} tone="bull" hint={(i) => away(targets(), i)} />
              </Show>
            </Show>
            <Show when={!was}>
              <div class="jf-ask">
                <h3>{tl('What was the setup?')}</h3>
                <SetupChips value={setup()} setups={props.setups} onPick={(s) => (setSetup(s), setTouched(true))} />
              </div>
              <div class="jf-ask">
                <h3>{tl('How did you trade it?')}</h3>
                <div class="jf-chips">
                  <TagChips value={tags()} onPick={(t) => (setTags(t), setTouched(true))} />
                </div>
              </div>
              <textarea class="jr-in jf-notes tf-note" rows={1} maxLength={3000} aria-label={tl('Note')} placeholder={tl('What did you see, and what would you do again?')} value={note()} onInput={(e) => setNote(e.currentTarget.value)} />
            </Show>
          </div>
          <aside class="tf-right">
            <Draw trade={typedTrade()} market={market()} price={props.price} />
            <div class="tf-sum" aria-live="polite">
              <Show when={outcome()} fallback={<p class="dim">{tl('What it makes shows here')}</p>}>
                {(x) => (
                  <>
                    <p>{x().said}</p>
                    <Total of={x()} />
                    <dl class="num">
                      <For each={x().rows}>
                        {([k, v, c]) => (
                          <div>
                            <dt>{tl(k)}</dt>
                            <dd class={c}>{v}</dd>
                          </div>
                        )}
                      </For>
                    </dl>
                    <Show when={x().under}>
                      <p class="dim">{x().under}</p>
                    </Show>
                  </>
                )}
              </Show>
            </div>
          </aside>
        </div>
        <footer class="tf-foot">
          <Show when={said()}>{(err) => <p class="bear jd-error" role="alert">{tl(err())}</p>}</Show>
          {/* On a phone the sum goes with the button: the rest of it is further up. */}
          <span class="tf-brief num">
            <Show when={outcome()}>{(x) => <Total of={x()} />}</Show>
            <small class="muted">{outcome()?.big && fee() > 0 ? tlf('after {0} fees', money(fee()).replace('+', '')) : (outcome()?.said ?? tl('What it makes shows here'))}</small>
          </span>
          {button()}
        </footer>
      </form>
    </div>
  );
}
