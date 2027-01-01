// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The Spaghetti Chart's worker: up to 150 coins as lines on one scale of per
 * cent, in a pane of a chart or over its candles, for the built-in indicator
 * and for any script that says `compare(…)`. The chart's own worker does none
 * of it. What each line counts from, the scale, the names and the line under
 * the pointer are worked out in Rust (crates/spaghetti-wasm) and the lines
 * drawn by the graphics chip (spaghetti-paint); here are the closes' loading,
 * the canvases and the messages.
 *
 * As the order book heatmap does, it hears where the chart stands from the
 * chart's engine itself, over a port, after each frame the engine draws.
 */
import wasmUrl from '../wasm/spaghetti/spaghetti.wasm?url';
import { barNumber, drawnLines, lineNames, numbering, starts, viewAfter, viewKey, type Compared, type Drawn, type Numbering, type SpaghettiOwn } from '../lib/spaghetti';
import { writeWords } from '../lib/spaghetti-scale';
import { loadWasm } from '../lib/wasm-load';
import { parseMarket } from '../lib/markets';
import { compareFormula, formulaReady } from './formula';
import { marketInterval } from './intervals';
import { pageLimit, rowsIn } from './exchange-rest';
import { onWake } from './reach';
import { Live } from './spaghetti-live';
import { Lines, type Cells } from './spaghetti-paint';

/** One script on a chart: its pane's top and foot in CSS pixels, and whether the pane is its own. */
export interface SpaghettiPane {
  key: string;
  source: string;
  inputs: number[];
  top: number;
  bottom: number;
  apart: boolean;
}

export interface SpaghettiInk {
  bg: string;
  text: string;
  grid: string;
  font: string;
  light: boolean;
}

export type SpaghettiIn =
  | { t: 'chart'; id: string; canvas: OffscreenCanvas; scale: OffscreenCanvas }
  /** Where the engine says its view, and the heatmap's own port behind it, which is told the same. */
  | { t: 'port'; id: string; port: MessagePort }
  | { t: 'behind'; id: string; port: MessagePort | null }
  | { t: 'set'; id: string; market: string; timeframe: string; panes: SpaghettiPane[]; own: SpaghettiOwn; watchlist: string[]; ink: SpaghettiInk; width: number; height: number; dpr: number; axisLeft: boolean; corner: number; shown: boolean }
  | { t: 'pointer'; id: string; x: number; y: number }
  /** A pane's scale by hand: its range `by` times what it was, 0 to fit the lines again; and its lines `down` as many pixels. */
  | { t: 'stretch'; id: string; key: string; by: number }
  | { t: 'slide'; id: string; key: string; down: number }
  /** Which pane's line is at a point, for a click there: answered by `at`, in the order asked. */
  | { t: 'at'; id: string; x: number; y: number }
  | { t: 'drop'; id: string };

/** A pane as the page needs it: its scale, for the price tag at the pointer, and what its lines are doing. */
export interface SpaghettiScale {
  key: string;
  top: number;
  bottom: number;
  zero: number;
  per: number;
  decimals: number;
}
export interface SpaghettiState {
  key: string;
  /** `short`: a timeframe it has no lines for; `error`, the script's own mistake. */
  state: 'loading' | 'ok' | 'short' | 'error' | 'empty';
  message?: string;
  /** Its scale is as the reader left it, not as its lines need. */
  free: boolean;
  coins: { market: string; color: number; bold: boolean; stays: boolean; ready: boolean }[];
}
export type SpaghettiOut = { t: 'scale'; id: string; panes: SpaghettiScale[] } | { t: 'state'; id: string; panes: SpaghettiState[] } | { t: 'at'; id: string; key: string };

