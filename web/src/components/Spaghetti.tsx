// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The Spaghetti Chart on a chart, for the built-in indicator and any script
 * that says `compare(…)`: a canvas between the chart's own and its crosshair,
 * drawn by a worker of its own (engine/spaghetti-worker), the figure on the
 * scale at the pointer, and the list of its coins, where one is added, taken
 * off or given a colour. Loaded the first time a chart has such a script; until
 * then none of it costs a byte or a socket.
 */
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { smoothZoom } from '../app/ui';
import { send } from '../engine/client';
import type { FormulaRun, Legend, StudyMeta } from '../engine/protocol';
import type { SpaghettiIn, SpaghettiOut, SpaghettiPane, SpaghettiScale, SpaghettiState } from '../engine/spaghetti-worker';
import { catalog, type Product } from '../lib/api';
import { useDismiss } from '../lib/dismiss';
import { FRAME_MS, glideShare } from '../lib/glide';
import { tl, tlf } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { venueLabel } from '../lib/markets';
import { watchPixels } from '../lib/pixel-size';
import { coinName, cssOf, inCommon, MAX_OWN, quoteName, readOwn, writeOwn, type SpaghettiOwn } from '../lib/spaghetti';
import { percent, placeOf, steerScale } from '../lib/spaghetti-scale';
import { CHART_THEME } from '../lib/theme';
import { passOn } from '../lib/view-chain';
import type { ChartPanelState } from '../workspace/model';
import { doc, marketOf, patchPanel, timeframeOf } from '../workspace/store';
import './spaghetti.css';

const listeners = new Map<string, (m: SpaghettiOut) => void>();
let worker: Worker | null = null;
const post = (m: SpaghettiIn, transfer: Transferable[] = []): void => {
  if (!worker) {
    worker = new Worker(new URL('../engine/spaghetti-worker.ts', import.meta.url), { type: 'module', name: 'tradoor-spaghetti' });
    worker.onmessage = (e: MessageEvent<SpaghettiOut>) => listeners.get(e.data.id)?.(e.data);
  }
  worker.postMessage(m, transfer);
};

/** How long a page out of sight goes on reading prices: a tab looked away from and back costs nothing. */
const LINGER_MS = 60_000;

/** A CSS colour as `#rrggbb`, whatever it was written as. */
const paint = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;
function hex(color: string): string {
  paint.fillStyle = color;
  paint.clearRect(0, 0, 1, 1);
  paint.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = paint.getImageData(0, 0, 1, 1).data;
  return cssOf((r << 16) | (g << 8) | b);
}

export interface SpaghettiProps {
  /** The engine slot these lines are drawn over. */
  sid: string;
  panel: ChartPanelState;
  scripts: readonly FormulaRun[];
  studies: readonly StudyMeta[];
  legend: Legend | null;
  box: HTMLDivElement;
  /** The chart's crosshair and scale canvas: the lines go under it. */
  under: HTMLCanvasElement;
  paused: boolean;
  /** The order book heatmap is on this chart too: the background is its to paint. */
  heat: boolean;
  finger: { x: number; y: number } | null;
  /** The chart's: `grabbing` while a press pans it. */
  cursor: string;
  /** The indicator picked on the chart: with the names folded away, its own buttons are there all the same. */
  picked: string;
  /** Given, for the chart's clicks, what says whose line is at a point ('' for none); null once these lines are gone. */
  asks: (lineAt: ((x: number, y: number) => Promise<string>) | null) => void;
}

