// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * How Bitget, Gate, Hyperliquid and Lighter speak, for the pretend exchange of the
 * stress runs (`cex.world.ts`), as `cex.dialects.ts` has the others: these
 * have a harness of their own (`bitget.harness.ts`, `gate.harness.ts`, `hl.harness.ts`, `lighter.harness.ts`).
 *
 * What their pages leave open goes one way or the other, a run at a time.
 */
import { Words } from './cex.dialects.ts';
import { isWhole, q8, r1, SIDES, type Algo, type Dialect, type Exchange, type Fill, type Leg, type Ord, type Side, type Sock, type View, type Why } from './cex.world.ts';

const n = Number;
const s = String;
type Row = Record<string, any>;

/** What of it traded, at what price on average. */
const avgOf = (o: Ord, fills: Fill[]): number => (o.filled ? fills.filter((f) => f.order === o).reduce((sum, f) => sum + f.price * f.qty, 0) / o.filled : 0);

export class Bitget extends Words implements Dialect {
  readonly orders = /"op":"trade"/;
  protected override perps: [string, string] = ['BTCUSDT', 'BTCPERP'];
  protected override isPerp = (_: string, text: string): boolean => /futures/i.test(text);
  override named = (_: string, text: string): string => (this.x.nature.usdc ? text.replaceAll('"symbol":"BTCUSDT","category":"USDT-FUTURES"', '"symbol":"BTCPERP","category":"USDC-FUTURES"').replaceAll('"symbol":"BTCUSDT","posSide"', '"symbol":"BTCPERP","posSide"') : text);
  /** Whether its line tells of the positions in USDC's markets: its page does not say. */
  private quiet = !!this.x.nature.usdc && this.x.random() < 0.5;
  private codes: Record<Why | 'whole', [string, string]> = { chance: ['99999', 'refused by chance'], gone: ['25204', 'Order does not exist'], reduce: ['25232', 'No position to reduce'], past: ['25209', 'Trigger price is past'], taken: ['25212', 'Duplicate clientOid'], cross: ['40815', 'Post only would cross'], mode: ['40774', 'The order type for unilateral position must also be the unilateral position type'], poor: ['40762', 'The order amount exceeds the balance'], state: ['25206', 'The size is below what has filled'], position: ['25232', 'No position'], whole: ['25500', 'A TP / SL of the whole position is there already'] };
  /** How it says there is no such order when asked for one, and whether its fills over REST carry tradoor's id. */
  private does = { missing: ['code', 'words', 'empty'][Math.floor(this.x.random() * 3)]!, namesFills: this.x.random() < 0.5, crossed: this.x.random() < 0.5 ? ('refuse' as const) : ('cancel' as const) };