interface Exports {
  memory: WebAssembly.Memory;
  input(n: number): number;
  bytes(n: number): number;
  bars(): number;
  field_new(): number;
  field_free(id: number): void;
  field_row(id: number): number;
  field_put(id: number, row: number, n: number): void;
  field_live(id: number, row: number, bar: number, price: number): void;
  field_cells(id: number): number;
  field_column(id: number, bar: number): number;
  field_newest(id: number): number;
  file_open(n: number): number;
  file_name(i: number): number;
  file_last(): number;
  file_put(i: number, id: number, row: number, by: number, shift: number): void;
  chart_new(field: number): number;
  chart_free(id: number): void;
  chart_field(id: number, field: number): void;
  chart_lines(id: number, n: number, names: number): void;
  chart_back(id: number, r: number, g: number, b: number): void;
  chart_view(id: number): number;
  chart_pointer(id: number, x: number, y: number): void;
  chart_stretch(id: number, by: number): number;
  chart_slide(id: number, down: number): void;
  chart_wants(id: number): number;
  chart_draw(id: number, dpr: number): number;
  chart_out(id: number, k: number): number;
  chart_len(id: number, k: number): number;
}

const say = (m: SpaghettiOut) => postMessage(m);
let x: Exports | null = null;
let lines: Lines | null = null;

/** Numbers in, for the call that reads them. A view of the memory is taken only after a call that may grow it. */
const numbers = (values: readonly number[]): void => {
  const at = x!.input(values.length);
  new Float64Array(x!.memory.buffer, at, values.length).set(values);
};
const out = (id: number, k: number) => new Float64Array(x!.memory.buffer, x!.chart_out(id, k), x!.chart_len(id, k));

// ---------------------------------------------------------------- closes

/** Bars asked of the server first, then all it keeps, once a chart shows that far back. */
const FIRST = 500;
const ALL = 1_500;
/** Markets the server does not keep, asked of their exchange this many at a time. */
const AT_ONCE = 4;

/** The closes at one bar length, for every chart that shows it. */
class Tape implements Cells {
  readonly id = x!.field_new();
  private readonly row = new Map<string, number>();
  /** The server's markets, busiest first. */
  top: string[] = [];
  /** Markets with their closes in, or given up on. */
  private readonly asked = new Set<string>();
  private readonly ready = new Set<string>();
  private wanted = new Set<string>();
  private queue: string[] = [];
  private busy = 0;
  private bars = 0;
  private loading = false;
  private tries = 0;
  private timer = 0;
  private over = false;

  constructor(readonly tf: string, readonly n: Numbering) {
    void this.load();
  }

  get rows(): number {
    return this.row.size;
  }
  get newest(): number {
    return x!.field_newest(this.id);
  }
  all = () => new Float32Array(x!.memory.buffer, x!.field_cells(this.id), this.rows * x!.bars());
  column = (bar: number) => {
    const at = x!.field_column(this.id, bar);
    return new Float32Array(x!.memory.buffer, at, this.rows);
  };

  rowOf(market: string): number {
    let row = this.row.get(market);
    if (row === undefined) this.row.set(market, (row = x!.field_row(this.id)));
    return row;
  }
  has = (market: string): boolean => this.ready.has(market);
  get loaded(): boolean {
    return this.bars > 0;
  }

