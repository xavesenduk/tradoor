// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Lighter on the order core: where it is, its one line, its signer, and what
 * may be signed. How it words things is in
 * `crates/order/src/exchanges/lighter`.
 *
 * What is done to an account is a transaction, signed by its API key. So each
 * is read here before it is signed: one whose kind is not on the list, or that
 * carries anything beside what its kind has, is not. What is signed is what
 * was read, by tradoor's own signer, which can make no transfer and no
 * withdrawal of anything. A read of the account's own goes with a pass the key
 * signed, good for reading alone; it stays here, as the key does.
 */
import { FORM, LIGHTER, lighterForm, PASS_S, type Tx } from '../lighter';
import type { LighterSign } from '../lighter-signer';
import { toHex } from '../signer';
import { Trunk } from '../venues/reach';
import { withKey } from '../venues/rest';
import type { CoreConn, CoreHub, Exchange } from './hub';

/** What may be signed, each with all it carries. */
const MAY = new Map(
  Object.entries({
    order: 'op,order,nonce',
    grouped: 'op,grouping,orders,nonce',
    cancel: 'op,market,index,nonce',
    cancelAll: 'op,cancelTif,cancelTime,cancelMarket,nonce',
    modify: 'op,market,index,base,price,trigger,nonce',
    leverage: 'op,market,fraction,marginMode,nonce',
  }),
);
const ORDER = 'market,clientOrder,base,price,ask,type,tif,reduce,trigger,expiry';

/** What of an account's own may be followed on the line, and whether only its key may. */
const OWN = new Map([['account_all_positions', false], ['account_all_orders', true], ['account_tx', true]]);

/** Every field a number that is what it says, or a list of orders, or an order's number there in words, digit for digit: as a number it may be rounded to another's. */
const numbers = (o: object): boolean => Object.values(o).every(Number.isSafeInteger);
const is = (o: any, fields: string | undefined): boolean => !!o && fields !== undefined && Object.keys(o).join() === fields;

function fair(row: any): boolean {
  if (!is(row, MAY.get(row?.op))) return false;
  const { op, order, orders, index, ...rest } = row;
  const list = op === 'order' ? [order] : op === 'grouped' ? orders : [];
  return numbers(rest) && (index === undefined || (typeof index === 'string' && /^\d{1,19}$/.test(index))) && Array.isArray(list) && list.every((o) => is(o, ORDER) && numbers(o));
}

const trunk = (hub: CoreHub) => hub.feeds[0] as Trunk;

