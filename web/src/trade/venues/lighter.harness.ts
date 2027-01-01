// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** An account on Lighter for the tests, with nothing behind it but what a test answers, driven by the messages of its stream. */
import { AccountConn, coreVenue } from '../core/checks.ts';
import type { AccountRef, AccountState } from '../protocol.ts';

const market = (symbol: string, market_id: number, price_decimals: number, size_decimals: number) => ({ symbol, market_id, price_decimals, size_decimals, market_type: 'perp', status: 'active', min_base_amount: '0.00020', min_quote_amount: '10.000000', default_initial_margin_fraction: 500, min_initial_margin_fraction: 200, maintenance_margin_fraction: 120, market_config: { market_margin_mode: 0 } });
const MARKETS = [market('BTC', 1, 1, 5), market('NVDA', 110, 3, 3)];
export const REF = { id: 'l', venue: 'lighter', network: 'mainnet', owner: '0xabc', label: 'L', mode: 'trade', agent: '0xagent', accountIndex: 7, apiKeyIndex: 128, validUntil: 0, created: 0 } as unknown as AccountRef;

type Row = Record<string, any>;
/** An order as Lighter lists it. */
export const order = (id: string, o: Row = {}): Row => ({ market_symbol: 'BTC', market_index: 1, order_index: `#${id}`, order_id: id, client_order_index: 0, client_order_id: '0', status: 'open', type: 'limit', is_ask: false, reduce_only: false, time_in_force: 'good-till-time', trigger_price: '0', trigger_status: 'na', price: '45000.0', initial_base_amount: '0.01000', remaining_base_amount: '0.01000', filled_base_amount: '0.00000', filled_quote_amount: '0', timestamp: 1, updated_at: 1, ...o });
/** One of a position's own, as `kind` has it. */
export const guard = (id: string, kind: 'stop-loss' | 'take-profit', at: string, o: Row = {}): Row => order(id, { type: kind, status: 'pending', trigger_status: 'mark-price', trigger_price: at, is_ask: true, reduce_only: true, initial_base_amount: '0.00000', remaining_base_amount: '0.00000', time_in_force: 'immediate-or-cancel', ...o });
/** A trade of the account's, which bought in it. */
export const trade = (o: Row = {}): Row => ({ trade_id: 1, trade_id_str: '1', type: 'trade', market_id: 1, market_symbol: 'BTC', size: '0.01', price: '45000', usd_amount: '450', ask_id: 1, bid_id: 2, ask_account_id: 9, bid_account_id: 7, is_maker_ask: true, timestamp: 1, ...o });

export interface Rig {
  c: any;
  /** What was signed, one by one, and how many went at once. */
  sent: Row[];
  lots: number[];
  state: () => AccountState;
  /** All its open orders, or (`more`) what changed of them; its trades; so much of BTC held from here on. */
  orders: (list: Row[], more?: boolean) => void;
  trades: (list: Row[]) => void;
  hold: (size: number) => void;
}

/** What comes of a transaction: `no`, why it was not carried out; `row`, how it ended an order as it came. */
type Came = { no?: string; row?: Row } | void;

/** Numbers as long as an order's there go as bare digits: `#` marks them. */
const wire = (m: unknown): string => JSON.stringify(m).replace(/"#(\d+)"/g, '$1');
const by = (list: Row[]): Record<string, Row[]> => {
  const out: Record<string, Row[]> = {};
  for (const o of list) (out[o.market_index ?? o.market_id] ??= []).push(o);
  return out;
};

/** The core's account with its line and what it reads in a test's hands. */
class Core extends AccountConn {
  does!: (txs: Row[]) => (() => void)[];
  now!: (channel: string) => Row;

  override act(a: any): void {
    if (a.do === 'lines' || a.do === 'tell') return;
    if (a.do === 'ready') return this.core.reply(a.id, true, 0, '');
    if (a.do !== 'ask') return super.act(a);
    if (a.op === 'watch') return this.core.reply(a.id, true, 0, wire({ type: `subscribed/${a.text}`, channel: a.text.replace('/', ':'), ...this.now(a.text.split('/')[0]) }));
    // Signed as in the app, and read back out of what would have gone.
    void (this.hub.own.frame('td1', a.op, a.text, this) as Promise<string>).then((text) => {
      const { tx_info, tx_infos } = JSON.parse(text).data;
      const txs: Row[] = tx_info ? [tx_info] : JSON.parse(tx_infos).map((t: string) => JSON.parse(t));
      const then = this.does(txs.map(({ nonce: _n, chain: _c, account: _a, apiKey: _k, ...t }) => t));
      this.core.reply(a.id, true, 0, JSON.stringify({ id: 'td1', type: 'jsonapi/sendtx', data: { code: 200, tx_hash: txs.map((t) => `hash${t.nonce}`) } }));
      then.forEach((run) => run());
    });
  }
}