  /** Again later: sooner at first, then every half minute. */
  private again(ms = this.tries++ < 8 ? 3_000 : 30_000): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.load(), ms) as unknown as number;
  }

  private async load(): Promise<void> {
    if (this.loading || this.over) return;
    this.loading = true;
    const bars = this.ask;
    let more = 0;
    const bytes = await fetch(`/api/closes?interval=${this.n.interval}&bars=${bars}`)
      .then((r) => ((more = Number(r.headers.get('x-more'))), r.ok ? r.arrayBuffer() : null))
      .catch(() => null);
    this.loading = false;
    if (this.over) return;
    const n = bytes ? this.read(new Uint8Array(bytes)) : 0;
    if (n === 0) return this.again();
    this.bars = Math.max(this.bars, bars);
    const partial = more === 2 && this.tries < 30;
    if (this.partial && !partial) this.tries = 0;
    this.partial = partial;
    // A bar opened since the file was read, so its last is not the close yet: the server is reading on.
    const behind = barNumber(this.n, Date.now()) > this.fileNewest;
    // The first to ask at this bar length: the busiest coins are here, the others a few seconds behind them.
    if (partial) this.again(2_500), (this.tries += 1);
    // Asked for more while this was on its way.
    else if (bars < this.ask) this.again(0);
    else if (behind && this.tries < 6) this.again(5_000), (this.tries += 1);
    // Older bars are on their way there, a coin at a time.
    else if (more && this.tries < 6) this.again(25_000), (this.tries += 1);
    else this.tries = 0;
    this.changed();
    this.fetchMissing();
  }

  private fileNewest = 0;
  /** The bars wanted of the server. */
  private ask = FIRST;
  private partial = false;

  private read(file: Uint8Array): number {
    const into = x!.bytes(file.length);
    new Uint8Array(x!.memory.buffer, into, file.length).set(file);
    const n = x!.file_open(file.length);
    const decoder = new TextDecoder();
    const top: string[] = [];
    for (let i = 0; i < n; i++) {
      const at = x!.file_name(i);
      const len = new Uint8Array(x!.memory.buffer, at, 1)[0]!;
      const symbol = decoder.decode(new Uint8Array(x!.memory.buffer, at + 1, len));
      const market = `binance-perp:${symbol}`;
      top.push(symbol);
      x!.file_put(i, this.id, this.rowOf(market), this.n.by, this.n.shift);
      this.ready.add(market);
      this.asked.add(market);
    }
    if (n > 0) {
      this.top = top;
      this.fileNewest = Math.floor((x!.file_last() - this.n.shift) / this.n.by);
    }
    return n;
  }

  /** The file as it is now, over what is held: after a sleep, or a while with no chart looking. */
  refresh(): void {
    this.tries = 0;
    if (!this.loading) this.again(0);
  }

  /** The markets charts want of it. */
  want(markets: ReadonlySet<string>): void {
    this.wanted = new Set(markets);
    this.fetchMissing();
  }

  /** A chart shows back to this bar: past what was loaded first, all the server keeps is asked for, once. */
  back(oldest: number): void {
    if (this.ask === ALL || !this.loaded || (barNumber(this.n, Date.now()) - oldest) * this.n.by < FIRST - 10) return;
    this.ask = ALL;
    this.again(0);
  }

  /** Those the server has no closes of, from their exchange. */
  private fetchMissing(): void {
    if (!this.loaded || this.partial) return;
    for (const m of this.wanted) if (!this.asked.has(m)) this.asked.add(m), this.queue.push(m);
    while (this.busy < AT_ONCE && this.queue.length > 0) {
      const market = this.queue.shift()!;
      this.busy += 1;
      void this.fetchOne(market)
        // Asked again when it is next wanted, a minute on at the earliest.
        .catch(() => void setTimeout(() => this.asked.delete(market), 60_000))
        .finally(() => {
          this.busy -= 1;
          if (!this.over) this.fetchMissing();
        });
    }
  }

  private async fetchOne(market: string): Promise<void> {
    const ref = parseMarket(market);
    if (!ref) return;
    const rows = await rowsIn(ref, marketInterval(market, ref.venue, this.n.interval), {}, Math.min(pageLimit(ref), FIRST - 1));
    if (this.over || rows.length === 0) return;
    numbers(rows.flatMap((r) => [barNumber(this.n, r[0]!), r[4]!]));
    x!.field_put(this.id, this.rowOf(market), rows.length);
    this.ready.add(market);
    this.changed();
  }

  live(prices: readonly [string, number][]): boolean {
    const bar = barNumber(this.n, Date.now());
    let any = false;
    // Before the history is in, one price would be all there is of a line.
    for (const [market, price] of prices) {
      if (!this.ready.has(market)) continue;
      x!.field_live(this.id, this.row.get(market)!, bar, price);
      any = true;
    }
    if (any) lines?.ticked(this.id);
    return any;
  }

  private changed(): void {
    lines?.changed(this.id);
    for (const c of charts.values()) if (c.tape === this) c.relist();
  }

  close(): void {
    this.over = true;
    clearTimeout(this.timer);
    lines?.drop(this.id);
    x!.field_free(this.id);
  }
}

const tapes = new Map<string, Tape>();

