// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Bitunix on the order core: where it is, its sockets, its signature, and what
 * may be signed. How it words things is in `crates/order/src/exchanges/bitunix`.
 *
 * Every order goes over REST. An account's socket only tells.
 */
import { HOSTS, login, signedHeaders } from '../venues/bitunix-api';
import { num } from '../venues/common';
import { Feed, Line, loggedIn } from '../venues/reach';
import { KEY_REFUSED, type Exchange } from './hub';

/** News of a channel goes to the core as it came; an answer to a ping, a login or a subscription is read here. */
const news = (to: (raw: string) => void) => (raw: string) => raw.includes('"ch"') && (to(raw), true);

const PING = { every: 15_000, text: '{"op":"ping","ping":1}', pong: (_: string, m: any) => m?.op === 'ping' && m.pong !== undefined };

const of = (paths: string[]) => paths.map((p) => `/api/v1/futures/${p}`);

export const BITUNIX: Exchange = {
  venue: 'bitunix',
  host: () => HOSTS.rest,
  may: {
    GET: of(['account', 'account/trading_settings', 'position/get_history_positions', 'position/get_pending_positions', 'tpsl/get_pending_orders', 'trade/get_history_orders', 'trade/get_history_trades', 'trade/get_order_detail', 'trade/get_pending_orders']),
    POST: of(['account/adjust_position_margin', 'account/change_leverage', 'account/change_margin_mode', 'tpsl/cancel_order', 'tpsl/modify_order', 'tpsl/place_order', 'tpsl/position/modify_order', 'tpsl/position/place_order', 'trade/cancel_orders', 'trade/modify_order', 'trade/place_order']),
    ask: [],
  },
  // Its REST does not say the time: its stream does, as it opens.
  clock: async () => {},

  feeds(hub) {
    const ask = (on: boolean, topics: string[]) => ({ op: on ? 'subscribe' : 'unsubscribe', args: topics.map((t) => t.split('|')).map(([ch, symbol]) => ({ ch, symbol })) });
    const hear = (m: any) => m.op === 'connect' && hub.reach.set(num(m.ts));
    // It closes a line that is sent more than five messages a second.
    return [new Feed({ open: () => hub.reach.stream(HOSTS.streams, 'bitunix-perp'), ping: PING, ask, most: 50, gap: 600, always: true, take: news((raw) => hub.core.feed(0, raw)), hear, link: (l) => (l === 'closed' && hub.core.tell({ do: 'feedGone', line: 0 }), hub.setLink(l)), rtt: hub.sayRtt })];
  },

  lines(conn) {
    const { hub } = conn;
    const user = conn.line(0);
    const line: Line = new Line({
      name: 'Bitunix',
      open: async () => {
        const c = await conn.creds(true);
        const ws = await hub.reach.socket(HOSTS.account, { env: hub.env });
        const no = (m: any) => hub.words(m.data?.code ?? m.code, m.data?.msg ?? m.msg);
        return loggedIn(ws, 'Bitunix', await login(c, hub.reach.now()), (m) => (m.op !== 'login' ? undefined : m.data?.result === false || num(m.code) ? no(m) : null));
      },
      ping: PING,
      id: () => undefined,
      take: news(user.hear),
      hear: () => {},
      link: user.link,
      up: () => {
        line.tell({ op: 'subscribe', args: ['order', 'position', 'balance', 'tpsl'].map((ch) => ({ ch })) });
        user.up();
      },
      down: user.down,
    });
    return [line];
  },

  /** Signed over the query's names and values run together, as they read, and the body as it is sent. */
  async sign(conn, { query, body, quiet }) {
    const read = [...new URLSearchParams(query)].flat().join('');
    return { headers: await signedHeaders(await conn.creds(quiet), read, body, conn.hub.reach.now()) };
  },

  /** Let read the account and trade futures. */
  async tries(conn) {
    const { no } = await conn.once('GET', '/api/v1/futures/account', 'marginCoin=USDT');
    if (no) throw new Error(no);
    // An order that is not there cancelled: a key that may only read is refused here, not on the first real one.
    const test = await conn.once('POST', '/api/v1/futures/trade/cancel_orders', '', '{"orderList":[{"orderId":"1"}],"symbol":"BTCUSDT"}');
    if (test.no && KEY_REFUSED.test(test.no)) throw new Error(test.no);
    return {};
  },

  frame: () => Promise.reject(new Error('Bitunix takes nothing over a line')),
};
