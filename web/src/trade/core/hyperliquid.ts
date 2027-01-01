// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Hyperliquid on the order core: where it is, its one line, its signature, and
 * what may be signed. How it words things is in
 * `crates/order/src/exchanges/hyperliquid`.
 *
 * What is done to an account is an action, signed by its trading key: a key
 * that can trade and no more, though the exchange has actions of other kinds.
 * So each is read here before it is signed: one whose kind is not on the list,
 * or that carries anything beside what its kind has, is not signed. What is
 * signed is what was read, packed here, and never bytes from the core.
 */
import { API, Nonces, signAction } from '../hyperliquid';
import type { Signer } from '../signer';
import { Trunk, type Lost } from '../venues/reach';
import { withKey } from '../venues/rest';
import type { CoreConn, CoreHub, Exchange } from './hub';

/** The actions that may be signed, each with all it carries, in the order it is hashed. */
const MAY = new Map(
  Object.entries({
    order: 'type,orders,grouping',
    cancel: 'type,cancels',
    cancelByCloid: 'type,cancels',
    modify: 'type,oid,order',
    updateLeverage: 'type,asset,isCross,leverage',
    updateIsolatedMargin: 'type,asset,isBuy,ntli',
  }),
);

/** How long a read over HTTP may take. */
const READ_MS = 10_000;

const trunk = (hub: CoreHub) => hub.feeds[0] as Trunk;

export function hyperliquid(signer: () => Promise<Signer>): Exchange {
  const nonces = new Nonces();
  let asked = 0;
  /** A request's own name on the line is a number there. */
  const number = () => String(++asked);

  /** An action of this kind and no other, signed with the account's key; as `/exchange` takes it. */
  const signed = async ({ hub, ref }: CoreConn, op: string, text: string, quiet = false): Promise<string> => {
    const action = JSON.parse(text);
    if (action?.type !== op || Object.keys(action).join() !== MAY.get(op)) throw new Error(`tradoor does not sign ${op} like this: nothing was sent`);
    // There before the key is: it waits for nothing once it is read.
    const by = await signer();
    return JSON.stringify(await withKey(hub.env, ref.id, quiet, (key) => signAction(by, key, action, nonces.next(), hub.network)));
  };

  return {
    venue: 'hyperliquid',
    host: (network) => API[network].http,
    relayed: false,
    user: (ref) => ref.owner,
    may: { POST: ['/exchange'], ask: [...MAY.keys()] },
    // An action's time is this device's own: it may be a day off. Only whether the exchange answers is asked.
    clock: async (hub) => void (await hub.own.read!(hub, '/info', '{"type":"exchangeStatus"}')),

    /** Over the line where it is up, which has nothing to open; else over HTTP. */
    async read(hub, path, body) {
      if (trunk(hub).live) {
        const id = number();
        const said: string | Lost = await trunk(hub).ask(id, `{"method":"post","id":${id},"request":{"type":"info","payload":${body}}}`);
        if (typeof said === 'string') return said;
        // Nothing was sent that could have been taken.
        throw new Error('Hyperliquid did not answer');
      }
      let res: Response;
      try {
        res = await fetch(`${hub.host}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(READ_MS) });
      } catch {
        throw new Error('Hyperliquid could not be reached');
      }
      if (res.ok) return res.text();
      throw new Error(res.status === 429 ? 'Hyperliquid asks for fewer requests: wait a moment' : `Hyperliquid answered ${res.status}`);
    },

    feeds: (hub) => [
      new Trunk({
        name: 'Hyperliquid',
        open: () => hub.reach.only(API[hub.network].ws),
        ping: { every: 5_000, text: '{"method":"ping"}', pong: (raw) => raw.startsWith('{"channel":"pong"') },
        // A topic is its subscription, one a message.
        ask: (on, [topic]) => `{"method":"${on ? 'subscribe' : 'unsubscribe'}","subscription":${topic}}`,
        most: 1,
        always: true,
        id: (raw) => (raw.startsWith('{"channel":"post"') ? /"id":(\d+)/.exec(raw)?.[1] : undefined),
        // News goes to the core as it came: a pong and what became of a subscription do not.
        take: (raw) => !raw.startsWith('{"channel":"pong"') && (/^\{"channel":"(post|error|subscriptionResponse)"/.test(raw) || hub.core.feed(0, raw), true),
        hear: () => {},
        link: (l) => (l === 'closed' && hub.core.tell({ do: 'feedGone', line: 0 }), hub.setLink(l)),
        rtt: hub.sayRtt,
      }),
    ],

    lines: (conn) => [trunk(conn.hub).branch(conn.line(0))],

    async sign(conn, { body, quiet }) {
      const op = String(JSON.parse(body)?.type);
      return { headers: {}, body: await signed(conn, op, body, quiet) };
    },

    number,
    frame: async (id, op, action, conn) => `{"method":"post","id":${id},"request":{"type":"action","payload":${await signed(conn, op, action)}}}`,
  };
}
