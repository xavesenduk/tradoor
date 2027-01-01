// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The Order Book panels' worker. The exchanges' sockets are read here, the
 * books and trades kept, merged and laid out in Rust (crates/book-wasm), and
 * each frame drawn on the graphics chip (book-paint), so neither the page nor
 * a chart waits for a book that changes hundreds of times a second. The page
 * sends settings, columns and the pointer; it is told what it writes itself:
 * each exchange's connection, the price step, whether the rows follow.
 */
import bookUrl from '../wasm/book/book.wasm?url';
import { parseMarket } from '../lib/markets';
import { nativeOf } from '../lib/native';
import { Book, Flow, keepOf, Prints, type FlowState } from '../lib/orderflow';
import { loadWasm } from '../lib/wasm-load';
import type { BookMarket } from '../lib/book-markets';
import { farBook } from './book-far';
import { painter, sheetOf, type BookFont, type Painter, type Sheet } from './book-paint';
import type { BookMsg } from './streams';

export type BookIn =
  | { t: 'panel'; id: string; canvas: OffscreenCanvas }
  /** `turn`: sent back with what is said, so the page knows which markets it is of. */
  | { t: 'markets'; id: string; list: BookMarket[]; turn: number }
  | { t: 'size'; id: string; width: number; height: number; dpr: number }
  /** `every`: milliseconds between readings; `aging`: something on it changes with the clock alone. */
  | { t: 'set'; id: string; numbers: number[]; places: number[]; colors: Float64Array; font: BookFont; every: number; aging: boolean }
  | { t: 'pointer'; id: string; x: number; y: number }
  /** The price there, asked: answered with its `press`. */
  | { t: 'price'; id: string; x: number; y: number; press: number }
  | { t: 'scroll'; id: string; rows: number }
  | { t: 'centre'; id: string }
  | { t: 'focus'; id: string; market: number }
  | { t: 'drop'; id: string };

/** What the page writes itself, told when any of it changes. */
export interface BookSaid {
  turn: number;
  /** Each exchange's connection, in the panel's order. */
  states: FlowState[];
  /** Whether its book is in hand. */
  ready: boolean[];
  tick: number;
  /** The price when the step was last worth working out. */
  price: number;
  follow: boolean;
  /** The best ask less the best bid, of the panel's own market; 0, not known. */
  spread: number;
}
export type BookOut = { t: 'said'; id: string; said: BookSaid } | { t: 'price'; id: string; press: number; price: number } | { t: 'failed' };

interface Rust {
  memory: WebAssembly.Memory;
  input(n: number): number;
  book_new(keep: number): number;
  book_free(id: number): void;
  book_load(id: number, bids: number, asks: number, changes: number, now: number): void;
  book_apply(id: number, bids: number, asks: number, now: number): void;
  book_far(id: number, bids: number, asks: number): void;
  book_trade(id: number, time: number, price: number, qty: number, buy: number): void;
  book_sync(id: number, on: number): void;
  book_clear(id: number): void;
  book_tick(id: number): number;
  book_version(id: number): number;
  view_new(): number;
  view_free(id: number): void;
  view_sheet(id: number, phases: number, n: number): void;
  view_books(id: number, n: number): void;
  view_size(id: number, w: number, h: number, dpr: number): void;
  view_set(id: number): void;
  view_columns(id: number, n: number): void;
  view_colors(id: number): void;
  view_read(id: number, now: number): void;
  view_draw(id: number, ms: number): number;
  view_quads(id: number): number;
  view_info(id: number): number;
  view_scroll(id: number, rows: number): void;
  view_centre(id: number): void;
  view_pointer(id: number, x: number, y: number): void;
  view_price(id: number, x: number, y: number): number;
  view_focus(id: number, market: number): void;
}

const say = (m: BookOut) => (self as unknown as Worker).postMessage(m);

let x!: Rust;
let paint!: Painter;
const loading = loadWasm<Rust>(bookUrl).then((rust) => {
  x = rust;
  paint = painter();
});
loading.catch(() => say({ t: 'failed' }));

/** Numbers handed to the module. The place first: asking for it may grow the memory, which makes any view of it stale. */
function put(numbers: ArrayLike<number>): void {
  const at = x.input(numbers.length);
  new Float64Array(x.memory.buffer, at, numbers.length).set(numbers);
}

// ---------------------------------------------------------------- the books

type Levels = readonly [number, number][];

