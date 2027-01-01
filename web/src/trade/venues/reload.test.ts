// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
/**
 * tradoor's server starts again the moment a close has gone through, its
 * answer lost with it: the close is said to be done once the account can be
 * read again, the position leaves the page by itself, and nothing goes twice.
 */
import './alone.ts';
import { assertEquals } from 'jsr:@std/assert@1';
import { DEFAULT_GUARDS } from '../protocol.ts';
import { PaperConn, PaperHub, PAPER_REF } from './paper.ts';
import type { Env } from './common.ts';
import { CALM, open, OWN, type Any } from './cex.trip.ts';

/** How long a deploy keeps the server away. */
const AWAY_MS = 13_000;
const lost = (init?: RequestInit) => new Promise<never>((_, no) => init?.signal?.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError'))));
const gateway = () => ({ ok: false, status: 502, headers: new Headers({ 'content-type': 'text/html' }), text: async () => '<html>', json: () => Promise.reject(new SyntaxError('no JSON')) });
const g = globalThis as any;

/** `bound`: a key good from tradoor's server alone (OAuth), so its line goes through it too. */
const CASES: [Any, boolean][] = [['bitget', true], ['bybit', true], ['bingx', false], ['bitunix', false]];

for (const [name, bound] of CASES) {
  // `silent`: what is asked meanwhile is never answered, in place of a gateway's page.
  for (const silent of [false, true]) {
    Deno.test({
      name: `${name}${bound ? ', connected by OAuth' : ''}: a close whose answer went with the server ${silent ? '(silent)' : '(502)'}`,
      sanitizeOps: false,
      sanitizeResources: false,
      fn: async () => {
        const { c, x, net, clock, coin, until, close } = await open(name, 7, { ...CALM, ...OWN[name], thin: 0 });
        try {
          if (bound) {
            c.ref = { ...c.ref, bound: true };
            for (const l of c.lines) l.reopen();
            await clock.advance(3_000);
          }
          const guards = { ...DEFAULT_GUARDS, maxUsd: 0 };
          assertEquals(await until(c.place({ coin, buy: true, size: 0.01, kind: 'market', guards })), null);
          await clock.advance(20_000);
          assertEquals([c.state.positions.length, x.fills.length], [1, 1]);

          let back = 0;
          const [real, Socket] = [net.fetch, g.WebSocket];
          const away = (init?: RequestInit) => (silent ? lost(init) : gateway());
          g.fetch = async (url: string, init?: RequestInit) => {
            if (!String(url).startsWith('/api/')) return real(url, init as any);
            if (clock.now < back) return away(init);
            const answer = await real(url, init as any);
            return clock.now < back ? away(init) : answer;
          };
          g.WebSocket = class extends Socket {
            constructor(url: string) {
              super(url);
              if (clock.now >= back || !this.round) return;
              this.readyState = 3;
              clock.set(() => this.onclose?.(), 50);
            }
          };

          const from = clock.now;
          let said: { no: string | null; at: number } | null = null;
          void c.flatten(coin, guards, true).then((no: string | null) => (said = { no, at: clock.now }));
          let gone = 0;
          for (let i = 0; i < 6_000 && !(said && gone); i++) {
            await clock.advance(10);
            if (!back && !x.pos.long.size) {
              back = clock.now + AWAY_MS;
              for (const s of [...net.socks]) if (s.round) (net as any).close(s);
            }
            if (back && !gone && !c.state.positions.length) gone = clock.now;
          }
          assertEquals(said!.no, null);
          assertEquals([said!.at - from < 20_000, gone > 0 && gone - from < 20_000], [true, true]);
          assertEquals(x.fills.length, 2);
        } finally {
          close();
        }
      },
    });
  }
}

/** Training's server: one long BTC, closed when asked. `down`: it does what it is asked and answers nothing. */
function training(closes = true) {
  const s = { held: true, down: false, closed: 0, downOnClose: true };
  const [fetch, timeout] = [g.fetch, AbortSignal.timeout];
  AbortSignal.timeout = () => timeout.call(AbortSignal, 60);
  g.fetch = async (url: string, init: RequestInit = {}) => {
    const path = String(url).replace('/api/training', '');
    if (s.down) return lost(init);
    if (path.endsWith('/close')) {
      s.closed++;
      if (closes) s.held = false;
      s.down = s.downOnClose;
      return s.down ? lost(init) : new Response('{}');
    }
    const p = { symbol: 'BTCUSDT', side: 'long', qty: 0.01, entry: 45_000, leverage: 20, margin: 22, cross: true, tp: null, sl: null, liquidation: 0, openedAt: 0, funding: 0, tpId: -1, slId: -2 };
    const state = { wallet: 1_000, leverage: {}, cross: {}, mmr: {}, maker: 0, taker: 0, positions: s.held ? [p] : [], orders: [], quotes: {}, v: s.closed };
    return new Response(JSON.stringify(path === '/fills' ? { fills: [] } : path === '/version' ? { v: s.closed } : state));
  };
  const env = { say() {}, activity: () => () => {}, auth: () => ({}) } as unknown as Env;
  const c = new PaperConn(PAPER_REF, new PaperHub('testnet', env)) as any;
  return { s, c, undo: () => (c.unsubscribe(), (g.fetch = fetch), (AbortSignal.timeout = timeout)) };
}

const soon = async (so: () => boolean, ms = 5_000) => {
  for (const until = Date.now() + ms; !so() && Date.now() < until; ) await new Promise((r) => setTimeout(r, 20));
  return so();
};

Deno.test({
  name: 'training: a close whose answer went with the server is said to be done once it is back, and the account is read again',
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const { s, c, undo } = training();
    try {
      c.subscribe();
      assertEquals(await soon(() => c.state.positions.length === 1), true);
      const asked = c.flatten('BTC', DEFAULT_GUARDS);
      assertEquals(await soon(() => s.down), true);
      setTimeout(() => (s.down = false), 700);
      assertEquals(await asked, null);
      // Read by its own poll, with no page loaded again.
      assertEquals(await soon(() => c.state.positions.length === 0), true);
      assertEquals(s.closed, 1);
    } finally {
      undo();
    }
  },
});

Deno.test({
  name: 'training: a close the server never made is not said to be done, nor sent again',
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const { s, c, undo } = training(false);
    try {
      const asked = c.flatten('BTC', DEFAULT_GUARDS);
      assertEquals(await soon(() => s.down), true);
      s.down = false;
      assertEquals(/^BTC: .*check the position before closing it again$/.test((await asked) ?? ''), true);
      assertEquals(s.closed, 1);
    } finally {
      undo();
    }
  },
});
