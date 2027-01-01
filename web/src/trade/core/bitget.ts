// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** Bitget on the order core: where it is, its sockets, its signature, and what may be signed. How it words things is in `crates/order/src/exchanges/bitget`. */
import { PARTNER } from '../partner';
import { num } from '../venues/common';
import { HOSTS, login, NO_SUCH_KEY, ping, signedHeaders } from '../venues/bitget-api';
import { Feed, Line, loggedIn } from '../venues/reach';
import { MAY_WITHDRAW, unsaid, type CoreConn, type Exchange } from './hub';

/** News of a topic goes to the core as it came; an answer to a ping, a login or a subscription is read here. */
const news = (to: (raw: string) => void) => (raw: string) => raw.includes('"arg"') && raw.includes('"data"') && (to(raw), true);

/** The unit of time its login took last, tried first. */
let unit: 'ms' | 's' = 'ms';

/** An account's socket, logged in: with its time in the other unit where the first is refused. */
async function open(conn: CoreConn, again = false): Promise<WebSocket> {
  const { hub } = conn;
  const ws = await hub.reach.socket(`${HOSTS[hub.network].ws}/private`, { env: hub.env }, !!conn.ref.bound);
  let code = '';
  try {
    return await loggedIn(ws, 'Bitget', await login(await conn.creds(true), hub.reach.now(), unit), (m) => (String((code = String(m.code ?? '')) && m.event) === 'login' && code === '0' ? null : m.event === 'error' ? hub.words(m.code, m.msg) : undefined));
  } catch (e) {
    ws.close();
    if (again || !code || code === NO_SUCH_KEY) throw e;
    unit = unit === 'ms' ? 's' : 'ms';
    return open(conn, true);
  }
}

export const BITGET: Exchange = {
  venue: 'bitget',
  host: (network) => HOSTS[network].rest,
  // It answers a page what is public, and refuses it what is signed.
  relayed: 'signed',
  may: {
    GET: ['/api/v3/account/assets', '/api/v3/account/financial-records', '/api/v3/account/settings', '/api/v3/position/current-position', '/api/v3/trade/fills', '/api/v3/trade/history-orders', '/api/v3/trade/order-info', '/api/v3/trade/unfilled-orders', '/api/v3/trade/unfilled-strategy-orders'],
    POST: ['/api/v3/account/set-leverage', '/api/v3/trade/cancel-order', '/api/v3/trade/cancel-strategy-order', '/api/v3/trade/modify-order', '/api/v3/trade/modify-strategy-order', '/api/v3/trade/place-order', '/api/v3/trade/place-strategy-order'],
    ask: ['usdt-futures', 'usdc-futures', 'spot'].flatMap((category) => ['place-order', 'batch-place', 'cancel-order', 'batch-cancel', 'modify-order'].map((topic) => `${category} ${topic}`)),
  },
  clock: ({ reach, host }) => reach.clock(`${host}/api/v3/market/tickers?category=USDT-FUTURES&symbol=BTCUSDT`, (a) => num(a.requestTime)),

  feeds: (hub) => [
    new Feed({
      open: () => hub.reach.stream(`${HOSTS[hub.network].ws}/public`, `bitget-uta${hub.network === 'testnet' ? '-demo' : ''}`),
      ping: ping(5_000),
      // Fifty topics a message: Bitget counts messages, fifty in five seconds.
      ask: (on, args) => `{"op":"${on ? 'subscribe' : 'unsubscribe'}","args":[${args}]}`,
      most: 50,
      take: news((raw) => hub.core.feed(0, raw)),
      hear: () => {},
      always: true,
      link: (l) => (l === 'closed' && hub.core.tell({ do: 'feedGone', line: 0 }), hub.setLink(l)),
      rtt: hub.sayRtt,
    }),
  ],

  lines(conn) {
    const { link, up, down, hear } = conn.line(0);
    return [new Line({ name: 'Bitget', open: () => open(conn), ping: ping(25_000), id: (m) => m.id || undefined, take: news(hear), hear: () => {}, link, up, down })];
  },

  async sign(conn, { method, path, query, body, quiet }) {
    const c = await conn.creds(quiet);
    // Signed, and so sent, sorted and unencoded.
    const plain = [...new URLSearchParams(query)].sort(([a], [b]) => (a < b ? -1 : 1)).map((kv) => kv.join('=')).join('&');
    return { query: plain, headers: await signedHeaders(c, conn.hub.reach.now(), `${method}${path}${plain && '?'}${plain}${body}`) };
  },

  /** Taken once a login signed with it goes through and shows its unified account, and it may not withdraw: a key of a classic one logs in and has none to show. */
  async tries(conn) {
    const ws = await open(conn);
    const no = await new Promise<string | null>((done) => {
      const timer = setTimeout(() => done('Bitget showed no unified account for this key: switch the account to UTA on Bitget'), 8_000);
      ws.onmessage = ({ data }) => {
        const m = String(data).startsWith('{') ? JSON.parse(String(data)) : null;
        const said = m?.arg?.topic === 'account' && Array.isArray(m.data) ? null : m?.event === 'error' ? `Bitget refused the account's stream: ${m.msg ?? m.code} — is the account on UTA?` : undefined;
        if (said !== undefined) (clearTimeout(timer), done(said));
      };
      ws.send(JSON.stringify({ op: 'subscribe', args: [{ instType: 'UTA', topic: 'account' }] }));
    });
    ws.close();
    if (no) throw new Error(no);
    const may = await conn.once('GET', '/api/v3/account/info');
    const list = may.got?.data?.permissions;
    if (!Array.isArray(list) || !list.length) throw unsaid('Bitget', may.no);
    if (list.some((p) => /withdraw/i.test(String(p)))) throw new Error(MAY_WITHDRAW);
    return {};
  },

  /** The core names the category and the topic in one. */
  frame(id, op, params) {
    const [category, topic] = op.split(' ');
    return `{"op":"trade","id":${JSON.stringify(id)},"category":"${category}","topic":"${topic}","args":${params}${topic!.includes('place') && PARTNER.bitget ? `,"apiCode":${JSON.stringify(PARTNER.bitget)}` : ''}}`;
  },
};
