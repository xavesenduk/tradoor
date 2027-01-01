// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The Order Book: sellers over buyers with the price between them (Basic), a ladder with what
 * rests on one wing and what traded on the other (Standard), or every
 * exchange's book added together with a column for each (Advanced) — and each
 * part of those a setting (lib/book-settings). The rows are not drawn here: a worker reads the
 * exchanges and draws them on a canvas of its own (engine/book-worker), its
 * arithmetic in Rust (crates/book-wasm). Here are the toolbar, the header over
 * the columns, and what the pointer does.
 */
import { createEffect, createMemo, createSignal, For, lazy, onCleanup, onMount, Show, Suspense, untrack } from 'solid-js';
import type { BookIn, BookOut, BookSaid } from '../engine/book-worker';
import { catalog, type Product } from '../lib/api';
import { bookLayout, fitted, placeNumbers, type Kind, type Place } from '../lib/book-layout';
import { bookChoices, bookMarkets, DOLLARS, type BookChoice, type BookMarket } from '../lib/book-markets';
import { BOOK_TICKS, bookNumbers, bookSettings, bookStep, bookText, bookView, stepDecimals, VIEWS, withBook, type BookChanges, type BookSets, type BookView } from '../lib/book-settings';
import { ExchangeLogo, exchangeOfVenue } from '../lib/exchanges';
import { formatPrice } from '../lib/format';
import { colormap } from '../lib/heatmap';
import { pricePick } from '../app/ui';
import { tl, tlf } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { keepLast } from '../lib/keep-last';
import { parseMarket } from '../lib/markets';
import { watchPixels, type PixelSize } from '../lib/pixel-size';
import type { BookPanelState } from '../workspace/model';
import { doc, marketOf, patchPanel } from '../workspace/store';
import { Segmented } from '../components/controls';
import { bookWord, marketTitle } from './book-words';
import { MarketButton } from './common';
import { themed } from './flow-canvas';
import './book.css';

const BookSettingsMenu = lazy(() => import('../components/BookSettings'));
const BookGuide = lazy(() => import('../components/BookGuide'));

export const VIEW_NAME: Record<BookView, string> = { basic: 'Basic', standard: 'Standard', advanced: 'Advanced' };
const VIEW_TIP: Record<BookView, string> = {
  basic: 'Who is waiting to sell and to buy, with the price in the middle',
  standard: 'A price ladder: what waits at each price on one side, and what traded there on the other',
  advanced: 'Every exchange’s book added together, a column for each, and the depth farther out',
};

// ---------------------------------------------------------------- the worker, one for every panel

let worker: Worker | null = null;
const listeners = new Map<string, (said: BookSaid | null) => void>();
/** Who asked for the price of a row, by panel. */
const priced = new Map<string, (press: number, price: number) => void>();

function post(m: BookIn, transfer: Transferable[] = []): void {
  if (!worker) {
    worker = new Worker(new URL('../engine/book-worker.ts', import.meta.url), { type: 'module', name: 'tradoor-order-book' });
    worker.onmessage = (e: MessageEvent<BookOut>) => {
      if (e.data.t === 'said') listeners.get(e.data.id)?.(e.data.said);
      else if (e.data.t === 'price') priced.get(e.data.id)?.(e.data.press, e.data.price);
      else for (const tell of listeners.values()) tell(null);
    };
  }
  worker.postMessage(m, transfer);
}

// ---------------------------------------------------------------- colours and letters, as the worker takes them

const pixel = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;
/** Any colour CSS can write, as one number: red lowest, opacity highest. */
function word(color: string): number {
  pixel.clearRect(0, 0, 1, 1);
  pixel.fillStyle = color;
  pixel.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data;
  return (r! | (g! << 8) | (b! << 16) | (a! << 24)) >>> 0;
}

/** How wide a digit is, in the page's own font. */
function letterOf(family: string, px: number): number {
  pixel.font = `${px}px ${family}`;
  return pixel.measureText('0'.repeat(20)).width / 20;
}

