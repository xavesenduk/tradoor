// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * BingX on the order core: where it is, its sockets, its signature, and what
 * may be signed. How it words things is in `crates/order/src/exchanges/bingx`.
 *
 * Every order goes over REST. Its sockets only tell, and open with a key they
 * are given for that (`listen.ts`).
 */
import { BUSY, freeAt, HOSTS, PING, signedQuery, SPOT_PING, type Params } from '../venues/bingx-api';
import { num, unanswered } from '../venues/common';
import { Pace } from '../venues/pace';
import { Feed, Line } from '../venues/reach';
import { KEY_REFUSED, MAY_WITHDRAW, unsaid, type CoreConn, type Exchange } from './hub';
import { FirstLine, Listen } from './listen';

/** News goes to the core as it came: a ping and a pong are read here. */
const news = (to: (raw: string) => void) => (raw: string) => raw.startsWith('{') && !/"p[io]ng"\s*:/.test(raw) && (to(raw), true);

const of = (base: string, paths: string[]) => paths.map((p) => `/openApi/${base}/${p}`);

/** Everything BingX is asked is in the query, signed sorted and as it reads. */
async function signed(conn: CoreConn, params: Params, quiet: boolean) {
  const c = await conn.creds(quiet);
  return { query: await signedQuery(c, params, conn.hub.reach.now()), headers: { 'X-BX-APIKEY': c.k } };
}

const STREAM = '/openApi/user/auth/userDataStream';

/** It lasts an hour from when it is last asked about; the same again while it is good. */
function listening(conn: CoreConn): Listen {
  const { reach, env, host } = conn.hub;
  /** Asked for too often, it is not given for five minutes: asked again sooner, it would be five more. */
  const pace = new Pace('BingX');
  const ask = async (method: 'POST' | 'PUT', params: Params = {}): Promise<{ no: string | null; status?: number; json?: any }> => {
    const held = await pace.turn(method, 1);
    if (held) return { no: held };
    const { refused, status, json } = await reach.signed(env, host, { method, path: STREAM, ...(await signed(conn, params, true)) });
    const [code, text] = [num(json?.code), String(json?.msg ?? '')];
    if (BUSY.has(String(code))) pace.close(method, freeAt(String(code), text));
    return { no: refused || (code ? conn.hub.words(code, text) : null), status, json };
  };
  return new Listen({
    async ask() {
      const { no, json } = await ask('POST');
      const key = json?.data?.listenKey ?? json?.listenKey;
      if (no || !key) throw new Error(no ?? 'BingX gave no key for the account stream');
      return key;
    },
    async keep(listenKey) {
      const { no, status, json } = await ask('PUT', { listenKey });
      // Kept, it is answered with nothing at all.
      return no === null || unanswered(no) || status === 204 || (status === 200 && !json) || pace.shutUntil('PUT') > 0;
    },
    every: 25 * 60_000,
  });
}

/** What a key may do, by its number there. */
const MAY = { read: 2, futures: 3, withdraw: 5 };

