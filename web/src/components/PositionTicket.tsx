// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A long or short position's Inputs, laid out as rsalianto's trade form: its
 * prices and size, what those come to, the legs drawn with it — partial take
 * profits, partial cut losses, added entries — the strategy it was taken on, and,
 * for a browser signed in to keep a journal, its notes and a close by hand. The
 * prices, the size and the legs are the drawing's and show on the chart as they
 * are typed; the strategy, the notes and the close are the journal's trade's,
 * saved once the drawing is.
 */
import { createMemo, createSignal, For, Index, type JSX, onMount, Show } from 'solid-js';
import type { DrawingPoint } from '../engine/protocol';
import { api } from '../lib/api';
import type { Style } from '../lib/drawing-style';
import { Icon } from '../lib/icons';
import { cents, coinsFor, figures, figuresOf, fits, fullEntry, lossPerCoin, marginFor, MAX_LEGS, parseLegs, serializeLegs, type DrawnLeg } from '../journal/legs';
import { book, FILL_LABEL, journalApi, localInput, money, pnl, rMultiple, rText, stamp, STATUS_LABEL, typedTime, type LegKind, type Trade, type TradePatch } from '../journal/model';
import { Readout } from '../journal/Readout';
import { say } from '../journal/say';
import { SPLITS } from '../journal/steps';
import { StrategyPicker } from '../journal/strategies';
import { NumField } from './controls';
import { tl, tlf } from '../lib/i18n';

const LEG_GROUPS: { kind: LegKind; group: string; title: string; tip: string }[] = [
  { kind: 'take', group: 'TP in parts', title: 'Partial take profit', tip: 'A partial take profit: part of the position off on the way to the target' },
  { kind: 'cut', group: 'SL in parts', title: 'Partial cut loss', tip: 'A partial cut loss: part of the position cut on the way to the stop' },
  { kind: 'add', group: 'More entries', title: 'Average entry', tip: 'An added entry: more bought (sold, for a short) at another price, averaging the entry' },
];
const WHERE: Record<LegKind, string> = {
  take: 'between the entry and the target',
  cut: 'between the entry and the stop',
  add: 'between the stop and the target',
};

