// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** Gate on the order core: where it is, its sockets, its signature, and what may be signed. How it words things is in `crates/order/src/exchanges/gate`. */
import { asked, follows, GATE as HOSTS, login, secs, signedHeaders } from '../venues/gate-api';
import { num } from '../venues/common';
import { Feed, Line, loggedIn } from '../venues/reach';
import { MAY_WITHDRAW, type CoreConn, type Exchange } from './hub';

type Kind = 'futures' | 'spot';

/** Any time will do for Gate's ping. */
const ping = (kind: Kind, every: number) => ({ every, text: `{"time":1,"channel":"${kind}.ping"}`, pong: (_: string, m: any) => m?.channel === `${kind}.pong` });
/** News goes to the core as it came; a pong, and an answer (which has a header), is read here. */
const news = (to: (raw: string) => void) => (raw: string) => raw.includes('"result"') && !raw.includes('.pong"') && !raw.includes('"header"') && (to(raw), true);

/** Gate answers a request twice: that it took it (`ack`), then how it went. */
const answers = (m: any): string | undefined => (m.ack === true ? undefined : (m.request_id ?? m.data?.result?.req_id));

/** An account's socket, logged in and told what to follow: nothing, where only its key is tried. */
async function open(conn: CoreConn, kind: Kind, trying = false): Promise<WebSocket> {
  const { reach, network, words } = conn.hub;
  const ws = await reach.only(HOSTS[network][kind === 'spot' ? 'spot' : 'ws']);
  let uid = '';
  try {
    const c = await conn.creds(true);
    await loggedIn(ws, 'Gate', await login(kind, c, secs(reach.now())), (m) => {
      if (m.header?.channel !== `${kind}.login`) return undefined;
      uid = String(m.data?.result?.uid ?? '');
      return String(m.header.status) === '200' ? null : words(0, JSON.stringify(m.data?.errs ?? {}));
    });
    if (trying) return ws;
    // The perpetuals' are followed by the account's number: as the login names it, or as its figures did.
    const channels = await follows(kind, uid || (conn.state.uid ?? ''), c, secs(reach.now()));
    for (const m of channels) ws.send(JSON.stringify(m));
    return ws;
  } catch (e) {
    ws.close();
    throw e;
  }
}

const PERPS = '/api/v4/futures/usdt';
const SPOT = '/api/v4/spot';
const of = (base: string, paths: string[]) => paths.map((p) => `${base}/${p}`);

export const GATE: Exchange = {
  venue: 'gate',
  host: (network) => HOSTS[network].rest,
  // It answers a page what is public, on the real exchange alone, and refuses it what is signed.
  relayed: 'signed',
  carried: true,
  may: {
    GET: [...of(PERPS, ['accounts', 'positions', 'positions/{}', 'dual_comp/positions/{}', 'orders', 'orders/{}', 'my_trades', 'price_orders', 'account_book']), ...of(SPOT, ['accounts', 'open_orders', 'orders', 'orders/{}', 'my_trades'])],
    POST: [...of(PERPS, ['orders', 'price_orders', 'positions/{}/leverage', 'dual_comp/positions/{}/leverage']), `${SPOT}/orders`],
    PUT: of(PERPS, ['orders/{}', 'price_orders/amend/{}']),
    PATCH: [`${SPOT}/orders/{}`],
    DELETE: [...of(PERPS, ['orders/{}', 'price_orders/{}']), `${SPOT}/orders/{}`],
    ask: ['futures', 'spot'].flatMap((kind) => ['order_place', 'order_amend', 'order_cancel'].map((what) => `${kind}.${what}`)),
  },
  // The testnet tells no page the time: this device's is taken there.
  clock: async ({ reach, host, network }) => (network === 'testnet' ? undefined : reach.clock(`${host}${SPOT}/time`, (a) => num(a.server_time))),

  feeds(hub) {
    const feed = (i: number, kind: Kind, every: number) => ({
      open: () => hub.reach.stream(HOSTS[hub.network][kind === 'spot' ? 'spot' : 'ws'], kind === 'spot' ? 'gate-spot' : 'gate-perp'),
      ping: ping(kind, every),
      // Any number of markets a message; a book's has its depth and pace beside the market, and so one alone.
      ask: (on: boolean, topics: string[]) => {
        const channel = topics[0]!.split(' ')[0]!;
        const markets = topics.map((t) => t.slice(channel.length + 1));
        return { time: secs(hub.reach.now()), channel, event: on ? 'subscribe' : 'unsubscribe', payload: channel.endsWith('.order_book') ? [...markets, '20', kind === 'spot' ? '100ms' : '0'] : markets };
      },
      most: 100,
      apart: (topic: string) => topic.includes('.order_book '),
      take: news((raw) => hub.core.feed(i, raw)),
      hear: () => {},
    });
    const gone = (line: number) => hub.core.tell({ do: 'feedGone', line });
    return [
      new Feed({ ...feed(0, 'futures', 5_000), always: true, link: (l) => (l === 'closed' && gone(0), hub.setLink(l)), rtt: hub.sayRtt }),
      new Feed({ ...feed(1, 'spot', 15_000), link: (l) => l === 'closed' && gone(1) }),
    ];
  },

  lines: (conn) =>
    (['futures', 'spot'] as const).map((kind, i) => {
      const { link, up, down, hear } = conn.line(i);
      return new Line({ name: 'Gate', open: () => open(conn, kind), ping: ping(kind, 15_000), id: answers, take: news(hear), hear: () => {}, link, up, down });
    }),

  async sign(conn, { method, path, query, body, quiet }) {
    const c = await conn.creds(quiet);
    // Signed, and so sent, sorted and unencoded.
    const plain = [...new URLSearchParams(query)].sort(([a], [b]) => (a < b ? -1 : 1)).map((kv) => kv.join('=')).join('&');
    return { query: plain, headers: await signedHeaders(c, secs(conn.hub.reach.now()), method, path, plain, body) };
  },

  /**
   * Taken once a login signed with it goes through, unless Gate says it may withdraw. It does not say so of every key
   * (a sub-account's, one not let read the account), and its list has others' beside it, each key cut short with stars:
   * where it does not tell, the key is taken.
   */
  async tries(conn) {
    (await open(conn, 'futures', true)).close();
    const { got } = await conn.once('GET', '/api/v4/account/main_keys');
    const { k } = await conn.creds();
    const mine = (x: any) => {
      const shown = String(x?.key ?? '').replace(/\*+$/, '');
      return shown.length >= 6 && k.startsWith(shown);
    };
    const perms = (Array.isArray(got) ? got : []).filter(mine).flatMap((x) => (Array.isArray(x.perms) ? x.perms : []));
    if (perms.some((p) => /withdraw/i.test(String(p?.name)) && p.read_only !== true)) throw new Error(MAY_WITHDRAW);
    return {};
  },

  async frame(id, op, params, conn) {
    const c = await conn.creds();
    return asked(id, op, params, c, secs(conn.hub.reach.now()));
  },
};