  line = (url: string) => (/\/private|ws\/trade\//.test(url) ? 'user' : '');

  heard(k: Sock, text: string) {
    if (text === 'ping') return this.net.tell(k, 'pong');
    const m = JSON.parse(text);
    if (m.op === 'login') return this.net.tell(k, { event: 'login', code: '0' });
    if (m.op === 'subscribe') {
      k.hears = true;
      this.net.tell(k, { action: 'snapshot', arg: { topic: 'account' }, data: [this.account()] });
      return this.net.tell(k, { action: 'snapshot', arg: { topic: 'position' }, data: this.quiet ? [] : SIDES.filter((side) => this.x.pos[side].size > 0).map(this.posRow) });
    }
    const list = (m.args as any[]).map((a) => this.one(m.topic.replace('batch-', '').replace('-order', ''), a, m.category === 'spot'));
    const bad = list.length === 1 && list[0]!.no;
    this.net.tell(k, bad ? { event: 'error', id: m.id, code: this.codes[bad][0], msg: this.codes[bad][1] } : { event: 'trade', id: m.id, code: '0', args: list.map((r) => ({ orderId: r.id ?? '', clientOid: r.cid ?? '', ...(r.no ? { code: this.codes[r.no][0], msg: this.codes[r.no][1] } : { code: '0' }) })) });
  }

  private one(op: string, a: any, spot: boolean): { no: Why | null; id?: string; cid?: string } {
    const by = a.orderId ? { id: s(a.orderId) } : { cid: s(a.clientOid) };
    if (op === 'cancel') return { no: this.x.cancel(by), ...by };
    if (op === 'modify') {
      const o = this.x.find(by);
      // The size is the order's whole one, and not under what it has filled.
      if (o && a.qty !== undefined && n(a.qty) <= o.filled) return { no: 'state' };
      return { no: this.x.amend(by, n(a.price), a.qty === undefined ? undefined : n(a.qty), this.does.crossed), ...by };
    }
    const buy = a.side === 'buy';
    const hedged = !!a.posSide;
    const reduce = hedged ? buy === (a.posSide === 'short') : /yes/i.test(a.reduceOnly ?? '');
    const market = a.orderType === 'market';
    const price = market ? r1(this.x.mark * (buy ? 1.1 : 0.9)) : n(a.price);
    // The socket's words for an entry's own TP / SL, and REST's.
    const r = this.x.place({ cid: a.clientOid, spot, buy, reduce, price, size: n(a.qty), tif: market ? 'Ioc' : ({ gtc: 'Gtc', post_only: 'Alo', ioc: 'Ioc' } as const)[a.timeInForce as 'gtc'], tp: n(a.takeprofit ?? a.takeProfit ?? 0), sl: n(a.stoploss ?? a.stopLoss ?? 0), hedged }, this.does.crossed);
    return 'no' in r ? { no: r.no } : { no: null, id: r.o.id, cid: r.o.cid };
  }

  /** A side's TP / SL for all of it: Bitget keeps one, with either leg or both. */
  private full = (side: Side): Algo | undefined => [...this.x.algos.values()].find((a) => a.side === side && isWhole(a));

  attach(side: Side, tp: number, sl: number) {
    const leg = (trigger: number) => (trigger ? { trigger, price: 0, size: 0 } : undefined);
    const there = this.full(side);
    if (there) this.x.algoChange(there.id, { tp: leg(tp), sl: leg(sl) });
    else this.x.algoOn({ cid: '', side, buy: side === 'short', reduce: true, tp: leg(tp) ?? null, sl: leg(sl) ?? null });
  }

  /** A TP / SL placed, changed or taken off: REST alone takes it. */
  private strategy(op: string, b: any): { no: Why | 'whole' | null; id?: string } {
    if (op === 'cancel') return { no: this.x.algoCancel(s(b.orderId)), id: b.orderId };
    const leg = (k: 'tp' | 'sl', trigger: unknown) => (trigger === undefined ? undefined : { trigger: n(trigger), price: b[`${k}OrderType`] === 'limit' ? n(b[`${k}LimitPrice`]) : 0, size: b.tpslMode === 'partial' ? n(b.qty) : 0 });
    if (op === 'modify') {
      const a = this.x.algos.get(s(b.orderId));
      // The type and the limit it had stay, where a change does not say them; so does all of the position.
      const to = (k: 'tp' | 'sl', trigger: unknown) => (trigger === undefined ? undefined : { trigger: n(trigger), price: a?.[k]?.price ?? 0, size: a && isWhole(a) ? 0 : n(b.qty) });
      return { no: this.x.algoChange(s(b.orderId), { tp: to('tp', b.takeProfit), sl: to('sl', b.stopLoss) }), id: b.orderId };
    }
    const side: Side = b.posSide;
    if (this.x.all.some((o) => o.cid === b.clientOid) || this.x.stops.some((a) => a.cid === b.clientOid)) throw new Error(`the id ${b.clientOid} was sent twice`);
    if (b.type !== 'tpsl' || !SIDES.includes(side) || (b.tpslMode === 'partial') !== (n(b.qty) > 0)) throw new Error(`Bitget was asked for a TP / SL as ${JSON.stringify(b)}`);
    const r = this.x.algoOn({ cid: b.clientOid, side, buy: side === 'short', reduce: true, tp: leg('tp', b.takeProfit) ?? null, sl: leg('sl', b.stopLoss) ?? null }, 'order');
    return 'no' in r ? { no: r.no === 'taken' ? 'whole' : r.no } : { no: null, id: r.a.id };
  }

  rest(method: string, path: string, q: Record<string, string>, b: any): unknown {
    const { x } = this;
    const ok = (data: unknown) => ({ code: '00000', msg: 'success', data });
    const bad = (why: Why | 'whole') => ({ code: this.codes[why][0], msg: this.codes[why][1], data: null });
    const op = path.replace('/api/v3/', '');
    if (method === 'POST') {
      const [, what, exit] = /^trade\/(place|cancel|modify)-(strategy-)?order$/.exec(op) ?? [];
      if (!what) throw new Error(`Bitget was asked ${method} ${op}`);
      if (exit) {
        const r = this.strategy(what, b);
        return r.no === 'gone' ? { code: '25575', msg: 'Failed to stop the strategy because the corresponding strategy ID could not be found', data: null } : r.no ? bad(r.no) : ok({ orderId: r.id });
      }
      const r = this.one(what, b, b.category === 'SPOT');
      return r.no ? bad(r.no) : ok({ orderId: r.id, clientOid: r.cid });
    }
    const v = x.view();
    const spot = q.category === 'SPOT';
    const other = !spot && !!q.category && !this.ours(q.category.slice(0, 4));
    if (other && /current-position|orders|fills/.test(op)) return ok({ list: [] });
    if (op === 'account/settings') return ok({ holdMode: x.nature.hedge ? 'hedge_mode' : 'one_way_mode', symbolConfigList: [{ category: 'USDT-FUTURES', symbol: 'BTCUSDT', leverage: '10', marginMode: 'crossed' }] });
    if (op === 'account/assets') return ok({ accountEquity: '100000', assets: this.account().coin });
    if (op === 'position/current-position') return ok({ list: SIDES.filter((k) => v.pos[k].size > 0).map((k) => this.posRow(k)) });
    if (op === 'trade/unfilled-orders') return ok({ list: v.orders.filter((o) => o.spot === spot).slice(-100).reverse().map((o) => this.row(o, spot)) });
    if (op === 'trade/unfilled-strategy-orders') return ok({ list: v.algos.map((a) => this.exitRow(a, 'live')) });
    if (op === 'trade/history-orders') return ok({ list: x.all.filter((o) => o.spot === spot && o.state !== 'open' && o.upd <= v.at).slice(-100).reverse().map((o) => this.row(o, spot)) });
    if (op === 'trade/fills') return ok({ list: v.fills.filter((f) => f.order.spot === spot).slice(-100).reverse().map((f) => ({ ...this.fillRow(f), ...(this.does.namesFills ? {} : { clientOid: undefined }) })) });
    if (op === 'trade/order-info') {
      const o = x.look(q.orderId ? { id: q.orderId } : { cid: q.clientOid });
      if (o) return ok(this.row(o, o.spot));
      return this.does.missing === 'code' ? bad('gone') : this.does.missing === 'empty' ? ok(null) : { code: '40109', msg: 'The data of the order cannot be found, please confirm the order number', data: null };
    }
    throw new Error(`Bitget was asked ${method} ${op}`);
  }

  private row = (o: Ord, spot: boolean): Row => ({
    orderId: o.id, clientOid: o.cid, symbol: 'BTCUSDT', category: spot ? 'SPOT' : 'USDT-FUTURES', side: o.buy ? 'buy' : 'sell', orderType: 'limit', price: s(o.price), qty: s(o.size), cumExecQty: s(o.filled), avgPrice: s(avgOf(o, this.x.fills)),
    orderStatus: o.state === 'open' ? (o.filled ? 'partially_filled' : 'new') : o.state === 'filled' ? 'filled' : 'cancelled', timeInForce: { Gtc: 'gtc', Alo: 'post_only', Ioc: 'ioc' }[o.tif],
    ...(spot ? {} : { posSide: this.x.nature.hedge ? o.side : 'net', reduceOnly: !this.x.nature.hedge && o.reduce ? 'yes' : 'no' }), createdTime: s(o.at), updatedTime: s(o.upd), ...(o.state === 'canceled' ? { cancelReason: o.why === 'user' ? 'normal_cancel' : `${o.why}_cancel` } : {}),
  });
  private fillRow = (f: Fill): Row => ({ execId: f.id, orderId: f.order.id, clientOid: f.order.cid, symbol: 'BTCUSDT', category: f.order.spot ? 'SPOT' : 'USDT-FUTURES', side: f.order.buy ? 'buy' : 'sell', execPrice: s(f.price), execQty: s(f.qty), execTime: s(f.at), execPnl: s(f.pnl), tradeScope: f.maker ? 'maker' : 'taker', tradeSide: this.x.nature.hedge ? (f.order.reduce ? 'close' : 'open') : f.order.buy ? 'buy_single' : 'sell_single', feeDetail: [{ feeCoin: 'USDT', fee: '0' }] });
  private exitRow = (a: Algo, status: string): Row => ({
    orderId: a.id, clientOid: a.cid, symbol: 'BTCUSDT', category: 'USDT-FUTURES', posSide: a.side, side: a.buy ? 'buy' : 'sell', status, tpslMode: isWhole(a) ? 'full' : 'partial', qty: isWhole(a) ? '' : s((a.tp ?? a.sl)!.size),
    takeProfit: a.tp ? s(a.tp.trigger) : '', tpOrderType: a.tp?.price ? 'limit' : 'market', tpLimitPrice: a.tp?.price ? s(a.tp.price) : '', stopLoss: a.sl ? s(a.sl.trigger) : '', slOrderType: a.sl?.price ? 'limit' : 'market', slLimitPrice: a.sl?.price ? s(a.sl.price) : '', createdTime: s(a.at),
  });
  private posRow = (side: Side): Row => ((p) => ({ symbol: 'BTCUSDT', posSide: side, holdMode: this.x.nature.hedge ? 'hedge_mode' : 'one_way_mode', size: s(p.size), avgPrice: s(p.avg), markPrice: s(this.x.mark), unrealisedPnl: s(this.x.made(side)), marginSize: '10', leverage: '10', marginMode: 'crossed', liqPrice: s(this.x.liq[side]) }))(this.x.pos[side]);
  private account = (): Row => ((free) => ({ totalEquity: '100000', imr: '0', coin: (['BTC', 'USDT'] as const).map((coin) => ({ coin, balance: s(this.x.owned[coin]), available: s(free[coin]), usdValue: s(this.x.owned[coin] * (coin === 'BTC' ? this.x.mark : 1)) })) }))(this.x.free());

  order(o: Ord, f?: Fill) {
    const order = { action: 'update', arg: { topic: 'order' }, data: [this.row(o, o.spot)] };
    this.news(order, ...(f ? [{ action: 'update', arg: { topic: 'fill' }, data: [this.fillRow(f)] }] : []));
  }
  position(side: Side) {
    if (!this.quiet) this.news({ action: 'update', arg: { topic: 'position' }, data: [this.posRow(side)] });
  }
  algo(a: Algo, how: 'on' | 'off' | 'fired') {
    this.news({ action: 'update', arg: { topic: 'strategy-order' }, data: [this.exitRow(a, how === 'on' ? 'live' : how === 'off' ? 'cancelled' : 'executed')] });
  }
  wallet() {
    this.news({ action: 'update', arg: { topic: 'account' }, data: [this.account()] });
  }
}

/** Coins in one contract of the pretend BTC_USDT. */
export const Q = 0.0001;

/** What BTC is set to on Gate, position or none: not the 10 that would be guessed. */
export const GEAR = 40;

export class Gate extends Words implements Dialect {
  readonly orders = /"channel":"(futures|spot)\.order_/;
  private labels: Record<Why, [string, string]> = { chance: ['CHANCE', 'refused by chance'], gone: ['ORDER_NOT_FOUND', 'Order not found'], reduce: ['REDUCE_ONLY_FAIL', 'nothing to reduce'], past: ['INVALID_PRICE', 'past'], taken: ['DUPLICATE_TEXT', 'taken'], cross: ['ORDER_POC_IMMEDIATE', 'would cross'], mode: ['POSITION_DUAL_MODE', 'position mode'], poor: ['BALANCE_NOT_ENOUGH', 'Not enough balance'], state: ['INVALID_PARAM', 'state'], position: ['POSITION_EMPTY', 'no position'] };
  /** What a move that would cross does, and how long a name is good for once a futures order is over (its page says 60 s, a note in its changes 30 minutes). */
  private does = { crossed: this.x.random() < 0.5 ? ('refuse' as const) : ('cancel' as const) };

  line = (url: string) => (/fx-ws/.test(url) ? 'user' : 'spot');

  heard(k: Sock, text: string) {
    const m = JSON.parse(text);
    const [kind, op] = m.channel.split('.');
    if (op === 'login') return this.net.tell(k, { header: { status: '200', channel: m.channel }, data: { result: { uid: '7' } } });
    if (op === 'ping') return this.net.tell(k, { channel: `${kind}.pong` });
    if (m.event === 'subscribe') return void (k.hears = true);
    const { req_id, req_param } = m.payload;
    const r = this.one(op.replace('order_', ''), req_param, kind === 'spot');
    // That it took the request, then how it went.
    if (!r.no) this.net.tell(k, { request_id: req_id, ack: true, header: { status: '200', channel: m.channel }, data: { result: { req_id } } });
    this.net.tell(k, { request_id: req_id, ack: false, header: { status: r.no ? '400' : '200', channel: m.channel }, data: r.no ? { errs: { label: this.labels[r.no][0], message: this.labels[r.no][1] } } : { result: {} } });
  }

  /** An order by Gate's id or the text it was sent with. */
  private by = (id: unknown) => (/^t-/.test(s(id)) ? { cid: s(id) } : { id: s(id) });

  private one(op: string, p: any, spot: boolean): { no: Why | null; o?: Ord } {
    if (op === 'cancel') return { no: this.x.cancel(this.by(p.order_id)) };
    if (op === 'amend') {
      // The size with what has filled; at or under that, the order goes.
      const size = spot ? p.amount : p.size;
      return { no: this.x.amend(this.by(p.order_id), n(p.price), size === undefined ? undefined : spot ? n(size) : q8(Math.abs(n(size)) * Q), this.does.crossed) };
    }
    const buy = spot ? p.side === 'buy' : n(p.size) > 0;
    const market = !(n(p.price) > 0);
    const tif = ({ gtc: 'Gtc', poc: 'Alo', ioc: 'Ioc' } as const)[(p.tif ?? p.time_in_force) as 'gtc'];
    const r = this.x.place({ cid: p.text, spot, buy, reduce: !!p.reduce_only, price: market ? r1(this.x.mark * (buy ? 1.1 : 0.9)) : n(p.price), size: spot ? n(p.amount) : q8(Math.abs(n(p.size)) * Q), tif, hedged: this.x.nature.hedge }, 'refuse');
    return 'no' in r ? { no: r.no } : { no: null, o: r.o };
  }

