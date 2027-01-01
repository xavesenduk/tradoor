// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The coins a script compares, over the chart opened on the Community page: the
 * app's own worker for them (engine/spaghetti-worker), its two canvases put
 * between the engine's, the scale by hand and the figure at the pointer. What
 * components/Spaghetti.tsx is in the app, without the reader's own coins: here
 * there is no list to change. Loaded for a script that says `compare(…)`.
 */
import type { Legend, ToWorker } from '../engine/protocol';
import type { SpaghettiIn, SpaghettiOut, SpaghettiPane, SpaghettiScale, SpaghettiState } from '../engine/spaghetti-worker';
import { percent, placeOf, steerScale } from '../lib/spaghetti-scale';
import { NO_COINS } from './still';

/** What the engine last said of the chart, and who is told when it says more. */
export interface Told {
  legend: Legend | null;
  /** The script's own pane, `price` over the candles. */
  group: string | null;
  cursor: string;
  change(): void;
}

export interface LinesOver {
  /** Once every line is on the chart, or it is clear that some will not be. */
  ready: Promise<void>;
  stop(): void;
}

/** The engine's own colours: tradoor's default theme. */
const INK = { bg: '#0f0f0f', text: '#7c847d', grid: '#232823', light: false };
/** Lines that take longer than this no longer hold the chart back. */
const LATE_MS = 12_000;
/** A finger lifted this soon and this near is a tap: it picks the line there. */
const TAP_MS = 350;
const TAP_PX = 8;

let worker: Worker | null = null;
const listeners = new Map<string, (m: SpaghettiOut) => void>();
const post = (m: SpaghettiIn, transfer: Transferable[] = []): void => {
  if (!worker) {
    worker = new Worker(new URL('../engine/spaghetti-worker.ts', import.meta.url), { type: 'module', name: 'tradoor-spaghetti' });
    worker.onmessage = (e: MessageEvent<SpaghettiOut>) => listeners.get(e.data.id)?.(e.data);
  }
  worker.postMessage(m, transfer);
};

/** What a pane says of its lines. */
function saidOf(s: SpaghettiState): string {
  if (s.state === 'loading') return 'Loading the coins…';
  if (s.state === 'short') return 'These lines need a timeframe from 1 minute to weeks';
  if (s.state === 'empty') return NO_COINS;
  if (s.state === 'error') return '';
  const waiting = s.coins.filter((c) => !c.ready).length;
  const coins = s.coins.length === 1 ? '1 coin' : `${s.coins.length} coins`;
  return waiting > 0 ? `${coins}, ${waiting} still loading` : coins;
}