/** `does`: what comes of a transaction; else it is done. */
export function lt(does?: (tx: Row, rig: Rig) => Came): Rig {
  let size = 0;
  let open: Row[] = [];
  let next = 900;
  const env = { say() {}, secret: async () => new Uint8Array(40).fill(1), activity: () => () => {}, auth: () => ({}) };
  const position = () => ({ 1: { market_id: 1, symbol: 'BTC', initial_margin_fraction: '5.00', sign: size < 0 ? -1 : 1, position: Math.abs(size).toFixed(5), avg_entry_price: '45000', position_value: String(Math.abs(size) * 45_000), unrealized_pnl: '0', liquidation_price: '0', margin_mode: 0, allocated_margin: '0' } });
  let nonce = 5;
  const is = (index: unknown) => (o: Row) => o.order_id === String(index) || o.client_order_id === String(index);
  const say = (list: Row[]) => hear('account_all_orders', { orders: by(list) });
  /** One done as Lighter would, told of on the stream. */
  const carry = (t: Row, n: number) => () => {
    const came = does?.(t, rig);
    if (came?.no) return hear('account_tx', { txs: [{ nonce: n, api_key_index: 128, status: 3, info: JSON.stringify(t.op === 'leverage' ? { ...t, InitialMarginFraction: 1 } : t), event_info: JSON.stringify({ ae: came.no }) }] });
    if (t.op === 'cancel') {
      const was = open.find(is(t.index)) ?? order(String(next++), { client_order_id: String(t.index) });
      return (open = open.filter((o) => o !== was)), say([{ ...was, status: 'canceled', remaining_base_amount: '0' }]);
    }
    if (t.op === 'modify') {
      const o = open.find(is(t.index))!;
      return Object.assign(o, t.trigger ? { trigger_price: String(t.trigger / 10) } : { price: (t.price / (o.market_index === 1 ? 10 : 1000)).toFixed(3) }), say([o]);
    }
    for (const o of t.op === 'order' ? [t.order] : (t.orders ?? [])) {
      const row = order(String(next++), { client_order_index: o.clientOrder, client_order_id: String(o.clientOrder), is_ask: !!o.ask, reduce_only: !!o.reduce, price: String(o.price / 10), initial_base_amount: (o.base / 1e5).toFixed(5), remaining_base_amount: (o.base / 1e5).toFixed(5), ...(o.type > 1 ? { type: o.type === 2 ? 'stop-loss' : 'take-profit', status: 'pending', trigger_status: 'mark-price', trigger_price: String(o.trigger / 10) } : {}), ...(o.tif === 0 && o.type < 2 ? { type: 'market', time_in_force: 'immediate-or-cancel', status: 'filled', remaining_base_amount: '0', filled_base_amount: (o.base / 1e5).toFixed(5) } : {}), ...came?.row });
      if (/open|pending/.test(row.status)) open.push(row);
      say([row]);
    }
  };
  const sent: Row[] = [];
  const lots: number[] = [];
  const takes = (txs: Row[]) => (sent.push(...txs), lots.push(txs.length), txs.map((t) => carry(t, nonce++)));
  const { hub, conn } = coreVenue('lighter', 'mainnet', env, MARKETS, [], REF, Core);
  const c: any = Object.assign(conn(), { does: takes, now: (what: string) => (what === 'account_all_orders' ? { orders: by(open) } : { positions: position() }) });
  // Its REST: nothing of a test goes out.
  const read = (path: string) => (/\/tx$/.test(path) ? { code: 21500, message: 'transaction not found' } : { code: 200, nonce, trades: [], orders: open, bids: [{ price: '44999' }], asks: [{ price: '45001' }] });
  Object.assign(hub.reach, { get: async (url: string) => new Response(JSON.stringify(read(new URL(url).pathname))), signed: async (_env: unknown, _host: string, req: { path: string }) => ({ json: read(req.path), status: 200, refused: null }) });
  hub.books = { BTC: { bid: 44_999, ask: 45_001 } };
  hub.add(c);
  c.poke('live', [true]);
  c.loaded = true;
  const hear = (channel: string, m: Row, whole = false) => c.line(0).hear(wire({ type: `${whole ? 'subscribed' : 'update'}/${channel}`, channel: `${channel}:7`, ...m }));
  const rig: Rig = {
    ...{ c, sent, lots, state: () => c.state },
    orders: (list, more = false) => (more || (open = list), hear('account_all_orders', { orders: by(list) }, !more)),
    trades: (list) => hear('account_all', { trades: by(list) }),
    hold: (n) => ((size = n), hear('account_all', { positions: position(), trades: {} })),
  };
  return rig;
}
