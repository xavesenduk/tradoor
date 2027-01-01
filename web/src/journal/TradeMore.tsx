// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The rest of a trade, under its card in the diary: what the reader has to say
 * of it (`FillIn.tsx`), and beside that everything in and out of it and the
 * figures the card has no room for. While one is open, the next step is a line of
 * its own: some of it out, or more put in. Anything else is changed in the form
 * it was added by.
 */
import { batch, createMemo, createSignal, For, Show } from 'solid-js';
import { setJournalOpen } from '../app/ui';
import { errorText } from '../lib/api';
import { tl, tlf } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { focusPanel, marketOf, setPanelMarket, setPanelTimeframe, targetChart } from '../workspace/store';
import { FillIn, type Setups } from './FillIn';
import { book, entryOf, FILL_LABEL, hasStop, hasTarget, isClosed, isLive, journalApi, marginOf, money, plannedRR, rMultiple, rText, sizeOf, typed, type Fill, type Trade } from './model';
import { coinOf, Field, IN, moment, Pick, type PriceText, sessionText, ShareSlider, sizeText, tone, venueName } from './parts';
import { pipsBetween, pipsNumber, tradePips } from './pips';
import { say } from './say';
import { entered } from './picture';
import { coinsOf, step, told, type Unit } from './steps';
import { keepUnit, sizeUnit } from './TradeForm';
import type { Said, Words } from './words';

interface Props {
  trade: Trade;
  setups: Setups;
  price: PriceText;
  said: Said | undefined;
  /** All the trades still to fill in, this one too while it is: the same number as the button beside the list. None where there is no other to go to. */
  left: number;
  /** Opened for its note: the box for it is ready to type in. */
  notes: boolean;
  onNext: () => void;
  onSay: (id: number, words: Words) => void;
  onAgain: () => void;
  onChange: (t: Trade) => void;
  onEdit: (t: Trade) => void;
  onRemove: (id: number) => void;
  onChart: (trades: Trade[]) => void;
  onShare: () => void;
}

