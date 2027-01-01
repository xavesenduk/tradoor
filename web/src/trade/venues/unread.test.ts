// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
import { assertEquals, assertRejects } from 'jsr:@std/assert';
import type { FromWorker } from '../protocol.ts';
import { rig, type Name } from './cex.harness.ts';
import type { Route } from './route.ts';

const NAMES: Name[] = ['binance', 'bybit', 'okx', 'bingx', 'bitunix'];
const whys = (says: FromWorker[]) => says.flatMap((m) => (m.t === 'unread' ? [m.why] : []));

/** An account whose reads end as a test says: refused by Bybit with a number, never answered (words), or read. */
function reading(loaded: boolean) {
  const { c, hub, says } = rig('bybit');
  c.loaded = loaded;
  const real = hub.reach.signed;
  // The clock read again after a read that was lost changes nothing here.
  (hub as unknown as { setClock(): Promise<void> }).setClock = () => Promise.reject(new Error('no clock'));
  const read = async (no: number | string | null) => {
    hub.reach.signed = no === null ? real : async () => (typeof no === 'number' ? { json: { retCode: no, retMsg: '', result: {} }, status: 200, refused: null } : { json: null, status: 0, refused: no });
    await c.snapshot();
  };
  return { c, says, read, said: () => whys(says) };
}
const [BOUND, EXPIRED] = ['This API key is bound to another IP address: on Bybit, take its IP addresses off', 'This API key has expired: make a new one on Bybit'];

Deno.test('an account never read says why at once, once, and again when the reason changes', async () => {
  const { c, read, said } = reading(false);
  for (const no of [10010, 10010, 33004, null, null]) await read(no);
  assertEquals(said(), [BOUND, EXPIRED, null]);
  c.unsubscribe();
});

Deno.test('one read before misses two reads in a row unsaid, and the third is said', async () => {
  const { c, read, said } = reading(false);
  for (const no of [null, 10010, 10010, null, 10010, 10010]) await read(no);
  assertEquals(said(), []);
  await read(10010);
  assertEquals(said(), [BOUND]);
  c.unsubscribe();
});

Deno.test('locked keys are left to the ticket, and a read with no reason still has words', async () => {
  const { c, read, said } = reading(false);
  await read('The keys are locked: unlock them to trade');
  assertEquals(said(), []);
  await read('');
  assertEquals(said().length, 1);
  assertEquals(!!said()[0], true);
  c.unsubscribe();
});

Deno.test("Bybit's key bound to another address: the page is told so, and shown no empty account", async () => {
  const { c, hub, says } = rig('bybit');
  c.loaded = false;
  const real = hub.reach.signed;
  hub.reach.signed = async () => ({ json: { retCode: 10010, retMsg: 'Unmatched IP, please check your API key\'s bound IP addresses.', result: {} }, status: 200, refused: null });
  await c.snapshot();
  await new Promise((r) => setTimeout(r, 80));
  assertEquals(whys(says), ['This API key is bound to another IP address: on Bybit, take its IP addresses off']);
  assertEquals(says.filter((m) => m.t === 'state'), []);
  hub.reach.signed = real;
  await c.snapshot();
  assertEquals(whys(says), ['This API key is bound to another IP address: on Bybit, take its IP addresses off', null]);
  c.unsubscribe();
});

Deno.test('no answer at all, and nothing on the page yet: asked for again in 2 s, 3, 4 and 5; refused, or read once before, ever later', async () => {
  const waits = async (loaded: boolean, no: string | number, times: number) => {
    const { c, read } = reading(loaded);
    const out: number[] = [];
    for (let i = 0; i < times; i++) {
      await read(no);
      out.push(Math.round((c.unreadUntil - Date.now()) / 1000));
    }
    c.unsubscribe();
    return out;
  };
  assertEquals(await waits(false, "tradoor's server could not be reached", 11), [2, 3, 4, 5, 5, 5, 5, 5, 30, 30, 30]);
  assertEquals(await waits(true, "tradoor's server could not be reached", 4), [5, 10, 20, 30]);
  assertEquals(await waits(false, 10010, 4), [5, 10, 20, 30]);
  assertEquals(await waits(false, 'Bybit asks for fewer requests: wait a moment', 4), [5, 10, 20, 30]);
});