  attach() {}

  /** A TP / SL or a stop: set off by the price rising to its trigger (rule 1) or falling to it, and one of each for all of a side's position. */
  private put({ initial: i, trigger: t, order_type: kind }: any): { no: Why | null; id?: string } {
    const { x } = this;
    const lots = n(i.size);
    const whole = !!i.close || !!i.auto_size;
    const side: Side = (whole ? /close-long/.test(kind) : lots > 0 !== !!i.reduce_only) ? 'long' : 'short';
    const right = i.contract === 'BTC_USDT' && /^t-\w{1,28}$/.test(i.text) && whole === (lots === 0) && (!whole || (x.nature.hedge ? i.auto_size === `close_${side}` && !i.close : !!i.close && !i.auto_size)) && [1, 2].includes(t.rule) && n(t.price) > 0 && i.tif === (n(i.price) > 0 ? 'gtc' : 'ioc');
    if (!right || (whole && kind !== `close-${side}-position`)) throw new Error(`Gate was asked for a stop as ${JSON.stringify([i, t, kind])}`);
    if (x.all.some((o) => o.cid === i.text) || x.stops.some((a) => a.cid === i.text)) throw new Error(`the id ${i.text} was sent twice`);
    const buy = whole ? side === 'short' : lots > 0;
    const leg = { trigger: n(t.price), price: n(i.price), size: q8(Math.abs(lots) * Q) };
    const tp = (t.rule === 1) !== buy;
    const r = x.algoOn({ cid: i.text, side, buy, reduce: whole || !!i.reduce_only, tp: tp ? leg : null, sl: tp ? null : leg }, 'leg');
    return 'no' in r ? { no: r.no } : { no: null, id: r.a.id };
  }
  private stop(method: string, id: string, b: any): Why | null {
    const a = this.x.algos.get(id);
    if (method === 'DELETE') return this.x.algoCancel(id);
    const to = { trigger: n(b.trigger_price), price: n(b.price) };
    // One of the whole position says so again, or Gate takes it for one of no size.
    if (a && isWhole(a) !== (this.x.nature.hedge ? b.auto_size === `close_${a.side}` : !!b.close)) throw new Error(`Gate was asked to move a stop as ${JSON.stringify(b)}`);
    return this.x.algoChange(id, a?.tp ? { tp: to } : { sl: to });
  }
  private stopRow = (a: Algo): Row => {
    const leg = (a.tp ?? a.sl)!;
    const whole = isWhole(a);
    const { hedge } = this.x.nature;
    return {
      id: `#${a.id}`, user: 7, status: 'open', create_time: a.at / 1000, order_type: a.reduce ? `${whole ? '' : 'plan-'}close-${a.side}-position` : '',
      initial: { contract: 'BTC_USDT', size: this.lots(leg.size, a.buy), price: s(leg.price), tif: leg.price ? 'gtc' : 'ioc', text: a.cid, reduce_only: a.reduce, close: whole && !hedge, auto_size: whole && hedge ? `close_${a.side}` : '' },
      trigger: { strategy_type: 0, price_type: 0, price: s(leg.trigger), rule: !!a.tp !== a.buy ? 1 : 2 },
    };
  };