export function TradeMore(props: Props) {
  const t = () => props.trade;
  const p = (v: number | null) => props.price(t().market, v);
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [sure, setSure] = createSignal(false);
  const act = async (run: () => Promise<Trade | void>) => {
    setBusy(true);
    setError(null);
    try {
      const done = await run();
      if (done) props.onChange(done);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  /** Its own position on the chart where it has one, else the trade drawn there for a look. */
  const showOnChart = () => {
    if (t().drawingId === null && entered(t())) return props.onChart([t()]);
    const chart = targetChart();
    if (!chart) return;
    batch(() => {
      if (marketOf(chart) !== t().market) setPanelMarket(chart.id, t().market);
      if (t().timeframe) setPanelTimeframe(chart.id, t().timeframe);
      focusPanel(chart.id);
    });
    setJournalOpen(false);
  };
  const b = createMemo(() => book(t()));
  const cells = (): [string, string, string?][] => {
    const x = t();
    const out: [string, string, string?][] = [];
    const [r, pips] = [rMultiple(x), tradePips(x)];
    if (r !== null) out.push(['Against risk', rText(r), tone(r)]);
    else if (isLive(x) && hasStop(x) && hasTarget(x)) out.push(['Aims for', `${plannedRR(x).toFixed(1)}R`]);
    if (pips !== null) out.push(['Pips', pipsNumber(pips), tone(pips)]);
    if (x.status === 'open' && b().sold > 0 && b().bought > 0) out.push(['Still in', `${Number(((b().held / b().bought) * 100).toFixed(1))}%`]);
    out.push(
      ['Size', `${sizeText(sizeOf(x))} ${coinOf(x.market)}`],
      // A sum put up, not made: no plus before it.
      ['Margin', money(marginOf(x)).replace('+', '')],
      ['Stop loss', hasStop(x) ? p(x.stop) : '—', hasStop(x) ? 'bear' : ''],
      ['Take profit', hasTarget(x) ? p(x.target) : '—', hasTarget(x) ? 'bull' : ''],
    );
    if (isLive(x)) {
      const away = (v: number) => pipsBetween(x.market, entryOf(x), v);
      if (hasStop(x) && away(x.stop) !== null) out.push(['Pips to stop', pipsNumber(Math.abs(away(x.stop)!), false)]);
      if (hasTarget(x) && away(x.target) !== null) out.push(['Pips to target', pipsNumber(Math.abs(away(x.target)!), false)]);
    }
    if (sessionText(x)) out.push(['Session', sessionText(x)]);
    if (x.openedAt !== null) out.push(['Opened', moment(x.openedAt)]);
    if (x.closedAt !== null && !isLive(x)) out.push(['Closed', moment(x.closedAt)]);
    return out;
  };
  const from = () => {
    const x = t();
    if (x.synced) return tlf(x.synced.split(':')[1] === 'testnet' ? 'Synced from {0}, testnet' : 'Synced from {0}', venueName(x.synced));
    if (x.drawingId !== null) return tlf('Follows its {0} position on the chart', x.timeframe);
    return x.timeframe ? tl('Drawn on a chart') : tl('Added by hand');
  };
  return (
    <div class="jp">
      <div class="jp-tell">
        <Show when={t().status === 'open' && !t().synced}>
          <NextStep trade={t()} price={p} busy={busy()} onFills={(fills) => act(() => journalApi.update(t().id, { fills }))} />
        </Show>
        <FillIn trade={t()} setups={props.setups} said={props.said} left={props.left} notes={props.notes} onSay={props.onSay} onAgain={props.onAgain} onNext={props.onNext} />
      </div>
      <div class="jp-rest">
        <section class="jp-part">
          <h3>
            {tl('The trade')} <span>{from()}</span>
          </h3>
          <dl class="jp-facts num">
            <For each={cells()}>
              {([k, v, c]) => (
                <div>
                  <dt>{say(k)}</dt>
                  <dd class={c}>{v}</dd>
                </div>
              )}
            </For>
          </dl>
        </section>
        <Show when={t().fills.length > 2 || t().legs.length > 0 || (isLive(t()) && t().fills.length > 1)}>
          <Fills trade={t()} price={p} />
        </Show>
        <Show when={error()}>{(e) => <p class="bear jd-error">{tl(e())}</p>}</Show>
        <footer class="jp-do">
          <button class="jx-btn" onClick={showOnChart}>
            <Icon name="linechart" size={12} />
            <span>{tl('Chart')}</span>
          </button>
          <Show when={isClosed(t())}>
            <button class="jx-btn" onClick={() => props.onShare()}>
              <Icon name="camera" size={12} />
              <span>{tl('Share')}</span>
            </button>
          </Show>
          <Show when={!t().synced}>
            <button class="jx-btn" onClick={() => props.onEdit(t())}>
              <Icon name="pencil" size={11} />
              <span>{say('Change')}</span>
            </button>
          </Show>
          <button
            class="jx-btn jr-delete"
            classList={{ sure: sure() }}
            disabled={busy()}
            onBlur={() => setSure(false)}
            onClick={() => (sure() ? void act(async () => void (await journalApi.remove(t().id), props.onRemove(t().id))) : setSure(true))}
          >
            <Icon name="trash" size={12} />
            <span>{sure() ? tl('Delete for good?') : tl('Delete')}</span>
          </button>
        </footer>
      </div>
    </div>
  );
}

/** What happened next to one still open: out at a price, part of it or all; or more in, and what that averages. */
function NextStep(props: { trade: Trade; price: (v: number | null) => string; busy: boolean; onFills: (fills: Fill[]) => Promise<boolean> }) {
  const t = () => props.trade;
  const [way, setWay] = createSignal<'out' | 'in'>('out');
  const [at, setAt] = createSignal('');
  const [part, setPart] = createSignal('');
  const [size, setSize] = createSignal('');
  const [unit, setUnit] = createSignal<Unit>(sizeUnit());
  const so = createMemo(() => told(t()));
  const b = createMemo(() => book({ side: t().side, fills: so() }));
  const dir = () => (t().side === 'long' ? 1 : -1);
  const price = () => typed(at());
  /** How much of it goes, in per cent: all of it until said. */
  const share = () => (part().trim() === '' ? 100 : typed(part()));
  const more = () => coinsOf(step(at(), size()), unit(), t().leverage > 0 ? t().leverage : 1);
  const next = (): Fill | null => {
    if (!(price() > 0)) return null;
    if (way() === 'in') return more() > 0 ? { kind: 'add', price: price(), qty: more(), at: Date.now() } : null;
    if (!(share() > 0 && share() <= 100)) return null;
    return { kind: (price() - b().at) * dir() >= 0 ? 'take' : 'cut', price: price(), qty: (b().held * share()) / 100, at: Date.now() };
  };
  const hint = (): { text: string; tone?: string } | undefined => {
    const f = next();
    if (!f) return undefined;
    if (f.kind === 'add') return { text: tlf('Average {0}', props.price(book({ side: t().side, fills: [...so(), f] }).avgEntry)) };
    const v = (f.price - b().at) * dir() * f.qty;
    return { text: money(v), tone: tone(v) };
  };
  const send = async (e: Event) => {
    e.preventDefault();
    const f = next();
    if (f && (await props.onFills([...so(), f]))) batch(() => (setAt(''), setSize(''), setPart('')));
  };
  return (
    <form class="jn" onSubmit={send}>
      <header class="sb-head">
        <h3>{tl('What came next')}</h3>
        <span class="grow" />
        <Pick items={[['out', 'Got out'], ['in', 'Added more']] as const} value={way()} label="What came next" onChange={setWay} />
      </header>
      <div class="jn-row">
        <Field label={way() === 'out' ? 'Exit price' : 'Entry price'} value={at()} onInput={setAt} hint={hint()?.text} tone={hint()?.tone} />
        <Show
          when={way() === 'out'}
          fallback={
            <div class="jd-field">
              <span class="jd-label sb-unit">
                {tl('Size')}
                <Pick items={[['margin', '$'], ['coins', coinOf(t().market)]] as const} value={unit()} label="Size in" onChange={(u) => (setUnit(u), keepUnit(u))} class="units" />
              </span>
              <input class="jr-in num" inputmode="decimal" autocomplete="off" aria-label={unit() === 'margin' ? tl('Margin in dollars') : tl('Size in coins')} value={size()} onInput={(e) => setSize(e.currentTarget.value)} />
            </div>
          }
        >
          <Field label="How much %" value={part()} onInput={setPart} placeholder="100" under={<ShareSlider pct={share()} label={tl('How much %')} onPct={(v) => setPart(String(Math.max(1, Math.round(v))))} />} />
        </Show>
        <button class="jx-go" disabled={props.busy || !next()}>
          <span>{way() === 'in' ? tl('Add it') : !(share() > 0 && share() < 100) ? tl('Close it') : tlf('Take {0}% off', String(Number(share().toFixed(1))))}</span>
        </button>
      </div>
      <Show when={t().auto}>
        <p class="jd-hint dim">{tl('Price follows this one by itself. Say a step here, and from then on you say the rest.')}</p>
      </Show>
    </form>
  );
}

/** Everything in and out, in the order it came, and what is still planned. */
function Fills(props: { trade: Trade; price: (v: number | null) => string }) {
  const t = () => props.trade;
  const b = createMemo(() => book(t()));
  const waiting = () => t().legs.filter((_, i) => !t().fills.some((f) => f.leg === i));
  return (
    <section class="jp-part">
      <h3>{tl('In and out')}</h3>
      <ol class="jp-fills num">
        <For each={t().fills}>
          {(f, i) => {
            const made = () => b().made[i()] ?? null;
            return (
              <li>
                <span class={IN.has(f.kind) ? '' : tone(made())}>{tl(FILL_LABEL[f.kind])}</span>
                <span>{props.price(f.price)}</span>
                <span class="muted">
                  {IN.has(f.kind) ? '+' : '−'}
                  {sizeText(f.qty)}
                </span>
                <span class={tone(made())}>{made() === null ? '' : money(made())}</span>
                <span class="dim">{moment(f.at)}</span>
              </li>
            );
          }}
        </For>
        <For each={waiting()}>
          {(l) => (
            <li class="dim">
              <span>{l.kind === 'take' ? say('Take profit') : l.kind === 'cut' ? tl('Cut loss') : tl('Add')}</span>
              <span>{props.price(l.price)}</span>
              <span>{Number((l.share * 100).toFixed(1))}%</span>
              <span />
              <span>{isLive(t()) ? tl('waiting') : tl('not reached')}</span>
            </li>
          )}
        </For>
      </ol>
    </section>
  );
}