Deno.test("an account added while tradoor's server starts again loads by itself as it comes back", async () => {
  const { c, hub, says } = rig('bybit');
  c.loaded = false;
  const real = hub.reach.signed;
  (hub as unknown as { setClock(): Promise<void> }).setClock = () => Promise.reject(new Error('no clock'));
  hub.reach.signed = async () => ({ json: null, status: 502, refused: "tradoor's server could not be reached" });
  await c.snapshot();
  const at = Date.now();
  hub.reach.signed = real;
  while (!c.loaded && Date.now() - at < 6_000) await new Promise((r) => setTimeout(r, 50));
  assertEquals([c.loaded, whys(says)], [true, ["tradoor's server could not be reached", null]]);
  assertEquals(Date.now() - at < 3_000, true);
  c.unsubscribe();
});

for (const name of NAMES) {
  Deno.test(`${name}: not reached, then read after all`, async () => {
    const { c, hub, says } = rig(name);
    c.loaded = false;
    const real = hub.reach.signed;
    hub.reach.signed = async () => ({ json: null, status: 0, refused: 'could not be reached' });
    await c.snapshot();
    assertEquals(whys(says), ['could not be reached']);
    hub.reach.signed = real;
    await c.snapshot();
    assertEquals(whys(says), ['could not be reached', null]);
    c.unsubscribe();
  });
}

Deno.test('turned away: the user’s own connection is told apart from tradoor’s server', async () => {
  const { hub } = rig('bybit');
  const h = hub as unknown as { read(url: string): Promise<unknown>; reach: { get(url: string): Promise<Response>; route: Route } };
  h.reach.get = async () => new Response('{}', { status: 403 });
  await assertRejects(() => h.read('https://api.bybit.com/x'), Error, 'Bybit does not serve this network (403)');
  h.reach.route.fail();
  await assertRejects(() => h.read('https://api.bybit.com/x'), Error, "Bybit refused tradoor's server (403)");
});

Deno.test('refused for its time, or a network left behind: the clock and the way are read again, and the account at once', async () => {
  for (const no of [{ json: { retCode: 10002, retMsg: 'invalid request', result: {} }, status: 200, refused: null }, { json: null, status: 0, refused: 'Bybit could not be reached' }]) {
    const { c, hub, says } = rig('bybit');
    c.loaded = false;
    const real = hub.reach.signed;
    let asked = 0;
    hub.reach.signed = async () => no;
    (hub as unknown as { setClock(): Promise<void> }).setClock = async () => void (asked++, (hub.reach.signed = real));
    await c.snapshot();
    assertEquals([asked, c.loaded, whys(says)], [1, true, []]);
    c.unsubscribe();
  }
});

Deno.test('put right by nothing: said, and the exchange not asked over and over', async () => {
  const { c, hub, says } = rig('bybit');
  c.loaded = false;
  let asked = 0;
  hub.reach.signed = async () => ({ json: null, status: 0, refused: 'Bybit could not be reached' });
  (hub as unknown as { setClock(): Promise<void> }).setClock = () => (asked++, Promise.reject(new Error('Bybit does not serve this network')));
  await c.snapshot();
  await c.snapshot();
  await c.snapshot();
  assertEquals([asked, whys(says)], [1, ['Bybit does not serve this network']]);
  c.unsubscribe();
});

Deno.test('Bybit from a carrier that lets its name hang: read as from anywhere else', async () => {
  const { c, hub, says } = rig('bybit');
  c.loaded = false;
  const real = hub.reach.signed as unknown as (...a: unknown[]) => Promise<unknown>;
  // Bybit's own rule: a request stamped a second ahead of its clock, or five behind, is refused.
  hub.reach.signed = (async (env: unknown, host: string, req: { headers: Record<string, string> }) => {
    const ahead = Number(req.headers['X-BAPI-TIMESTAMP']) - Date.now();
    return ahead < 1000 && ahead > -5000 ? real(env, host, req) : { json: { retCode: 10002, retMsg: 'invalid request', result: {} }, status: 200, refused: null };
  }) as unknown as typeof hub.reach.signed;
  const was = globalThis.fetch;
  globalThis.fetch = ((url: string, init: RequestInit = {}) =>
    String(url).startsWith('/api/')
      ? Promise.resolve(new Response(JSON.stringify({ time: Date.now() })))
      : new Promise((_, no) => (init.mode === 'no-cors' ? no(new TypeError('Failed to fetch')) : init.signal!.addEventListener('abort', () => no(new DOMException('', 'AbortError')))))) as typeof fetch;
  try {
    await (hub as unknown as { setClock(): Promise<void> }).setClock();
    await c.snapshot();
    assertEquals([c.loaded, whys(says)], [true, []]);
  } finally {
    globalThis.fetch = was;
    c.unsubscribe();
  }
});
