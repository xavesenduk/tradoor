// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** An account on Gate for the tests, logged in on a line and with REST that a test answers. */
import { AccountConn, coreVenue } from '../core/checks.ts';
import type { AccountRef, AccountState } from '../protocol.ts';

/** BTC_USDT as Gate lists it: a contract is 0.0001 BTC. */
const LISTED = { name: 'BTC_USDT', status: 'trading', in_delisting: false, quanto_multiplier: '0.0001', order_price_round: '0.1', order_size_min: 1, market_order_slip_ratio: '0.05', leverage_max: '125', mark_price: '10000' };
/** And the pair of the same name on spot. */
const LISTED_PAIR = { id: 'BTC_USDT', base: 'BTC', quote: 'USDT', trade_status: 'tradable', precision: 1, amount_precision: 5, min_base_amount: '0.00001', min_quote_amount: '3' };
const PRICE = { bid: 45_000, ask: 45_000.1 };
const SPOT_PRICE = { bid: 44_990, ask: 45_010 };
export const REF = { id: 'acct', venue: 'gate', network: 'testnet', owner: 'k', label: 'Gate 1', mode: 'trade', agent: 'k' } as unknown as AccountRef;

export type Asked = { method: string; path: string; params: any; json: any };
type Rest = (method: string, path: string, params: any, json: any) => Promise<{ error: string | null; data: any }>;
export interface Rig {
  c: any;
  /** What went over the perpetuals' line, over spot's, and to REST. */
  sent: any[];
  spot: any[];
  rest: Asked[];
  state: () => AccountState;
  /** The parameters of a request over its line. */
  req: (i: number) => any;
  /** The most slippage BTC takes from here on. */
  slip: (at: number) => void;
  /** Spot's line tells of this. */
  push: (channel: string, result: unknown[]) => void;
  /** Spot read whole, or taken as read. */
  readSpot: () => Promise<unknown>;
  spotRead: () => void;
  /** Spot has no line; the key has no right to spot. */
  spotDown: () => void;
  spotless: () => void;
}

/** The core's account with its line and REST in a test's hands. */
class Core extends AccountConn {
  answer!: (m: any) => any;
  /** What went over each line, and whether each is there. */
  over!: any[][];
  there = [true, true];
  /** Taken away, REST goes the way it does in the app. */
  rest?: Rest;

  override act(a: any): void {
    const reply = (ok: boolean, text: string) => this.core.reply(a.id, ok, 0, text);
    if (a.do === 'lines' || a.do === 'tell') return;
    if (a.do === 'ready') return reply(this.there[a.line]!, '');
    if (a.do === 'ask') return void this.asks(a, reply);
    if (a.do !== 'rest' || !this.rest) return super.act(a);
    const q = Object.fromEntries(new URLSearchParams(a.query)) as any;
    if (q.limit) q.limit = Number(q.limit);
    // One moved is asked for with its number written out: past what a number holds.
    const json = !a.body ? undefined : a.method === 'PUT' ? a.body : JSON.parse(a.body);
    void this.rest(a.method, a.path.replace(/^\/api\/v4(\/futures\/usdt)?/, ''), a.query ? q : undefined, json).then((r) => reply(r.error === null, r.error ?? JSON.stringify(r.data)));
  }
  private async asks(a: any, reply: (ok: boolean, text: string) => void) {
    const m = JSON.parse(await this.hub.own.frame(`r${a.id}`, a.op, a.text, this));
    this.over[a.line]!.push(m);
    reply(true, JSON.stringify(this.answer(m)));
  }
  onMessage = (m: unknown) => this.line(0).hear(JSON.stringify(m));
  /** Its spot line gone, or there again. */
  set spotLine(on: boolean) {
    this.there[1] = on;
    this.poke('live', [true, on]);
  }
  readTriggers = (list: unknown[]) => this.poke('waits', list);
  readTriggerOrders = () => this.do('snapshot');
}

/** `lists`: what REST answers, by its path; what else is asked is told of nothing, or refused with `error`. `answer`: what its lines do. `spot`: spot trades there too. */
export function gate(o: { answer?: (m: any) => any; lists?: Record<string, unknown>; error?: string; spot?: boolean } = {}): Rig {
  // One at the market is over as it is answered, with nothing left.
  const ok = (m: any) => ({ request_id: m.payload.req_id, header: { status: '200', channel: m.channel }, data: { result: { req_id: m.payload.req_id, ...(m.payload.req_param.price === '0' ? { text: m.payload.req_param.text, status: 'finished', left: 0 } : {}) } } });
  const said = o.answer ?? ok;
  let c: any;
  /** Its answer; a position closed at the market is told of and listed a moment after, with what the book had too little for left. */
  const answer = (m: any) => {
    const a = said(m);
    const { contract, size, price, reduce_only } = m.payload.req_param;
    const list = o.lists?.['/positions'] as any[] | undefined;
    const p = a.header?.status === '200' && price === '0' && reduce_only ? list?.find((p) => p.contract === contract && p.size > 0 !== size > 0) : null;
    if (!p) return a;
    const now = { ...p, size: -Math.abs(a.data.result.left ?? 0) * Math.sign(size) || 0 };
    o.lists!['/positions'] = list!.flatMap((x) => (x !== p ? [x] : now.size ? [now] : []));
    setTimeout(() => c.onMessage({ time: 1_700_000_000, channel: 'futures.positions', event: 'update', result: [now] }));
    return a;
  };
  const [sent, spot]: [any[], any[]] = [[], []];
  const rest: Asked[] = [];
  const env = { say() {}, secret: async () => new TextEncoder().encode('{"k":"k","s":"s"}'), activity: () => () => {}, auth: () => ({}) };
  const lists: Rest = async (method, path, params = {}, json) => (rest.push({ method, path, params, json }), { error: o.error ?? null, data: o.lists?.[path] ?? [] });
  const books = { BTC: PRICE, ...(o.spot ? { 'BTC/USDT': SPOT_PRICE } : {}) } as Record<string, typeof PRICE>;
  const req = (i: number) => sent[i].payload.req_param;
  const { hub, conn } = coreVenue('gate', 'testnet', env, [LISTED], o.spot ? [LISTED_PAIR] : [], REF, Core);
  c = Object.assign(conn(), { answer, over: [sent, spot], rest: lists });
  hub.books = books;
  hub.add(c);
  c.poke('live', [true, true]);
  c.loaded = true;
  return {
    ...{ c, sent, spot, rest, req },
    state: () => c.state,
    slip: (at) => c.poke('slip', { symbol: 'BTC_USDT', at }),
    push: (channel, result) => c.line(1).hear(JSON.stringify({ channel, event: 'update', result })),
    readSpot: () => c.do('snapshot'),
    spotRead: () => (c.spotKnown = true),
    spotDown: () => (c.spotLine = false),
    spotless: () => c.poke('spotless', true),
  };
}