  rest(method: string, path: string, q: Record<string, string>, b: any): unknown {
    const { x } = this;
    const bad = (why: Why) => ({ label: this.labels[why][0], message: this.labels[why][1] });
    // The same of a TP / SL and a stop, which has words of its own for some.
    const not = (why: Why) => (why === 'gone' ? { label: 'AUTO_ORDER_NOT_FOUND', message: 'order not found' } : why === 'taken' ? { label: 'AUTO_USER_EXIST_POSITION_ORDER', message: 'user exist close position order' } : why === 'past' ? { label: 'AUTO_TRIGGER_PRICE_LESS_LAST', message: 'invalid argument: Trigger.Price must < last_price' } : bad(why));
    const spot = path.startsWith('/api/v4/spot');
    const op = path.replace(/^\/api\/v4\/(spot|futures\/usdt)\//, '');
    const row = (o: Ord) => (spot ? this.spotRow(o) : this.row(o));
    const id = /^orders\/(.+)$/.exec(op)?.[1];
    const stop = /^price_orders\/(?:amend\/)?(\d+)$/.exec(op)?.[1];
    if (stop) {
      const no = this.stop(method, stop, b);
      if (no) return not(no);
      // Its docs do not say whether one moved keeps its number: it may, or not.
      return { id: `#${method === 'PUT' && x.random() < 0.5 ? x.algoAnew(stop) : stop}` };
    }
    if (method === 'POST' && op === 'price_orders') return ((r) => (r.no ? not(r.no) : { id: `#${r.id}` }))(this.put(b));
    if (method === 'POST' && op === 'orders') return ((r) => (r.no ? bad(r.no) : row(r.o!)))(this.one('place', b, spot));
    if (id && (method === 'DELETE' || method === 'PUT' || method === 'PATCH')) return ((r) => (r.no ? bad(r.no) : {}))(this.one(method === 'DELETE' ? 'cancel' : 'amend', { ...b, order_id: id }, spot));
    if (method !== 'GET') throw new Error(`Gate was asked ${method} ${op}`);
    const v = x.view();
    const forgotten = (o: Ord) => o.state === 'canceled' && !o.filled && x.clock.now - o.upd > 600_000;
    if (id) {
      if (spot && !q.currency_pair) return { label: 'MISSING_REQUIRED_PARAM', message: 'currency_pair' };
      const by = this.by(id);
      const o = x.look(by);
      // By its text while it is open and, on futures, a minute after; by Gate's own id later too.
      if (!o || o.spot !== spot || forgotten(o) || ('cid' in by && o.state !== 'open' && (spot || x.clock.now - o.upd > 60_000))) return bad('gone');
      return row(o);
    }
    if (op === 'orders') return q.status === 'open' ? v.orders.filter((o) => !o.spot).slice(-100).reverse().map(row) : x.all.filter((o) => o.spot === spot && o.state !== 'open' && o.upd <= v.at && !forgotten(o)).sort((a, z) => z.upd - a.upd).slice(0, n(q.limit ?? 100)).map(row);
    if (op === 'my_trades') return v.fills.filter((f) => f.order.spot === spot).slice(-n(q.limit ?? 100)).reverse().map((f) => (spot ? this.spotFill(f) : this.fillRow(f)));
    if (op === 'account_book') return v.fills.filter((f) => !f.order.spot && f.pnl).slice(-n(q.limit ?? 100)).reverse().map((f) => ({ type: 'pnl', contract: 'BTC_USDT', trade_id: f.id, text: `BTC_USDT:${f.order.id}`, change: s(f.pnl) }));
    if (op === 'price_orders') return v.algos.slice(n(q.offset ?? 0)).slice(0, n(q.limit ?? 100)).map(this.stopRow);
    if (op === 'accounts') return spot ? ((free) => (['BTC', 'USDT'] as const).map((currency) => ({ currency, available: s(free[currency]), locked: s(q8(v.owned[currency] - free[currency])) })))(x.free(v)) : { user: 7, total: '100000', unrealised_pnl: '0', position_margin: '0', order_margin: '0', available: '100000', position_mode: x.nature.hedge ? 'dual' : 'single' };
    if (op === 'positions') return SIDES.filter((k) => v.pos[k].size > 0).map((k) => ({ contract: 'BTC_USDT', mode: x.nature.hedge ? `dual_${k}` : 'single', size: this.lots(v.pos[k].size, k === 'long'), margin: '10', leverage: '0', cross_leverage_limit: s(GEAR), entry_price: s(v.pos[k].avg), value: s(v.pos[k].size * x.mark), mark_price: s(x.mark), unrealised_pnl: s(x.made(k, v.pos[k])), liq_price: s(x.liq[k]) }));
    // One market's, held or not, says its leverage; each mode of holding has its own route.
    const one = /^(dual_comp\/)?positions\/BTC_USDT$/.exec(op);
    if (one && !!one[1] !== x.nature.hedge) return { label: 'POSITION_DUAL_MODE', message: 'of the other mode' };
    if (one) return ((r) => (one[1] ? [r, r] : r))({ contract: 'BTC_USDT', size: 0, leverage: '0', cross_leverage_limit: s(GEAR) });
    if (op === 'tickers') return [{ highest_bid: s(x.bid), lowest_ask: s(x.ask) }];
    if (op === 'open_orders') return ((list) => (list.length ? [{ currency_pair: 'BTC_USDT', total: list.length, orders: list }] : []))(v.orders.filter((o) => o.spot).map(row));
    throw new Error(`Gate was asked ${method} ${op}`);
  }

  private lots = (coins: number, buy: boolean): number => Math.round(coins / Q) * (buy ? 1 : -1);
  private row = (o: Ord): Row => ({
    id: n(o.id), id_string: o.id, contract: 'BTC_USDT', text: o.cid, size: this.lots(o.size, o.buy), left: this.lots(q8(o.size - o.filled), o.buy), price: s(o.price), fill_price: s(avgOf(o, this.x.fills)), tif: { Gtc: 'gtc', Alo: 'poc', Ioc: 'ioc' }[o.tif], is_reduce_only: o.reduce, is_close: false,
    status: o.state === 'open' ? 'open' : 'finished', ...(o.state === 'open' ? {} : { finish_as: o.state === 'filled' ? 'filled' : o.why === 'reduce' ? 'reduce_only' : o.why === 'ioc' ? 'ioc' : 'cancelled', finish_time: o.upd / 1000 }), create_time: o.at / 1000, update_time: o.upd / 1000,
  });
  private spotRow = (o: Ord): Row => ({
    id: o.id, text: o.cid, currency_pair: 'BTC_USDT', type: 'limit', account: 'spot', side: o.buy ? 'buy' : 'sell', amount: s(o.size), price: s(o.price), time_in_force: { Gtc: 'gtc', Alo: 'poc', Ioc: 'ioc' }[o.tif], left: s(q8(o.size - o.filled)), filled_amount: s(o.filled), avg_deal_price: s(avgOf(o, this.x.fills)),
    status: o.state === 'open' ? 'open' : o.state === 'filled' ? 'closed' : 'cancelled', finish_as: o.state === 'open' ? 'open' : o.state === 'filled' ? 'filled' : o.why === 'ioc' ? 'ioc' : 'cancelled', create_time_ms: o.at, update_time_ms: o.upd,
  });
  private fillRow = (f: Fill): Row => ({ id: n(f.id), contract: 'BTC_USDT', order_id: f.order.id, size: this.lots(f.qty, f.order.buy), close_size: f.pnl ? this.lots(f.qty, f.order.buy) : 0, price: s(f.price), role: f.maker ? 'maker' : 'taker', text: f.order.cid, fee: '0', create_time_ms: f.at });
  private spotFill = (f: Fill): Row => ({ id: f.id, currency_pair: 'BTC_USDT', order_id: f.order.id, side: f.order.buy ? 'buy' : 'sell', role: f.maker ? 'maker' : 'taker', amount: s(f.qty), price: s(f.price), fee: '0', fee_currency: 'USDT', text: f.order.cid, create_time_ms: s(f.at) });

  order(o: Ord, f?: Fill) {
    if (o.spot) {
      const event = o.state !== 'open' ? 'finish' : o.filled ? 'update' : 'put';
      this.tell('spot', { channel: 'spot.orders', event: 'update', result: [{ ...this.spotRow(o), event }] }, ...(f ? [{ channel: 'spot.usertrades', event: 'update', result: [this.spotFill(f)] }] : []));
    } else this.tell('user', { channel: 'futures.orders', event: 'update', result: [this.row(o)] }, ...(f ? [{ channel: 'futures.usertrades', event: 'update', result: [this.fillRow(f)] }] : []));
  }
  private tell(line: string, ...list: unknown[]) {
    if (list.length > 1 && this.x.random() < 0.5) list.reverse();
    for (const m of list) this.net.news(line, m);
  }
  position(side: Side) {
    this.tell('user', { channel: 'futures.positions', event: 'update', result: [{ contract: 'BTC_USDT', mode: this.x.nature.hedge ? `dual_${side}` : 'single', size: this.lots(this.x.nature.hedge ? this.x.pos[side].size : this.x.pos.long.size || -this.x.pos.short.size, !this.x.nature.hedge || side === 'long') }] });
  }
  /** That one changed, and not to what. */
  algo(a: Algo, how: 'on' | 'off' | 'fired') {
    this.tell('user', { channel: 'futures.autoorders', event: 'update', result: [{ id: `#${a.id}`, status: how === 'on' ? 'open' : 'finished' }] });
  }
  wallet() {
    const free = this.x.free();
    this.tell('spot', { channel: 'spot.balances', event: 'update', result: (['BTC', 'USDT'] as const).map((currency) => ({ currency, available: s(free[currency]), freeze: s(q8(this.x.owned[currency] - free[currency])) })) });
  }
}

/** Who each action must be for there: anything else in it, and it is signed by nobody. */
const HL_KEYS: Record<string, string> = { order: 'type,orders,grouping', cancel: 'type,cancels', cancelByCloid: 'type,cancels', modify: 'type,oid,order' };

export class Hyperliquid extends Words implements Dialect {
  readonly orders = /"type":"action"/;
  override named = (_: string, text: string): string => text;
  override astray = (): boolean => false;
  private does = {
    /** A post-only move that would trade: the order stays, or is gone already. */
    crossed: this.x.random() < 0.5 ? ('refuse' as const) : ('cancel' as const),
    /** A second TP or SL for the whole position: refused, or the first goes, or both stand. */
    second: (['refuse', 'instead', 'both'] as const)[Math.floor(this.x.random() * 3)]!,
    /** What a move is answered with. */
    says: this.x.random() < 0.5,
    unified: this.x.random() < 0.5,
  };
  private follows = new WeakMap<Sock, Set<string>>();
  private no: Record<Why, string> = {
    chance: 'refused by chance', gone: 'Order was never placed, already canceled, or filled. asset=0', reduce: 'Reduce only order would increase position. asset=0', past: 'Invalid TP/SL price. asset=0', taken: 'A TP/SL order of this kind is there already. asset=0',
    cross: 'Post only order would have immediately matched, bbo was 45000@45001. asset=0', mode: '', poor: 'Insufficient margin to place order. asset=0', state: '', position: 'Reduce only order would increase position. asset=0',
  };

  constructor(...of: ConstructorParameters<typeof Words>) {
    super(...of);
    // Its ids are numbers a number holds.
    let n = 70_000_000_000;
    this.x.id = () => s(++n);
  }

  line = () => 'user';

  heard(k: Sock, text: string) {
    const m = JSON.parse(text);
    const tell = (channel: string, data: unknown) => this.net.tell(k, { channel, data });
    if (m.method === 'ping') return this.net.tell(k, { channel: 'pong' });
    const on = this.follows.get(k) ?? new Set();
    this.follows.set(k, on);
    if (m.method === 'unsubscribe') return void on.delete(JSON.stringify(m.subscription));
    if (m.method === 'subscribe') {
      if (on.has(JSON.stringify(m.subscription))) throw new Error(`followed twice: ${text}`);
      on.add(JSON.stringify(m.subscription));
      k.hears = true;
      tell('subscriptionResponse', m);
      const { type } = m.subscription;
      if (type === 'userFills') tell(type, { user: '0xAbC', isSnapshot: true, fills: this.x.view().fills.map(this.fillRow).reverse() });
      const whole = () => {
        if (k.readyState !== 1 || k.dead) return;
        const [channel, data] = this.list(type);
        tell(channel, data);
        this.net.clock.set(whole, 4_000 + this.x.random() * 1_500);
      };
      if (/^(clearinghouseState|openOrders|spotState)$/.test(type)) whole();
      return;
    }
    const { type, payload } = m.request;
    const answer = (data: any) => this.net.tell(k, `{"channel":"post","data":${JSON.stringify({ id: m.id, response: { type, payload: data } })}}`);
    if (type === 'info') return answer({ type: payload.type, data: this.info(payload) });
    answer(this.act(payload));
  }

  rest(method: string, path: string, _: Record<string, string>, b: any): unknown {
    if (method !== 'POST' || !/^\/(info|exchange)$/.test(path)) throw new Error(`Hyperliquid was asked ${method} ${path}`);
    return path === '/info' ? this.info(b) : this.act(b);
  }

  // ---- what is done ----

  private nonce = 0;
  private act({ action, nonce, signature, vaultAddress }: any): unknown {
    if (!signature || vaultAddress !== null || Object.keys(action).join() !== HL_KEYS[action.type]) throw new Error(`Hyperliquid was sent ${JSON.stringify(action)}`);
    if (nonce === this.nonce) throw new Error('a nonce was used twice');
    this.nonce = nonce;
    const ok = (type: string, statuses: unknown[]) => ({ status: 'ok', response: { type, data: { statuses } } });
    const over = (why: Why | null) => (why ? { error: this.no[why] } : 'success');
    if (action.type === 'cancel') return ok('cancel', action.cancels.map((c: any) => over(this.off({ id: s(c.o) }))));
    if (action.type === 'cancelByCloid') return ok('cancel', action.cancels.map((c: any) => over(this.off({ cid: c.cloid }))));
    if (action.type === 'modify') return this.modify(action.oid, action.order);
    const { orders, grouping } = action;
    orders.forEach(this.right);
    // One refused as it is looked at is an answer for them all.
    if (this.x.no()) return this.x.random() < 0.5 ? ok('order', [{ error: this.no.chance }]) : { status: 'err', response: this.no.chance };
    return ok('order', this.x.sure(() => (grouping === 'normalTpsl' ? this.entry(orders) : orders.map((o: any) => (o.t.trigger ? this.stop(o, grouping === 'positionTpsl') : this.limit(o))))));
  }