export function Spaghetti(props: SpaghettiProps) {
  const id = props.sid;
  const canvas = document.createElement('canvas');
  /** The scale beside the lines: over the engine's figures, which its topmost canvas draws. */
  const strip = document.createElement('canvas');
  const [size, setSize] = createSignal({ width: 0, height: 0, dpr: devicePixelRatio });
  const [scales, setScales] = createSignal<SpaghettiScale[]>([]);
  const [states, setStates] = createSignal<SpaghettiState[]>([]);
  const [away, setAway] = createSignal(false);
  const [mouse, setMouse] = createSignal<{ x: number; y: number } | null>(null);
  const pointer = () => props.finger ?? mouse();
  const theme = (name: 'background' | 'text' | 'border' | 'labelBackground') => doc.theme[name] ?? CHART_THEME.find((t) => t.name === name)?.value ?? '#0f0f0f';

  /** Clicks waiting for the worker's word, in the order asked. */
  const asked: ((key: string) => void)[] = [];
  listeners.set(id, (m) => (m.t === 'scale' ? setScales(m.panes) : m.t === 'at' ? asked.shift()?.(m.key) : setStates(m.panes)));

  /** Where each script's pane stands; one folded away is left out. */
  const panes = createMemo<SpaghettiPane[]>(
    () => {
      const stack = props.legend?.panes ?? [];
      const shut = (props.panel.paneShut ?? '').split(',');
      return props.scripts.flatMap((s) => {
        const study = props.studies.find((x) => x.id === s.id);
        if (!s.source.includes('compare(') || !study || study.hidden || shut.includes(study.group)) return [];
        const place = placeOf(stack, study.group, size().height);
        return place ? [{ key: s.id, source: s.source, inputs: s.inputs, ...place }] : [];
      });
    },
    [],
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  const own = createMemo(() => readOwn(props.panel.spaghetti));
  const keep = (next: SpaghettiOwn) => patchPanel(props.panel.id, { spaghetti: writeOwn(next) || undefined });
  const watchlist = createMemo(() => [...new Set(Object.values(doc.panels).flatMap((p) => (p.type === 'watchlist' ? p.markets.filter((m) => !m.startsWith('#')) : [])))], [], { equals: (a, b) => a.join() === b.join() });

  onMount(() => {
    canvas.className = 'drawn';
    strip.className = 'drawn spag-scale';
    props.under.before(canvas);
    props.under.after(strip);
    const [offscreen, scale] = [canvas.transferControlToOffscreen(), strip.transferControlToOffscreen()];
    post({ t: 'chart', id, canvas: offscreen, scale }, [offscreen, scale]);
    props.asks((x, y) => (panes().some((p) => y > p.top && y < p.bottom) ? new Promise((done) => (asked.push(done), post({ t: 'at', id, x, y }))) : Promise.resolve('')));
    // The heatmap, where it is on this chart too, hears the view by way of this worker.
    const undo = passOn(id, (port) => post({ t: 'behind', id, port }, port ? [port] : []));
    const channel = new MessageChannel();
    post({ t: 'port', id, port: channel.port2 }, [channel.port2]);
    send({ t: 'heat', id, port: channel.port1, bg: `${hex(theme('background'))}${props.heat ? '00' : ''}` }, [channel.port1]);
    const unwatch = watchPixels(canvas, setSize);

    const move = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const r = props.box.getBoundingClientRect();
      // A press drags the chart: no line is picked on the way.
      setMouse(e.buttons ? null : { x: e.clientX - r.left, y: e.clientY - r.top });
    };
    const leave = () => setMouse(null);
    let timer = 0;
    const seen = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'visible') setAway(false);
      else timer = setTimeout(() => setAway(true), LINGER_MS) as unknown as number;
    };
    const unsteer = steerScale({
      box: props.box,
      axis: () => props.legend?.axisX ?? 0,
      axisLeft: () => props.panel.axisLeft === true,
      panes,
      panning: () => props.cursor === 'grabbing',
      glide: (ms) => (smoothZoom() ? glideShare(ms ?? FRAME_MS) : undefined),
      held: () => setMouse(null),
      stretch: (key, by) => post({ t: 'stretch', id, key, by }),
      slide: (key, down) => post({ t: 'slide', id, key, down }),
    });
    props.box.addEventListener('pointermove', move, { passive: true });
    props.box.addEventListener('pointerleave', leave);
    document.addEventListener('visibilitychange', seen);
    onCleanup(() => {
      clearTimeout(timer);
      unsteer();
      unwatch();
      undo();
      props.box.removeEventListener('pointermove', move);
      props.box.removeEventListener('pointerleave', leave);
      document.removeEventListener('visibilitychange', seen);
      listeners.delete(id);
      props.asks(null);
      for (const done of asked) done('');
      if (!props.heat) send({ t: 'heat', id, port: null, bg: theme('background') });
      post({ t: 'drop', id });
      canvas.remove();
      strip.remove();
    });
  });

  // While these lines are on, the engine takes its background from here; under the heatmap, from there.
  createEffect(() => props.heat || send({ t: 'heat', id, bg: hex(theme('background')) }));
  createEffect(() => {
    if (size().width < 2) return;
    const bg = hex(theme('background'));
    const n = Number.parseInt(bg.slice(1), 16);
    const light = ((n >> 16) & 255) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11 > 128;
    post({
      t: 'set', id, market: marketOf(props.panel), timeframe: timeframeOf(props.panel), panes: panes(), own: own(), watchlist: watchlist(),
      ink: { bg, text: theme('text'), grid: theme('border'), font: getComputedStyle(canvas).getPropertyValue('--font') || 'monospace', light },
      axisLeft: props.panel.axisLeft === true, corner: 28, shown: !props.paused && !away(), ...size(),
    });
  });
  createEffect(() => {
    const axis = props.legend?.axisX ?? 0;
    strip.style.width = `${axis > 0 ? size().width - axis : 0}px`;
    strip.style.left = `${props.panel.axisLeft ? 0 : axis}px`;
  });
  // The pointer, once a frame at most.
  let frame = 0;
  createEffect(
    on(pointer, () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        const p = pointer();
        post({ t: 'pointer', id, x: p?.x ?? NaN, y: p?.y ?? NaN });
      });
    }, { defer: true }),
  );
  onCleanup(() => cancelAnimationFrame(frame));

  /** The figure on the scale at the pointer, over the engine's own, which counts in something else there. */
  const tag = createMemo(() => {
    const p = pointer();
    const axis = props.legend?.axisX ?? 0;
    const s = p && scales().find((x) => p.y > x.top && p.y < x.bottom);
    const pane = s && panes().find((x) => x.key === s.key);
    if (!p || !s || !pane?.apart || axis <= 0) return null;
    return { y: p.y, text: percent((s.zero - p.y) / s.per, s.decimals), left: props.panel.axisLeft ? 0 : axis, width: size().width - axis };
  });

  return (
    <>
      <Show when={tag()}>
        {(t) => (
          <div class="spag-tag num" style={{ top: `${t().y}px`, left: `${t().left}px`, width: `${t().width}px` }}>
            <span>{t().text}</span>
          </div>
        )}
      </Show>
      <For each={panes()}>{(p) => <Coins pane={p} state={states().find((s) => s.key === p.key)} left={props.panel.axisLeft ? size().width - (props.legend?.axisX ?? size().width) : 0} shut={props.panel.legendShut === true && props.picked !== p.key} own={own()} keep={keep} fit={() => post({ t: 'stretch', id, key: p.key, by: 0 })} />}</For>
    </>
  );
}