function tapeOf(tf: string): Tape | null {
  const n = numbering(tf);
  if (!n) return null;
  let tape = tapes.get(tf);
  if (!tape) tapes.set(tf, (tape = new Tape(tf, n)));
  return tape;
}

/** Those no chart shows let go, and the prices read only while one does. */
function tidy(): void {
  for (const [tf, tape] of tapes) {
    const users = [...charts.values()].filter((c) => c.tape === tape);
    if (users.length === 0) {
      tape.close();
      tapes.delete(tf);
      continue;
    }
    tape.want(new Set(users.flatMap((c) => c.markets())));
  }
  const all = [...charts.values()].filter((c) => c.shown);
  live.others = [...new Set(all.flatMap((c) => c.markets()))].filter((m) => !m.startsWith('binance-perp:'));
  live.set(all.some((c) => c.tape !== null));
}

const live = new Live((prices) => {
  for (const tape of tapes.values()) {
    if (!tape.live(prices)) continue;
    for (const c of charts.values()) if (c.tape === tape && c.shown) c.draw();
  }
});
onWake(() => {
  live.wake();
  for (const tape of tapes.values()) tape.refresh();
});

// ---------------------------------------------------------------- the charts

interface Pane extends SpaghettiPane {
  id: number;
  /** Its `compare(…)` lines, or its mistake; null, not read yet. */
  rows: Compared[] | string | null;
  drawn: Drawn[];
  /** What each is called beside its line. */
  called: string[];
  scale: SpaghettiScale | null;
  free: boolean;
}

const charts = new Map<string, Chart>();
type Setup = Extract<SpaghettiIn, { t: 'set' }>;

class Chart {
  /** The picture as it is drawn, and the canvas it is then shown on. */
  private readonly ctx = new OffscreenCanvas(1, 1).getContext('2d')!;
  private readonly plate: OffscreenCanvasRenderingContext2D;
  private port: MessagePort | null = null;
  private behind: MessagePort | null = null;
  private view: number[] | null = null;
  private viewKey = '';
  private frame = 0;
  private stale = true;
  /** Drawn, and not shown yet. */
  private ready = false;
  private panes: Pane[] = [];
  private own: Setup | null = null;
  private pointer: [number, number] = [NaN, NaN];
  private scaleKey = '';
  private stateKey = '';
  tape: Tape | null = null;
  shown = true;

  /** The price scale's strip beside the plot, over the engine's own figures: the same two. */
  private readonly strip = new OffscreenCanvas(1, 1).getContext('2d')!;
  private readonly stripPlate: OffscreenCanvasRenderingContext2D;

  constructor(private readonly name: string, canvas: OffscreenCanvas, scale: OffscreenCanvas) {
    this.plate = canvas.getContext('2d')!;
    this.stripPlate = scale.getContext('2d')!;
  }

  listen(port: MessagePort): void {
    this.port?.close();
    this.port = port;
    // Drawn at once, but only where something moved. A drag's or a zoom's view comes before the frame the chart will
    // show it in: the picture waits, ready, for that frame's start. Shown sooner it may be a frame early, and drawn
    // only once the chart has drawn, it always is a frame late.
    port.onmessage = (e: MessageEvent<number[]>) => {
      const view = viewAfter(this.view, e.data);
      if (view === e.data) this.behind?.postMessage(view);
      if (!view) return;
      const key = viewKey(view);
      this.view = view;
      const ahead = view !== e.data;
      if (key === this.viewKey && !this.stale) {
        // The chart drew it in the very frame it was told of it: no waiting for the next.
        if (!ahead && this.ready) this.show();
        return;
      }
      this.viewKey = key;
      if (!ahead) return this.now();
      this.paint();
      this.next();
    };
  }

  /** The frame drawn and shown at once, whatever was asked for later. */
  private now(): void {
    this.paint();
    this.show();
  }

  /** What is drawn, onto the screen. */
  private show(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.ready = false;
    for (const [from, to] of [[this.ctx.canvas, this.plate], [this.strip.canvas, this.stripPlate]] as const) {
      if (to.canvas.width !== from.width || to.canvas.height !== from.height) [to.canvas.width, to.canvas.height] = [from.width, from.height];
      else to.clearRect(0, 0, from.width, from.height);
      to.drawImage(from, 0, 0);
    }
  }

