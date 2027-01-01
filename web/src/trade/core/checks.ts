// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The order core in the tests' hands: a hub and an account as
 * `../venues/cex.harness.ts` drives them, on the build with the tests' ways
 * into it (crates/order, `checks`). Never in the app.
 */
import type { AccountRef, Network } from '../protocol.ts';
import { clientId, type Candle, type Child, type ChildNow, type Look } from '../venues/common.ts';
import type { LighterSign } from '../lighter-signer.ts';
import type { Signer } from '../signer.ts';
import { BINANCE } from './binance.ts';
import { BINGX } from './bingx.ts';
import { BITGET } from './bitget.ts';
import { BITUNIX } from './bitunix.ts';
import { BYBIT } from './bybit.ts';
import { GATE } from './gate.ts';
import { CoreConn, CoreHub, thrown, type Exchange } from './hub.ts';
import { hyperliquid } from './hyperliquid.ts';
import { lighter } from './lighter.ts';
import { FELL, type Act } from './module.ts';
import { OKX } from './okx.ts';

// Deno's own, which the page's type check knows nothing of.
const { readFileSync } = (globalThis as any).Deno;

/** Signs for nobody: what is signed is read, never the signature. */
const NOBODY = { hyperliquid: () => ({ r: new Uint8Array(32), s: new Uint8Array(32), v: 27 }) } as unknown as Signer;
/** What it was to sign, in the place of what it signs: read by the pretend exchange. */
const UNSIGNED: LighterSign = ({ key: _, ...of }) => (of.op === 'auth' ? { authToken: `pass ${of.account}` } : { txType: 14, txInfo: JSON.stringify(of) });
/** The exchanges the core runs, by their names. */
export const OWN: Record<string, Exchange> = { binance: BINANCE, bingx: BINGX, bitget: BITGET, bitunix: BITUNIX, bybit: BYBIT, gate: GATE, get hyperliquid() { return hyperliquid(async () => NOBODY); }, get lighter() { return lighter(async () => UNSIGNED); }, okx: OKX };
/** A list of markets as each answers with it. */
const LISTED: Record<string, (rows: unknown[]) => unknown> = { binance: (symbols) => ({ symbols }), bingx: (rows) => ({ code: 0, data: rows.length && 'tickSize' in (rows[0] as object) ? { symbols: rows } : rows }), bitget: (data) => ({ code: '00000', data }), bitunix: (rows) => ({ code: 0, data: rows, tickers: rows.map((r: any) => ({ symbol: r.symbol, lastPrice: '45000' })) }), bybit: (list) => ({ retCode: 0, result: { list } }), gate: (rows) => rows, hyperliquid: (universe) => ({ universe }), lighter: (order_book_details) => ({ code: 200, order_book_details }), okx: (data) => ({ code: '0', data }) };

let module: WebAssembly.Module | undefined;
export const compiled = () => (module ??= new WebAssembly.Module(readFileSync(new URL('../../wasm/order/checks.wasm', import.meta.url))));

/** What the core says of each order it sent: its id, and the refusal or null. */
type Sent = (id: string, no: string | null) => void;

export class Hub extends CoreHub {
  onSent: Sent = () => {};
  poke = (what: string, v: unknown, spot = false) => this.core.tell({ do: 'poke', what, v, spot });

  protected override act(a: Exclude<Act, { do: 'done' }>): void {
    const { do: what, id, no } = a as unknown as { do: string; id: string; no: string | null };
    if (what === 'sent') this.onSent(id, no);
    else super.act(a);
  }
  /** What its perpetuals' feed says, as that would have it. */
  hear = (m: unknown): void => {
    const { o } = this.feeds[0] as any;
    if (!o.take(JSON.stringify(m))) o.hear(m);
  };
  /** Markets as the exchange lists them. */
  listed(rows: unknown[], spot: boolean): void {
    this.poke('markets', JSON.stringify(LISTED[this.venue]!(rows)), spot);
  }
  override get books(): any {
    const books = super.books as Record<string, unknown>;
    // One set by itself goes to the core too.
    return new Proxy(books, { set: (_, coin, b) => (this.poke('books', { [String(coin)]: b }), true) });
  }
  override set books(books: any) {
    this.poke('books', books);
  }
  set marks(marks: Record<string, number>) {
    this.poke('marks', marks);
  }
  get marks(): Record<string, number> {
    return this.core.look({ of: 'marks' });
  }
  set followed(coins: Set<string>) {
    this.poke('followed', [...coins]);
  }
  get byCoin() {
    return this.markets;
  }
  get bySymbol() {
    return new Map([...this.markets].filter(([c]) => !c.includes('/')));
  }
  get spotBySymbol() {
    return new Map([...this.markets].filter(([c]) => c.includes('/')));
  }
  // What the page's own algorithms (`Runner`) ask of an exchange, to be held to the core's over the same connection.
  candles = (coin: string, tf: string, count: number): Promise<Candle[]> => this.core.ask({ do: 'candles', coin, tf, count }).then(thrown);
  best = (coin: string): Promise<{ bid: number; ask: number }> => this.core.ask({ do: 'best', coin }).then(thrown);
  quote = (m: { coin: string }, bid: number, ask: number) => this.poke('quote', [m.coin, bid, ask]);
  mark = (m: { coin: string }, price: number) => this.poke('mark', [m.coin, price]);
}

