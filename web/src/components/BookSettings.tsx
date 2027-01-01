// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * An Order Book's settings: a window of its own beside the panel rather than a
 * dialog over it, so the book is seen changing with each. The view it started
 * from, then every part of it; what was changed can be put back all at once.
 */
import { createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { BOOKS_MOST, flipped, type BookChoice, type BookMarket } from '../lib/book-markets';
import { BOOK_BIG, BOOK_COLS, BOOK_EASE, BOOK_EVERY, BOOK_STRIP, BOOK_TICKS, BOOK_WINDOWS, BOOK_WITHIN, MAJORS, movedCol, ROW_PX, stepDecimals, TEXT_PX, toggledCol, VIEWS, type BookChanges, type BookCol, type BookSettings, type BookView } from '../lib/book-settings';
import { pointerDrag } from '../lib/drag';
import { ExchangeLogo, exchangeOfVenue } from '../lib/exchanges';
import { formatPrice } from '../lib/format';
import { colormap, COLORMAPS, css } from '../lib/heatmap';
import { tl, tlf } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { parseMarket } from '../lib/markets';
import { bookWord, marketTitle } from '../panels/book-words';
import { compact, themed } from '../panels/flow-canvas';
import { doc } from '../workspace/store';
import { ColorField } from './ColorField';
import { Segmented, SettingRow, Switch, Tabs } from './controls';

const VIEW_NAME: Record<BookView, string> = { basic: 'Basic', standard: 'Standard', advanced: 'Advanced' };
const COL_NAME: Record<BookCol, string> = { price: 'Price', size: 'Size', value: 'Value', total: 'Total', delta: 'Delta', traded: 'Traded' };
const COL_TIP: Partial<Record<BookCol, string>> = {
  value: 'What the size is worth',
  total: 'Everything from the best price out to the row',
  delta: 'How the resting size changed, or bought less sold: chosen under Flow',
  traded: 'What traded in the row lately, bought and sold together',
};

type Tab = 'rows' | 'depth' | 'flow' | 'exchanges' | 'colours';
const TABS: readonly { id: Tab; label: string }[] = [
  { id: 'rows', label: 'Rows' },
  { id: 'depth', label: 'Depth' },
  { id: 'flow', label: 'Flow' },
  { id: 'exchanges', label: 'Exchanges' },
  { id: 'colours', label: 'Colours' },
];

const WIDTH = 348;
const GAP = 8;

export default function BookSettingsMenu(props: {
  /** The panel it stands beside. */
  anchor(): Element;
  view: BookView;
  settings: BookSettings;
  changed: boolean;
  market: string;
  /** The coin's markets with a book, those shown now, and whether the list of them has been read. */
  choices: readonly BookChoice[];
  books: readonly BookMarket[];
  listed: boolean;
  tick: number;
  change(patch: BookChanges): void;
  reset(): void;
  pick(view: BookView): void;
  close(): void;
}) {
  const s = () => props.settings;
  const [tab, setTab] = createSignal<Tab>('rows');
  let box!: HTMLDivElement;

  /** Beside the panel where there is room, else over its right side; within the window either way. */
  const start = () => {
    const r = props.anchor().getBoundingClientRect();
    const left = r.left >= WIDTH + GAP * 2 ? r.left - WIDTH - GAP : innerWidth - r.right >= WIDTH + GAP * 2 ? r.right + GAP : r.right - WIDTH - GAP;
    return { left: Math.max(GAP, Math.min(left, innerWidth - WIDTH - GAP)), top: Math.max(GAP, Math.min(r.top, innerHeight - 520)) };
  };
  const [at, setAt] = createSignal(start());
  const grab = (e: PointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest('button')) return;
    const from = at();
    pointerDrag((m) => setAt({ left: Math.max(60 - WIDTH, Math.min(innerWidth - 60, from.left + m.clientX - e.clientX)), top: Math.max(0, Math.min(innerHeight - 30, from.top + m.clientY - e.clientY)) }));
  };
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      // A colour palette open over it is closed first.
      if (e.key !== 'Escape' || document.querySelector('.palette')) return;
      e.stopPropagation();
      props.close();
    };
    addEventListener('keydown', onKey, true);
    onCleanup(() => removeEventListener('keydown', onKey, true));
    box.focus({ preventScroll: true });
  });

  /** One of a few numbers or words. */
  const Pick = <K extends keyof BookSettings>(p: { of: K; label: string; tip?: string; from: readonly (readonly [BookSettings[K], string])[]; disabled?: boolean }) => (
    <SettingRow label={p.label} tip={p.tip}>
      <select disabled={p.disabled} aria-label={tl(p.label)} onChange={(e) => props.change({ [p.of]: p.from[e.currentTarget.selectedIndex]![0] })}>
        <For each={p.from}>{([value, label]) => <option selected={s()[p.of] === value}>{label}</option>}</For>
      </select>
    </SettingRow>
  );
  const Seg = <K extends 'shape' | 'empty' | 'unit' | 'follow' | 'barsFrom' | 'delta' | 'cells' | 'shade' | 'bars'>(p: { of: K; label: string; tip?: string; from: readonly (readonly [BookSettings[K], string])[] }) => (
    <SettingRow label={p.label} tip={p.tip}>
      <Segmented label={tl(p.label)} value={s()[p.of] as string} onChange={(v) => props.change({ [p.of]: v })} items={p.from.map(([id, label]) => ({ id: id as string, label: <span>{tl(label)}</span> }))} />
    </SettingRow>
  );
  const Flip = (p: { of: 'commas' | 'split' | 'fit' | 'slim' | 'heat' | 'ghost' | 'wing' | 'sums' | 'matrix' | 'hover' | 'spark' | 'gauges'; label: string; tip?: string }) => (
    <SettingRow label={p.label} tip={p.tip}>
      <Switch on={s()[p.of]} label={tl(p.label)} onChange={(on) => props.change({ [p.of]: on })} />
    </SettingRow>
  );
  const Head = (p: { children: JSX.Element }) => (
    <div class="dsection">
      <span>{p.children}</span>
    </div>
  );

  // ---------------------------------------------------------------- the tabs

  const cols = () => s().cols.split(',') as BookCol[];
  const setCols = (next: readonly BookCol[]) => props.change({ cols: next.join(',') });
  const Columns = () => (
    <div class="book-cols">
      <For each={[...cols(), ...BOOK_COLS.filter((c) => !cols().includes(c))]}>
        {(c) => {
          const i = () => cols().indexOf(c);
          return (
            <div class="book-col" classList={{ off: i() < 0 }} data-tip={COL_TIP[c]}>
              <span>{bookWord(COL_NAME[c])}</span>
              <button class="move" aria-label={tl('Move left')} data-tip="Move left" disabled={i() <= 0} onClick={() => setCols(movedCol(cols(), c, -1))}>
                <Icon name="up" size={10} />
              </button>
              <button class="move down" aria-label={tl('Move right')} data-tip="Move right" disabled={i() < 0 || i() === cols().length - 1} onClick={() => setCols(movedCol(cols(), c, 1))}>
                <Icon name="up" size={10} />
              </button>
              <Show when={c !== 'price'} fallback={<span class="always">{tl('Always')}</span>}>
                <Switch on={i() >= 0} label={bookWord(COL_NAME[c])} onChange={() => setCols(toggledCol(cols(), c))} />
              </Show>
            </div>
          );
        }}
      </For>
    </div>
  );
  const Rows = () => (
    <>
      <Head>{tl('Arrangement')}</Head>
      <Seg of="shape" label="Bids and asks" from={[['facing', 'Face to face'], ['wings', 'Wings'], ['list', 'Stacked']]} tip="Face to face: bids on the left, asks on the right. Wings: a price ladder, what waits on one side and what traded on the other. Stacked: asks over bids, columns across the panel" />
      <Head>{tl(s().shape === 'facing' ? 'Columns, from the middle outwards' : 'Columns, left to right')}</Head>
      <Columns />
      <Head>{tl('Prices')}</Head>
      <Pick of="group" label="Price group" tip="The price a row spans. Auto picks a round step from the price" from={[[0, tl('Auto')], ...BOOK_TICKS.map((m) => [m, props.tick > 0 ? formatPrice(m * props.tick, stepDecimals(m * props.tick)) : tlf(m === 1 ? '{0} tick' : '{0} ticks', m)] as const)]} />
      <Seg of="empty" label="Rows without orders" from={[['show', 'Show'], ['skip', 'Skip']]} tip="Shown, prices stand evenly like a ladder; skipped, every row holds an order" />
      <Pick of="middle" label="Last price" tip="Large or in a row of its own, with which side is heavier beside it; or marked in the ladder, in the row it is at" from={[['band', tl('Large')], ['row', tl('A row of its own')], ['tag', tl('In its row')], ...(s().shape === 'facing' ? [] : [['line', tl('A line')] as const]), ['off', tl('Off')]]} />
      <Show when={s().middle === 'band' || s().middle === 'row'}>
        <Flip of="spark" label="Small chart" tip="Beside the price: what was bought, over the line, and sold, under it, as far back as Flow looks. Shown where there is room" />
        <Flip of="gauges" label="Gauges" tip="IMB: which side has more waiting. UPD: which side is growing. WGT: which has more near the price. Shown where there is room" />
      </Show>
      <Show when={s().middle !== 'band' && s().shape !== 'facing'}>
        <Seg of="follow" label="Keep it centered" from={[['always', 'Always'], ['drift', 'Near an edge']]} tip="Always: the price stays in the very middle. Near an edge: the rows stand still until the price has moved far, which is easier to read" />
      </Show>
      <Head>{tl('Numbers')}</Head>
      <Seg of="unit" label="Sizes in" from={[['coins', 'Coins'], ['usd', 'Money']]} />
      <Pick of="digits" label="Decimals" from={[[-1, tl('Auto')], ...[0, 1, 2, 3, 4, 5, 6].map((d) => [d, String(d)] as const)]} />
      <Flip of="commas" label="Thousands separator" tip="1,000 rather than 1000" />
      <Head>{tl('Size on screen')}</Head>
      <SettingRow label="Row height">
        <input type="range" min={ROW_PX[0]} max={ROW_PX[1]} value={s().row} aria-label={tl('Row height')} onInput={(e) => props.change({ row: Number(e.currentTarget.value) })} />
        <span class="num book-num">{s().row}</span>
      </SettingRow>
      <Pick of="text" label="Text size" from={[[0, tl('Auto')], ...Array.from({ length: TEXT_PX[1] - TEXT_PX[0] + 1 }, (_, i) => [TEXT_PX[0] + i, `${TEXT_PX[0] + i} px`] as const)]} />
    </>
  );
  const share = (v: number) => (v === 0 ? tl('Off') : `±${v}%`);
  const Depth = () => (
    <>
      <Head>{bookWord('Bars')}</Head>
      <Show
        when={s().shape === 'list'}
        fallback={
          <SettingRow label="Size bars">
            <Switch on={s().bars !== 'off'} label={tl('Size bars')} onChange={(on) => props.change({ bars: on ? 'behind' : 'off' })} />
          </SettingRow>
        }
      >
        <Seg of="bars" label="Size bars" from={[['behind', 'Behind'], ['column', 'Own column'], ['off', 'Off']]} tip="Behind the numbers, in a column of their own, or none" />
        <Seg of="barsFrom" label="Grow from" from={[['left', 'Left'], ['right', 'Right']]} />
      </Show>
      <Flip of="slim" label="Slim bars" tip="Thinner than their rows, so the numbers and marks stand out" />
      <Pick of="cum" label="Running sum" tip="Everything from the best price outwards, added up row by row" from={[['fill', bookWord('Filled')], ['line', tl('Stepped line')], ['both', tl('Both')], ['off', tl('Off')]]} />
      <Flip of="sums" label="Round sums" tip="Marks the row where the book adds up to each round amount, such as $50M: how far the price goes for that much" />
      <Flip of="split" label="Split bars by exchange" tip="Each bar in parts, one for each exchange merged in, in the order of their columns" />
      <Flip of="fit" label="Scale to visible rows" tip="Bars are measured by the largest on screen. Off: by the largest of 200 rows, so they change less as you scroll" />
      <Pick of="big" label="Mark large sizes" tip="Rows holding several times the average on screen stand out" from={BOOK_BIG.map((v) => [v, v === 0 ? tl('Off') : tlf('{0}× average', v)] as const)} />
      <Head>{tl('Farther out')}</Head>
      <Pick of="strip" label="Depth strip" tip="A narrow map of the book at the right, this far either side of the price" from={BOOK_STRIP.map((v) => [v, share(v)] as const)} />
      <Show when={s().middle === 'band' || s().middle === 'row'}>
        <Pick of="within" label="Balance within" tip="The line by the last price: which side is heavier, and what rests this close to the price on each. Off: of the rows on screen, in percent" from={BOOK_WITHIN.map((v) => [v, share(v)] as const)} />
      </Show>
      <Flip of="hover" label="Totals under the pointer" tip="What it takes to reach the row pointed at: how far, how much, and the average price" />
      <Head>{tl('Motion')}</Head>
      <Pick of="every" label="Update" from={BOOK_EVERY.map((v) => [v, v === 0 ? tl('Every frame') : v < 1000 ? tlf('Every {0} ms', v) : tl('Every second')] as const)} />
      <Pick of="ease" label="Bars move" from={BOOK_EASE.map((v, i) => [v, [tl('At once'), tl('Smoothly'), tl('Slowly')][i]!] as const)} />
    </>
  );
  const Ramp = () => <i class="book-ramp" style={{ background: `linear-gradient(90deg, ${colormap(s().colormap).filter((_, i) => i % 32 === 0 || i === 255).map(css).join(', ')})` }} />;
  const Maps = () => (
    <SettingRow label="Colour map">
      <Ramp />
      <select aria-label={tl('Colour map')} onChange={(e) => props.change({ colormap: e.currentTarget.value })}>
        <For each={Object.entries(COLORMAPS)}>
          {([key, m]) => (
            <option value={key} selected={s().colormap === key}>
              {m.name}
            </option>
          )}
        </For>
      </select>
    </SettingRow>
  );
  const Flow = () => (
    <>
      <Head>{tl('Over time')}</Head>
      <Pick of="window" label="Looks back" tip="How far back the marks, Delta and what traded count" from={BOOK_WINDOWS.map((v) => [v, v < 60 ? tlf('{0} seconds', v) : v === 60 ? tl('1 minute') : tlf('{0} minutes', v / 60)] as const)} />
      <Seg of="delta" label="Delta counts" from={[['book', 'Resting size'], ['trades', 'Trades']]} tip="How much the size resting in a row changed, or bought less sold there" />
      <Head>{tl('Marks')}</Head>
      <Flip of="ghost" label="Where it was" tip="A mark on each bar where it was that long ago: hollow up to it, pulled or taken; past it, added" />
      <Show when={s().shape === 'wings'}>
        <Flip of="wing" label="Traded wing" tip="What traded in each row, bought and then sold, growing out of the other side of the ladder" />
      </Show>
    </>
  );

  const shown = createMemo(() => new Set(props.books.map((b) => b.market)));
  const on = (c: BookChoice) => shown().has(c.market);
  const flip = (c: BookChoice) => props.change({ with: flipped(s().with, c, props.choices) });
  /** The busiest others of one kind, as many as there is room for. */
  const all = (kind: 'perp' | 'spot') => props.change({ with: props.choices.filter((c) => c.market !== props.market && parseMarket(c.market)?.venue.endsWith(kind)).slice(0, BOOKS_MOST - 1).map((c) => c.name).join(',') });
  const Exchanges = () => (
    <>
      <Head>{tl('Added together')}</Head>
      <div class="book-quick">
        <button class="dbtn" onClick={() => props.change({ with: '' })}>
          <span>{tl('This one only')}</span>
        </button>
        <button class="dbtn" onClick={() => props.change({ with: MAJORS })}>
          <span>{bookWord('Largest')}</span>
        </button>
        <button class="dbtn" onClick={() => all('perp')}>
          <span>{tl('Perpetuals')}</span>
        </button>
        <button class="dbtn" onClick={() => all('spot')}>
          <span>{tl('Spot')}</span>
        </button>
      </div>
      <Show when={props.choices.length > 0} fallback={<p class="dnote">{tl(!props.listed ? 'Loading the list of markets…' : 'No other exchange here lists this coin.')}</p>}>
        <div class="book-venues">
          <For each={props.choices}>
            {(c) => {
              const own = () => c.market === props.market;
              const full = () => !on(c) && props.books.length >= BOOKS_MOST;
              return (
                <button role="switch" aria-checked={on(c)} disabled={own() || full()} classList={{ on: on(c) }} data-tip={own() ? 'This panel’s own market' : full() ? tlf('{0} at most', BOOKS_MOST) : undefined} onClick={() => flip(c)}>
                  <ExchangeLogo exchange={exchangeOfVenue(parseMarket(c.market)?.venue ?? '')} size={13} />
                  <span>{marketTitle(c.market, c.quote)}</span>
                  <span class="vol num" data-tip="Traded in 24 hours">
                    {c.volume > 0 ? `$${compact(c.volume)}` : ''}
                  </span>
                  <i class="switch" classList={{ on: on(c) }} />
                </button>
              );
            }}
          </For>
        </div>
      </Show>
      <Head>{tl('Side by side')}</Head>
      <Show when={s().shape !== 'facing'} fallback={<p class="dnote">{tl('Bids and asks face to face leave no room for it. Choose another arrangement under Rows.')}</p>}>
        <Flip of="matrix" label="A column for each" tip="Every exchange’s own size at each price, beside the merged book. Shown where the panel is wide enough" />
      </Show>
      <Show when={s().matrix && s().shape !== 'facing'}>
        <Seg of="cells" label="Sizes shown by" from={[['line', 'A line'], ['shade', 'A shade']]} />
        <Seg of="shade" label="Measured by" from={[['own', 'Its own largest'], ['all', 'Largest of all']]} tip="Its own largest shows where each exchange is thick; the largest of all, which exchange is" />
      </Show>
    </>
  );

  const theme = createMemo(() => themed(doc.theme));
  const Colour = (p: { of: 'bid' | 'ask' | 'bought' | 'sold' | 'mark'; label: string; from: string; tip?: string }) => (
    <SettingRow label={p.label} tip={p.tip}>
      <Show when={s()[p.of]}>
        <button class="link" onClick={() => props.change({ [p.of]: '' })}>
          <span>{tl('Theme')}</span>
        </button>
      </Show>
      <ColorField value={s()[p.of] || p.from} title={tl(p.label)} onChange={(v) => props.change({ [p.of]: v })} />
    </SettingRow>
  );
  const Colours = () => (
    <>
      <Head>{tl('Book')}</Head>
      <Colour of="bid" label="Bids" from={theme().bull} />
      <Colour of="ask" label="Asks" from={theme().bear} />
      <Colour of="mark" label="Middle price" from={theme().warn} tip="The line in the middle, and the price on the depth strip" />
      <Head>{tl('Trades')}</Head>
      <Colour of="bought" label="Bought" from={s().bid || theme().bull} />
      <Colour of="sold" label="Sold" from={s().ask || theme().bear} />
      <Head>{bookWord('Bars')}</Head>
      <Flip of="heat" label="Colour by size" tip="Bars take the colour map, the largest brightest, in place of their side’s colour" />
      <Show when={s().heat}>
        <Maps />
      </Show>
    </>
  );
  const BODY: Record<Tab, () => JSX.Element> = { rows: Rows, depth: Depth, flow: Flow, exchanges: Exchanges, colours: Colours };

  return (
    <Portal>
      <div class="book-set" ref={box} tabIndex={-1} role="dialog" aria-label={tl('Order Book settings')} style={{ left: `${at().left}px`, top: `${at().top}px`, width: `${WIDTH}px` }}>
        <header onPointerDown={grab}>
          <span class="title">{tl('Order Book')}</span>
          <span class="spacer" />
          <button class="x" aria-label={tl('Close')} onClick={() => props.close()}>
            <Icon name="close" size={12} />
          </button>
        </header>
        <div class="book-start">
          <Segmented label={tl('View')} value={props.view} onChange={props.pick} items={VIEWS.map((v) => ({ id: v, label: <span>{bookWord(VIEW_NAME[v])}</span> }))} />
          <span class="spacer" />
          <button class="link" disabled={!props.changed} data-tip="Everything in this view as it first was" onClick={() => props.reset()}>
            <span>{tl('Reset')}</span>
          </button>
        </div>
        <Tabs items={TABS.map((t) => ({ id: t.id, label: <span>{bookWord(t.label)}</span> }))} value={tab()} onChange={setTab} />
        <div class="dbody">{BODY[tab()]()}</div>
      </div>
    </Portal>
  );
}