  passOn(port: MessagePort | null): void {
    this.behind?.close();
    this.behind = port;
    if (port && this.view) port.postMessage(this.view);
  }

  markets = (): string[] => this.panes.flatMap((p) => p.drawn.map((d) => d.market));

  async set(m: Setup): Promise<void> {
    const other = m.timeframe !== this.own?.timeframe;
    this.own = m;
    const came = m.shown && !this.shown;
    this.shown = m.shown;
    // Hidden or folded away, nothing is read for it.
    const tape = m.panes.length > 0 ? tapeOf(m.timeframe) : null;
    if (tape !== this.tape) this.tape = tape;
    else if (came) tape?.refresh();
    // The scripts' lines, read again only where a script or its settings changed.
    const before = new Map(this.panes.map((p) => [p.key, p]));
    const stood = this.panes.map((p) => `${p.key} ${p.top} ${p.bottom}`).join();
    this.panes = m.panes.map((p) => {
      const was = before.get(p.key);
      before.delete(p.key);
      const same = was && was.source === p.source && was.inputs.join() === p.inputs.join();
      const id = was?.id ?? x!.chart_new(tape?.id ?? 0);
      // A scale set by hand is for these lines at this bar length: others fit theirs.
      const free = was?.free === true && (same === true && !other ? true : x!.chart_stretch(id, 0) !== 0);
      return { ...p, id, rows: same ? was.rows : null, drawn: was?.drawn ?? [], called: was?.called ?? [], scale: null, free };
    });
    for (const gone of before.values()) x!.chart_free(gone.id);
    for (const p of this.panes) x!.chart_field(p.id, tape?.id ?? 0);
    if (this.panes.some((p) => p.rows === null)) {
      const f = await formulaReady().catch(() => null);
      // Another message came while the language loaded: that one lists them.
      if (this.own !== m) return;
      for (const p of this.panes) p.rows ??= f ? compareFormula(f, p.source, p.inputs) : 'Frost Script did not load';
    }
    this.relist();
    // Hidden, or its pane pulled taller: the chart has drawn that already, and the old lines would stand over another pane.
    if (this.shown && stood !== this.panes.map((p) => `${p.key} ${p.top} ${p.bottom}`).join()) this.now();
  }

  /** Which lines, in which colours: again whenever the coins, the reader's choices or the closes held change. */
  relist(): void {
    const { own, tape } = this;
    if (!own) return;
    const [r, g, b] = rgb(own.ink.bg);
    for (const p of this.panes) {
      const list = !Array.isArray(p.rows) || !tape ? { lines: [], names: 0 } : drawnLines(p.rows, { top: tape.top, watchlist: own.watchlist, chart: own.market, own: own.own }, own.ink.light);
      p.drawn = list.lines;
      p.called = lineNames(list.lines.map((l) => l.market));
      numbers(list.lines.flatMap((l) => [tape!.rowOf(l.market), ((l.color >> 16) & 255) / 255, ((l.color >> 8) & 255) / 255, (l.color & 255) / 255, l.width, l.from, l.bold ? 1 : 0]));
      x!.chart_lines(p.id, list.lines.length, list.names);
      x!.chart_back(p.id, r / 255, g / 255, b / 255);
    }
    this.tell();
    this.draw();
    tidy();
  }

  /** What each pane is doing, for its line of text and its list of coins. */
  private tell(): void {
    const panes = this.panes.map((p): SpaghettiState => {
      const coins = p.drawn.map((d) => ({ market: d.market, color: d.color, bold: d.bold, stays: d.stays, ready: this.tape?.has(d.market) === true }));
      const { key, free } = p;
      if (typeof p.rows === 'string') return { key, free, state: 'error', message: p.rows, coins };
      if (!this.tape) return { key, free, state: 'short', coins };
      return { key, free, state: !this.tape.loaded ? 'loading' : coins.length === 0 ? 'empty' : 'ok', coins };
    });
    const key = JSON.stringify(panes);
    if (key !== this.stateKey) say({ t: 'state', id: this.name, panes }), (this.stateKey = key);
  }