  /** Five figures, no more decimals than the coin takes, and nothing over in how it is written. */
  private right = (o: any): void => {
    const plain = (v: string) => v === s(n(v)) && n(v) > 0;
    const price = (v: string) => plain(v) && (Number.isInteger(n(v)) || v.replace('.', '').replace(/^0+/, '').length <= 5);
    const keys = Object.keys(o).join();
    if (!/^a,b,p,s,r,t(,c)?$/.test(keys) || o.a !== 0 || !price(o.p) || !plain(o.s) || (o.t.trigger && !price(o.t.trigger.triggerPx)) || (o.c && !/^0x7d0a[0-9a-f]{28}$/.test(o.c))) throw new Error(`Hyperliquid was sent an order as ${JSON.stringify(o)}`);
    if (o.c && (this.x.all.some((x) => x.cid === o.c) || this.x.stops.some((a) => a.cid === o.c)) && !this.moving) throw new Error(`the id ${o.c} was sent twice`);
  };
  private moving = false;

  private limit(o: any, tp = 0, sl = 0): unknown {
    if (o.t.limit.tif === 'Ioc' && (o.b ? n(o.p) < this.x.ask : n(o.p) > this.x.bid)) return { error: 'Order could not immediately match against any resting orders. asset=0' };
    const r = this.x.place({ cid: o.c, spot: false, buy: o.b, reduce: o.r, price: n(o.p), size: n(o.s), tif: o.t.limit.tif, tp, sl, hedged: false }, 'refuse');
    if ('no' in r) return { error: this.no[r.no] };
    const { filled, id, state } = r.o;
    return filled || state !== 'open' ? { filled: { totalSz: s(filled), avgPx: s(avgOf(r.o, this.x.fills)), oid: n(id) } } : { resting: { oid: n(id), ...(o.c ? { cloid: o.c } : {}) } };
  }

  /** An entry's TP / SL wait for all of it to fill, each an order with its own name. */
  private entry([o, ...exits]: any[]): unknown[] {
    const at = (kind: string) => exits.find((e) => e.t.trigger.tpsl === kind);
    const [tp, sl] = [at('tp'), at('sl')];
    if (exits.some((e) => !e.r || e.b === o.b || e.s !== o.s)) throw new Error('an exit that does not close its entry');
    for (const [which, e] of [['tp', tp], ['sl', sl]] as const) if (e && this.x.past(e.b, which, n(e.t.trigger.triggerPx))) return [{ error: this.no.past }];
    this.kids.set(o.c, { tp: tp?.c ?? '', sl: sl?.c ?? '' });
    const first: any = this.limit(o, n(tp?.t.trigger.triggerPx ?? 0), n(sl?.t.trigger.triggerPx ?? 0));
    return [first, ...exits.map(() => (first.error ? { error: this.no.chance } : first.filled ? 'waitingForTrigger' : 'waitingForFill'))];
  }
  private kids = new Map<string, { tp: string; sl: string }>();
  attach(side: Side, tp: number, sl: number, size: number, cid: string) {
    const kids = this.kids.get(cid)!;
    const buy = side === 'short';
    const leg = (trigger: number): Leg => ({ trigger, price: 0, size });
    if (tp) this.x.algoOn({ cid: kids.tp, side, buy, reduce: true, tp: leg(tp), sl: null });
    if (sl) this.x.algoOn({ cid: kids.sl, side, buy, reduce: true, tp: null, sl: leg(sl) });
  }

  private stop(o: any, whole: boolean): unknown {
    const { x } = this;
    const { isMarket, triggerPx, tpsl } = o.t.trigger;
    const side: Side = o.b !== o.r ? 'long' : 'short';
    const leg: Leg = { trigger: n(triggerPx), price: isMarket ? 0 : n(o.p), size: whole ? 0 : n(o.s) };
    if (whole && n(o.s) !== x.pos[side].size && !x.nature.lose && x.pos[side].size) throw new Error(`the whole position's stop for ${o.s} of ${x.pos[side].size}`);
    const old = whole && [...x.algos.values()].find((a) => a.reduce && a.side === side && a[tpsl as 'tp'] && isWhole(a));
    const r = x.algoOn({ cid: o.c, side, buy: o.b, reduce: o.r, tp: null, sl: null, [tpsl]: leg }, whole && this.does.second === 'refuse' ? 'leg' : undefined);
    if ('no' in r) return { error: this.no[r.no] };
    if (old && this.does.second === 'instead') x.algoCancel(old.id);
    return { resting: { oid: n(r.a.id) } };
  }

  private off(by: { id?: string; cid?: string }): Why | null {
    const a = [...this.x.algos.values()].find((a) => (by.id ? a.id === by.id : a.cid === by.cid));
    return a ? this.x.algoCancel(a.id) : this.x.cancel(by);
  }

  /** Another in its place under the same name, which is post only whatever it was. */
  private modify(oid: number | string, o: any): unknown {
    const { x } = this;
    const by = typeof oid === 'string' ? { cid: oid } : { id: s(oid) };
    const old = x.find(by);
    this.moving = true;
    this.right(o);
    this.moving = false;
    const refused = (no: string) => (this.does.says ? { status: 'ok', response: { type: 'order', data: { statuses: [{ error: no }] } } } : { status: 'err', response: no });
    if (o.t.trigger || [...x.algos.values()].some((a) => a.id === by.id || a.cid === by.cid)) return refused('Cannot modify to or from a trigger order');
    if (o.t.limit.tif === 'Ioc' || (old && (o.b !== old.buy || o.r !== old.reduce || (old.cid && o.c !== old.cid)))) throw new Error(`Hyperliquid was asked to move an order as ${JSON.stringify(o)}`);
    // Those near the price are taken off and put on again; one with a TP / SL of its own is not.
    if (old && (old.tp || old.sl)) (old.root ?? old).unheard = Math.max((old.root ?? old).unheard ?? 0, q8(n(o.s) - (old.size - old.filled)));
    this.both = [];
    const no = x.anew(by, n(o.p), n(o.s), this.does.crossed);
    const list = this.both;
    this.both = null;
    if (list.length) this.send(list);
    if (no) return refused(no === 'gone' ? 'Cannot modify canceled or filled order' : this.no[no]);
    return this.does.says ? { status: 'ok', response: { type: 'order', data: { statuses: [{ resting: { oid: n(x.find({ cid: o.c })?.id ?? 0) } }] } } } : { status: 'ok', response: { type: 'default' } };
  }

  // ---- what is asked ----

  private info(b: any): unknown {
    const { x } = this;
    if (b.user !== undefined && b.user !== '0xabc') throw new Error(`asked of ${b.user}`);
    const v = x.view();
    if (b.type === 'exchangeStatus') return { time: x.clock.now, specialStatuses: null };
    if (b.type === 'l2Book') return { coin: 'BTC', time: x.clock.now, levels: [[{ px: s(x.bid), sz: '1', n: 1 }], [{ px: s(x.ask), sz: '1', n: 1 }]] };
    if (b.type === 'userAbstraction') return this.does.unified ? 'unifiedAccount' : 'disabled';
    if (b.type === 'clearinghouseState') return this.standing(v);
    if (b.type === 'spotClearinghouseState') return this.dollars(v);
    if (b.type === 'frontendOpenOrders') return this.open(v);
    if (b.type === 'userFillsByTime') return v.fills.filter((f) => f.at >= b.startTime).slice(0, 2000).map(this.fillRow);
    if (b.type === 'activeAssetData') return { user: b.user, coin: b.coin, leverage: { type: 'cross', value: 10 }, maxTradeSzs: ['20', '20'] };
    if (b.type !== 'orderStatus') throw new Error(`Hyperliquid was asked ${JSON.stringify(b)}`);
    // The latest by that name.
    const by = typeof b.oid === 'string' ? { cid: b.oid as string } : { id: s(b.oid) };
    const stop = [...v.algos, ...x.stops.filter((a) => a.at <= v.at)].find((a) => (by.id ? a.id === by.id : a.cid === by.cid));
    if (stop && v.algos.includes(stop)) return { status: 'order', order: { order: this.stopRow(stop), status: 'open', statusTimestamp: stop.at } };
    const o = by.id ? x.look(by) : (v.orders.find((o) => o.cid === by.cid) ?? [...x.all].reverse().find((o) => o.cid === by.cid && o.at <= v.at && o.state !== 'open'));
    if (o) return { status: 'order', order: { order: this.row(o), status: this.how(o), statusTimestamp: o.upd } };
    return stop ? { status: 'order', order: { order: this.stopRow(stop), status: 'reduceOnlyCanceled', statusTimestamp: x.clock.now } } : { status: 'unknownOid' };
  }

