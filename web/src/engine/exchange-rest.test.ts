// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
/// <reference lib="dom" />
/**
 * A phone locked with a candle request on its way, and unlocked later: the
 * request may never be answered. The network is faked, and the sleep is a
 * clock moved on, as the timers stand still in one.
 *
 * Run with `deno task test`; tsc skips this file (see tsconfig exclude).
 */
import { assertEquals, assertRejects } from 'jsr:@std/assert@1';
import '../trade/venues/alone.ts';
import { getJson, ownFile } from './exchange-rest.ts';
import { isBlocked, reached, wake } from './reach.ts';

const URL_ = 'https://api.bybit.com/v5/market/kline?category=linear&symbol=BTCUSDT&interval=240';
const HOST = 'api.bybit.com';

type Answer = 'hang' | 'hang in the body' | 'lost' | 'ok';

/** A network answering as told, one after another, then well; `ways` says how each was asked. */
function network(...answers: Answer[]): { ways: string[]; restore: () => void } {
  const real = globalThis.fetch;
  const ways: string[] = [];
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    ways.push(String(input).startsWith('/api/relay') ? 'relay' : 'direct');
    const answer = answers.shift() ?? 'ok';
    const signal = init!.signal!;
    if (answer === 'ok') return Promise.resolve(new Response('[1]'));
    if (answer === 'lost') return Promise.reject(new TypeError('The network connection was lost.'));
    const stopped = <T>(stop: (e: unknown) => T) => signal.addEventListener('abort', () => stop(signal.reason));
    if (answer === 'hang') return new Promise((_, reject) => stopped(reject));
    return Promise.resolve(new Response(new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode('[')), stopped((e) => c.error(e))) })));
  }) as typeof fetch;
  return { ways, restore: () => void (globalThis.fetch = real) };
}

/** The phone sleeps `ms`: its clock moves on, its timers do not. */
function sleeps(ms: number): () => void {
  const real = Date.now;
  Date.now = () => real() + ms;
  return () => void (Date.now = real);
}

const turn = () => new Promise((done) => setTimeout(done, 20));

/** `ask` begun, the phone asleep a minute, and unlocked: what came of it, and in how long. */
async function overSleep(ask: () => Promise<unknown>): Promise<{ got: unknown; ms: number }> {
  const asked = ask();
  asked.catch(() => undefined);
  await turn();
  const awake = sleeps(60_000);
  const began = performance.now();
  try {
    wake();
    return { got: await asked, ms: performance.now() - began };
  } finally {
    awake();
  }
}

// The time limits of the requests given up run on past a test.
const test = (name: string, fn: () => Promise<void>) => Deno.test({ name, fn, sanitizeOps: false, sanitizeResources: false });

for (const hang of ['hang', 'hang in the body'] as const) {
  test(`a request a sleep left behind (${hang}) is dropped on waking and asked again straight`, async () => {
    const net = network(hang);
    try {
      const { got, ms } = await overSleep(() => getJson(URL_));
      assertEquals(got, [1]);
      assertEquals(net.ways, ['direct', 'direct']);
      assertEquals(ms < 500, true, `at once, not in ${ms} ms`);
      assertEquals(isBlocked(HOST), false, 'a sleep says nothing of the network');
    } finally {
      net.restore();
    }
  });
}

test('so is one that went by the server', async () => {
  const net = network('lost', 'hang');
  try {
    const { got, ms } = await overSleep(() => getJson(URL_));
    assertEquals(got, [1]);
    assertEquals(net.ways, ['direct', 'relay', 'relay'], 'and by the server again, the exchange being blocked here');
    assertEquals(ms < 500, true, `at once, not in ${ms} ms`);
  } finally {
    reached(HOST);
    net.restore();
  }
});

test('a request just begun is left to finish when a tab comes back', async () => {
  const net = network('hang');
  let done = false;
  const asked = getJson(URL_).then(() => (done = true));
  try {
    await turn();
    wake();
    await new Promise((r) => setTimeout(r, 1_000));
    assertEquals(net.ways, ['direct'], 'it has its few seconds');
    assertEquals(done, false);
    await asked;
    assertEquals(net.ways, ['direct', 'direct'], 'and is asked again once they are over');
  } finally {
    net.restore();
  }
});

test('a request the phone lost asleep, told before the waking, does not count the exchange as blocked', async () => {
  const real = globalThis.fetch;
  let lose: (e: unknown) => void = () => undefined;
  const ways: string[] = [];
  globalThis.fetch = ((input: string | URL | Request) => {
    ways.push(String(input).startsWith('/api/relay') ? 'relay' : 'direct');
    return ways.length === 1 ? new Promise((_, reject) => (lose = reject)) : Promise.resolve(new Response('[1]'));
  }) as typeof fetch;
  const asked = getJson(URL_);
  await turn();
  const awake = sleeps(60_000);
  try {
    lose(new TypeError('The network connection was lost.'));
    assertEquals(await asked, [1]);
    assertEquals(ways, ['direct', 'relay'], 'this one by the server');
    assertEquals(isBlocked(HOST), false, 'the next straight again');
  } finally {
    awake();
    globalThis.fetch = real;
  }
});

test('a network that refuses an exchange still sends it by the server, and that is kept', async () => {
  const net = network('lost');
  try {
    assertEquals(await getJson(URL_), [1]);
    assertEquals(net.ways, ['direct', 'relay']);
    assertEquals(isBlocked(HOST), true);
  } finally {
    reached(HOST);
    net.restore();
  }
});

test("the server's own files are asked again after a sleep, and an error of theirs is not", async () => {
  const net = network('hang');
  try {
    const { got, ms } = await overSleep(() => ownFile('/data/x.gz', (r) => r.json()));
    assertEquals(got, [1]);
    assertEquals(net.ways.length, 2);
    assertEquals(ms < 500, true);
    await assertRejects(() => ownFile('/data/x.gz', () => Promise.reject(new Error('answered 404'))), Error, '404');
    assertEquals(net.ways.length, 3, 'asked once');
  } finally {
    net.restore();
  }
});