export function PositionTicket(props: {
  drawingId: number;
  kind: string;
  style: Style;
  points: DrawingPoint[];
  precision: number;
  /** Whether it can be a trade in the journal: not on a training or a ratio chart, nor the picture of a trade. */
  tradable: boolean;
  set(key: string, v: string | number | boolean): void;
  merge(values: Style): void;
  setPrice(i: number, price: number): void;
  num(key: string, fallback: number): number;
  str(key: string, fallback?: string): string;
  /** Ok saves the drawing, then calls what this hands it. */
  register(save: () => Promise<void>): void;
}) {
  const tick = () => 10 ** -props.precision;
  const long = props.kind === 'long';
  const dir = long ? 1 : -1;
  const entry = () => props.points[0]?.price ?? 0;
  const stop = () => props.points[1]?.price ?? 0;
  const target = () => props.points[2]?.price ?? 0;
  const round = (v: number) => Number(v.toFixed(props.precision));
  const movePct = (price: number) => (entry() > 0 ? ((price - entry()) / entry()) * 100 : 0);
  const lot = () => props.num('lot', 1);
  const leverage = () => props.num('leverage', 1);
  const byMargin = () => props.str('sizeBy', 'risk') === 'margin';
  const inPercent = () => props.str('riskUnit', '%') === '%';
  const account = () => props.num('account', 1000);
  const riskAmount = () => (inPercent() ? (account() * props.num('risk', 1)) / 100 : props.num('risk', 10));
  const coins = () => {
    if (byMargin()) return coinsFor(props.num('margin', 100), entry(), leverage());
    const per = Math.abs(entry() - stop());
    return per > 0 ? riskAmount() / per : 0;
  };
  const qty = () => coins() / lot();
  const qtyText = (q: number) => {
    const d = props.str('qtyDecimals', '');
    return d === '' ? String(figuresOf(q)) : q.toFixed(Number(d));
  };
  const margin = () => marginFor(coins(), entry(), leverage());
  /** A risk setting that buys these coins, in the unit it keeps. */
  const riskFor = (c: number) => {
    const cash = c * Math.abs(entry() - stop());
    return Number((inPercent() ? (cash / account()) * 100 : cash).toFixed(8));
  };
  // Whichever of the four is typed, the size goes where it says, by the setting it is kept in.
  const setCoins = (c: number) => (byMargin() ? props.set('margin', marginFor(c, entry(), leverage())) : props.set('risk', riskFor(c)));
  const keepMargin = () => props.merge({ sizeBy: 'margin', margin: margin() });
  const keepRisk = () => props.merge({ sizeBy: 'risk', riskUnit: 'cash', risk: Number((coins() * Math.abs(entry() - stop())).toFixed(8)) });

  // The legs, as the drawing keeps them.
  const legs = createMemo(() => parseLegs(props.style.legs));
  const live = createMemo(() => legs().filter((l) => fits(l, entry(), stop(), target())));
  const setLegs = (list: DrawnLeg[]) => props.set('legs', serializeLegs(list));
  // A new leg starts past the last of its kind, apart from the others: a take halfway on to the
  // target, a cut two thirds on to the stop, an add a third of it. The first take or cut moves
  // half the size, later ones a quarter; an add doubles it.
  const addLeg = (kind: LegKind) => {
    const [end, part] = kind === 'take' ? [target(), 1 / 2] : kind === 'add' ? [stop(), 1 / 3] : [stop(), 2 / 3];
    const same = legs().filter((l) => l.kind === kind);
    const from = same.reduce((far, l) => (Math.abs(l.price - entry()) > Math.abs(far - entry()) ? l.price : far), entry());
    const percent = kind === 'add' ? 100 : same.length === 0 ? 50 : 25;
    setLegs([...legs(), { kind, price: round(from + (end - from) * part), percent }]);
  };
  const editLeg = (i: number, change: Partial<DrawnLeg>) => setLegs(legs().map((l, j) => (j === i ? { ...l, ...change } : l)));
  const removeLeg = (i: number) => setLegs(legs().filter((_, j) => j !== i));
  const made = createMemo(() => figures(entry(), stop(), target(), coins(), live(), dir));
  const hasAdds = () => live().some((l) => l.kind === 'add');

  // The journal's side: kept for a browser signed in with Telegram.
  const [signedIn, setSignedIn] = createSignal<boolean | null>(null);
  const [trade, setTrade] = createSignal<Trade | null>(null);
  const [strategy, setStrategy] = createSignal('');
  const [notes, setNotes] = createSignal('');
  const [exitPrice, setExitPrice] = createSignal('');
  const [exitAt, setExitAt] = createSignal(localInput(Date.now()));
  const mine = (list: Trade[]) => list.find((t) => t.drawingId === props.drawingId) ?? null;
  onMount(() => {
    void api
      .account()
      .then(async (a) => {
        setSignedIn(!!a.account);
        if (!a.account) return;
        const t = mine(await journalApi.trades());
        setTrade(t);
        setStrategy(t?.strategy ?? '');
        setNotes(t?.notes ?? '');
      })
      .catch(() => setSignedIn(false));
  });
  /** Whether the drawing keeps a trade in the journal in step with it: unless told not to. */
  const synced = () => props.tradable && props.style.journal !== false;
  /** What was said of its trade, or done to it by hand, which taking the drawing out of the journal leaves there. */
  const written = () => {
    const t = trade();
    return t !== null && (!t.auto || t.strategy !== '' || t.notes !== '' || t.tags.length > 0);
  };
  props.register(async () => {
    if (!signedIn() || !synced()) return;
    // A position drawn before signing in has its trade once the drawing is saved.
    const t = trade() ?? mine(await journalApi.trades());
    if (!t) return;
    // What was typed here, against what the dialog opened with: a trade that is this drawing's again since then has words
    // of its own, not seen here, which an empty box must not wipe and new ones go under.
    const was = trade() ?? { strategy: '', notes: '' };
    const patch: TradePatch = {};
    if (strategy() !== was.strategy) patch.strategy = strategy();
    if (notes() !== was.notes) patch.notes = trade() === null && t.notes !== '' ? `${t.notes}\n${notes()}` : notes();
    const x = Number(exitPrice());
    if (exitPrice().trim() !== '' && x > 0) Object.assign(patch, { status: 'closed', exit: x, closedAt: typedTime(exitAt()) || Date.now() });
    if (Object.keys(patch).length > 0) await journalApi.update(t.id, patch);
  });
  const settled = () => {
    const t = trade();
    return t !== null && t.status !== 'planned' && t.status !== 'open';
  };

  const field = (label: string, input: JSX.Element, hint?: () => string, tone?: string) => (
    <label class="tfield">
      <span class="tlabel">{tl(label)}</span>
      <div class="trow">{input}</div>
      <Show when={hint?.()}>{(h) => <span class={`thint num ${tone ?? ''}`}>{h()}</span>}</Show>
    </label>
  );
  const pctText = (price: number) => `${movePct(price) > 0 ? '+' : ''}${movePct(price).toFixed(2)}%`;
  const rr = () => made().rr;
  /** Every leg of a kind together, in per cent of the entry's size. */
  const percentOf = (kind: LegKind) => legs().reduce((sum, l) => sum + (l.kind === kind ? l.percent : 0), 0);
  // The legs in one list: takes, then cuts, then adds, each numbered in its kind.
  const listed = createMemo(() =>
    LEG_GROUPS.flatMap((g) =>
      legs()
        .map((l, i) => ({ l, i }))
        .filter((x) => x.l.kind === g.kind)
        .map((x, n) => ({ ...x, n: n + 1, g })),
    ),
  );

  return (
    <div class="ticket">
      <div class="tgrid">
        {field('Entry', <NumField value={round(entry())} onValue={(v) => props.setPrice(0, v)} step={tick()} label="Entry price" />)}
        {field('Stop loss', <NumField value={round(stop())} onValue={(v) => props.setPrice(1, v)} step={tick()} label="Stop loss" />, () => pctText(stop()), 'bear')}
        {field('Take profit', <NumField value={round(target())} onValue={(v) => props.setPrice(2, v)} step={tick()} label="Take profit" />, () => `${pctText(target())} · ${rr().toFixed(2)}R`, 'bull')}
      </div>
      <div class="tsize">
        <div class="tsize-head">
          <span class="tlabel">{tl('When the stop moves, keep')}</span>
          <div class="tkeep">
            <button classList={{ on: byMargin() }} data-tip="The size stays; the risk is what the stop then costs" onClick={keepMargin}>
              <span>{tl('Margin')}</span>
            </button>
            <button classList={{ on: !byMargin() }} data-tip="The risk stays; the size is what it then buys" onClick={keepRisk}>
              <span>{tl('Risk')}</span>
            </button>
          </div>
        </div>
        <div class="tgrid four">
          {field('Margin $', <NumField value={cents(margin())} onValue={(v) => v > 0 && setCoins(coinsFor(v, entry(), leverage()))} label="Margin" />)}
          {field('Leverage ×', <NumField value={leverage()} onValue={(v) => v > 0 && props.set('leverage', v)} label="Leverage" />)}
          {field('Qty', <NumField value={Number(qtyText(qty()))} onValue={(v) => v > 0 && setCoins(v * lot())} label="Position size" />)}
          <Show
            when={byMargin()}
            fallback={field(
              'Risk',
              <>
                <NumField value={cents(props.num('risk', 1))} onValue={(v) => v > 0 && props.set('risk', v)} label="Risk" />
                <select class="dinput tunit" aria-label={tl('Risk in')} value={props.str('riskUnit', '%')} onChange={(e) => props.merge({ riskUnit: e.currentTarget.value, risk: e.currentTarget.value === '%' ? Number(((riskAmount() / account()) * 100).toFixed(8)) : Number(riskAmount().toFixed(8)) })}>
                  <option value="%">%</option>
                  <option value="cash">$</option>
                </select>
              </>,
              () => (inPercent() ? `= $${riskAmount().toFixed(2)}` : ''),
            )}
          >
            {field('Risk $', <NumField value={cents(made().loss)} onValue={(v) => v > 0 && lossPerCoin(entry(), stop(), live(), dir) > 0 && setCoins(v / lossPerCoin(entry(), stop(), live(), dir))} label="Risk" />, () => tlf('{0}% of account', ((made().loss / account()) * 100).toFixed(2)))}
          </Show>
        </div>
        <Readout figures={made()} hasLegs={live().some((l) => l.kind !== 'take')} avgEntry={hasAdds() ? String(round(fullEntry(entry(), coins(), live()))) : null} />
      </div>
      <details class="tmore">
        <summary class="num">
          {tl('Account')} {account().toLocaleString('en-US')} {tl('· Lot')} {lot()} {tl('· Qty precision')} {props.str('qtyDecimals', '') === '' ? tl('default') : props.str('qtyDecimals', '')}
        </summary>
        <div class="tgrid">
          {field('Account size', <NumField value={account()} onValue={(v) => v > 0 && props.set('account', v)} label="Account size" />)}
          {field('Lot size', <NumField value={lot()} onValue={(v) => v > 0 && props.set('lot', v)} label="Lot size" />)}
          {field(
            'Qty precision',
            <select class="dinput" value={props.str('qtyDecimals', '')} onChange={(e) => props.set('qtyDecimals', e.currentTarget.value)}>
              <option value="">{tl('Default')}</option>
              <For each={[0, 1, 2, 3, 4, 5, 6, 7, 8]}>{(d) => <option value={d}>{d}</option>}</For>
            </select>,
          )}
        </div>
      </details>

      <For each={LEG_GROUPS}>
        {(g) => {
          const own = () => listed().filter((x) => x.g === g);
          const shares = () => own().map((x) => x.l.percent);
          const on = (parts: readonly number[]) => shares().every((p, i) => p === parts[i]);
          // What the stop or the target itself closes: the entry's size and what was added, less what went on the way.
          const left = () => 100 + percentOf('add') - percentOf(g.kind);
          // In coins once more was added: a share of the entry's size would read past the whole.
          const rest = () => (percentOf('add') > 0 ? qtyText(((left() / 100) * coins()) / lot()) : `${Number(left().toFixed(2))}%`);
          return (
            <section class={`tlegs ${g.kind}`}>
              <div class="tlegs-head">
                <span class="tlabel tlegs-title">{tl(g.group)}</span>
                <Show when={g.kind !== 'add' && own().length > 0 && SPLITS[own().length + 1]}>
                  {(list) => (
                    <span class="tsplits num" role="group" aria-label={tl('Split it')}>
                      <For each={list()}>
                        {(parts) => (
                          <button classList={{ on: on(parts) }} aria-pressed={on(parts)} data-tip={tlf('Split it {0}', parts.map((p) => `${p}%`).join(', '))} onClick={() => setLegs(legs().map((l, i) => ({ ...l, percent: parts[own().findIndex((x) => x.i === i)] ?? l.percent })))}>
                            <span>{parts.join('/')}</span>
                          </button>
                        )}
                      </For>
                    </span>
                  )}
                </Show>
                <button class={`tadd ${g.kind}`} data-tip={g.tip} disabled={legs().length >= MAX_LEGS} onClick={() => addLeg(g.kind)}>
                  <Icon name="plus" size={10} />
                  <span>{tl(g.kind === 'add' ? 'Entry' : 'Partial')}</span>
                </button>
              </div>
              {/* By place, not by item: each row keeps its fields, and the focus, as a price in it is typed. */}
              <Index each={own()}>
                {(x) => {
                  const ok = () => fits(x().l, entry(), stop(), target());
                  const moved = () => (x().l.percent / 100) * coins();
                  return (
                    <div classList={{ tleg: true, bad: !ok() }} data-tip={ok() ? undefined : tlf('Left out: a level here goes {0}', tl(WHERE[g.kind]))}>
                      <span class="tleg-n num">{x().n}</span>
                      <NumField value={round(x().l.price)} onValue={(v) => editLeg(x().i, { price: v })} step={tick()} label={tlf('{0} {1} price', tl(g.title), x().n)} />
                      <span class="tpct">
                        <NumField value={x().l.percent} onValue={(v) => v > 0 && v <= 1000 && editLeg(x().i, { percent: v })} step={5} label={tlf('{0} {1} percent', tl(g.title), x().n)} />%
                      </span>
                      <span class={`thint num ${g.kind === 'take' ? 'bull' : g.kind === 'cut' ? 'bear' : ''}`} data-tip={g.kind === 'add' ? 'Coins added' : 'Coins moved, and what they make against the entry'}>
                        {g.kind === 'add' ? `+${qtyText(moved() / lot())}` : money((x().l.price - entry()) * dir * moved())}
                      </span>
                      <button class="iconbtn" aria-label={tl('Remove')} onClick={() => removeLeg(x().i)}>
                        <Icon name="close" size={12} />
                      </button>
                    </div>
                  );
                }}
              </Index>
              <Show when={own().length > 0}>
                <p class="tleg-rest num">
                  {g.kind === 'add'
                    ? tlf('Average entry {0}', String(round(fullEntry(entry(), coins(), live()))))
                    : left() > 0
                      ? tlf(g.kind === 'take' ? 'The target closes the rest, {0}' : 'The stop closes the rest, {0}', rest())
                      : tl('Nothing is left for the last one: make a share smaller')}
                </p>
              </Show>
            </section>
          );
        }}
      </For>

      <Show when={props.tradable && signedIn()}>
        <div class="tjournal">
          <div class="tjournal-say">
            <span class="tlabel" id="tjournal-name">
              {tl('Sync with the journal')}
            </span>
            <p class="tnote">
              {tl(
                synced()
                  ? 'It is a trade in your journal, and changes there as you change it here.'
                  : trade() === null
                    ? 'Only a drawing: it is not in your journal.'
                    : written()
                      ? 'Its trade stays in your journal with what you wrote, and no longer follows this drawing.'
                      : 'Only a drawing: its trade leaves your journal when you press Ok.',
              )}
            </p>
          </div>
          <button class="switch" classList={{ on: synced() }} role="switch" aria-checked={synced()} aria-labelledby="tjournal-name" onClick={() => props.set('journal', !synced())} />
        </div>
      </Show>
      <Show when={signedIn() !== false} fallback={<p class="tnote">{tl('Strategy and notes go to the journal once you sign in with Telegram (Journal, in the top bar).')}</p>}>
        <Show when={synced()}>
          <StrategyPicker value={strategy()} onChange={setStrategy} />
        </Show>
      </Show>

      <Show when={signedIn() && synced()}>
        <textarea class="dinput tnotes" rows={2} maxLength={4000} aria-label={tl('Notes')} placeholder={tl('Notes: setup, emotions, lessons learned…')} value={notes()} onInput={(e) => setNotes(e.currentTarget.value)} />
        <Show
          when={!settled()}
          fallback={
            <p class="tnote num">
              {say(STATUS_LABEL[trade()!.status])} {stamp(trade()!.closedAt)} · {money(pnl(trade()!))} · {rText(rMultiple(trade()!))}
            </p>
          }
        >
          <details class="tmore" open={exitPrice() !== ''}>
            <summary>{tl('Close by hand')}</summary>
            <div class="tgrid two">
              {field('Exit price', <input class="dinput num" type="number" inputmode="decimal" step={tick()} placeholder="—" value={exitPrice()} onInput={(e) => setExitPrice(e.currentTarget.value)} />)}
              {field('Exit date', <input class="dinput" type="datetime-local" value={exitAt()} onInput={(e) => setExitAt(e.currentTarget.value)} />)}
            </div>
          </details>
        </Show>
      </Show>

      <Show when={synced() && trade()}>
        {(t) => (
          <div class="tstatus num">
            <span class="tlabel">{tl('Journal')}</span>
            <span>{say(STATUS_LABEL[t().status])}</span>
            <Show when={t().status === 'planned'}>
              <span class="dim">{tl('waiting for the entry')}</span>
            </Show>
            <Show when={t().openedAt !== null}>
              <span class="dim">{tl('opened')} {stamp(t().openedAt)}</span>
            </Show>
            <For each={t().fills.filter((f) => f.kind !== 'entry')}>
              {(f) => (
                <span class="dim">
                  {tl(FILL_LABEL[f.kind])} {qtyText(f.qty / lot())} @ {round(f.price)} · {stamp(f.at)}
                </span>
              )}
            </For>
            <Show when={t().status === 'open' && t().fills.length > 0}>
              <span class="dim">{tl('held')} {qtyText(book(t()).held / lot())}</span>
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}