export function linesOver(o: {
  /** The chart in the engine, and the script on it. */
  id: string;
  key: string;
  box: HTMLElement;
  /** The chart's topmost canvas: the lines go under it, their scale over it. */
  under: HTMLCanvasElement;
  source: string;
  inputs: number[];
  market: string;
  timeframe: string;
  told: Told;
  send(m: ToWorker, transfer?: Transferable[]): void;
}): LinesOver {
  const { id, box, told } = o;
  const [canvas, strip, tag, bar] = [document.createElement('canvas'), document.createElement('canvas'), document.createElement('div'), document.createElement('div')];
  strip.className = 'spag-scale';
  tag.className = 'spag-tag';
  bar.className = 'spag-said';
  tag.hidden = bar.hidden = true;
  const [figure, said] = [tag.appendChild(document.createElement('span')), bar.appendChild(document.createElement('span'))];
  o.under.before(canvas);
  o.under.after(strip);
  box.append(tag, bar);

  let settle: () => void = () => {};
  const ready = new Promise<void>((resolve) => (settle = resolve));
  const late = setTimeout(settle, LATE_MS);
  let scale: SpaghettiScale | undefined;
  let pane: SpaghettiPane | null = null;
  let pointer: { x: number; y: number } | null = null;
  const axis = () => told.legend?.axisX ?? 0;

  /** The figure on the scale at the pointer, over the engine's own, which counts in something else there. */
  const show = () => {
    const on = pointer && scale && pane?.apart && axis() > 0 && pointer.y > scale.top && pointer.y < scale.bottom;
    tag.hidden = !on;
    if (!on) return;
    figure.textContent = percent((scale!.zero - pointer!.y) / scale!.per, scale!.decimals);
    tag.style.top = `${pointer!.y}px`;
    tag.style.left = `${axis()}px`;
  };
  listeners.set(id, (m) => {
    if (m.t === 'scale') {
      scale = m.panes[0];
      return show();
    }
    // `at` answers a click of the app's.
    if (m.t === 'at') return;
    const s = m.panes[0];
    if (!s) return;
    said.textContent = saidOf(s);
    if (s.state !== 'loading' && s.coins.every((c) => c.ready)) settle();
  });

  const [offscreen, side] = [canvas.transferControlToOffscreen(), strip.transferControlToOffscreen()];
  post({ t: 'chart', id, canvas: offscreen, scale: side }, [offscreen, side]);
  const channel = new MessageChannel();
  post({ t: 'port', id, port: channel.port2 }, [channel.port2]);
  o.send({ t: 'heat', id, port: channel.port1, bg: INK.bg }, [channel.port1]);

  let had = '';
  let weighed = false;
  const change = () => {
    const { width, height } = box.getBoundingClientRect();
    if (width < 2) return;
    if (told.group && told.group !== 'price' && !weighed) {
      weighed = true;
      // As on its card: many lines in a strip under the candles are a smudge.
      o.send({ t: 'paneWeights', id, value: `price:1,${told.group}:2` });
    }
    const place = told.group === null ? null : placeOf(told.legend?.panes ?? [], told.group, height);
    pane = place && { key: o.key, source: o.source, inputs: o.inputs, ...place };
    const set: SpaghettiIn = { t: 'set', id, market: o.market, timeframe: o.timeframe, panes: pane ? [pane] : [], own: { add: [], off: [], marks: {} }, watchlist: [], ink: { ...INK, font: getComputedStyle(box).getPropertyValue('--font') || 'monospace' }, width, height, dpr: devicePixelRatio, axisLeft: false, corner: 0, shown: document.visibilityState === 'visible' };
    strip.style.left = `${axis()}px`;
    strip.style.width = tag.style.width = `${axis() > 0 ? width - axis() : 0}px`;
    bar.hidden = !pane;
    if (pane) bar.style.top = `${pane.apart ? pane.top + 6 : pane.bottom - 20}px`;
    const now = JSON.stringify(set);
    if (now !== had) post(set), (had = now);
    show();
  };
  told.change = change;
  change();
  const sized = new ResizeObserver(change);
  sized.observe(box);
  document.addEventListener('visibilitychange', change);

  // The pointer, once a frame at most.
  let frame = 0;
  const point = (at: typeof pointer) => {
    pointer = at;
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      post({ t: 'pointer', id, x: pointer?.x ?? NaN, y: pointer?.y ?? NaN });
      show();
    });
  };
  const placeIn = (e: PointerEvent) => {
    const r = box.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  let touched: { x: number; y: number; at: number } | null = null;
  const down = (e: PointerEvent) => {
    if (e.pointerType === 'touch') touched = { ...placeIn(e), at: e.timeStamp };
  };
  const move = (e: PointerEvent) => {
    const at = placeIn(e);
    // A press drags the chart: no line is picked on the way.
    if (e.pointerType !== 'touch') point(e.buttons ? null : at);
    else if (touched && Math.hypot(at.x - touched.x, at.y - touched.y) > TAP_PX) (touched = null), point(null);
  };
  const up = (e: PointerEvent) => {
    if (touched && e.timeStamp - touched.at < TAP_MS) point(placeIn(e));
    touched = null;
  };
  const leave = (e: PointerEvent) => e.pointerType !== 'touch' && point(null);
  const hears = [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointerleave', leave]] as [string, EventListener][];
  for (const [kind, hear] of hears) box.addEventListener(kind, hear, { passive: true });
  const unsteer = steerScale({
    box,
    axis,
    axisLeft: () => false,
    panes: () => (pane ? [pane] : []),
    panning: () => told.cursor === 'grabbing',
    held: () => point(null),
    stretch: (key, by) => post({ t: 'stretch', id, key, by }),
    slide: (key, by) => post({ t: 'slide', id, key, down: by }),
  });

  return {
    ready,
    stop: () => {
      clearTimeout(late);
      cancelAnimationFrame(frame);
      told.change = () => {};
      sized.disconnect();
      document.removeEventListener('visibilitychange', change);
      for (const [kind, hear] of hears) box.removeEventListener(kind, hear);
      unsteer();
      listeners.delete(id);
      post({ t: 'drop', id });
      for (const e of [canvas, strip, tag, bar]) e.remove();
    },
  };
}