  point(px: number, py: number): void {
    this.pointer = [px, py];
    this.draw();
  }

  /** The key of the pane with a line at a point, picked there as the pointer picks one; '' where none is. */
  at(px: number, py: number): string {
    const [m, wide] = [this.own, this.view?.[7]];
    if (!m || wide === undefined) return '';
    const left = m.axisLeft ? m.width - wide : 0;
    const on = this.panes.find((p) => {
      if (py <= p.top || py >= p.bottom) return false;
      // The next frame sets the pointer again, and works everything out anew.
      x!.chart_pointer(p.id, px - left, py);
      return x!.chart_draw(p.id, m.dpr) > 0 && out(p.id, 3)[8]! >= 0;
    });
    return on?.key ?? '';
  }

  /** A scale stretched, or fitted again with 0. */
  stretch(key: string, by: number): void {
    const p = this.panes.find((x) => x.key === key);
    if (!p) return;
    p.free = x!.chart_stretch(p.id, by) !== 0;
    this.tell();
    this.draw();
  }

  slide(key: string, down: number): void {
    const p = this.panes.find((x) => x.key === key);
    if (!p?.free) return;
    x!.chart_slide(p.id, down);
    this.draw();
  }

  /** A frame at the next animation frame, however often it is asked for. */
  draw(): void {
    this.stale = true;
    if (this.shown) this.next();
  }

  private next(): void {
    this.frame ||= requestAnimationFrame(() => {
      if (this.stale) this.paint();
      this.show();
    });
  }

  private paint(): void {
    this.stale = false;
    this.ready = true;
    const { ctx, strip, own: m, view: v, tape } = this;
    const [canvas, scale] = [ctx.canvas, strip.canvas];
    if (!m) return;
    const { dpr } = m;
    const [w, h] = [Math.round(m.width * dpr), Math.round(m.height * dpr)];
    if (w < 1 || h < 1) return;
    if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const room = v ? m.width - v[7]! : 0;
    const wide = Math.max(1, Math.round(room * dpr));
    if (scale.width !== wide || scale.height !== h) [scale.width, scale.height] = [wide, h];
    strip.setTransform(1, 0, 0, 1, 0, 0);
    strip.clearRect(0, 0, wide, h);
    strip.setTransform(dpr, 0, 0, dpr, 0, 0);
    const now = Date.now();
    for (const p of this.panes) {
      p.scale = null;
      // Folded away, or a script with a mistake in it, which the chart itself says.
      if (p.bottom - p.top < 20 || !Array.isArray(p.rows) || p.rows.length === 0) continue;
      // The engine's own figures for an empty pane are covered: its scale is not this one.
      if (p.apart) {
        ctx.fillStyle = strip.fillStyle = m.ink.bg;
        ctx.fillRect(0, p.top + 1, m.width, p.bottom - p.top - 1);
        strip.fillRect(0, p.top + 1, room, p.bottom - p.top - 1);
      }
      if (!v || !tape || !lines) continue;
      const { n } = tape;
      // The engine's numbers: the bar at x 0, the room past the newest, two bars' times, three prices, the plot's width.
      const bar = barNumber(n, v[3]!);
      numbers([v[0]!, v[1]!, bar - barNumber(n, v[2]!), bar, v[7]!, p.top, p.bottom, ...starts(n, now), p.apart ? 1 : 0]);
      if (!x!.chart_view(p.id)) continue;
      const left = m.axisLeft ? m.width - v[7]! : 0;
      x!.chart_pointer(p.id, this.pointer[0] - left, this.pointer[1]);
      const count = x!.chart_draw(p.id, dpr);
      if (count > 0) this.lay(p, count, v[7]!, left, m);
    }
    this.scales();
    for (const p of this.panes) if (p.drawn.length > 0) tape?.back(x!.chart_wants(p.id));
  }

