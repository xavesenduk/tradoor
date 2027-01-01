// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** Connect with Bitget in the trade worker: the wait at tradoor's server, and a key bound to it that never goes straight to Bitget. */
import { assertEquals } from 'jsr:@std/assert';
import { BITGET } from './core/bitget.ts';
import { compiled } from './core/checks.ts';
import { MAY_WITHDRAW, tried } from './core/hub.ts';
import { bitgetOauth, type Ways } from './connect.ts';
import type { AccountRef } from './protocol.ts';
import { newLock } from './sealed.ts';
import { sealedTo } from './sealed-checks.ts';

const KEY = { api_key: 'bg_1', api_secret: 's', passphrase: 'p' };
type Answer = (lock: string) => Response | Promise<Response>;
/** The key, sealed to whoever asks. */
const given: Answer = async (lock) => Response.json(await sealedTo(lock, 'bitget', KEY));

/** The server's answers for the key in turn, and a Bitget that takes the login and says what the key may do; what was opened, asked and kept. */
async function run(answers: Answer[], permissions = ['uta_mgt', 'uta_trade']) {
  const opened: string[] = [];
  const asked: string[] = [];
  const locks: string[] = [];
  const kept: { ref: Omit<AccountRef, 'id' | 'created'>; secret: string }[] = [];
  const real = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket, location: Object.getOwnPropertyDescriptor(globalThis, 'location') };
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    // The time on its clock is anybody's to ask for: nothing of the key's goes with it.
    if (String(url).startsWith('https://api.bitget.com/api/v3/market/tickers')) return Promise.resolve(Response.json({ requestTime: Date.now(), data: [] }));
    if (url === '/api/trade/bitget') {
      const { method, path } = JSON.parse(String(init!.body));
      asked.push(`${url} ${method} ${path}`);
      return Promise.resolve(Response.json({ code: '00000', data: { permissions } }));
    }
    const { lock, ...rest } = JSON.parse(String(init?.body ?? '{}'));
    if (lock) locks.push(lock);
    asked.push(`${url} ${init?.body ? JSON.stringify(rest) : ''}`.trim());
    return Promise.resolve().then(() => (url === '/api/oauth/bitget/key' ? answers.shift()!(lock) : Response.json({ ticket: 't1' })));
  }) as typeof fetch;
  globalThis.WebSocket = class {
    onopen?: () => void;
    onmessage?: (e: { data: string }) => void;
    constructor(url: string) {
      opened.push(url);
      setTimeout(() => this.onopen?.());
    }
    send(raw: string) {
      const m = JSON.parse(raw);
      setTimeout(() => this.onmessage?.({ data: JSON.stringify(m.op === 'login' ? { event: 'login', code: '0' } : { arg: { topic: 'account' }, data: [{}] }) }));
    }
    close() {}
  } as unknown as typeof WebSocket;
  Object.defineProperty(globalThis, 'location', { value: { origin: 'https://tradoor.test' }, configurable: true });
  try {
    const env = { say() {}, activity: () => () => {}, secret: async () => null, auth: () => ({}) } as never;
    const ways: Ways = {
      tried: (venue, network, key, bound) => (assertEquals(venue, 'bitget'), tried(BITGET, compiled(), network, env, key, bound)),
      keep: (ref, secret) => (kept.push({ ref, secret: new TextDecoder().decode(secret) }), Promise.resolve(null)),
      auth: () => ({}),
    };
    const no = await bitgetOauth(ways, 'Mine', 'abc');
    return { no, opened, asked, kept, locks };
  } finally {
    globalThis.fetch = real.fetch;
    globalThis.WebSocket = real.WebSocket;
    if (real.location) Object.defineProperty(globalThis, 'location', real.location);
  }
}

Deno.test("the key is waited for, tried through tradoor's server alone, and kept as bound to it", async () => {
  const { no, opened, asked, kept, locks } = await run([() => Response.json({ waiting: true }, { status: 202 }), given]);
  assertEquals(no, null);
  assertEquals([locks.length, new Set(locks).size, atob(locks[0]).length], [2, 1, 65], 'one public half for the whole wait');
  assertEquals(asked, ['/api/oauth/bitget/key {"serial":"abc"}', '/api/oauth/bitget/key {"serial":"abc"}', '/api/trade/bitget/ticket', '/api/trade/bitget GET /api/v3/account/info']);
  assertEquals(opened, ['wss://tradoor.test/api/relay/ws/trade/bitget?ticket=t1'], 'never straight to Bitget');
  assertEquals(kept, [{ ref: { venue: 'bitget', network: 'mainnet', owner: 'bg_1', label: 'Mine', mode: 'trade', agent: 'bg_1', validUntil: 0, bound: true }, secret: '{"k":"bg_1","s":"s","p":"p"}' }]);
});

Deno.test('one Bitget made that may withdraw is refused as a pasted one is', async () => {
  const { no, kept } = await run([given], ['uta_trade', 'withdraw']);
  assertEquals([no, kept.length], [MAY_WITHDRAW, 0]);
});

Deno.test('a line lost while it waits is asked again', async () => {
  const { no, kept } = await run([() => { throw new Error('asleep'); }, given]);
  assertEquals([no, kept.length], [null, 1]);
});

Deno.test("a try that ended says why in the server's words, and keeps nothing", async () => {
  const { no, kept } = await run([() => Response.json({ error: 'Bitget did not connect the account' }, { status: 409 })]);
  assertEquals([no, kept.length], ['Bitget did not connect the account', 0]);
});

Deno.test('a key that came unsealed, or sealed to another page, is not taken', async () => {
  const open = await run([() => Response.json(KEY)]);
  assertEquals([open.no, open.kept.length], ["tradoor's server answered 200", 0]);
  const other = (await newLock('bitget')).lock;
  const wrong = await run([async () => Response.json(await sealedTo(other, 'bitget', KEY))]);
  assertEquals([wrong.no, wrong.kept.length], ["The key tradoor's server sent did not open here: connect again", 0]);
});