  private how = (o: Ord): string => (o.state !== 'canceled' ? o.state : ({ cross: 'badAloPxRejected', ioc: 'canceled', reduce: 'reduceOnlyCanceled', moved: 'canceled', user: 'canceled', '': 'canceled' } as const)[o.why]);
  /** An order as `orderUpdates` has it: bare. */
  private bare = (o: Ord): Row => ({ coin: 'BTC', side: o.buy ? 'B' : 'A', limitPx: s(o.price), sz: s(q8(o.size - o.filled)), oid: n(o.id), timestamp: o.at, origSz: s(o.size), ...(o.cid ? { cloid: o.cid } : {}) });
  private row = (o: Ord): Row => ({ ...this.bare(o), cloid: o.cid || null, triggerCondition: 'N/A', isTrigger: false, triggerPx: '0.0', children: o.tp || o.sl ? [{}] : [], isPositionTpsl: false, reduceOnly: o.reduce, orderType: o.from ? (o.from.which === 'tp' ? 'Take Profit Limit' : 'Stop Limit') : 'Limit', tif: o.tif });
  private stopRow = (a: Algo): Row => {
    const [which, leg] = this.legOf(a);
    const rises = this.rises(a, which);
    return { ...this.bareStop(a), cloid: a.cid || null, triggerCondition: `Price ${rises ? 'above' : 'below'} ${leg.trigger}`, isTrigger: true, triggerPx: s(leg.trigger), children: [], isPositionTpsl: isWhole(a), reduceOnly: a.reduce, orderType: `${which === 'tp' ? 'Take Profit' : 'Stop'} ${leg.price ? 'Limit' : 'Market'}`, tif: null };
  };
  private bareStop = (a: Algo): Row => {
    const leg = this.legOf(a)[1];
    return { coin: 'BTC', side: a.buy ? 'B' : 'A', limitPx: s(leg.price || Math.round(leg.trigger * (a.buy ? 1.1 : 0.9))), sz: s(leg.size), oid: n(a.id), timestamp: a.at, origSz: s(leg.size), ...(a.cid ? { cloid: a.cid } : {}) };
  };
  private fillRow = (f: Fill): Row => ({ coin: 'BTC', px: s(f.price), sz: s(f.qty), side: f.order.buy ? 'B' : 'A', time: f.at, startPosition: '0', dir: 'Open Long', closedPnl: s(f.pnl), hash: '0x', oid: n(f.order.id), crossed: !f.maker, fee: '0', tid: n(f.id), feeToken: 'USDC', ...(f.order.cid ? { cloid: f.order.cid } : {}) });

  private open = (v: View): Row[] => [...v.orders.map(this.row), ...v.algos.map(this.stopRow)];
  private dollars = (_: View): Row => ({ balances: [{ coin: 'USDC', token: 0, total: '100000.0', hold: '0.0', entryNtl: '0' }, { coin: 'HYPE', token: 150, total: '3', hold: '0', entryNtl: '1' }] });
  private standing = (v: View): Row => {
    const sums = { accountValue: '100000', totalNtlPos: '0', totalRawUsd: '100000', totalMarginUsed: '0' };
    const one = (side: Side) => ({ type: 'oneWay', position: { coin: 'BTC', szi: s(side === 'long' ? v.pos[side].size : -v.pos[side].size), leverage: { type: 'cross', value: 10 }, entryPx: s(v.pos[side].avg), positionValue: s(v.pos[side].size * this.x.mark), unrealizedPnl: s(this.x.made(side, v.pos[side])), returnOnEquity: '0', liquidationPx: this.x.liq[side] ? s(this.x.liq[side]) : null, marginUsed: '10', maxLeverage: 40, cumFunding: { allTime: '1', sinceOpen: '0.5', sinceChange: '0' } } });
    return { marginSummary: sums, crossMarginSummary: sums, crossMaintenanceMarginUsed: '0', withdrawable: '100000', assetPositions: SIDES.filter((k) => v.pos[k].size > 0).map(one), time: v.at };
  };
  /** A list as its stream has it, every few seconds. */
  private list(type: string): [string, unknown] {
    const v = this.x.view();
    if (type === 'openOrders') return [type, { dex: '', user: '0xAbC', orders: this.open(v) }];
    if (type === 'spotState') return [type, { user: '0xAbC', spotState: this.dollars(v) }];
    return [type, { dex: '', user: '0xAbC', clearinghouseState: this.standing(v) }];
  }

  // ---- what it tells ----

  /** Those of one action, told in one message. */
  private both: unknown[] | null = null;
  private send = (list: unknown[]) => this.net.news('user', { channel: 'orderUpdates', data: list });
  private update(order: Row, status: string) {
    const one = { order, status, statusTimestamp: this.x.clock.now };
    if (this.both) this.both.push(one);
    else this.send([one]);
  }

  order(o: Ord, f?: Fill) {
    // One that goes with some of it left takes its TP / SL along.
    if (o.state === 'canceled') o.tp = o.sl = 0;
    const update = () => this.update(this.bare(o), this.how(o));
    const fill = () => f && this.net.news('user', { channel: 'userFills', data: { user: '0xAbC', fills: [this.fillRow(f)] } });
    // A fill that leaves some of it is told as a fill alone; one that fires at the market is never said to be open.
    if (f && o.state === 'open') return void fill();
    if (o.from && o.tif === 'Ioc' && o.state === 'open') return;
    if (this.x.random() < 0.5) update(), fill();
    else fill(), update();
  }
  position() {}
  wallet() {}
  algo(a: Algo, how: 'on' | 'off' | 'fired') {
    this.update(this.bareStop(a), how === 'on' ? 'open' : how === 'fired' ? 'triggered' : this.x.pos[a.side].size ? 'canceled' : 'reduceOnlyCanceled');
  }
}

/** All a transaction carries that tradoor may sign, by its kind. */
const LT_KEYS: Record<string, string> = { order: 'order', grouped: 'grouping,orders', cancel: 'market,index', cancelAll: 'cancelTif,cancelTime,cancelMarket', modify: 'market,index,base,price,trigger', leverage: 'market,fraction,marginMode' };
const LT_TYPES = ['limit', 'market', 'stop-loss', 'stop-loss-limit', 'take-profit', 'take-profit-limit'];
/** How it words what became of a transaction it had taken. */
const LT_NO: Record<Why, [number, string]> = { chance: [21199, 'refused by chance'], gone: [21709, 'order is inactive'], reduce: [21738, 'invalid reduce only direction'], past: [21706, ''], taken: [21706, ''], cross: [21706, ''], mode: [21706, ''], poor: [21739, 'not enough margin to create the order'], state: [21706, ''], position: [21738, 'invalid reduce only direction'] };
/** A stop of an entry's own that waits for it to fill. */
type Kid = { id: string; cid: string; which: 'tp' | 'sl'; trigger: number; of: Ord };

/**
 * Lighter: a transaction is taken, or not, by its form and its number; what
 * becomes of it comes a moment later, on the account's own channels. They
 * begin with all there is, in their place among the news; its REST is behind.
 */
export class Lighter extends Words implements Dialect {
  readonly orders = /jsonapi\/sendtx/;
  override named = (_: string, text: string): string => text;
  override astray = (): boolean => false;
  line = () => 'user';

  private channels = new WeakMap<Sock, Set<string>>();
  private next = 1;
  private lever = '5.00';
  private kids: Kid[] = [];
  private done = new Map<string, Row>();
  private over = new Map<string, { row: Row; at: number }>();
  private does = { wordy: this.x.random() < 0.5, wordFirst: this.x.random() < 0.5, first: this.x.random() < 0.5 };

  heard(k: Sock, text: string) {
    const m = JSON.parse(text);
    if (m.type === 'ping') return this.net.tell(k, { type: 'pong' });
    if (m.type.startsWith('jsonapi/')) {
      const { id, tx_type, tx_info, tx_types, tx_infos } = m.data;
      const txs = m.type === 'jsonapi/sendtx' ? [tx_info] : JSON.parse(tx_infos).map((t: string) => JSON.parse(t));
      if ((tx_types ? JSON.parse(tx_types) : [tx_type]).length !== txs.length) throw new Error(`Lighter was sent ${text}`);
      const { code, message, tx_hash } = this.takes(txs);
      return this.net.tell(k, code === 200 ? { type: m.type, id, data: { code, tx_hash } } : { error: { code, message }, id });
    }
    const on = this.channels.get(k) ?? new Set();
    this.channels.set(k, on);
    const [what, of] = m.channel.split('/');
    const channel = `${what}:${of}`;
    const refused = (code: number, message: string) => this.net.tell(k, { error: { code, message } });
    if (m.type === 'unsubscribe') return on.delete(channel) ? this.net.tell(k, `{"type": "unsubscribed", "channel": "${channel}"}`) : refused(30002, `Not Subscribed to : ${channel}`);
    if (/^(ticker|market_stats|order_book)$/.test(what)) {
      on.add(channel);
      // As it stands, once it is followed: the prices a line that dropped took with it.
      const size = '1.00000';
      const is = { ticker: { ticker: { s: 'BTC', a: { price: s(this.x.ask), size }, b: { price: s(this.x.bid), size } } }, market_stats: { market_stats: { symbol: 'BTC', market_id: 1, mark_price: s(this.x.mark) } } }[what as 'ticker'];
      return void (is && this.net.tell(k, { ...is, channel, type: `subscribed/${what}` }));
    }
    if (of !== '7') throw new Error(`Lighter was asked for ${m.channel}`);
    if (on.has(channel)) return refused(30003, `Already Subscribed to : ${channel}`);
    if (/orders|tx/.test(what) && m.auth !== 'pass 7') return refused(20013, `invalid auth: ${channel}`);
    on.add(channel);
    const now = this.now();
    const all = { account_all: { account: 7, positions: { 1: this.posRow(now) }, trades: { 1: now.fills.slice(-5).map((f) => this.trade(f)) } }, user_stats: { stats: this.stats }, account_all_positions: { positions: { 1: this.posRow(now) } }, account_all_orders: { account: 7, orders: this.open(now).length ? { 1: this.open(now) } : {} }, account_tx: { txs: [...this.done.values()].slice(-5) } }[what as 'account_all'];
    this.net.tell(k, { ...all, channel, type: `subscribed/${what}` });
  }