export const BINGX: Exchange = {
  venue: 'bingx',
  host: (network) => HOSTS[network].rest,
  may: {
    GET: [
      ...of('swap', ['v1/positionSide/dual', 'v2/trade/allOrders', 'v2/trade/fillHistory', 'v2/trade/leverage', 'v2/trade/marginType', 'v2/trade/openOrders', 'v2/trade/order', 'v2/user/income', 'v2/user/positions', 'v3/user/balance']),
      ...of('spot/v1', ['account/balance', 'trade/historyOrders', 'trade/myTrades', 'trade/openOrders', 'trade/query']),
    ],
    POST: [...of('swap', ['v1/trade/cancelReplace', 'v2/trade/batchOrders', 'v2/trade/leverage', 'v2/trade/marginType', 'v2/trade/order', 'v2/trade/positionMargin']), ...of('spot/v1/trade', ['cancel', 'order', 'order/cancelReplace'])],
    DELETE: of('swap/v2/trade', ['batchOrders', 'order']),
    ask: [],
  },
  // tradoor's server keeps an answer for two seconds: the time is asked for by the moment, so never an old one.
  clock: ({ reach, host }) => reach.clock(`${host}/openApi/swap/v2/server/time?timestamp=${Date.now()}`, (a) => num(a.data?.serverTime)),

  feeds(hub) {
    const h = HOSTS[hub.network];
    // One topic a message, named again in its answer.
    const feed = (i: number) => ({ ask: (on: boolean, [topic]: string[]) => ({ id: topic, reqType: on ? 'sub' : 'unsub', dataType: topic }), most: 1, take: news((raw) => hub.core.feed(i, raw)), hear: () => {} });
    const gone = (line: number) => hub.core.tell({ do: 'feedGone', line });
    return [
      new Feed({ ...feed(0), ...PING, open: () => hub.reach.stream(h.streams, 'bingx-perp'), always: true, link: (l) => (l === 'closed' && gone(0), hub.setLink(l)), rtt: hub.sayRtt }),
      new Feed({ ...feed(1), ...SPOT_PING, open: () => hub.reach.stream(h.spotStreams, 'bingx-spot'), link: (l) => l === 'closed' && gone(1) }),
    ];
  },

  lines(conn) {
    const { reach, network, env } = conn.hub;
    const h = HOSTS[network];
    const listen = listening(conn);
    const open = async (at: string, line?: string) => {
      const key = await listen.key();
      return reach.socket(`${at}?listenKey=${key}`, { env, key, ...(line ? { line } : {}) });
    };
    const [user, spot] = [conn.line(0), conn.line(1)];
    const first = new FirstLine({ name: 'BingX', open: () => open(h.streams), ...PING, id: () => undefined, take: news(user.hear), hear: () => {}, link: user.link, up: user.up, down: user.down }, listen, () => lines.forEach((l) => l.reopen()));
    const lines: Line[] = [first];
    if (h.spotStreams) {
      const line: Line = new Line({
        name: 'BingX',
        open: () => open(h.spotStreams, 'spot'),
        ...SPOT_PING,
        id: () => undefined,
        take: news(spot.hear),
        hear: () => {},
        link: spot.link,
        up: () => {
          for (const dataType of ['spot.executionReport', 'ACCOUNT_UPDATE']) line.tell({ id: dataType, reqType: 'sub', dataType });
          spot.up();
        },
        down: spot.down,
      });
      lines.push(line);
    }
    return lines;
  },

  sign: (conn, { query, quiet }) => signed(conn, Object.fromEntries(new URLSearchParams(query)), quiet),

  /** Let read the account and trade perpetuals, and not withdraw. */
  async tries(conn) {
    const { no, got } = await conn.once('GET', '/openApi/swap/v1/positionSide/dual');
    if (no) throw new Error(no);
    const may = await conn.once('GET', '/openApi/v1/account/apiPermissions');
    const list = (may.got?.data ?? may.got)?.permissions;
    if (!Array.isArray(list) || !list.length) throw unsaid('BingX', may.no);
    const ids = list.map(Number);
    if (ids.includes(MAY.withdraw)) throw new Error(MAY_WITHDRAW);
    if (!(ids.includes(MAY.read) && ids.includes(MAY.futures))) throw new Error(conn.hub.words(100004));
    // An order checked and never placed: a key that may only read is refused here, not on the first real one.
    const test = await conn.once('POST', '/openApi/swap/v2/trade/order/test', `symbol=BTC-USDT&side=BUY&positionSide=${String((got.data ?? got).dualSidePosition) === 'true' ? 'LONG' : 'BOTH'}&type=MARKET&quantity=0.001`);
    if (test.no && KEY_REFUSED.test(test.no)) throw new Error(test.no);
    return {};
  },

  frame: () => Promise.reject(new Error('BingX takes nothing over a line')),
};