/** What heads each column; those left out have a mark or nothing over them. */
const TITLE: Partial<Record<Kind, string>> = { price: 'Price', size: 'Size', value: 'Value', total: 'Total', delta: 'Delta', traded: 'Traded' };
const TIP: Partial<Record<Kind, string>> = {
  size: 'Resting at this price',
  value: 'What the size is worth',
  total: 'Everything from the best price out to the row',
};

const SPAN = (s: number): string => (s < 60 ? tlf('{0}s', s) : tlf('{0}m', s / 60));

export function BookPanel(props: { panel: BookPanelState }) {
  const id = props.panel.id;
  const market = () => marketOf(props.panel);
  const view = () => bookView(props.panel.view);
  const sets = (): BookSets => (props.panel.sets && typeof props.panel.sets === 'object' ? (props.panel.sets as BookSets) : {});
  const settings = createMemo(() => bookSettings(view(), sets()[view()]));
  const change = (patch: BookChanges) => patchPanel(id, { sets: { ...sets(), [view()]: withBook(view(), sets()[view()] ?? {}, patch) } });
  const reset = () => patchPanel(id, { sets: { ...sets(), [view()]: undefined } });
  keepLast('book', () => ({ view: view(), sets: sets() }), { view: 'advanced', sets: {} });

  const [size, setSize] = createSignal<PixelSize>({ width: 0, height: 0, dpr: 1 });
  const [said, setSaid] = createSignal<BookSaid | null>(null);
  const [failed, setFailed] = createSignal(false);
  const [open, setOpen] = createSignal(false);
  const [reading, setReading] = createSignal(false);
  const [pinned, setPinned] = createSignal(-1);

  // The catalogue only where other exchanges are asked for, or the settings list them.
  const [products, setProducts] = createSignal<readonly Product[]>([]);
  createEffect(() => {
    if ((settings().with !== '' || open()) && untrack(products).length === 0) void catalog().then((c) => setProducts(c.products), () => undefined);
  });
  /** The coin's markets, looked up in the whole catalogue: once for a market, and all below and the settings read from it. */
  const choices = createMemo<readonly BookChoice[]>(() => bookChoices(market(), products()));
  const quoteOf = (m: string): string => choices().find((c) => c.market === m)?.quote ?? '';
  const books = createMemo<BookMarket[]>(() => bookMarkets(market(), settings().with, choices()), [], { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const venue = () => parseMarket(market())?.venue ?? 'binance-perp';
  /** Why there is nothing to show, where there never will be. */
  const none = () => (failed() ? tl('The order book could not load. Reload the page to try again.') : venue() === 'index' ? tl('An index has no order book.') : /^(nado|woofi)-/.test(venue()) && said()?.states[0] === 'none' ? tlf('{0} streams no order book.', exchangeOfVenue(venue()).name) : null);

  /** What a sum of money is written with, over a column. */
  const money = () => {
    // From the symbol itself until the catalogue is read, which one market alone does not need.
    const quote = quoteOf(market()) || (/(KRW|EUR|GBP|TRY|BRL|JPY|BTC|ETH)$/.exec(market())?.[1] ?? '');
    return !quote || DOLLARS.test(quote) ? '$' : quote;
  };

  let host!: HTMLDivElement;
  let canvas!: HTMLCanvasElement;

  // Another market begins a turn: what the worker still says of the last one is not taken for it.
  let turn = 0;
  let was = '';
  createEffect(() => {
    const list = books();
    if (list[0]!.market !== was) {
      was = list[0]!.market;
      turn += 1;
      setSaid(null);
    }
    setPinned(-1);
    post({ t: 'markets', id, list: list.map((b) => ({ ...b })), turn });
  });

  const text = () => bookText(settings());
  const look = createMemo(() => {
    const s = settings();
    const c = themed(doc.theme);
    const colors = [c.surface, c.text, c.border, s.bid || c.bull, s.ask || c.bear, s.bought || s.bid || c.bull, s.sold || s.ask || c.bear, s.mark || c.warn].map(word);
    for (const [r, g, b, a] of colormap(s.colormap)) colors.push((r | (g << 8) | (b << 16) | (a << 24)) >>> 0);
    return { family: c.font, colors: Float64Array.from(colors) };
  });
  const step = () => bookStep(settings(), said()?.tick ?? 0, said()?.price ?? 0);
  /** Letters in a price, as the rows write it. */
  const letters = createMemo(() => {
    const [s, at] = [step(), said()?.price ?? 0];
    if (!(s > 0 && at > 0)) return 9;
    const whole = Math.floor(at).toString().length;
    // The last price written among them has its tick's decimals.
    const decimals = Math.max(stepDecimals(s), settings().middle === 'tag' ? stepDecimals(said()?.tick || s) : 0);
    return whole + (settings().commas ? Math.floor((whole - 1) / 3) : 0) + (decimals > 0 ? decimals + 1 : 0);
  });
  const letter = createMemo(() => letterOf(look().family, text()));
  /** The settings as this width has room for them. */
  const fit = createMemo(() => (size().width === 0 ? settings() : fitted(settings(), size().width, letter(), letters())));
  const places = createMemo<Place[]>(() => (size().width === 0 ? [] : bookLayout(fit(), size().width, letter(), letters(), books().length)));

  onMount(() => {
    const own = canvas.transferControlToOffscreen();
    post({ t: 'panel', id, canvas: own }, [own]);
    listeners.set(id, (m) => {
      if (!m) setFailed(true);
      else if (m.turn === turn) setSaid(m);
    });
    // Sent anew: the effects above ran before the worker had the panel.
    post({ t: 'markets', id, list: books().map((b) => ({ ...b })), turn });
    const unwatch = watchPixels(host, (s) => {
      canvas.style.width = `${s.width}px`;
      canvas.style.height = `${s.height}px`;
      setSize(s);
    });
    createEffect(() => post({ t: 'size', id, ...size() }));
    createEffect(() => {
      const s = fit();
      const shown = places();
      if (shown.length === 0) return;
      const aging = s.ghost || ((s.spark || s.gauges) && (s.middle === 'band' || s.middle === 'row')) || shown.some((p) => p.kind === 'delta' || p.kind === 'traded' || p.kind === 'wing');
      post({ t: 'set', id, numbers: bookNumbers(s, step(), money() === '$'), places: placeNumbers(shown), colors: look().colors, font: { family: look().family, px: text() }, every: s.every, aging });
    });
    createEffect(() => post({ t: 'focus', id, market: pinned() }));
    priced.set(id, (n, price) => {
      if (press?.n !== n) return;
      press.price = price;
      fill();
    });
    onCleanup(() => {
      unwatch();
      listeners.delete(id);
      priced.delete(id);
      post({ t: 'drop', id });
    });
  });

  // ---------------------------------------------------------------- what the pointer does

  /** Rows over a wheel's turn: three a notch, and a touchpad's small steps as far as they go. */
  const wheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      // With Ctrl, the price group: a step coarser or finer.
      e.preventDefault();
      if (e.deltaY !== 0) regroup(e.deltaY > 0 ? 1 : -1);
      return;
    }
    if (e.deltaY === 0) return;
    e.preventDefault();
    const rows = e.deltaMode === 1 ? e.deltaY : e.deltaY / settings().row;
    post({ t: 'scroll', id, rows: -Math.max(-12, Math.min(12, rows)) });
  };
  let turned = 0;
  const regroup = (by: number) => {
    const now = said();
    // A touchpad's pinch comes as dozens of small turns: one step for a burst of them.
    if (!now || !(now.tick > 0) || performance.now() - turned < 90) return;
    turned = performance.now();
    const ticks = Math.round(step() / now.tick);
    const at = BOOK_TICKS.findIndex((m) => m >= ticks);
    change({ group: BOOK_TICKS[Math.max(0, Math.min(BOOK_TICKS.length - 1, (at < 0 ? BOOK_TICKS.length - 1 : at) + by))] });
  };
  /** The price field a click here fills, as one on a chart does (app/ui `pricePick`): only one for this coin, in these units. */
  const takes = () => {
    const pick = pricePick();
    return pick?.fits?.(market()) ? pick : null;
  };
  /** A row pressed for its price: the one it had then, as the rows may have moved before the button is let go. */
  let press: { n: number; id: number; x: number; y: number; pick: NonNullable<ReturnType<typeof takes>>; price?: number; up?: boolean } | null = null;
  let presses = 0;
  const fill = () => {
    if (!press?.up || press.price === undefined) return;
    const { pick, price } = press;
    press = null;
    if (price > 0 && pricePick() === pick) pick.set(price);
  };
  const pressed = (e: PointerEvent) => {
    press = null;
    const pick = takes();
    if (!pick || !e.isPrimary || e.button !== 0) return;
    const r = host.getBoundingClientRect();
    press = { n: ++presses, id: e.pointerId, x: e.clientX, y: e.clientY, pick };
    post({ t: 'price', id, x: e.clientX - r.left, y: e.clientY - r.top, press: press.n });
  };
  /** A finger moves the rows; sideways it is the page's, to go to the next panel. */
  let finger: { id: number; y: number } | null = null;
  const point = (e: PointerEvent) => {
    // Dragged, it is no click: a finger's is never as still as a mouse's.
    if (press && e.pointerId === press.id && Math.hypot(e.clientX - press.x, e.clientY - press.y) > (e.pointerType === 'touch' ? 10 : 4)) press = null;
    if (finger && e.pointerId === finger.id) {
      post({ t: 'scroll', id, rows: (e.clientY - finger.y) / settings().row });
      finger.y = e.clientY;
      return;
    }
    if (e.pointerType === 'touch') return;
    const r = host.getBoundingClientRect();
    post({ t: 'pointer', id, x: e.clientX - r.left, y: e.clientY - r.top });
  };
  const leave = () => post({ t: 'pointer', id, x: Number.NaN, y: Number.NaN });
  const centre = () => post({ t: 'centre', id });

  // ---------------------------------------------------------------- the words around it

  const moves = () => fit().shape !== 'facing' && settings().follow === 'drift' && settings().middle !== 'band';
  const groups = () => {
    const tick = said()?.tick ?? 0;
    return BOOK_TICKS.map((m) => ({ value: m, label: tick > 0 ? formatPrice(m * tick, stepDecimals(m * tick)) : tlf(m === 1 ? '{0} tick' : '{0} ticks', m) }));
  };
  const states = () => said()?.states ?? books().map(() => 'connecting' as const);
  /** Exchanges not sending, though they should be. */
  const poorly = () => books().filter((_, i) => states()[i] !== 'live' && states()[i] !== 'none');
  const spread = () => said()?.spread ?? 0;
  /** What traded, and in how long where that fits too: the column is a narrow one, and some languages' word for it a long one. */
  const traded = (w: number): string => {
    const whole = `${tl('Traded')} ${SPAN(settings().window)}`;
    return whole.length * 6 + 4 > w ? tl('Traded') : whole;
  };
  const head = (p: Place): string => (p.kind === 'strip' ? `±${settings().strip}%` : settings().unit === 'usd' && (p.kind === 'size' || p.kind === 'total') ? `${bookWord(TITLE[p.kind]!)} ${money()}` : p.kind === 'traded' ? traded(p.w) : p.kind === 'wing' ? (p.w > 80 && !places().some((q) => q.kind === 'traded' && q.x === p.x) ? `${tl('Bought')} / ${tl('Sold')}` : '') : p.kind === 'bars' && (fit().shape === 'wings' || fit().bars === 'column') ? (p.w > 56 ? tl('Waiting') : '') : p.kind === 'price' && fit().shape === 'facing' ? '' : bookWord(TITLE[p.kind] ?? ''));
  const headTip = (p: Place): string | undefined =>
    p.kind === 'delta'
      ? tlf(settings().delta === 'trades' ? 'Bought less sold in this row over the last {0}' : 'How much the size resting in this row changed over the last {0}', SPAN(settings().window))
      : p.kind === 'strip'
        ? tl('What rests farther out, by price: each bar a slice of the book, the line its running sum, the largest walls named')
        : p.kind === 'traded' || p.kind === 'wing'
          ? tlf('What traded in this row over the last {0}, bought and then sold', SPAN(settings().window))
          : p.kind === 'bars' && settings().ghost
            ? tlf('What rests here now. The mark is where it was {0} ago: hollow up to it, pulled or taken; past it, added', SPAN(settings().window))
            : TIP[p.kind] && tl(TIP[p.kind]!);

  return (
    <div class="panelcol flowpanel book">
      <div class="toolbar">
        <MarketButton panelId={id} market={market()} />
        <Segmented class="book-views" label={tl('View')} value={view()} onChange={(v) => patchPanel(id, { view: v })} items={VIEWS.map((v) => ({ id: v, label: <span>{bookWord(VIEW_NAME[v])}</span>, tip: VIEW_TIP[v] }))} />
        <select class="book-view" aria-label={tl('View')} onChange={(e) => patchPanel(id, { view: e.currentTarget.value as BookView })}>
          <For each={VIEWS}>
            {(v) => (
              <option value={v} selected={view() === v}>
                {bookWord(VIEW_NAME[v])}
              </option>
            )}
          </For>
        </select>
        <span class="spacer" />
        <select class="book-group" data-tip="Price a row spans — or Ctrl and the wheel over the rows" aria-label={tl('Price group')} onChange={(e) => change({ group: Number(e.currentTarget.value) })}>
          <option value={0} selected={settings().group === 0}>
            {step() > 0 && settings().group === 0 ? `${size().width < 328 + 8 * tl('Auto').length ? '' : `${tl('Auto')} `}${formatPrice(step(), stepDecimals(step()))}` : tl('Auto')}
          </option>
          <For each={groups()}>
            {(g) => (
              <option value={g.value} selected={settings().group === g.value}>
                {g.label}
              </option>
            )}
          </For>
        </select>
        <button class="tb book-unit" data-tip="Sizes in coins, or what they are worth" onClick={() => change({ unit: settings().unit === 'usd' ? 'coins' : 'usd' })}>
          <span>{settings().unit === 'usd' ? (money() === '$' ? 'USD' : money()) : tl('Coins')}</span>
        </button>
        <Show when={moves()}>
          <button class="tb dom-opt" classList={{ on: said()?.follow !== false }} data-tip="Bring the price back to the middle — or double-click the rows" onClick={centre}>
            <span>{tl('Center')}</span>
          </button>
        </Show>
        <button class="tb" classList={{ on: reading() }} aria-label={tl('How to read this')} aria-expanded={reading()} data-tip="How to read this" onClick={() => setReading((v) => !v)}>
          <span>?</span>
        </button>
        <button class="tb" classList={{ on: open() }} aria-label={tl('Order Book settings')} data-tip="Order Book settings" onClick={() => setOpen((v) => !v)}>
          <Icon name="settings" size={12} />
        </button>
      </div>
      <div class="book-head">
        <For each={places()}>
          {(p) => (
            <Show
              when={p.kind === 'cell'}
              fallback={
                <Show when={head(p) || headTip(p)}>
                  <span class="book-title" classList={{ end: p.side === 1, mid: p.kind === 'strip' }} style={{ left: `${p.x}px`, width: `${p.w}px` }} data-tip={headTip(p)}>
                    <Show when={head(p)}>
                      <span>{head(p)}</span>
                    </Show>
                  </span>
                </Show>
              }
            >
              <CellHead place={p} market={books()[p.market]?.market ?? market()} quote={quoteOf(books()[p.market]?.market ?? market())} on={pinned() === p.market} ready={states()[p.market] === 'live'} point={(on) => pinned() < 0 && post({ t: 'focus', id, market: on ? p.market : -1 })} pin={() => setPinned((v) => (v === p.market ? -1 : p.market))} />
            </Show>
          )}
        </For>
        <Show when={fit().shape === 'facing' && spread() > 0}>
          <span class="book-title book-spread" data-tip="The best ask less the best bid">
            <span>
              {tl('Spread')} <b>{formatPrice(spread(), stepDecimals(said()!.tick || spread()))}</b>
            </span>
          </span>
        </Show>
      </div>
      <div
        class="flowcanvas"
        classList={{ picking: !!takes(), 'price-picking': !!takes() && !takes()!.sticky }}
        ref={(el) => {
          host = el;
          // Heard as one that may be refused: the wheel is the rows', not the page's.
          el.addEventListener('wheel', wheel, { passive: false });
        }}
        onPointerDown={(e) => {
          pressed(e);
          if (e.pointerType !== 'touch' || !e.isPrimary) return;
          finger = { id: e.pointerId, y: e.clientY };
        }}
        // The field keeps the cursor: the price there, it can be typed over.
        onMouseDown={(e) => takes() && e.preventDefault()}
        onPointerMove={point}
        onPointerUp={(e) => {
          finger = null;
          if (press?.id === e.pointerId) (press.up = true), fill();
        }}
        onPointerCancel={() => (finger = press = null)}
        onPointerLeave={leave}
        onDblClick={centre}
      >
        <canvas ref={canvas} />
        <Show when={none()}>
          {(why) => (
            <div class="book-none">
              <span>{why()}</span>
            </div>
          )}
        </Show>
        <Show when={!none() && poorly().length > 0}>
          <div class="book-note" data-tip={poorly().map((b) => marketTitle(b.market, quoteOf(b.market))).join(', ')}>
            <span>{poorly().length === 1 ? tlf('Connecting to {0}…', exchangeOfVenue(parseMarket(poorly()[0]!.market)?.venue ?? '').name) : tlf('Connecting to {0} exchanges…', poorly().length)}</span>
          </div>
        </Show>
      </div>
      <Show when={reading()}>
        <Suspense>
          <BookGuide settings={fit()} places={places()} dollars={money() === '$'} close={() => setReading(false)} />
        </Suspense>
      </Show>
      <Show when={open()}>
        <Suspense>
          <BookSettingsMenu anchor={() => host.parentElement!} view={view()} settings={settings()} changed={Object.keys(sets()[view()] ?? {}).length > 0} market={market()} choices={choices()} books={books()} listed={products().length > 0} tick={said()?.tick ?? 0} change={change} reset={reset} pick={(v) => patchPanel(id, { view: v })} close={() => setOpen(false)} />
        </Suspense>
      </Show>
    </div>
  );
}

/** An exchange over its column: pointed at, its part of the book stands out; pressed, it stays so. */
function CellHead(props: { place: Place; market: string; quote: string; on: boolean; ready: boolean; point(on: boolean): void; pin(): void }) {
  const venue = () => parseMarket(props.market)?.venue ?? '';
  return (
    <button
      class="book-title book-cell"
      classList={{ on: props.on, off: !props.ready }}
      style={{ left: `${props.place.x}px`, width: `${props.place.w}px` }}
      aria-pressed={props.on}
      data-tip={`${marketTitle(props.market, props.quote)} — ${tl('point here to see its part of the book, click to keep it')}`}
      onPointerEnter={(e) => e.pointerType !== 'touch' && props.point(true)}
      onPointerLeave={(e) => e.pointerType !== 'touch' && props.point(false)}
      onClick={() => props.pin()}
    >
      <ExchangeLogo exchange={exchangeOfVenue(venue())} size={11} />
      <span>{venue().endsWith('perp') ? props.quote : tl('Spot')}</span>
    </button>
  );
}
