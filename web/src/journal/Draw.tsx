// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The trade in the form, drawn as it is typed: the market's own prices at that
 * time, each step a dot on them, the stop and the target its two lines, each
 * named at the right. A price the market was nowhere near then is said.
 */
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { tl, tlf } from '../lib/i18n';
import { symbolOf } from '../lib/markets';
import { book, entryOf, outcome, type Trade } from './model';
import type { PriceText } from './parts';
import { say } from './say';
import { priceAt, shapeOf, spanOf, type Span, type Trace } from './trace';
import { ask } from './trace-store';

/** The pause in typing before the exchange is asked for another time or market. */
const PAUSE_MS = 500;
/** Room for the names at the right, and the least between two of them. */
const [NAMES, APART] = [78, 15];
/** A price typed further than this from the market's then is not on its line. */
const FAR = 0.02;

export function Draw(props: { trade: Trade | null; market: string; price: PriceText }) {
  let box!: HTMLDivElement;
  const [size, setSize] = createSignal({ w: 344, h: 236 });
  onMount(() => {
    const sizes = new ResizeObserver(() => setSize({ w: box.clientWidth, h: box.clientHeight }));
    sizes.observe(box);
    onCleanup(() => sizes.disconnect());
  });
  const [now, setNow] = createSignal(Date.now());
  const span = createMemo((): Span | null => (props.trade ? spanOf(props.trade, now()) : null), null, { equals: (a, b) => a === b || (!!a && !!b && a.opened === b.opened && a.closed === b.closed) });
  /** What the exchange said of a market and a time, and of which. */
  const [read, setRead] = createSignal<{ market: string; span: Span; trace: Trace | null } | null>(null);
  createEffect(
    on([span, () => props.market], ([at, market]) => {
      if (!at) return;
      let gone = false;
      const pause = setTimeout(() => {
        void ask(market, at, [])
          .catch(() => null)
          .then((trace) => !gone && setRead({ market, span: at, trace }));
      }, PAUSE_MS);
      onCleanup(() => ((gone = true), clearTimeout(pause)));
    }),
  );
  // One still open runs up to now: read again now and then, not on every key.
  onMount(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    onCleanup(() => clearInterval(timer));
  });
  /** The prices read, while they are of the market and about the time in the form. */
  const trace = () => {
    const [r, at] = [read(), span()];
    return r && at && r.market === props.market && r.trace && r.trace.at[0]! <= at.opened && r.trace.at.at(-1)! >= at.opened ? r.trace : null;
  };
  /** What the market stood at when it went in, where that is not what was typed. */
  const then = () => {
    const [t, line] = [props.trade, trace()];
    if (!t || !line) return null;
    const p = priceAt(line, span()!.opened);
    return Math.abs(p - t.entry) / p > FAR ? p : null;
  };
  const shape = createMemo(() => {
    const [t, at] = [props.trade, span()];
    return t && at ? shapeOf(t, then() === null ? trace() : null, at, Math.max(80, size().w - NAMES), size().h, true) : null;
  });
  const names = createMemo(() => {
    const [t, s] = [props.trade, shape()];
    if (!t || !s) return [];
    const [out, last] = [s.dots.filter((d) => d.way === 'out').at(-1), t.fills.filter((f) => f.kind !== 'entry' && f.kind !== 'add').at(-1)];
    const list = [
      { y: s.entry.y, text: props.price(t.market, entryOf(t)), tone: '' },
      ...(out && t.exit !== null ? [{ y: out.y, text: props.price(t.market, last?.price ?? t.exit), tone: { win: 'bull', loss: 'bear' }[outcome(t) as string] ?? 'even' }] : []),
      ...(s.stop ? [{ y: s.stop.y, text: say('Stop'), tone: 'bear' }] : []),
      ...(s.target ? [{ y: s.target.y, text: say('Target'), tone: 'bull' }] : []),
    ].sort((a, b) => a.y - b.y);
    // None on top of another: pushed down from the top, then back up from the foot.
    list.forEach((n, i) => i > 0 && (n.y = Math.max(n.y, list[i - 1]!.y + APART)));
    for (let i = list.length - 1, low = size().h - 8; i >= 0; i--, low -= APART) list[i]!.y = Math.min(list[i]!.y, low);
    return list;
  });
  const tint = () => (props.trade ? (props.trade.status === 'open' && book(props.trade).sold === 0 ? 'open' : outcome(props.trade)) : '');
  return (
    <div class="tf-draw">
      <div class="plot" ref={box}>
        <Show when={shape()} fallback={<p class="dim">{tl('Type a price, and the trade is drawn here.')}</p>}>
          {(s) => (
            <>
              <svg class={`jy-chart ${tint()}`} classList={{ bare: trace() === null || then() !== null }} width={Math.max(80, size().w - NAMES)} height={size().h} role="img" aria-label={tl('The trade on the market’s prices')}>
                <path class="zone" d={s().zone} />
                <path class="entry" d={`M${s().entry.x.toFixed(1)} ${s().entry.y.toFixed(1)}H${size().w - NAMES}`} />
                <Show when={s().stop}>{(l) => <path class="stop" d={`M${l().from.toFixed(1)} ${l().y.toFixed(1)}H${size().w - NAMES}`} />}</Show>
                <Show when={s().target}>{(l) => <path class="target" d={`M${s().entry.x.toFixed(1)} ${l().y.toFixed(1)}H${size().w - NAMES}`} />}</Show>
                <path class="round" d={s().before} />
                <path class="round" d={s().after} />
                <path class="held" d={s().held} />
                <For each={s().dots}>{(d) => <circle cx={d.x} cy={d.y} r={4} />}</For>
              </svg>
              <For each={names()}>{(n) => <span class={`num ${n.tone}`} style={{ top: `${n.y}px` }}>{n.text}</span>}</For>
            </>
          )}
        </Show>
      </div>
      <Show when={then()}>{(p) => <p class="jd-hint warn">{tlf('{0} stood at {1} then.', symbolOf(props.market), props.price(props.market, p()))}</p>}</Show>
    </div>
  );
}
