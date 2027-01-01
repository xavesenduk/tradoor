// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * One trade in the diary: a card with the price's own way through it, or the
 * same on one thin line. What is still to be said of it is asked on the card,
 * one answer at a time, and named; pressed, it opens to the rest where it stands.
 */
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from 'solid-js';
import { ExchangeLogo, exchangeOfVenue } from '../lib/exchanges';
import { tl, tlf } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { parseMarket, symbolOf, venueLabel } from '../lib/markets';
import { SetupChip, setupLabel, SetupSketch, TagChips, type Setups } from './FillIn';
import { book, entryOf, heldFor, isClosed, isLive, missing, outcome, pnl, PLAN, sizeOf, sumText, tagLabel, toFill, when, type Missing, type Trade } from './model';
import { Badge, Box, clock, coinOf, held, lev, moment, onMargin, type PriceText, sessionText, sizeText } from './parts';
import { say } from './say';
import { shapeOf, spanOf, type Trace } from './trace';
import { watchTrace } from './trace-store';
import type { Words } from './words';

/** The market around a trade: each step a dot on the price's way, its entry dotted across, its stop dashed. */
export function TradeChart(props: { trade: Trade; w: number; h: number; now: number }) {
  const [trace, setTrace] = createSignal<Trace | null>();
  // Read again only for another stretch of the market, not for a note saved or a minute gone by.
  const span = createMemo(() => spanOf(props.trade, props.now), null, { equals: (a, b) => a === b || (!!a && !!b && a.opened === b.opened && (a.closed === b.closed || props.trade.status === 'open')) });
  createEffect(on(span, () => onCleanup(watchTrace(props.trade, props.now, setTrace))));
  const shape = createMemo(() => (trace() === undefined || !span() ? null : shapeOf(props.trade, trace()!, span()!, props.w, props.h)));
  return (
    <Show when={span()} fallback={<div class="jy-chart none"><span>{tl('Not entered')}</span></div>}>
      <svg class={`jy-chart ${outcome(props.trade)}`} classList={{ bare: trace() === null }} width={props.w} height={props.h} viewBox={`0 0 ${props.w} ${props.h}`} role="img" aria-label={trace() === null ? tl('The exchange has no prices of this time') : tl('The price while it was held')}>
        <Show when={shape()}>
          {(s) => (
            <>
              <path class="zone" d={s().zone} />
              <path class="entry" d={`M${s().entry.x.toFixed(1)} ${s().entry.y.toFixed(1)}H${props.w}`} />
              <Show when={s().stop}>{(l) => <path class="stop" d={`M${l().from.toFixed(1)} ${l().y.toFixed(1)}H${l().to.toFixed(1)}`} />}</Show>
              <path class="round" d={s().before} />
              <path class="round" d={s().after} />
              <path class="held" d={s().held} />
              <For each={s().dots}>{(d, i) => <circle cx={d.x} cy={d.y} r={i() === 0 || i() === s().dots.length - 1 ? 4 : 3} />}</For>
            </>
          )}
        </Show>
      </svg>
    </Show>
  );
}

const ASKED: Record<Missing, string> = { setup: 'What was the setup?', how: 'How did you trade it?', note: 'Add a note' };
const STEPS: [Missing, string][] = [
  ['setup', 'Setup'],
  ['how', 'How'],
  ['note', 'Note'],
];
/** The three things to say of a trade, those said ticked: what is missing, by its name. */
export const Steps = (props: { trade: Trade }) => (
  <span class="jy-steps" aria-hidden="true">
    <For each={STEPS}>
      {([id, label]) => (
        <span classList={{ done: !missing(props.trade).includes(id) }}>
          <Show when={!missing(props.trade).includes(id)} fallback={<i />}>
            <Icon name="check" size={11} />
          </Show>
          <span>{tl(label)}</span>
        </span>
      )}
    </For>
  </span>
);

/** What was said of a trade: its setup with the sketch, how it was traded, and as much of the note as fits. */
function SaidOf(props: { trade: Trade; note?: () => void }) {
  const t = () => props.trade;
  return (
    <>
      <Show when={t().strategy}>
        <span class="jy-setup">
          <SetupSketch of={t().strategy} />
          <b>{setupLabel(t().strategy)}</b>
        </span>
      </Show>
      <For each={t().tags}>{(g) => <span class={`jy-how ${g === PLAN ? 'good' : 'slip'}`}>{tl(tagLabel(g))}</span>}</For>
      <Show when={t().notes} fallback={<Show when={props.note && isClosed(t())}><button class="jx-link jy-addnote" onClick={() => props.note!()}><span>{tl('Add a note')}</span></button></Show>}>
        <span class="jy-note">{t().notes}</span>
      </Show>
    </>
  );
}