  /** What changed, to whoever follows it. */
  private tells(what: string, of: Row) {
    for (const s of this.net.socks) if (this.channels.get(s)?.has(`${what}:7`)) this.net.tell(s, { ...of, channel: `${what}:7`, type: `update/${what}` });
  }

  rest(method: string, path: string, q: Record<string, string>, b: any): unknown {
    const what = path.replace('/api/v1/', '');
    const { x } = this;
    const ok = (of: Row) => ({ code: 200, ...of });
    if (method === 'POST') return this.takes((what === 'sendTx' ? [b.tx_info] : JSON.parse(b.tx_infos)).map((t: string) => JSON.parse(t)));
    if ((q.account_index ?? (q.by === 'index' ? q.value : '7')) !== '7') throw new Error(`Lighter was asked ${path} of ${q.account_index}`);
    const v = x.view();
    if (path === '/') return { status: 200, network_id: 1 };
    if (what === 'nextNonce') return ok({ nonce: this.next });
    if (what === 'tx') return this.done.has(q.value!) ? ok(this.done.get(q.value!)!) : { code: 21500, message: 'transaction not found' };
    if (what === 'account') return ok({ accounts: [{ available_balance: '100000', collateral: '100000', total_asset_value: '100000', positions: [this.posRow(v)] }] });
    if (what === 'orderBookOrders') return ok({ bids: [{ price: s(x.bid) }], asks: [{ price: s(x.ask) }] });
    if (what === 'trades') return ok({ trades: v.fills.slice(-100).map((f) => this.trade(f)).reverse() });
    if (what === 'accountActiveOrders') return ok({ orders: this.open(v) });
    if (what === 'accountInactiveOrders') return ok({ orders: x.all.filter((o) => o.state !== 'open').slice(-100).map(this.row).reverse() });
    if (what !== 'accountOrders') throw new Error(`Lighter was asked ${method} ${path}`);
    const cid = q.client_order_indexes!;
    const was = this.over.get(cid);
    if (was && was.at <= v.at) return ok({ orders: [was.row] });
    const o = x.look({ cid });
    const stop = v.algos.find((a) => a.cid === cid) ?? x.stops.find((a) => a.cid === cid && a.at <= v.at);
    return ok({ orders: o ? [this.row(o)] : stop ? [v.algos.includes(stop) ? this.stopRow(stop) : { ...this.stopRow(stop), status: 'canceled', trigger_status: 'na' }] : [] });
  }

  // ---- what is done ----

  /** Transactions taken, all of them or none, by their numbers; carried out a moment later. */
  private takes(txs: Row[]): { code: number; message?: string; tx_hash?: string | string[] } {
    for (const { op, nonce, chain, account, apiKey, ...of } of txs) if (Object.keys(of).join() !== LT_KEYS[op] || chain !== 304 || account !== 7 || apiKey !== 128) throw new Error(`Lighter was sent ${op} ${JSON.stringify(of)}`);
    if (txs.length > 50) throw new Error('more than fifty at once');
    if (txs[0]!.nonce !== this.next || txs.some((t, i) => t.nonce !== this.next + i)) return { code: 21104, message: 'invalid nonce' };
    if (this.x.no()) return this.x.random() < 0.3 ? { code: 23000, message: 'Too Many Requests!' } : { code: LT_NO.chance[0], message: LT_NO.chance[1] };
    this.next += txs.length;
    const hashes = txs.map((t) => `hash${t.nonce}`);
    // In their order, however long the first of them takes.
    this.due = Math.max(this.due, this.net.clock.now + 20 + this.x.random() * (this.x.nature.lose ? 700 : 280));
    this.net.clock.set(() => txs.forEach((t, i) => this.carry(t, hashes[i]!)), this.due - this.net.clock.now);
    return { code: 200, tx_hash: hashes.length === 1 ? hashes[0]! : hashes };
  }
  private due = 0;

  private carry(t: Row, hash: string) {
    const word = (no: Why | null) => {
      const [code, message] = no ? LT_NO[no] : [0, ''];
      const row = { hash, type: 14, info: JSON.stringify({ ...t, ...(t.op === 'leverage' ? { InitialMarginFraction: t.fraction } : {}) }), event_info: JSON.stringify({ ae: !no ? '' : this.does.wordy ? message : JSON.stringify({ code, message }) }), status: 3, account_index: 7, nonce: t.nonce, api_key_index: 128 };
      this.done.set(hash, row);
      this.tells('account_tx', { txs: [row] });
    };
    // Nothing says which comes first; a refusal has nothing beside it.
    if (this.does.wordFirst && !['cancel', 'modify'].includes(t.op) && !this.x.nature.refuse) return word(null), void this.does_(t);
    word(this.does_(t));
  }

  private does_(t: Row): Why | null {
    const { x } = this;
    if (t.op === 'order') return this.one(t.order);
    if (t.op === 'grouped') return this.entry(t.orders);
    if (t.op === 'cancel') return this.off(t.index);
    if (t.op === 'cancelAll') return x.sure(() => ([...x.orders.values(), ...x.algos.values()].forEach((o) => this.off(o.id)), null));
    if (t.op === 'modify') return this.change(t);
    this.lever = (t.fraction / 100).toFixed(2);
    this.tells('account_all', { account: 7, positions: { 1: this.posRow(this.now()) }, trades: {} });
    return null;
  }

  /** In whole steps, tradoor's name for it, and never one sent before. */
  private right(o: Row) {
    if (o.market !== 1 || !Object.values(o).every(Number.isSafeInteger) || o.clientOrder < 0x5d * 2 ** 40 || o.clientOrder >= 0x5e * 2 ** 40 || !(o.price > 0) || (o.base === 0) !== (o.base === 0 && o.type > 1 && o.reduce === 1)) throw new Error(`Lighter was sent an order as ${JSON.stringify(o)}`);
    if (taken(this.x, s(o.clientOrder))) throw new Error(`the id ${o.clientOrder} was sent twice`);
    if ((o.expiry === 0) !== (o.type < 2 && o.tif === 0) || (o.type > 1) !== o.trigger > 0 || (o.type === 1 && o.tif !== 0)) throw new Error(`Lighter was sent an order as ${JSON.stringify(o)}`);
  }

  private one(o: Row, tp = 0, sl = 0): Why | null {
    this.right(o);
    const { x } = this;
    const [cid, buy, reduce] = [s(o.clientOrder), !o.ask, !!o.reduce];
    if (o.type > 1) {
      if (x.no()) return 'chance';
      const which = o.type > 3 ? 'tp' : 'sl';
      const side: Side = buy !== reduce ? 'long' : 'short';
      if (reduce && !x.pos[side].size) return 'position';
      this.on({ id: x.id(), cid, side, buy, reduce, tp: null, sl: null, [which]: { trigger: o.trigger / 10, price: o.type % 2 ? o.price / 10 : 0, size: o.base / 1e5 }, tied: !o.base });
      return null;
    }
    const r = x.place({ cid, spot: false, buy, reduce, price: o.price / 10, size: o.base / 1e5, tif: (['Ioc', 'Gtc', 'Alo'] as const)[o.tif as 0], tp, sl, hedged: false }, 'cancel');
    if (!('no' in r)) return null;
    // Refused as it is carried out; or made, and over in the same moment.
    if (this.does.first) return r.no;
    // Over as it came: in its lists like any other.
    const row = this.row({ id: x.id(), cid, spot: false, buy, side: 'long', reduce, price: o.price / 10, size: o.base / 1e5, first: 0, filled: 0, tif: 'Gtc', tp: 0, sl: 0, at: this.net.clock.now, upd: this.net.clock.now, state: 'canceled', why: r.no === 'reduce' ? 'reduce' : '', root: null });
    this.over.set(cid, { row, at: this.net.clock.now });
    this.tells('account_all_orders', { account: 7, orders: { 1: [row] } });
    return null;
  }

  /** An entry's TP / SL are there from the start, and wait for it. */
  private entry([o, ...exits]: Row[]): Why | null {
    exits.forEach((e) => this.right(e));
    if (exits.some((e) => !e.reduce || e.ask === o!.ask || e.base !== 0 || e.expiry !== exits[0]!.expiry)) throw new Error('an exit that does not close its entry');
    const at = (tp: boolean) => exits.find((e) => e.type === (tp ? 4 : 2));
    this.ways.set(s(o!.clientOrder), { tp: s(at(true)?.clientOrder ?? ''), sl: s(at(false)?.clientOrder ?? '') });
    return this.one(o!, (at(true)?.trigger ?? 0) / 10, (at(false)?.trigger ?? 0) / 10);
  }
  private ways = new Map<string, { tp: string; sl: string }>();
  attach(side: Side, tp: number, sl: number, _: number, cid: string) {
    for (const [which, trigger] of [['tp', tp], ['sl', sl]] as const) if (trigger) this.on({ id: this.x.id(), cid: this.ways.get(cid)![which], side, buy: side === 'short', reduce: true, tp: null, sl: null, [which]: { trigger, price: 0, size: 0 }, tied: true, entry: true });
  }