export class AccountConn extends CoreConn {
  poke = (what: string, v: unknown) => this.core.tell({ do: 'poke', account: this.ref.id, what, v });
  protected inner = () => this.core.look({ of: 'inner', account: this.ref.id }) ?? {};
  protected do = (what: string): Promise<any> => this.core.ask({ do: what, account: this.ref.id });

  get loaded(): boolean {
    return this.inner().loaded;
  }
  set loaded(v: boolean) {
    this.poke('loaded', v);
  }
  /** What an order that went in another's place is known by. */
  get ours() {
    const ours = this.inner().ours ?? {};
    return { get: (cid: string): string | undefined => ours[cid] };
  }
  get unreadUntil(): number {
    return this.inner().unreadUntil;
  }
  get reading(): boolean {
    return this.inner().reading;
  }
  set spotKnown(v: boolean) {
    this.poke('spotKnown', v);
  }
  set isolated(v: boolean) {
    this.poke('isolated', v);
  }
  set lag(v: number) {
    this.poke('lag', v);
  }
  get orders(): any {
    return this.lines[0];
  }
  get user(): any {
    return this.lines[1];
  }
  hear = (m: unknown) => this.line(1).hear(JSON.stringify(m));
  setHedge = (on: boolean) => this.poke('hedge', on);
  get hedge(): boolean {
    return this.inner().hedge;
  }
  balance = (...v: number[]) => this.poke('balance', v);
  complain = (...v: unknown[]) => this.poke('complain', v);
  readAll = () => this.do('readAll');
  readAccount = () => this.do('readAccount');
  snapshot = (..._: boolean[]) => this.do('snapshot');

  // And of an account on it (`ChildConn`).
  childPlace = (children: Child[], what: string | null) => this.ask({ do: 'childPlace', children, what });
  childMove = (child: Child, what: string | null) => this.ask({ do: 'childMove', child, what });
  childCancel = (children: Child[], what: string | null) => this.ask({ do: 'childCancel', children, what });
  childLook = (child: Child): Promise<Look> => this.ask({ do: 'childLook', child }).then((l) => (l === FELL ? 'unanswered' : (l as Look)));
  childState = (child: Child): ChildNow => this.core.look({ of: 'child', account: this.ref.id, id: child.id }) ?? { open: false, remaining: 0, filled: 0, avg: 0, known: false };
  /** Never none: an algo keeps it, and may ask while the core starts again. */
  childId = (coin: string, market = false): string => this.core.look({ of: 'id', account: this.ref.id, spot: coin.includes('/'), market }) ?? clientId('', market);
  get childAnew(): boolean {
    return this.core.look({ of: 'anew', account: this.ref.id }) ?? false;
  }
  tick = (coin: string, price: number): number => this.core.look({ of: 'tick', coin, price }) ?? 0;

  /** On these lines, up as they are, with no socket opened. */
  rigged(line: () => any): void {
    this.lines = [line(), line()];
    this.hub.add(this);
    this.poke('live', [true, true]);
    this.loaded = true;
  }
}

/** Binance's: all of its spot is on a third line, and what it reads once a session was read. */
class BinanceConn extends AccountConn {
  readonly spot = { hear: (event: unknown) => this.line(2).hear(JSON.stringify({ subscriptionId: 0, event })) };
  override rigged(line: () => any): void {
    super.rigged(line);
    this.lines.push(line());
    this.poke('live', [true, true, true]);
    for (const what of ['fillsRead', 'weekRead', 'leveragesAsked']) this.poke(what, true);
  }
}