/** A market's book kept in Rust, in place of the page's own: the same calls, its prices brought to the panel's count. */
class RustBook extends Book {
  constructor(
    readonly id: number,
    private readonly scale: number,
    private readonly changed: () => void,
  ) {
    super();
  }

  private hand(bids: Levels, asks: Levels): void {
    const at = x.input((bids.length + asks.length) * 2);
    const out = new Float64Array(x.memory.buffer, at, (bids.length + asks.length) * 2);
    let i = 0;
    for (const side of [bids, asks]) {
      for (const [p, q] of side) {
        out[i++] = p * this.scale;
        out[i++] = q / this.scale;
      }
    }
  }

  override reset(msg: Pick<BookMsg, 'bids' | 'asks' | 'last'>): void {
    this.whole(msg, 0, Date.now());
    this.seq = msg.last;
    this.synced = true;
  }

  override replace(msg: Pick<BookMsg, 'bids' | 'asks'>, now: number): void {
    this.whole(msg, 1, now);
  }

  private whole(msg: Pick<BookMsg, 'bids' | 'asks'>, changes: number, now: number): void {
    this.hand(msg.bids, msg.asks);
    x.book_load(this.id, msg.bids.length, msg.asks.length, changes, now);
    this.changed();
  }

  override apply(msg: Pick<BookMsg, 'bids' | 'asks' | 'last'>, now: number): void {
    this.hand(msg.bids, msg.asks);
    x.book_apply(this.id, msg.bids.length, msg.asks.length, now);
    if (msg.last !== undefined) this.seq = msg.last;
    this.changed();
  }

  far(bids: Levels, asks: Levels): void {
    this.hand(bids, asks);
    x.book_far(this.id, bids.length, asks.length);
    this.changed();
  }

  trade(time: number, price: number, qty: number, buy: boolean): void {
    // By this computer's clock, which the stretches are counted on; one from before the socket was, by its own.
    const now = Date.now();
    x.book_trade(this.id, now - time > 10_000 ? time : now, price * this.scale, qty / this.scale, buy ? 1 : 0);
    this.changed();
  }

  /** What traded is counted by `RustPrints`, which is told when. */
  override traded(): void {}

  override tick(): number {
    return x.book_tick(this.id);
  }

  override clear(): void {
    x.book_clear(this.id);
    this.synced = false;
    this.seq = undefined;
  }
}

/** Trades go straight to the book in Rust; here only the last one's time is kept. */
class RustPrints extends Prints {
  constructor(private readonly book: RustBook) {
    super(1, 1);
  }

  override push(time: number, price: number, qty: number, buy: boolean): void {
    super.push(time, price, qty, buy);
    this.book.trade(time, price, qty, buy);
  }
}

/** How long a market no panel shows keeps listening: a tab switched away and back finds its books whole. */
const LINGER_MS = 20_000;

/** A market listened to, for as many panels as show it. */
class Held {
  readonly book: RustBook;
  readonly flow: Flow;
  readonly panels = new Set<Panel>();
  linger: ReturnType<typeof setTimeout> | undefined;
  private farOff: (() => void) | null = null;
  /** The row size the far picture was asked for. */
  private farStep = 0;
  private synced = false;
  private closed = false;

  constructor(
    readonly key: string,
    readonly from: BookMarket,
  ) {
    const venue = parseMarket(from.market)?.venue ?? null;
    this.book = new RustBook(x.book_new(keepOf(venue) ?? 0), from.scale, () => {
      for (const p of this.panels) p.due();
    });
    this.flow = new Flow(from.market, undefined, true, { book: this.book, prints: new RustPrints(this.book) });
  }

  /** Whether the book is whole, as the module was last told. */
  sync(): void {
    if (this.synced === this.book.synced) return;
    this.synced = this.book.synced;
    x.book_sync(this.book.id, this.synced ? 1 : 0);
  }

  /** Farther levels than the stream tells of, for rows this tall. */
  far(price: number, step: number): void {
    const venue = this.flow.venue;
    if (!venue || !(step > 0) || step === this.farStep) return;
    this.farStep = step;
    void nativeOf(this.from.market).then((native) => {
      if (this.closed || this.farStep !== step || native === '') return;
      this.farOff?.();
      const { scale } = this.from;
      this.farOff = farBook(venue, native, price / scale, step / scale, (bids, asks) => this.book.far(bids, asks));
    });
  }

  close(): void {
    this.closed = true;
    this.farOff?.();
    this.flow.close();
    x.book_free(this.book.id);
  }
}

const held = new Map<string, Held>();