  /** A stop on; one the price is past already fires there and then. */
  private on(of: Omit<Algo, 'at'>) {
    const { x } = this;
    const a: Algo = { ...of, at: this.net.clock.now };
    x.algos.set(a.id, a);
    x.stops.push(a);
    const [which, leg] = this.legOf(a);
    x.note(`stop on ${a.buy ? 'buy' : 'sell'}${a.reduce ? '' : ' entry'} ${which} ${leg.trigger}${leg.size ? ` size ${leg.size}` : ''}`);
    this.algo(a, 'on');
    x.keep();
    if (x.past(a.buy, which, leg.trigger)) this.net.clock.set(() => x.move(x.mark), 0);
  }

  private stopOf = (index: string): Algo | undefined => [...this.x.algos.values()].find((a) => a.id === index || a.cid === index);
  private by = (index: string) => (this.x.orders.has(index) ? { id: index } : { cid: index });

  private off(index: string): Why | null {
    const a = this.stopOf(index);
    return a ? this.x.algoCancel(a.id) : this.x.cancel(this.by(index));
  }

  /** Changed where it is, to all of its size; one with a trigger only while it waits for that. */
  private change({ index, base, price, trigger }: Row): Why | null {
    const { x } = this;
    const a = this.stopOf(index);
    if (!a) {
      const o = x.find(this.by(index));
      // Nothing comes of it, and nothing says so.
      if (o && trigger) return null;
      if (o && base !== Math.round(o.size * 1e5)) throw new Error(`Lighter was asked to change an order of ${o.size} to ${base}`);
      return x.amend(this.by(index), price / 10, base / 1e5, 'cancel') === 'cross' ? null : x.find(this.by(index)) || !o ? (o ? null : 'gone') : null;
    }
    const [which, leg] = this.legOf(a);
    if (!trigger || base !== Math.round(leg.size * 1e5)) throw new Error(`Lighter was asked to change a stop of ${leg.size} to ${base} at ${trigger}`);
    if (x.no()) return 'chance';
    a[which] = { ...leg, trigger: trigger / 10, price: leg.price ? price / 10 : 0 };
    x.note(`stop now ${which} ${trigger / 10}`);
    this.algo(a, 'on');
    x.keep();
    if (x.past(a.buy, which, trigger / 10)) this.net.clock.set(() => x.move(x.mark), 0);
    return null;
  }

  // ---- how it has them ----

  private now = (): View => ({ at: this.net.clock.now, pos: this.x.pos, orders: [...this.x.orders.values()], algos: [...this.x.algos.values()], fills: this.x.fills, owned: this.x.owned });
  private stats = { collateral: '100000.000000', portfolio_value: '100000.000000', leverage: '0.00', available_balance: '100000.000000', margin_usage: '0.00', buying_power: '0' };
  private posRow = (v: View): Row => {
    const side: Side = v.pos.short.size > 0 ? 'short' : 'long';
    const { size, avg } = v.pos[side];
    return { market_id: 1, symbol: 'BTC', initial_margin_fraction: this.lever, sign: side === 'short' ? -1 : 1, position: size.toFixed(5), avg_entry_price: s(avg), position_value: s(size * this.x.mark), unrealized_pnl: s(this.x.made(side, v.pos[side])), liquidation_price: s(this.x.liq[side]), margin_mode: 0, allocated_margin: '0.000000' };
  };

  private bare = (id: string, cid: string, buy: boolean, at: number, upd: number): Row => ({ order_index: `#${id}`, order_id: id, client_order_index: n(cid || 0), client_order_id: cid || '0', market_index: 1, market_symbol: 'BTC', is_ask: !buy, timestamp: Math.floor(at / 1000), updated_at: Math.floor(upd / 1000), to_trigger_order_id_0: '0', parent_order_id: '0' });
  private row = (o: Ord): Row => {
    const from = o.from && this.legOf(o.from.a);
    const kind = from ? `${from[0] === 'tp' ? 'take-profit' : 'stop-loss'}${from[1].price ? '-limit' : ''}` : o.tif === 'Ioc' ? 'market' : 'limit';
    const status = o.state !== 'canceled' ? o.state : { cross: 'canceled-post-only', ioc: 'canceled-not-enough-liquidity', reduce: 'canceled-reduce-only', user: 'canceled', moved: 'canceled', '': 'canceled-margin-not-allowed' }[o.why];
    return {
      ...this.bare(o.id, o.cid, o.buy, o.at, o.upd),
      ...{ type: kind, price: s(o.price), initial_base_amount: (from && !from[1].size ? 0 : o.size).toFixed(5), remaining_base_amount: q8(o.state === 'open' ? o.size - o.filled : 0).toFixed(5), filled_base_amount: o.filled.toFixed(5), filled_quote_amount: s(avgOf(o, this.x.fills) * o.filled) },
      ...{ time_in_force: { Ioc: 'immediate-or-cancel', Gtc: 'good-till-time', Alo: 'post-only' }[o.tif], reduce_only: o.reduce, trigger_price: s(from?.[1].trigger ?? 0), trigger_status: 'na', status },
      ...(o.tp || o.sl ? { to_trigger_order_id_0: '71' } : {}),
    };
  };
  private stopRow = (a: Algo): Row => {
    const [which, leg] = this.legOf(a);
    return { ...this.bare(a.id, a.cid, a.buy, a.at, a.at), type: `${which === 'tp' ? 'take-profit' : 'stop-loss'}${leg.price ? '-limit' : ''}`, price: s(leg.price || r1(leg.trigger * (a.buy ? 1.1 : 0.9))), initial_base_amount: leg.size.toFixed(5), remaining_base_amount: leg.size.toFixed(5), filled_base_amount: '0.00000', filled_quote_amount: '0', time_in_force: leg.price ? 'good-till-time' : 'immediate-or-cancel', reduce_only: a.reduce, trigger_price: s(leg.trigger), trigger_status: 'mark-price', status: 'pending' };
  };
  /** An entry's own TP and SL, that wait for it. */
  private waiting = (o: Ord): Row[] => (['tp', 'sl'] as const).filter((k) => o[k]).map((which) => ({ ...this.stopRow({ id: `8${o.id.slice(2)}${which === 'tp' ? 0 : 1}`, cid: this.ways.get(o.cid)?.[which] ?? '', side: o.side, buy: !o.buy, reduce: true, tp: null, sl: null, [which]: { trigger: o[which], price: 0, size: 0 }, at: o.at }), trigger_status: 'parent-order', parent_order_id: o.id }));
  private open = (v: View): Row[] => [...v.orders.flatMap((o) => [this.row(o), ...this.waiting(o)]), ...v.algos.map(this.stopRow)];
  private trade = (f: Fill): Row => {
    const [own, other] = f.order.buy ? ['bid', 'ask'] : ['ask', 'bid'];
    return { trade_id: n(f.id), trade_id_str: f.id, type: 'trade', market_id: 1, market_symbol: 'BTC', size: f.qty.toFixed(5), price: s(f.price), usd_amount: s(f.qty * f.price), [`${own}_id`]: `#${f.order.id}`, [`${own}_id_str`]: f.order.id, [`${own}_client_id`]: n(f.order.cid || 0), [`${own}_client_id_str`]: f.order.cid || '0', [`${own}_account_id`]: 7, [`${other}_account_id`]: 9, is_maker_ask: f.maker !== f.order.buy, timestamp: f.at };
  };

  // ---- what it tells ----

  order(o: Ord, f?: Fill) {
    // Cancelled with some of it left, it takes its TP / SL along, whatever it filled; ended by the exchange, only where it filled nothing.
    if (o.state === 'canceled' && o.why === 'user') o.tp = o.sl = 0;
    // One that fires at the market is never said to rest.
    const update = () => (o.tif === 'Ioc' && o.state === 'open' ? null : this.tells('account_all_orders', { account: 7, orders: { 1: [this.row(o), ...(o.state === 'open' ? this.waiting(o) : [])] } }));
    const fill = () => f && this.tells('account_all', { account: 7, positions: {}, trades: { 1: [this.trade(f)] } });
    if (this.x.random() < 0.5) update(), fill();
    else fill(), update();
  }
  position() {
    const positions = { 1: this.posRow(this.now()) };
    this.tells('account_all', { account: 7, positions, trades: {} });
    this.tells('account_all_positions', { positions });
  }
  wallet() {}
  algo(a: Algo, how: 'on' | 'off' | 'fired') {
    if (how === 'fired') return;
    const over = this.x.pos[a.side].size ? 'canceled' : 'canceled-reduce-only';
    this.tells('account_all_orders', { account: 7, orders: { 1: [how === 'on' ? this.stopRow(a) : { ...this.stopRow(a), status: over, trigger_status: 'na' }] } });
  }
}
/** Whether an order or a stop of this name was ever there. */
const taken = (x: Exchange, cid: string): boolean => x.all.some((o) => o.cid === cid) || x.stops.some((a) => a.cid === cid);