interface Shown {
  trade: Trade;
  price: PriceText;
  now: number;
  open: boolean;
  /** Being picked from: nothing on it answers a press of its own. */
  still: boolean;
  onToggle: () => void;
}
const hours = (t: Trade, now: number): string => {
  const ms = heldFor(t, now);
  const at = isLive(t) ? moment(t.openedAt ?? t.startAt) : clock(when(t));
  return ms === null ? at : t.status === 'open' ? tlf('{0}, held {1} so far', at, held(ms)) : tlf('{0}, held {1}', at, held(ms));
};
const feesText = (t: Trade): string => `${t.fees < 0 ? '−' : ''}$${Math.abs(t.fees).toFixed(2)}`;
/** What it made, or of one still open what the parts already out did. */
const resultOf = (t: Trade): number | null => pnl(t) ?? (t.status === 'open' && book(t).sold > 0 ? book(t).realized - t.fees : null);
const Testnet = (props: { trade: Trade }) => (
  <Show when={props.trade.synced?.endsWith(':testnet')}>
    <span class="jh-test">
      <span>{tl('testnet')}</span>
    </span>
  </Show>
);

/** Chips offered on a card before the rest: as many as stand on one line of it. */
const FEW = 5;
/** Taps this soon after the question changed were meant for the one before it. */
const STRAY_MS = 350;

/** The exchange it was on, by its mark and its name. */
const Venue = (props: { market: string }) => (
  <span class="jy-venue">
    <Show when={parseMarket(props.market)}>{(ref) => <ExchangeLogo exchange={exchangeOfVenue(ref().venue)} size={14} />}</Show>
    <span>{venueLabel(props.market)}</span>
  </span>
);

/** A trade as a card. */
export function Card(props: Shown & { setups: Setups; width: number; phone: boolean; onSay: (words: Words) => void; onMore: () => void; onNote: () => void }) {
  const t = () => props.trade;
  const p = (v: number | null) => props.price(t().market, v);
  const made = createMemo(() => resultOf(t()));
  const asks = createMemo((): Missing | null => (toFill(t()) ? missing(t())[0]! : null));
  let asked = 0;
  createEffect(on(asks, () => (asked = Date.now()), { defer: true }));
  const answer = (words: Words) => Date.now() - asked > STRAY_MS && props.onSay(words);
  /** On a phone each figure has its name over it. */
  const named = (): [string, string][] => {
    const ms = heldFor(t(), props.now);
    return [
      ['Entry', p(entryOf(t()))],
      isLive(t()) ? ['Size', `${sizeText(sizeOf(t()), 4)} ${coinOf(t().market)}`] : ['Exit', p(t().exit)],
      ...(ms === null ? [] : [['Held', held(ms)] as [string, string]]),
      ...(t().fees === 0 ? [] : [['Fees', feesText(t())] as [string, string]]),
    ];
  };
  /** The setups used most, one's own among them. */
  const few = () => [...props.setups.own.slice(0, 1), ...props.setups.known].slice(0, props.phone ? 3 : FEW);
  const press = (e: MouseEvent) => {
    // The words can be marked and copied; what has a press of its own keeps it.
    if ((e.target as Element).closest('button, a, input, textarea') || getSelection()?.toString()) return;
    props.onToggle();
  };
  return (
    <div class={`jy-card ${outcome(t())}`} inert={props.still} onClick={press}>
      <TradeChart trade={t()} w={props.width} h={props.phone ? 104 : 124} now={props.now} />
      <div class="jy-about">
        <button class="jy-name" aria-expanded={props.open} onClick={() => props.onToggle()}>
          <Box kind={t().side} />
          <b>{symbolOf(t().market)}</b>
          <span class="num">{lev(t().leverage)}</span>
          <Show when={!props.phone}>
            <Venue market={t().market} />
          </Show>
          <Testnet trade={t()} />
        </button>
        <Show
          when={!props.phone}
          fallback={
            <>
              <p class="jy-where num">
                <span>{isLive(t()) ? moment(t().openedAt ?? t().startAt) : clock(when(t()))}</span>
                <Venue market={t().market} />
              </p>
              <dl class="jy-nums num">
                <For each={named()}>
                  {([name, value]) => (
                    <div>
                      <dt>{say(name)}</dt>
                      <dd>{value}</dd>
                    </div>
                  )}
                </For>
              </dl>
            </>
          }
        >
          <p class="jy-facts num">
            <span>{isLive(t()) ? <>{p(entryOf(t()))}</> : tlf('{0} to {1}', p(entryOf(t())), p(t().exit))}</span>
            <span>{hours(t(), props.now)}</span>
            <Show when={isLive(t())}>
              <span>
                {sizeText(sizeOf(t()), 4)} {coinOf(t().market)}
              </span>
            </Show>
            <Show when={t().fees !== 0}>
              <span>{tlf('Fees {0}', feesText(t()))}</span>
            </Show>
            <Show when={sessionText(t())}>
              {(s) => (
                <span class="when">
                  <span>{s()}</span>
                </span>
              )}
            </Show>
          </p>
        </Show>
        <Show when={!props.open}>
          <Show when={asks()} fallback={<Show when={isClosed(t()) || t().strategy || t().tags.length > 0 || t().notes}><p class="jy-said"><SaidOf trade={t()} note={props.onNote} /></p></Show>}>
            {(a) => (
              <div class="jy-ask">
                <p>
                  <b>{tl(ASKED[a()])}</b>
                  <Steps trade={t()} />
                </p>
                <div class="jy-chips">
                  <Show when={a() === 'setup'} fallback={<TagChips value={t().tags} only={props.phone ? ['plan', 'fomo', 'size'] : ['plan', 'fomo', 'size', 'early', 'cut']} onPick={(tags) => answer({ tags })} />}>
                    <For each={few()}>{(s) => <SetupChip setup={s} on={false} onPick={(strategy) => answer({ strategy })} />}</For>
                  </Show>
                  <button type="button" class="jc" onClick={() => props.onMore()}>
                    <span>{tl('More')}</span>
                  </button>
                </div>
              </div>
            )}
          </Show>
        </Show>
      </div>
      <div class="jy-made">
        <Show when={made() !== null} fallback={<Badge trade={t()} />}>
          <b class="num">{sumText(made()!)}</b>
          <Show when={isClosed(t())} fallback={<small>{tl('so far')}</small>}>
            <Show when={outcome(t()) === 'even'} fallback={<Show when={onMargin(t(), made())}>{(v) => <small class="num">{v()}</small>}</Show>}>
              <Box kind="even" />
            </Show>
          </Show>
        </Show>
      </div>
    </div>
  );
}