/** One whose orders go over REST: its first line only tells. What a list has is read by the core, so a row goes to it as it is. */
class ByRest extends AccountConn {
  /** It takes none over a line. */
  override get orders(): any {
    return undefined;
  }
  override get user(): any {
    return this.lines[0];
  }
  override hear = (m: unknown) => this.line(0).hear(JSON.stringify(m));
  told = (o: unknown) => o;
  held = (x: unknown) => x;
  tell = (list: unknown[]) => this.poke('tell', list);
  hold = (list: unknown) => this.poke('hold', [list].flat());
  /** Read of itself, which nothing says the end of: over once what it asks is answered, however slow the machine. */
  protected async soon(what: string): Promise<void> {
    const { reach } = this.hub;
    const { signed } = reach;
    let [asked, out, quiet] = [false, 0, 0];
    reach.signed = async (...a) => {
      [asked, out] = [true, out + 1];
      return signed.apply(reach, a).finally(() => out--);
    };
    this.poke(what, 0);
    for (let n = 0; quiet < 4 && n < 400; n++) {
      await new Promise((done) => setTimeout(done, 5));
      quiet = asked && !out ? quiet + 1 : 0;
    }
    reach.signed = signed;
  }
}

/** BingX's: its spot wallet tells on the second line, and it says nothing of what an order was asked with. */
class BingxConn extends ByRest {
  /** What is known of an order by its client id: as it was sent. */
  readonly sent = { set: (cid: string, o: { tif: string | null; reduceOnly?: boolean }) => this.poke('sent', [cid, o.tif, !!o.reduceOnly]) };
  /** The id an order goes by there now. */
  readonly latest = { get: (cid: string): string | undefined => Object.entries(this.inner().ours ?? {}).findLast(([, ours]) => ours === cid)?.[0] };
  /** How long its stream has to tell of an order. */
  readonly word = ((poke) => ({ set within(ms: number) { poke('within', ms); } }))(this.poke);
  readonly spot = { hear: (m: unknown) => this.line(1).hear(JSON.stringify(m)), sent: this.sent, latest: this.latest };
  /** tradoor's own id of an order, by the one it goes by there. */
  mine = (cid: string): string => this.inner().ours?.[cid] ?? cid;
  rowOf = (o: unknown) => o;
  own = (list: unknown[]) => this.poke('own', list);
  readFills = () => this.soon('readFills');
  override rigged(line: () => any): void {
    super.rigged(line);
    this.poke('fillsRead', true);
  }
}

/** Bitunix's: its stream leaves out what an order reduces, so what was sent says it. */
class BitunixConn extends ByRest {
  readonly sent = { set: (cid: string, o: { buy: boolean; reduceOnly: boolean }) => this.poke('sent', [cid, o.buy, o.reduceOnly]) };
  readOpen = () => this.soon('readOpen');
}
/** OKX's: orders go on the line that tells of the account, and its second tells of TP / SL. In Futures mode, as read. */
class OkxConn extends AccountConn {
  override get orders(): any {
    return undefined;
  }
  override get user(): any {
    return this.lines[0];
  }
  get algos(): any {
    return this.lines[1];
  }
  override hear = (m: unknown) => this.line(0).hear(JSON.stringify(m));
  set level(v: string) {
    this.poke('level', v);
  }
  override rigged(line: () => any): void {
    super.rigged(line);
    this.level = '2';
  }
}
const CONNS: Record<string, typeof AccountConn> = { binance: BinanceConn, bingx: BingxConn, bitunix: BitunixConn, okx: OkxConn };

/** An exchange's hub on the core with its markets listed, nothing opened, and an account on it. */
export function coreVenue(name: string, network: Network, env: any, perps: unknown[], spots: unknown[], ref: AccountRef, Conn = CONNS[name] ?? AccountConn): { hub: any; conn: () => any } {
  const hub = new Hub(OWN[name]!, network, env);
  hub.open(compiled());
  const list = () => (hub.listed(perps, false), hub.listed(spots, true));
  list();
  // Opened again after a fault, it has its markets as at first.
  Object.assign(hub, { begin: async () => list() });
  return { hub, conn: () => new Conn(ref, hub) };
}