/** A pane's own button, what its lines are doing, and the list of its coins. */
function Coins(props: { pane: SpaghettiPane; state: SpaghettiState | undefined; left: number; shut: boolean; own: SpaghettiOwn; keep: (own: SpaghettiOwn) => void; fit: () => void }) {
  const [open, setOpen] = createSignal(false);
  const [find, setFind] = createSignal('');
  const [at, setAt] = createSignal<{ left: string; top?: string; bottom?: string }>({ left: '0' });
  const [products, setProducts] = createSignal<readonly Product[]>([]);
  useDismiss(open, () => setOpen(false));
  const coins = () => props.state?.coins ?? [];
  const said = () => {
    const s = props.state;
    if (!s || s.state === 'loading') return tl('Loading the coins…');
    if (s.state === 'short') return tl('These lines need a timeframe from 1 minute to weeks');
    if (s.state === 'empty') return tl('No coins yet: add some');
    const waiting = coins().filter((c) => !c.ready).length;
    if (waiting > 0) return tlf('{0} coins, {1} still loading', coins().length, waiting);
    return [coins().length === 1 ? tl('1 coin') : tlf('{0} coins', coins().length), inCommon(coins().map((c) => c.market))].filter(Boolean).join(' · ');
  };
  const toggle = (e: MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const left = `${Math.max(8, Math.min(r.left, innerWidth - 308))}px`;
    // Above the button and the indicator's name over it, whose eye it would cover, where the pane stands low on the screen.
    if (r.bottom + 392 <= innerHeight || r.top < 418) setAt({ left, top: `${Math.max(8, Math.min(r.bottom + 4, innerHeight - 388))}px` });
    else setAt({ left, bottom: `${innerHeight - r.top + 24}px` });
    setOpen((v) => !v);
    setFind('');
    if (products().length === 0) void catalog().then((c) => setProducts(c.products), () => undefined);
  };

  const word = () => find().trim().toUpperCase();
  const listed = createMemo(() => coins().filter((c) => coinName(c.market).toUpperCase().includes(word())));
  /** Markets that could be added: the coin's own first, the busiest before the rest. */
  const more = createMemo(() => {
    const w = word();
    if (!open() || w.length === 0) return [];
    const on = new Set(coins().map((c) => c.market));
    const rank = (p: Product) => (p.base.toUpperCase() === w ? 0 : 1);
    return products()
      .filter((p) => p.kind !== 'index' && !on.has(p.market) && p.symbol.toUpperCase().includes(w))
      .sort((a, b) => rank(a) - rank(b) || (b.quoteVolume24h ?? 0) - (a.quoteVolume24h ?? 0))
      .slice(0, 6);
  });
  const add = (market: string) => {
    props.keep({ ...props.own, off: props.own.off.filter((m) => m !== market), add: [...props.own.add.filter((m) => m !== market), market].slice(-MAX_OWN) });
    setFind('');
  };
  const remove = (market: string) => props.keep({ ...props.own, add: props.own.add.filter((m) => m !== market), off: [...props.own.off, market] });
  const mark = (market: string, patch: { color?: number; bold?: boolean }) => props.keep({ ...props.own, marks: { ...props.own.marks, [market]: { ...props.own.marks[market], ...patch } } });
  /** Those taken off, but for one that stays: taken off before it did, it is back. */
  const off = () => props.own.off.filter((m) => !coins().some((c) => c.stays && c.market === m));
  const changed = () => props.own.add.length + off().length + Object.keys(props.own.marks).length > 0;

  // The names folded away ("Hide them") take this with them, but for what keeps the lines from being there.
  const folded = () => props.shut && props.state?.state === 'ok';
  createEffect(() => folded() && setOpen(false));

  return (
    <>
      <div class="spag-bar" hidden={folded()} style={{ left: `${props.left + 8}px`, top: props.pane.apart ? `${props.pane.top + 23}px` : `${props.pane.bottom - 26}px` }} onPointerDown={(e) => e.stopPropagation()}>
        <button classList={{ on: open() }} data-tip="Add a coin, take one off, or change its colour" onClick={toggle}>
          <Icon name="plus" size={11} />
          <span>{tl('Coins')}</span>
        </button>
        <Show when={props.state?.free}>
          <button data-tip="Fit every line to the pane again. A double-click on the scale does the same" onClick={() => props.fit()}>
            <span>{tl('Auto')}</span>
          </button>
        </Show>
        <span class="dim">{said()}</span>
      </div>
      <Show when={open()}>
        <div class="spag-menu" style={at()} onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
          <input class="spag-find" placeholder={tl('Find or add a coin')} aria-label={tl('Find or add a coin')} value={find()} onInput={(e) => setFind(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && more()[0] && listed().length === 0 && add(more()[0]!.market)} />
          <div class="spag-list">
            <For each={more()}>
              {(p) => (
                <button class="spag-add" onClick={() => add(p.market)}>
                  <Icon name="plus" size={11} />
                  <span>{p.symbol}</span>
                  <span class="dim">{venueLabel(p.market)}</span>
                </button>
              )}
            </For>
            <For each={listed()}>
              {(c) => (
                <div class="spag-row" classList={{ waiting: !c.ready }}>
                  <input type="color" aria-label={tlf('{0}: its colour', coinName(c.market))} value={cssOf(c.color)} onChange={(e) => mark(c.market, { color: Number.parseInt(e.currentTarget.value.slice(1), 16) })} />
                  <span class="spag-name">
                    {coinName(c.market)} <span class="dim">{quoteName(c.market)}</span>
                  </span>
                  <span class="dim">{venueLabel(c.market)}</span>
                  <Show when={!c.stays} fallback={<b class="spag-stays" role="img" aria-label={tl('Always on')} data-tip="Always on"><Icon name="star" size={12} /><Icon name="lock" size={12} /></b>}>
                    <button classList={{ on: c.bold }} aria-label={tl('Bold')} data-tip="A thicker line, always named" onClick={() => mark(c.market, { bold: !props.own.marks[c.market]?.bold || undefined })}>
                      <Icon name="star" size={12} />
                    </button>
                    <button aria-label={tl('Take off')} data-tip="Take off" onClick={() => remove(c.market)}>
                      <Icon name="close" size={12} />
                    </button>
                  </Show>
                </div>
              )}
            </For>
          </div>
          <Show when={off().length > 0}>
            <div class="spag-off">
              <span class="dim">{tl('Taken off')}</span>
              <For each={off()}>
                {(m) => (
                  <button data-tip="Put back" onClick={() => props.keep({ ...props.own, off: props.own.off.filter((x) => x !== m) })}>
                    <span>{`${coinName(m)} ${quoteName(m)}`}</span>
                  </button>
                )}
              </For>
            </div>
          </Show>
          <Show when={changed()}>
            <button class="spag-reset" onClick={() => props.keep({ add: [], off: [], marks: {} })}>
              <span>{tl('Back to the set as it comes')}</span>
            </button>
          </Show>
        </div>
      </Show>
    </>
  );
}