/** The same trade on one thin line, two on a phone. */
export function Line(props: Shown & { phone: boolean }) {
  const t = () => props.trade;
  const p = (v: number | null) => props.price(t().market, v);
  const made = createMemo(() => resultOf(t()));
  const ms = () => heldFor(t(), props.now);
  const even = () => outcome(t()) === 'even';
  /** `Fill in`, and what of it: the names of what is missing. */
  const Fill = () => (
    <span class="jy-fill">
      <b>{tl('Fill in')}</b>
      <Show when={!props.phone}>
        <span>{STEPS.filter(([id]) => missing(t()).includes(id)).map(([, l]) => tl(l)).join(tl(', '))}</span>
      </Show>
    </span>
  );
  return (
    <button class={`jy-line ${outcome(t())}`} classList={{ phone: props.phone }} inert={props.still} aria-expanded={props.open} onClick={() => props.onToggle()}>
      <Show when={!props.phone}>
        <span class="at num">{isLive(t()) ? '' : clock(when(t()))}</span>
      </Show>
      <span class="who">
        <Box kind={t().side} />
        <b>{symbolOf(t().market)}</b>
        <span class="num">{lev(t().leverage)}</span>
        <Testnet trade={t()} />
      </span>
      <Show
        when={!props.phone}
        fallback={
          <>
            <span class="made num">
              <Show when={made() !== null} fallback={<Badge trade={t()} />}>
                {sumText(made()!)}
              </Show>
            </span>
            <span class="at num">{hours(t(), props.now)}</span>
            <span class="said">
              <Show when={!even()} fallback={<Box kind="even" />}>
                <Show when={!toFill(t())} fallback={<Fill />}>
                  <span class="jy-how">{t().strategy ? setupLabel(t().strategy) : ''}</span>
                </Show>
              </Show>
            </span>
          </>
        }
      >
        <span class="prices num">{isLive(t()) ? p(entryOf(t())) : tlf('{0} to {1}', p(entryOf(t())), p(t().exit))}</span>
        <span class="for num">{ms() === null ? '' : held(ms()!)}</span>
        <span class="said">
          <SaidOf trade={t()} />
          <Show when={toFill(t())}>
            <Fill />
          </Show>
        </span>
        <span class="fees num">{t().fees !== 0 ? tlf('Fees {0}', feesText(t())) : ''}</span>
        <span class="share num">
          <Show when={!even()} fallback={<Box kind="even" />}>
            {isClosed(t()) ? onMargin(t(), made()) : ''}
          </Show>
        </span>
        <span class="made num">
          <Show when={made() !== null} fallback={<Badge trade={t()} />}>
            {sumText(made()!)}
          </Show>
        </span>
      </Show>
    </button>
  );
}
