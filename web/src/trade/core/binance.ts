// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Binance on the order core: where it is, its sockets, its signature, and what
 * may be signed. How it words things is in `crates/order/src/exchanges/binance`.
 *
 * Its perpetuals and its spot are two exchanges there with one key: orders of
 * the first go over a socket or over REST, all of spot over a socket of its
 * own. What happens to the perpetuals comes on a stream opened with a key
 * given out for that (`listen.ts`).
 */
import { PARTNER } from '../partner';
import { HOSTS, PING, signedParams, signedQuery, STREAM_PING } from '../venues/binance-api';
import { num } from '../venues/common';
import { Feed, Line, loggedIn } from '../venues/reach';
import { KEY_REFUSED, type CoreConn, type Exchange } from './hub';
import { FirstLine, Listen } from './listen';

/** What names its kind is news, and goes to the core as it came; an answer has none, and is read here. */
const news = (to: (raw: string) => void, mark = '"e":') => (raw: string) => raw.includes(mark) && (to(raw), true);

/** Read of the spot wallet: its key is asked for quietly, as for anything read. */
const READS = ['account.status', 'openOrders.status', 'order.status', 'allOrders', 'myTrades'];
/** For anyone to ask: not signed. */
const PRICE = 'ticker.price';

/** The key the account's stream opens with: asked for with the API key alone, no signature. It lasts an hour from when it is last asked about. */
function listening(conn: CoreConn): Listen {
  const { reach, env, host } = conn.hub;
  const ask = async (method: 'POST' | 'PUT') => {
    const { refused, json } = await reach.signed(env, host, { method, path: '/fapi/v1/listenKey', headers: { 'X-MBX-APIKEY': (await conn.creds(true)).k } });
    return { no: refused ?? (num(json?.code) < 0 ? conn.hub.words(json.code, json.msg) : null), json };
  };
  return new Listen(
    {
      async ask() {
        const { no, json } = await ask('POST');
        if (no || !json?.listenKey) throw new Error(no ?? 'Binance gave no key for the account stream');
        return json.listenKey;
      },
      // -1125: there is no such key any more.
      keep: async () => num((await ask('PUT')).json?.code) !== -1125,
      every: 30 * 60_000,
    },
    0,
  );
}

const code = (of: string) => (of ? `x-${of}` : '');

