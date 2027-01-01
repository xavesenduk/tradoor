// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** OKX on the order core: where it is, its sockets, its signature, and what may be signed. How it words things is in `crates/order/src/exchanges/okx`. */
import { PARTNER } from '../partner';
import { num } from '../venues/common';
import { LATE_MS, login, ping, REST, signedHeaders, WS } from '../venues/okx-api';
import { Feed, Line, loggedIn } from '../venues/reach';
import { MAY_WITHDRAW, type Exchange } from './hub';

/** News of a topic goes to the core as it came; an answer to a ping, a login or a subscription is read here. */
const news = (to: (raw: string) => void) => (raw: string) => raw.includes('"arg"') && raw.includes('"data"') && (to(raw), true);

/** What places an order, by its name on the socket and its path. */
const PLACES = ['order', 'batch-orders', '/api/v5/trade/order', '/api/v5/trade/batch-orders', '/api/v5/trade/order-algo'];
/** tradoor's code on every order: beside the rest of it. */
function tagged(of: string, text: string): string {
  if (!PARTNER.okx || !PLACES.includes(of)) return text;
  const with_ = (o: object) => ({ ...o, tag: PARTNER.okx });
  const asked = JSON.parse(text);
  return JSON.stringify(Array.isArray(asked) ? asked.map(with_) : with_(asked));
}

export const OKX: Exchange = {
  venue: 'okx',
  host: () => REST,
  may: {
    GET: [...['balance', 'bills', 'bills-archive', 'config', 'leverage-info', 'positions'].map((p) => `/api/v5/account/${p}`), ...['fills', 'order', 'orders-algo-pending', 'orders-history', 'orders-pending'].map((p) => `/api/v5/trade/${p}`)],
    POST: ['/api/v5/account/position/margin-balance', '/api/v5/account/set-leverage', ...['amend-algos', 'amend-order', 'batch-orders', 'cancel-algos', 'cancel-batch-orders', 'order', 'order-algo'].map((p) => `/api/v5/trade/${p}`)],
    ask: ['amend-order', 'batch-cancel-orders', 'batch-orders', 'order'],
  },
  clock: ({ reach, host }) => reach.clock(`${host}/api/v5/public/time`, (a) => num(a.data?.[0]?.ts)),

  feeds: (hub) => [
    new Feed({
      open: () => hub.reach.stream(`${WS[hub.network]}/public`, 'okx-public'),
      ping,
      ask: (on, topics) => ({ op: on ? 'subscribe' : 'unsubscribe', args: topics.map((t) => ({ channel: t.split(' ')[0], instId: t.split(' ')[1] })) }),
      most: 50,
      take: news((raw) => hub.core.feed(0, raw)),
      hear: () => {},
      always: true,
      link: (l) => (l === 'closed' && hub.core.tell({ do: 'feedGone', line: 0 }), hub.setLink(l)),
      rtt: hub.sayRtt,
    }),
  ],

  lines(conn) {
    const { hub } = conn;
    const { reach, env } = hub;
    const said = (m: any): string => hub.words(m.code, m.msg);
    const open = async (path: string, line: string) => {
      const ws = await reach.socket(`${WS[hub.network]}/${path}`, { env, line }, !!conn.ref.bound);
      try {
        return await loggedIn(ws, 'OKX', await login(await conn.creds(true), reach.now()), (m) => (m.event === 'login' ? (m.code === '0' ? null : said(m)) : m.event === 'error' ? said(m) : undefined));
      } catch (e) {
        ws.close();
        throw e;
      }
    };
    return [['private', ''], ['business', 'triggers']].map(([path, relay], i) => {
      const { link, up, down, hear } = conn.line(i);
      const l: Line = new Line({
        name: 'OKX',
        open: () => open(path!, relay!),
        ping,
        id: (m) => m.id || undefined,
        take: news(hear),
        // It says a minute ahead that it is about to close.
        hear: (m) => m.event === 'notice' && l.restart(),
        link,
        up,
        down,
      });
      return l;
    });
  },

  async sign(conn, { method, path, query, body, quiet }) {
    const { reach } = conn.hub;
    const c = await conn.creds(quiet);
    // Signed, and so sent, unencoded.
    const plain = [...new URLSearchParams(query)].map((kv) => kv.join('=')).join('&');
    const full = tagged(path, body);
    const headers = await signedHeaders(c, reach.now(), method, `${path}${plain && '?'}${plain}`, full);
    return { query: plain, body: full, headers: reach.demo ? { ...headers, 'x-simulated-trading': '1' } : headers };
  },

  /** Let read and trade, and not withdraw. */
  async tries(conn) {
    const { no, got } = await conn.once('GET', '/api/v5/account/config');
    if (no) throw new Error(no);
    const may = String(got.data?.[0]?.perm ?? '');
    if (!may.includes('trade')) throw new Error(conn.hub.words(50120));
    if (may.includes('withdraw')) throw new Error(MAY_WITHDRAW);
    return {};
  },

  /** Past its time OKX drops it: an order held up on the way is not placed after tradoor has stopped waiting. A cancel takes none. */
  frame: (id, op, args, { hub }) => `{"id":${JSON.stringify(id)},"op":"${op}"${op.includes('cancel') ? '' : `,"expTime":"${hub.reach.now() + LATE_MS}"`},"args":${tagged(op, args)}}`,
};