export function lighter(signer: () => Promise<LighterSign>): Exchange {
  const passes = new WeakMap<CoreConn, { token: string; until: number }>();
  /** Channels asked for, to the request each answers. */
  const watched = new Map<string, string>();

  const who = ({ hub, ref }: CoreConn) => ({ chain: LIGHTER[hub.network].chain, account: ref.accountIndex, apiKey: ref.apiKeyIndex });

  /** Transactions of these kinds and no other, signed with the account's key. */
  const signed = async (conn: CoreConn, text: string): Promise<Tx[]> => {
    const rows = JSON.parse(text);
    if (!Array.isArray(rows) || !rows.length || !rows.every(fair)) throw new Error('tradoor does not sign an order like this: nothing was sent');
    // There before the key is: it waits for nothing once it is read.
    const sign = await signer();
    return withKey(conn.hub.env, conn.ref.id, false, (raw) => {
      const key = `0x${toHex(raw)}`;
      return rows.map((row) => {
        const { error, txType, txInfo } = sign({ ...row, ...who(conn), key });
        if (error) throw new Error(`${error}: nothing was sent`);
        return { txType, txInfo };
      });
    });
  };

  /** What shows whose the account is, for a read of it. */
  const pass = async (conn: CoreConn, quiet: boolean): Promise<string> => {
    const have = passes.get(conn);
    if (have && have.until > Date.now() + 60_000) return have.token;
    const sign = await signer();
    const deadline = Math.floor(Date.now() / 1000) + PASS_S;
    const { error, authToken: token } = await withKey(conn.hub.env, conn.ref.id, quiet, (raw) => sign({ op: 'auth', ...who(conn), deadline, key: `0x${toHex(raw)}` }));
    if (error) throw new Error(error);
    passes.set(conn, { token, until: deadline * 1000 });
    return token;
  };

  /** What a message answers: a transaction by its name; a channel's first by the channel's, a refusal of one too, or else of the last asked for. */
  const answers = (raw: string): string | undefined => {
    const id = /"id":\s*"(td\w+)"/.exec(raw)?.[1];
    if (id || !watched.size) return id;
    const no = raw.startsWith('{"error"');
    if (!no && !/"type":\s*"subscribed\//.test(raw)) return undefined;
    const about = (no ? /([a-z_]+:\d+)"/ : /"channel":\s*"([a-z_]+:\d+)"/).exec(raw)?.[1] ?? (no ? [...watched.keys()].pop() : undefined);
    const asked = watched.get(about!);
    watched.delete(about!);
    return asked;
  };

  return {
    venue: 'lighter',
    host: (network) => LIGHTER[network].http,
    relayed: false,
    user: (ref) => (ref.accountIndex === undefined ? '' : ref.mode === 'trade' ? `${ref.accountIndex}/${ref.apiKeyIndex}` : String(ref.accountIndex)),
    may: { GET: ['/api/v1/accountActiveOrders', '/api/v1/accountInactiveOrders', '/api/v1/accountOrders', '/api/v1/trades'], POST: ['/api/v1/sendTx', '/api/v1/sendTxBatch'], ask: ['send', 'watch'] },
    // A transaction carries no time but its end, four weeks on. Only whether the exchange answers is asked.
    clock: async (hub) => void (await hub.reach.get(`${hub.host}/`)),

    feeds: (hub) => [
      new Trunk({
        name: 'Lighter',
        open: () => hub.reach.only(LIGHTER[hub.network].ws),
        ping: { every: 5_000, text: '{"type":"ping"}', pong: (raw) => raw.startsWith('{"type":"pong"') },
        ask: (on, [channel]) => `{"type":"${on ? 'subscribe' : 'unsubscribe'}","channel":"${channel}"}`,
        most: 1,
        always: true,
        id: answers,
        // News goes to the core as it came: a pong and what became of a subscription do not.
        take: (raw) => !raw.startsWith('{"type":"pong"') && (/^\{"(error|type|session_id)"/.test(raw) || hub.core.feed(0, raw), true),
        hear: () => {},
        link: (l) => (l === 'closed' && (watched.clear(), hub.core.tell({ do: 'feedGone', line: 0 })), hub.setLink(l)),
        rtt: hub.sayRtt,
      }),
    ],

    lines: (conn) => [trunk(conn.hub).branch(conn.line(0))],

    async sign(conn, { method, body, quiet }) {
      if (method === 'GET') return { headers: { authorization: await pass(conn, quiet) } };
      return { headers: FORM, body: lighterForm(await signed(conn, body)) };
    },

    async frame(id, op, text, conn) {
      if (op === 'watch') {
        const [what, of, more] = text.split('/');
        const own = OWN.get(what!);
        if (own === undefined || of !== String(conn.ref.accountIndex) || more !== undefined) throw new Error(`tradoor does not follow ${text}`);
        const auth = own ? { auth: await pass(conn, true) } : {};
        watched.set(`${what}:${of}`, id);
        return JSON.stringify({ type: 'subscribe', channel: text, ...auth });
      }
      const txs = await signed(conn, text);
      // What was signed goes as it is, to the last figure of it.
      if (txs.length === 1) return `{"type":"jsonapi/sendtx","data":{"id":"${id}","tx_type":${txs[0]!.txType},"tx_info":${txs[0]!.txInfo}}}`;
      return JSON.stringify({ type: 'jsonapi/sendtxbatch', data: { id, tx_types: JSON.stringify(txs.map((t) => t.txType)), tx_infos: JSON.stringify(txs.map((t) => t.txInfo)) } });
    },
  };
}