export const BINANCE: Exchange = {
  venue: 'binance',
  host: (network, path = '') => HOSTS[network][path.startsWith('/api/') ? 'spot' : 'rest'],
  codes: () => [code(PARTNER.binance), code(PARTNER.binanceSpot)],
  may: {
    GET: ['v1/accountConfig', 'v1/allOrders', 'v1/income', 'v1/leverageBracket', 'v1/openAlgoOrders', 'v1/openOrders', 'v1/order', 'v1/symbolConfig', 'v1/userTrades', 'v3/account', 'v3/positionRisk'].map((p) => `/fapi/${p}`),
    POST: ['algoOrder', 'leverage', 'marginType', 'order', 'positionMargin'].map((p) => `/fapi/v1/${p}`),
    PUT: ['/fapi/v1/order'],
    DELETE: ['/fapi/v1/algoOrder', '/fapi/v1/order'],
    ask: ['algoOrder.cancel', 'algoOrder.place', 'order.cancel', 'order.cancelReplace', 'order.modify', 'order.place', PRICE, ...READS],
  },
  clock: ({ reach, host }) => reach.clock(`${host}/fapi/v1/time`, (a) => num(a.serverTime)),

  feeds(hub) {
    const h = HOSTS[hub.network];
    const feed = (i: number, url: string, relay: string, mark?: string) => ({
      open: () => hub.reach.stream(url, relay),
      ping: STREAM_PING,
      ask: (on: boolean, params: string[]) => ({ method: on ? 'SUBSCRIBE' : 'UNSUBSCRIBE', params, id: 2 }),
      most: 100,
      take: news((raw) => hub.core.feed(i, raw), mark),
      hear: () => {},
    });
    const gone = (line: number) => hub.core.tell({ do: 'feedGone', line });
    return [
      // Prices and books come on one socket, marks on another: Binance splits its streams so.
      new Feed({ ...feed(0, `${h.streams}/public/ws`, 'binance-perp-book'), always: true, link: (l) => (l === 'closed' && gone(0), hub.setLink(l)), rtt: hub.sayRtt }),
      new Feed(feed(1, `${h.streams}/market/ws`, 'binance-perp')),
      // Spot's partial books do not name their pair: asked for combined, each comes under its stream's name.
      new Feed({ ...feed(2, h.spotStreams, 'binance-spot', '"stream"'), hello: { method: 'SET_PROPERTY', params: ['combined', true], id: 3 }, link: (l) => l === 'closed' && gone(2) }),
    ];
  },

  lines(conn) {
    const { hub } = conn;
    const { reach, env } = hub;
    const h = HOSTS[hub.network];
    const [orders, user, spot] = [conn.line(0), conn.line(1), conn.line(2)];
    const listen = listening(conn);
    const own = { name: 'Binance', ping: PING, id: (m: any) => m.id ?? undefined, hear: () => {} };
    const stream: Line = new FirstLine(
      {
        ...own,
        async open() {
          const key = await listen.key();
          return reach.socket(`${h.streams}/private/stream?streams=${key}`, { env, key });
        },
        ping: STREAM_PING,
        id: () => undefined,
        take: news(user.hear),
        link: user.link,
        up: user.up,
        down: user.down,
      },
      listen,
      () => stream.reopen(),
    );
    const wallet = async () => {
      const ws = await reach.socket(h.spotOrders, { env, line: 'spot' });
      try {
        const params = await signedParams(await conn.creds(true), {}, reach.now());
        return await loggedIn(ws, 'Binance', { id: 'login', method: 'userDataStream.subscribe.signature', params }, (m) => (m.id !== 'login' ? undefined : m.status === 200 ? null : hub.words(m.error?.code, m.error?.msg, true)));
      } catch (e) {
        ws.close();
        throw e;
      }
    };
    return [
      new Line({ ...own, open: () => reach.socket(h.orders, { env, line: 'orders' }), link: orders.link, up: orders.up, down: orders.down }),
      stream,
      new Line({ ...own, open: wallet, take: news(spot.hear), link: spot.link, up: spot.up, down: spot.down }),
    ];
  },

  async sign(conn, { query, quiet }) {
    const c = await conn.creds(quiet);
    return { query: await signedQuery(c, Object.fromEntries(new URLSearchParams(query)), conn.hub.reach.now()), headers: { 'X-MBX-APIKEY': c.k } };
  },

  async tries(conn) {
    await signedQuery(await conn.creds(), {}, 0).catch(() => Promise.reject(new Error('This is not a key Binance signs with: paste its secret, or the private key of the pair you made, whole')));
    const { no, got } = await conn.once('GET', '/fapi/v1/accountConfig');
    if (no) throw new Error(no);
    if (got.canTrade === false) throw new Error('Binance does not let this account trade futures now: open Futures on Binance first');
    // An order checked and never placed: a key that may only read is refused here, not on the first real one.
    const test = await conn.once('POST', '/fapi/v1/order/test', `symbol=BTCUSDT&side=BUY&type=MARKET&quantity=0.002${got.dualSidePosition ? '&positionSide=LONG' : ''}`);
    if (test.no && KEY_REFUSED.test(test.no)) throw new Error('This API key may only read: turn Futures on for it on Binance. Binance lets a key trade only when it is bound to IP addresses, or when it is a key pair you made yourself');
    return {};
  },

  async frame(id, method, text, conn) {
    const params = JSON.parse(text);
    return JSON.stringify({ id, method, params: method === PRICE ? params : await signedParams(await conn.creds(READS.includes(method)), params, conn.hub.reach.now()) });
  },
};