  /** One pane: the figures' lines, the coins' over them, their names and the scale. */
  private lay(p: Pane, count: number, plot: number, left: number, m: Setup): void {
    const { ctx, strip } = this;
    const { dpr, ink } = m;
    const [column = 0, parts = 0, step = 1, span = 0, x0 = 0, px = 1, zero = 0, per = 1, picked = -1, decimals = 0] = out(p.id, 3);
    const rows = (k: number, wide: number) => Array.from({ length: x!.chart_len(p.id, k) / wide }, (_, i) => Array.from(out(p.id, k).subarray(i * wide, (i + 1) * wide)));
    const ticks = rows(1, 2) as [number, number][];
    const names = rows(2, 3).flatMap(([i = 0, y = 0, value = 0]) => (p.drawn[i] ? [{ y, value, name: p.called[i]!, color: p.drawn[i].color, faint: picked >= 0 && picked !== i }] : []));
    p.scale = { key: p.key, top: p.top, bottom: p.bottom, zero, per, decimals: Math.max(1, decimals) };
    if (p.apart) {
      ctx.fillStyle = ink.grid;
      for (const [y] of ticks) ctx.fillRect(left, Math.round(y * dpr) / dpr, plot, 1 / dpr);
    }
    const [w, h] = [Math.round(plot * dpr), Math.round((p.bottom - p.top) * dpr)];
    const top = Math.round(p.top * dpr);
    const table = new Float32Array(x!.memory.buffer, x!.chart_out(p.id, 0), count * 8).slice();
    const canvas = lines!.paint(this.tape!, table, count, { width: w, height: h, at: [x0 * dpr, px * dpr, zero * dpr - top, per * dpr], run: [column, step, span], parts });
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(canvas, 0, 0, w, h, Math.round(left * dpr), top, w, h);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    writeWords(ctx, strip, { top: p.top, bottom: p.bottom, apart: p.apart, left, plot, room: m.width - plot, side: 0, axisLeft: m.axisLeft, corner: m.corner, dpr, font: ink.font, bg: ink.bg, text: ink.text, decimals, ticks, names });
  }

  /** The scales to the page, for the figure at the pointer, when they changed. */
  private scales(): void {
    if (Number.isNaN(this.pointer[0])) return;
    const panes = this.panes.flatMap((p) => (p.scale ? [p.scale] : []));
    const key = panes.map((s) => `${s.key}|${s.top}|${s.zero}|${s.per}`).join();
    if (key !== this.scaleKey) say({ t: 'scale', id: this.name, panes }), (this.scaleKey = key);
  }

  close(): void {
    cancelAnimationFrame(this.frame);
    this.port?.close();
    this.behind?.close();
    for (const p of this.panes) x!.chart_free(p.id);
    for (const c of [this.ctx, this.strip, this.plate, this.stripPlate]) c.canvas.width = c.canvas.height = 0;
  }
}

/** `#rrggbb` as three numbers. */
const rgb = (hex: string): [number, number, number] => {
  const n = Number.parseInt(hex.slice(1, 7), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

// ---------------------------------------------------------------- messages

function take(m: SpaghettiIn): void {
  if (m.t === 'chart') {
    charts.set(m.id, new Chart(m.id, m.canvas, m.scale));
    return;
  }
  const c = charts.get(m.id);
  if (!c) return;
  if (m.t === 'port') c.listen(m.port);
  else if (m.t === 'behind') c.passOn(m.port);
  else if (m.t === 'set') void c.set(m);
  else if (m.t === 'pointer') c.point(m.x, m.y);
  else if (m.t === 'stretch') c.stretch(m.key, m.by);
  else if (m.t === 'slide') c.slide(m.key, m.down);
  else if (m.t === 'at') say({ t: 'at', id: m.id, key: c.at(m.x, m.y) });
  else {
    c.close();
    charts.delete(m.id);
    tidy();
  }
}

/** Messages that came before the module was in. */
let waiting: SpaghettiIn[] | null = [];
onmessage = (e: MessageEvent<SpaghettiIn>) => (waiting ? void waiting.push(e.data) : take(e.data));
void loadWasm<Exports>(wasmUrl).then((m) => {
  x = m;
  lines = Lines.make(m.bars());
  const was = waiting ?? [];
  waiting = null;
  was.forEach(take);
});
