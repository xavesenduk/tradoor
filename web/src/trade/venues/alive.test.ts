// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
/**
 * A phone locked and opened again: every exchange's line from before is asked
 * whether it is there. One that answers is kept; a dead one is replaced in
 * seconds, its old price dropped, and an order waiting on it is told to be
 * checked, never sent again.
 */
import './alone.ts';
import { assert, assertEquals, assertMatch } from 'jsr:@std/assert';
import { FakeTime } from 'jsr:@std/testing@1/time';
import { wake } from '../../engine/reach.ts';
import { compiled, OWN } from '../core/checks.ts';
import { CoreHub } from '../core/hub.ts';
import { Feed, Line, WAKE_MS } from './reach.ts';

const test = (name: string, fn: () => Promise<void> | void) => Deno.test({ name: `alive: ${name}`, fn, sanitizeOps: false, sanitizeResources: false });

/** A socket whose other end may be gone: `close` then is never heard back, as on a phone. */
class Sock {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static opened: Sock[] = [];
  /** Answers what is sent on it, while the other end is there. */
  static answer: (m: string) => unknown = () => undefined;
  readyState = 1;
  dead = false;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private listeners: Record<string, ((e: any) => void)[]> = {};

  constructor(readonly url = '') {
    Sock.opened.push(this);
    queueMicrotask(() => this.onopen?.());
  }
  addEventListener(type: string, fn: (e: any) => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  say(m: unknown) {
    const e = { data: typeof m === 'string' ? m : JSON.stringify(m) };
    this.onmessage?.(e);
    for (const fn of this.listeners.message ?? []) fn(e);
  }
  send(s: string) {
    this.sent.push(s);
    if (this.dead) return;
    const back = Sock.answer(s);
    if (back !== undefined) queueMicrotask(() => this.readyState === 1 && this.say(back));
  }
  close() {
    if (this.readyState >= 2) return;
    this.readyState = this.dead ? 2 : 3;
    if (this.dead) return;
    this.onclose?.();
    for (const fn of this.listeners.close ?? []) fn({});
  }
}

/** Runs with every socket a `Sock`, answered by `answer`. */
async function on(answer: (m: string) => unknown, run: () => Promise<void>) {
  const real = globalThis.WebSocket;
  (globalThis as any).WebSocket = Sock;
  Sock.opened = [];
  Sock.answer = answer;
  try {
    await run();
  } finally {
    globalThis.WebSocket = real;
  }
}
/** Time going by a little at a time, so what was sent is answered as it goes. */
async function pass(time: FakeTime, ms: number) {
  for (let left = ms; left > 0; left -= 100) await time.tickAsync(Math.min(100, left));
}
const PONG = (m: string) => (m === 'ping' ? 'pong' : undefined);

const env = { say() {}, auth: () => ({}), activity: () => () => {}, secret: async () => new TextEncoder().encode('{"k":"k","s":"s","p":"p"}') } as any;
/** Each exchange, and how it answers a ping on its lines of prices. */
const FEEDS: [string, (m: string) => unknown][] = [
  ['binance', (m) => (m.includes('LIST_SUBSCRIPTIONS') ? { result: [], id: 1 } : undefined)],
  ['bybit', (m) => (m.includes('"ping"') ? { op: 'pong' } : undefined)],
  ['okx', PONG],
  ['bingx', (m) => (m === 'Ping' ? 'Pong' : m.includes('"ping"') ? { pong: 'td' } : undefined)],
  ['bitunix', (m) => (m.includes('"ping"') ? { op: 'ping', pong: 1 } : undefined)],
  ['bitget', PONG],
  ['gate', (m) => (m.includes('futures.ping') ? { channel: 'futures.pong' } : m.includes('spot.ping') ? { channel: 'spot.pong' } : undefined)],
  ['hyperliquid', (m) => (m.includes('"ping"') ? { channel: 'pong' } : undefined)],
  ['lighter', (m) => (m.includes('"ping"') ? { type: 'pong' } : undefined)],
];
for (const [name, answer] of FEEDS)
  test(`${name}: a dead line of prices is told to the core and a new one opened; a live one stays`, async () => {
    const time = new FakeTime();
    const hub = new CoreHub(OWN[name]!, 'mainnet', env) as any;
    hub.open(compiled());
    try {
      await on(answer, async () => {
        hub.reach.stream = async (url: string) => new Sock(url);
        const gone: unknown[] = [];
        const tell = hub.core.tell.bind(hub.core);
        hub.core.tell = (m: any) => (m.do === 'feedGone' && gone.push(m.line), tell(m));
        for (const [i, f] of hub.feeds.entries()) {
          Sock.opened = [];
          gone.length = 0;
          f.follow(new Set(['btcusdt@bookTicker']));
          f.start();
          await time.tickAsync(1);
          assertEquals(Sock.opened.length, 1, `line ${i}`);
          // As it opened: whatever was known from before is none.
          gone.length = 0;
          wake();
          await pass(time, WAKE_MS + 100);
          assertEquals([Sock.opened.length, gone], [1, []], `line ${i} answered: kept`);
          Sock.opened[0]!.dead = true;
          wake();
          await pass(time, WAKE_MS + 100);
          // Binance's second line has the marks alone: the last known stays until the next.
          assertEquals(gone, name === 'binance' && i === 1 ? [] : [i], 'an old price is none');
          await pass(time, 1_100);
          assertEquals([Sock.opened.length, f.live], [2, true]);
          // The dead one's own close, whenever the browser gets to it, ends nothing of the new.
          Sock.opened[0]!.onclose?.();
          await pass(time, 30_000);
          assertEquals([Sock.opened.length, f.live], [2, true]);
          f.stop();
        }
      });
    } finally {
      hub.close();
      time.restore();
    }
  });

const ping = { every: 15_000, text: 'ping', pong: (raw: string) => raw === 'pong' };

test('an account\'s line that answers is kept; one gone silent or dead as the page wakes is opened again, and its order told', async () => {
  const time = new FakeTime();
  try {
    await on(PONG, async () => {
      const links: string[] = [];
      const l = new Line({ name: 'Bybit', open: async () => new Sock() as unknown as WebSocket, ping, id: (m) => m.id, hear: () => {}, link: (s) => links.push(s) });
      l.start();
      await time.tickAsync(1);
      wake();
      await pass(time, WAKE_MS + 100);
      assertEquals([Sock.opened.length, links], [1, ['connecting', 'open']]);
      Sock.opened[0]!.dead = true;
      const a = l.ask('1', { id: '1' });
      wake();
      Sock.opened[0]!.say({ data: 'old' });
      await pass(time, WAKE_MS + 100);
      assertMatch((await a).lost, /check the order before sending it again/);
      assertEquals([Sock.opened.length, l.live, links.slice(2)], [2, true, ['closed', 'connecting', 'open']]);
      assertEquals(Sock.opened[1]!.sent.filter((m) => m !== 'ping'), [], 'and never sent again');
      // Quiet for two minutes, and its pings answered: kept. Then silent, with nobody waking.
      await pass(time, 120_000);
      assertEquals(Sock.opened.length, 2);
      Sock.opened[1]!.dead = true;
      await pass(time, 60_000);
      assertEquals([Sock.opened.length, l.live], [3, true]);
      l.stop();
      wake();
      await pass(time, 60_000);
      assertEquals(Sock.opened.length, 3, 'one stopped stays so');
    });
  } finally {
    time.restore();
  }
});

test('a feed waiting for its next try goes as the page wakes, once', async () => {
  const time = new FakeTime();
  try {
    let tries = 0;
    const f = new Feed({ open: () => (tries++, Promise.reject(new Error('no answer'))), ping, hear: () => {}, ask: () => ({}), most: 1, always: true });
    f.start();
    await time.tickAsync(1);
    await pass(time, 3_100);
    assertEquals(tries, 3);
    // The next is five seconds off.
    wake();
    await time.tickAsync(1);
    assertEquals(tries, 4);
    await pass(time, 4_900);
    assertEquals(tries, 4, 'the wait it replaced is gone');
    f.stop();
  } finally {
    time.restore();
  }
});