function hold(from: BookMarket, panel: Panel): Held {
  const key = `${from.market}|${from.scale}`;
  let h = held.get(key);
  if (!h) held.set(key, (h = new Held(key, from)));
  clearTimeout(h.linger);
  h.panels.add(panel);
  return h;
}

function release(h: Held, panel: Panel): void {
  h.panels.delete(panel);
  if (h.panels.size > 0) return;
  clearTimeout(h.linger);
  h.linger = setTimeout(() => {
    held.delete(h.key);
    h.close();
  }, LINGER_MS);
}

// ---------------------------------------------------------------- the panels

/** What hangs on the clock alone, trades growing old, is looked at again this often. */
const AGING_MS = 1_000;
const SAID_MS = 250;
/** No frame takes longer than this on the way to a new size: back from a hidden tab, nothing leaps. */
const FRAME_MOST = 100;

class Panel {
  private readonly view = x.view_new();
  private readonly out: ImageBitmapRenderingContext | null;
  private readonly plain: OffscreenCanvasRenderingContext2D | null;
  private listed: BookMarket[] = [];
  private books: Held[] = [];
  private turn = 0;
  private sheet: Sheet | null = null;
  private size = { width: 0, height: 0, dpr: 1 };
  private set: Extract<BookIn, { t: 'set' }> | null = null;
  /** The books have changed since they were read; the picture since it was drawn. */
  private stale = true;
  private redraw = true;
  private moving = false;
  private readAt = 0;
  private drawnAt = 0;
  private saidAt = 0;
  private said = '';
  private price = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly aging: ReturnType<typeof setInterval>;

  constructor(
    private readonly id: string,
    private readonly canvas: OffscreenCanvas,
  ) {
    this.out = canvas.getContext('bitmaprenderer', { alpha: false }) as ImageBitmapRenderingContext | null;
    this.plain = this.out ? null : canvas.getContext('2d', { alpha: false });
    this.aging = setInterval(() => {
      if (this.set?.aging || this.said !== this.saying()) this.due();
    }, AGING_MS);
  }

  markets(list: BookMarket[], turn: number): void {
    this.listed = list;
    this.turn = turn;
    this.listen();
  }

  /** The books it reads: none while it is out of sight, on another tab or desktop. */
  private listen(): void {
    const next = this.size.width > 0 ? this.listed.map((m) => hold(m, this)) : [];
    for (const h of this.books) if (!next.includes(h)) release(h, this);
    this.books = next;
    this.price = 0;
    this.said = '';
    put(next.map((h) => h.book.id));
    x.view_books(this.view, next.length);
    this.far();
    this.due();
  }

  resize(size: { width: number; height: number; dpr: number }): void {
    const seen = this.size.width > 0;
    this.size = size;
    if (seen !== size.width > 0) this.listen();
    this.fit();
  }

  settings(set: Extract<BookIn, { t: 'set' }>): void {
    this.set = set;
    this.fit();
  }

  /** The size, letters, columns and settings, all of which hang on one another. */
  private fit(): void {
    const { set } = this;
    const { width, height, dpr } = this.size;
    if (!set || width === 0) return;
    x.view_size(this.view, Math.round(width * dpr), Math.round(height * dpr), dpr);
    const sheet = sheetOf(set.font, dpr);
    if (sheet !== this.sheet) {
      this.sheet = sheet;
      put(sheet.numbers);
      x.view_sheet(this.view, sheet.phases, sheet.glyphs);
    }
    put(set.places);
    x.view_columns(this.view, set.places.length / 5);
    put(set.colors);
    x.view_colors(this.view);
    put(set.numbers);
    x.view_set(this.view);
    this.far();
    [this.stale, this.redraw, this.readAt] = [true, true, 0];
    wake();
  }

  private far(): void {
    const step = this.set?.numbers[0] ?? 0;
    if (step > 0 && this.price > 0) for (const h of this.books) h.far(this.price, step);
  }

  pointer(px: number, py: number): void {
    x.view_pointer(this.view, px * this.size.dpr, py * this.size.dpr);
    this.again();
  }

  priceAt(px: number, py: number): number {
    return x.view_price(this.view, px * this.size.dpr, py * this.size.dpr);
  }

  focus(market: number): void {
    x.view_focus(this.view, market);
    this.again();
  }

  /** Rows that come into sight have to be read before they are drawn. */
  scroll(rows: number): void {
    x.view_scroll(this.view, rows);
    this.now();
  }

  centre(): void {
    x.view_centre(this.view);
    this.now();
  }

