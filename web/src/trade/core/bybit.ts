// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** Bybit on the order core: where it is, its sockets, its signature, and what may be signed. How it words things is in `crates/order/src/exchanges/bybit`. */
import { siteHosts } from '../bybit-sites';
import { PARTNER } from '../partner';
import { num } from '../venues/common';
import { HOSTS, login, ping, signedHeaders } from '../venues/bybit-api';
import { Feed, Line, loggedIn } from '../venues/reach';
import { MAY_WITHDRAW, type Exchange } from './hub';

/** News of a topic goes to the core as it came; an answer to a ping, a login or a subscription is read here. */
const news = (to: (raw: string) => void) => (raw: string) => raw.includes('"topic"') && (to(raw), true);

/** What Bybit says of a key bound to other addresses than the one that asks. */
const ELSEWHERE = 10010;
/** And of a key it does not know: as likely one of another of its sites. */
const UNKNOWN = 10003;

export const BYBIT: Exchange = {
  venue: 'bybit',
  host: (network) => HOSTS[network].rest,
  siteHost: (site) => siteHosts(site).rest,
  may: {
    GET: ['/v5/account/info', '/v5/account/transaction-log', '/v5/account/wallet-balance', '/v5/execution/list', '/v5/order/history', '/v5/order/realtime', '/v5/position/list', '/v5/user/query-api'],
    POST: ['/v5/order/amend', '/v5/order/cancel', '/v5/order/cancel-all', '/v5/order/cancel-batch', '/v5/order/create', '/v5/order/create-batch', '/v5/position/add-margin', '/v5/position/set-leverage', '/v5/position/trading-stop'],
    ask: ['order.amend', 'order.cancel', 'order.cancel-batch', 'order.create', 'order.create-batch'],
  },
  // Any answer of Bybit's has the time on it.
  clock: ({ reach, host }) => reach.clock(`${host}/v5/market/tickers?category=linear&symbol=BTCUSDT`, (a) => num(a.time)),

  feeds(hub) {
    const { ws } = HOSTS[hub.network];
    const feed = (i: number, kind: 'linear' | 'spot', relay: string) => ({
      open: () => hub.reach.stream(`${ws}/v5/public/${kind}`, relay),
      ping,
      // Ten topics a request: what Bybit takes for spot.
      ask: (on: boolean, args: string[]) => ({ op: on ? 'subscribe' : 'unsubscribe', args }),
      most: 10,
      take: news((raw) => hub.core.feed(i, raw)),
      hear: () => {},
    });
    const gone = (line: number) => hub.core.tell({ do: 'feedGone', line });
    return [
      new Feed({ ...feed(0, 'linear', 'bybit-perp'), always: true, link: (l) => (l === 'closed' && gone(0), hub.setLink(l)), rtt: hub.sayRtt }),
      new Feed({ ...feed(1, 'spot', 'bybit-spot'), link: (l) => l === 'closed' && gone(1) }),
    ];
  },

  lines(conn) {
    const { hub } = conn;
    const open = async (path: string, line: string) => {
      const site = hub.network === 'mainnet' ? conn.ref.site : undefined;
      const ws = await hub.reach.socket(`${(site ? siteHosts(site) : HOSTS[hub.network]).ws}${path}`, { env: hub.env, line, ...(site ? { site } : {}) }, !!conn.ref.bound);
      try {
        return await loggedIn(ws, 'Bybit', await login(await conn.creds(true), hub.reach.now()), (m) => (m.op !== 'auth' ? undefined : (m.success ?? m.retCode === 0) ? null : hub.words(m.retCode, m.retMsg ?? m.ret_msg)));
      } catch (e) {
        ws.close();
        throw e;
      }
    };
    const [orders, user] = [conn.line(0), conn.line(1)];
    return [
      new Line({ name: 'Bybit', open: () => open('/v5/trade', 'orders'), ping, id: (m) => m.reqId || undefined, hear: () => {}, link: orders.link, up: orders.up, down: orders.down }),
      new Line({ name: 'Bybit', open: () => open('/v5/private', ''), ping, id: () => undefined, take: news(user.hear), hear: () => {}, link: user.link, up: user.up, down: user.down }),
    ];
  },

  async sign(conn, { method, query, body, quiet }) {
    const c = await conn.creds(quiet);
    return { headers: await signedHeaders(c, conn.hub.reach.now(), query || body), ...(PARTNER.bybit && method === 'POST' ? { partner: { 'X-Referer': PARTNER.bybit } } : {}) };
  },

  /** A unified account's, let read and trade, and not withdraw. One bound to no IP address lasts 90 days. */
  async tries(conn) {
    const ask = () => conn.once('GET', '/v5/user/query-api');
    let { no, got } = await ask();
    // Made for Tradoor Terminal on Bybit's own page, a key is good from tradoor's server alone: tried there, and kept as bound to it.
    if (!conn.ref.bound && got?.retCode === ELSEWHERE) {
      conn.ref.bound = true;
      const there = await ask();
      if (there.got?.retCode !== ELSEWHERE) ({ no, got } = there);
    }
    if (got?.retCode === UNKNOWN) throw new Error(`${no}: check it is whole, and that the Bybit site chosen is the one it was made on`);
    if (no) throw new Error(no);
    const k = got.result;
    const may = (k.permissions ?? {}) as Record<string, string[]>;
    if (num(k.uta) !== 1) throw new Error(conn.hub.words(10028));
    if (num(k.readOnly) === 1 || !may.ContractTrade?.includes('Order') || !may.ContractTrade.includes('Position')) throw new Error(conn.hub.words(10005));
    if (may.Wallet?.includes('Withdraw')) throw new Error(MAY_WITHDRAW);
    // Where the network blocks Bybit it was tried by the server at once: tied to an address and good there, it is good there alone.
    const there = conn.hub.reach.blocked && Array.isArray(k.ips) && k.ips.length > 0 && !k.ips.includes('*');
    const until = Date.parse(k.expiredAt ?? '');
    return { validUntil: until > Date.now() ? until : 0, bound: conn.ref.bound || there };
  },

  frame: (id, op, params, { hub }) => `{"reqId":${JSON.stringify(id)},"header":${JSON.stringify({ 'X-BAPI-TIMESTAMP': String(hub.reach.now()), 'X-BAPI-RECV-WINDOW': '5000', ...(PARTNER.bybit ? { Referer: PARTNER.bybit } : {}) })},"op":${JSON.stringify(op)},"args":[${params}]}`,
};
