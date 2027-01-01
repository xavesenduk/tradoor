// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { assertEquals } from 'jsr:@std/assert';
import { askConsentWays, askingWays, bybitSetup, consentWays, offers, readWays } from './consent-ways.ts';

const SETUP = { authorize: 'https://www.bybit.com/en/oauth', client_id: 'abc', back: '/bybit-oauth.html' };

/** Asks with the server answering so, the browser signed out; what was shown while it was asked, and after. */
async function asked(answer: (path: string) => Response): Promise<{ during: readonly string[]; after: readonly string[]; paths: string[] }> {
  const real = globalThis.fetch;
  const paths: string[] = [];
  globalThis.fetch = ((url: string) => {
    paths.push(url);
    return Promise.resolve().then(() => answer(url));
  }) as typeof fetch;
  try {
    const done = askConsentWays();
    const during = consentWays();
    assertEquals(askingWays(), true);
    await done;
    assertEquals(askingWays(), false);
    return { during, after: consentWays(), paths };
  } finally {
    globalThis.fetch = real;
  }
}

Deno.test('the last answer is read back; before any, every way on our own site and none on a server run elsewhere', () => {
  assertEquals(readWays(null, true), ['bybit', 'bitget']);
  assertEquals(readWays(null, false), []);
  assertEquals(readWays(''), []);
  assertEquals(readWays('bitget,bybit,other'), ['bybit', 'bitget']);
});

Deno.test('a guest is refused what is set up; a server in trouble says nothing', () => {
  assertEquals([offers(200, false), offers(403, false), offers(404, false)], [true, false, false]);
  assertEquals([offers(200, true), offers(403, true), offers(404, true)], [true, true, false]);
  assertEquals([offers(null, false), offers(502, false), offers(429, true)], [null, null, null]);
});

Deno.test('the last answer shows while the next is on its way, and stays where the server does not say', async () => {
  localStorage.clear();
  const both = ['bybit', 'bitget'];
  assertEquals(await asked(() => new Response('', { status: 403 })), { during: [], after: both, paths: ['/api/oauth/bybit', '/api/oauth/bitget'] });
  // Set up for one alone: a server's own .env says which.
  assertEquals((await asked((path) => new Response('', { status: path.endsWith('bybit') ? 403 : 404 }))).after, ['bybit']);
  assertEquals((await asked(() => new Response('', { status: 404 }))).after, []);
  const trouble = await asked(() => new Response('', { status: 502 }));
  assertEquals([trouble.during, trouble.after], [[], []]);
  const back = await asked((path) => (path.endsWith('bybit') ? Response.json(SETUP) : new Response('', { status: 404 })));
  assertEquals([back.during, back.after, bybitSetup()], [[], ['bybit'], SETUP]);
  assertEquals((await asked(() => Promise.reject(new TypeError('offline')) as never)).after, ['bybit']);
  localStorage.clear();
});