  private now(): void {
    [this.stale, this.readAt] = [true, 0];
    this.again();
  }

  private again(): void {
    this.redraw = true;
    wake();
  }

  /** A book changed: read at the next frame, or once it has been long enough since the last. */
  due(): void {
    this.stale = true;
    if (this.timer !== undefined) return;
    const wait = this.readAt + (this.set?.every ?? 0) - performance.now();
    if (wait <= 4) return wake();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      wake();
    }, wait);
  }

  /** A frame at `t`; whether it wants another. */
  frame(t: number): boolean {
    const { set, sheet } = this;
    if (!set || !sheet || this.size.width === 0) return false;
    if (this.stale && t - this.readAt >= set.every - 4) {
      this.stale = false;
      this.readAt = t;
      for (const h of this.books) h.sync();
      x.view_read(this.view, Date.now());
      this.redraw = true;
      if (t - this.saidAt > SAID_MS || this.price === 0) this.tell(t);
    }
    if (!this.redraw && !this.moving) return false;
    this.redraw = false;
    const n = x.view_draw(this.view, Math.min(FRAME_MOST, t - this.drawnAt));
    this.drawnAt = t;
    this.moving = (n & 1) === 1;
    const [w, h] = [Math.max(1, Math.round(this.size.width * this.size.dpr)), Math.max(1, Math.round(this.size.height * this.size.dpr))];
    const picture = paint.paint(x.memory.buffer, x.view_quads(this.view), n >> 1, w, h, sheet.canvas);
    if (this.out) this.out.transferFromImageBitmap(picture);
    else if (this.plain) {
      if (this.canvas.width !== w) this.canvas.width = w;
      if (this.canvas.height !== h) this.canvas.height = h;
      this.plain.drawImage(picture, 0, 0);
      picture.close();
    }
    return this.moving;
  }

  private saidNow(): BookSaid {
    const [mid, tick, , spread, , follow] = new Float64Array(x.memory.buffer, x.view_info(this.view), 6);
    // The step hangs on it, and does not have to follow every tenth of a percent.
    if (mid! > 0 && !(Math.abs(mid! / this.price - 1) < 0.15)) {
      this.price = mid!;
      this.far();
    }
    return { turn: this.turn, states: this.books.map((h) => h.flow.state.book), ready: this.books.map((h) => h.book.synced), tick: tick!, price: this.price, follow: follow === 1, spread: spread! > 0 ? Number(spread!.toPrecision(8)) : 0 };
  }

  private saying(): string {
    return JSON.stringify(this.saidNow());
  }

  private tell(t: number): void {
    this.saidAt = t;
    const said = this.saidNow();
    const text = JSON.stringify(said);
    if (text === this.said) return;
    this.said = text;
    say({ t: 'said', id: this.id, said });
  }

  close(): void {
    clearTimeout(this.timer);
    clearInterval(this.aging);
    for (const h of this.books) release(h, this);
    x.view_free(this.view);
  }
}

const panels = new Map<string, Panel>();

let waiting = false;
const next: (f: (t: number) => void) => void = typeof requestAnimationFrame === 'function' ? (f) => void requestAnimationFrame(f) : (f) => void setTimeout(() => f(performance.now()), 16);
/** A frame is asked for only while something changed or moves: a book at rest costs nothing. */
function wake(): void {
  if (waiting) return;
  waiting = true;
  next(function run(t) {
    waiting = false;
    let more = false;
    for (const p of panels.values()) if (p.frame(t)) more = true;
    if (more) wake();
  });
}

self.onmessage = async (e: MessageEvent<BookIn>) => {
  const m = e.data;
  // One after another from the first on: each waits for the same promise, which keeps them in order.
  await loading;
  if (m.t === 'panel') {
    panels.set(m.id, new Panel(m.id, m.canvas));
    return;
  }
  const p = panels.get(m.id);
  if (!p) return;
  if (m.t === 'markets') p.markets(m.list, m.turn);
  else if (m.t === 'size') p.resize(m);
  else if (m.t === 'set') p.settings(m);
  else if (m.t === 'pointer') p.pointer(m.x, m.y);
  else if (m.t === 'price') say({ t: 'price', id: m.id, press: m.press, price: p.priceAt(m.x, m.y) });
  else if (m.t === 'scroll') p.scroll(m.rows);
  else if (m.t === 'centre') p.centre();
  else if (m.t === 'focus') p.focus(m.market);
  else {
    p.close();
    panels.delete(m.id);
  }
};
