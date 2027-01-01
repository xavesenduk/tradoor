// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** An API key sealed by tradoor's server, opened in the trade worker; and Connect with Bybit, which hands its key over so. */
import { assertEquals } from 'jsr:@std/assert';
import { bybitOauth, type Ways } from './connect.ts';
import { lockOf, newLock } from './sealed.ts';
import { sealedTo } from './sealed-checks.ts';

// A pair made for this test alone, and what the server's own code sealed to it (`an_answer` in bins/server/src/sealed.rs).
const PAIR = { kty: 'EC', crv: 'P-256', d: 'FuTWVvs5JjU4veg-O5aOjF5FdA7rF4kv5yWPpHxrtFk', x: 'ITOf9YzHR4eEUUWJYuPK2rt2huWxX3ZdGwkpaLxJXxE', y: 'OOK0n_IGDqkoREPHlGexIhTsNBNspQ6eXkIrywSnd-Q' };
const ANSWER = {
  key: 'BI284OTvlq4y1UmdNn5rk4DXMRv3uy4V5ELBuLqn/V1ZrlfXoMt+q2/hzvk8pUYQdN6Z+s6ZTq+eOTSYaJTsG1U=',
  data: 'U89LDQFyypCG4IgmwL1RnHl4rvaVhbK3OxWnQhM6AqBRnE/SHqVIVFv0sRcL4PuDmDkYyOu7D1giP7lYZdFfyoVxwewHoJDLc8g3pAhcLT0iFfzYMrxeSSDABTU9',
};
const KEY = { api_key: 'bg_example', api_secret: 'a secret, + and /', passphrase: 'pass' };

async function pair(): Promise<CryptoKeyPair> {
  const P256 = { name: 'ECDH', namedCurve: 'P-256' };
  const { d: _, ...open } = PAIR;
  return { privateKey: await crypto.subtle.importKey('jwk', PAIR, P256, false, ['deriveBits']), publicKey: await crypto.subtle.importKey('jwk', open, P256, true, []) };
}

Deno.test("an answer the server's own code sealed opens here", async () => {
  assertEquals(await (await lockOf(await pair(), 'bitget')).open(ANSWER), KEY);
});

Deno.test('another exchange, another page, a changed answer and no answer at all open nothing', async () => {
  const mine = await lockOf(await pair(), 'bitget');
  assertEquals(await (await lockOf(await pair(), 'bybit')).open(ANSWER), null);
  assertEquals(await (await newLock('bitget')).open(ANSWER), null);
  assertEquals(await mine.open({ ...ANSWER, data: 'A' + ANSWER.data.slice(1) }), null);
  for (const bad of [null, {}, { key: 'AAAA', data: 'AAAA' }, { key: '!', data: '!' }]) assertEquals(await mine.open(bad), null);
});

Deno.test('each connection has a lock of its own', async () => {
  const [a, b] = [await newLock('bybit'), await newLock('bybit')];
  assertEquals([a.lock === b.lock, a.lock.length, b.lock.length], [false, 88, 88]);
});

/** Connect with Bybit against a pretend server; what it was asked, and the key tried. */
async function bybit(answer: (lock: string) => Response | Promise<Response>) {
  const asked: Record<string, string>[] = [];
  const tried: unknown[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (_: string, init: RequestInit) => {
    asked.push(JSON.parse(String(init.body)));
    return await answer(asked[0].lock);
  }) as unknown as typeof fetch;
  try {
    const ways: Ways = { tried: (venue, network, key, bound) => (tried.push([venue, network, key, bound]), Promise.resolve({} as never)), keep: () => Promise.resolve(null), auth: () => ({}) };
    return { no: await bybitOauth(ways, 'Mine', 'code1'), asked, tried };
  } finally {
    globalThis.fetch = real;
  }
}

Deno.test("Bybit's key comes sealed to the lock sent with its code", async () => {
  const { no, asked, tried } = await bybit(async (lock) => Response.json(await sealedTo(lock, 'bybit', { api_key: 'k', api_secret: 's' })));
  assertEquals([no, asked.length, asked[0].code, asked[0].lock.length], [null, 1, 'code1', 88]);
  assertEquals(tried, [['bybit', 'mainnet', { k: 'k', s: 's' }, true]]);
});

Deno.test("Bybit's no is told in the server's words, and a key in the open is not taken", async () => {
  const no = await bybit(() => Response.json({ error: 'Bybit refused it: token expired' }, { status: 502 }));
  assertEquals([no.no, no.tried.length], ['Bybit refused it: token expired', 0]);
  const open = await bybit(() => Response.json({ api_key: 'k', api_secret: 's' }));
  assertEquals([open.no, open.tried.length], ["tradoor's server answered 200", 0]);
});
