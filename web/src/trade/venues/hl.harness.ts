// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** An account on Hyperliquid for the tests, with nothing behind it but what a test answers. */
import { AccountConn, coreVenue } from '../core/checks.ts';
import type { AccountRef, AccountState } from '../protocol.ts';

const BTC = { name: 'BTC', szDecimals: 5, maxLeverage: 40 };
const PRICE = { bid: 44_999, ask: 45_001 };
export const REF = { id: 'h', venue: 'hyperliquid', network: 'testnet', owner: '0xabc', label: 'H', mode: 'trade', agent: '0xagent', validUntil: 0, created: 0 } as unknown as AccountRef;

export interface ExchangeReply {
  status: 'ok' | 'err';
  response?: unknown;
}
/** What an exchange answers an action: how each of it went. */
export const went = (type: string, statuses: unknown[]): ExchangeReply => ({ status: 'ok', response: { type, data: { statuses } } });

export interface Rig {
  c: any;
  /** The actions sent, one by one. */
  sent: any[];
  state: () => AccountState;
  /** Its open orders as Hyperliquid lists them, and its fills. */
  orders: (list: unknown[]) => void;
  fills: (list: unknown[], first?: boolean) => void;
  /** So much of BTC held from here on; and told of. */
  hold: (size: number) => void;
}

/** The core's account with its line and what it reads in a test's hands. */
class Core extends AccountConn {
  does!: (action: any) => ExchangeReply;
  sent: any[] = [];

  override act(a: any): void {
    if (a.do === 'lines' || a.do === 'tell') return;
    if (a.do === 'ready') return this.core.reply(a.id, true, 0, '');
    if (a.do !== 'ask') return super.act(a);
    // Signed as in the app, and read back out of what would have gone.
    void (this.hub.own.frame('1', a.op, a.text, this) as Promise<string>).then((text) => {
      const { action } = JSON.parse(text).request.payload;
      this.sent.push(action);
      this.core.reply(a.id, true, 0, JSON.stringify({ channel: 'post', data: { id: 1, response: { type: 'action', payload: this.does(action) } } }));
    });
  }
}

/** `does`: how it answers an action; else all of it is done. */
export function hl(does?: (action: any, rig: Rig) => ExchangeReply | undefined): Rig {
  let size = 0;
  let open: unknown[] = [];
  let past: any[] = [];
  let c: any;
  const env = { say() {}, secret: async () => new Uint8Array(32).fill(1), activity: () => () => {}, auth: () => ({}) };
  const standing = () => ({ marginSummary: { accountValue: '1000', totalNtlPos: '0', totalMarginUsed: '0' }, withdrawable: '1000', time: Date.now(), assetPositions: size ? [{ position: { coin: 'BTC', szi: String(size), entryPx: '45000', positionValue: '45000', unrealizedPnl: '0', returnOnEquity: '0', liquidationPx: null, leverage: { type: 'cross', value: 10 }, marginUsed: '10', maxLeverage: 40, cumFunding: { sinceOpen: '0' } } }] : [] });
  const read = (type: string): unknown =>
    type === 'clearinghouseState' ? standing() : type === 'frontendOpenOrders' ? open : type === 'userFillsByTime' ? past : type === 'userAbstraction' ? 'disabled' : type === 'l2Book' ? { levels: [[{ px: '44999' }], [{ px: '45001' }]] } : type === 'orderStatus' ? { status: 'unknownOid' } : {};
  const done = (a: any) => went(a.type, (a.orders ?? a.cancels ?? [0]).map((_: unknown, i: number) => (a.type === 'order' ? { resting: { oid: 900 + i } } : 'success')));
  const answer = (a: any) => {
    const said = does?.(a, rig) ?? done(a);
    // Off, or gone already: its list has it no more.
    const over = (i: number) => /success|never placed/.test(JSON.stringify((said.response as any).data.statuses[i]));
    if (a.type === 'cancel') open = open.filter((o: any) => !a.cancels.some((x: any, i: number) => x.o === o.oid && over(i)));
    return said;
  };
  let rig: Rig;

  const { hub, conn } = coreVenue('hyperliquid', 'testnet', env, [BTC], [], REF, Core);
  c = Object.assign(conn(), { does: answer });
  Object.assign(hub, { own: { ...hub.own, read: async (_: unknown, _path: string, body: string) => JSON.stringify(read(JSON.parse(body).type)) } });
  hub.books = { BTC: PRICE };
  hub.add(c);
  c.poke('live', [true]);
  c.loaded = true;
  const hear = (channel: string, data: unknown) => c.line(0).hear(JSON.stringify({ channel, data }));
  return (rig = {
    ...{ c, sent: c.sent, state: () => c.state },
    orders: (list) => hear('openOrders', { dex: '', user: '0xabc', orders: (open = list) }),
    fills: (list, first = false) => hear('userFills', { user: '0xabc', isSnapshot: first, fills: (past = list as any[]) }),
    hold: (n) => ((size = n), hear('clearinghouseState', { dex: '', user: '0xabc', clearinghouseState: standing() })),
  });
}
