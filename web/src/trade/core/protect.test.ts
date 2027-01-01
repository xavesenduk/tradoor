// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Liquidation protection on the order core, step by step, where the random
 * days (`../venues/protect.stress.test.ts`) do not go: what it keeps, and a
 * core that stops on a fault. Its decisions are tested one by one on the page's
 * own protection (`../protector.test.ts`), and the two held to each other there.
 */
import '../venues/alone.ts';
import { assert, assertEquals } from 'jsr:@std/assert';
import { CALM, open, type Trip } from '../venues/cex.trip.ts';
import type { Side } from '../venues/cex.world.ts';
import { DEFAULT_GUARDS } from '../protocol.ts';

const test = (name: string, fn: () => Promise<void> | void) => Deno.test({ name, fn, sanitizeOps: false, sanitizeResources: false });
const RULES = { buffer: 1, warn: 5, act: 2, action: 'reduce', part: 25, times: 2, addUsd: 50 } as const;
const guards = { ...DEFAULT_GUARDS, maxUsd: 0 };

/** An account on Bybit, a position to a side with its liquidation, and what is said of its protection. */
async function trip(hedge: boolean, play: (t: Trip, h: { said: any[]; enter: (side: Side, liq: number) => Promise<void>; stops: () => string[] }) => Promise<void>) {
  const t = await open('bybit', 1, { ...CALM, hedge, thin: 0 });
  const said: any[] = [];
  const say = t.hub.env.say;
  t.hub.env.say = (m: any) => (/^(protect|guarded)$/.test(m.t) && said.push(m), say(m));
  try {
    await play(t, {
      said,
      enter: async (side, liq) => {
        t.x.liq[side] = liq;
        assertEquals(await t.until(t.c.place({ coin: 'BTC', buy: side === 'long', size: 0.02, kind: 'market', reduceOnly: false, guards })), null);
      },
      stops: () => [...t.x.algos.values()].map((a) => `${a.side} ${a.sl?.trigger} ${a.sl?.size}`).sort(),
    });
    assertEquals(t.problems, []);
  } finally {
    t.hub.protect({ rules: null, lead: true, guards });
    t.close();
  }
}

test('a guard for each side, moved with its liquidation, and what is kept of each said as it changes', () =>
  trip(true, async ({ hub, clock, x }, { said, enter, stops }) => {
    await enter('long', 40_000);
    await enter('short', 50_000);
    await clock.advance(5_000);
    assertEquals(stops(), []);
    hub.protect({ rules: RULES, lead: true, guards, kept: [] });
    await clock.advance(5_000);
    assertEquals(stops(), ['long 40400 0.02', 'short 49500 0.02']);
    assertEquals(said.at(-1).sides.map((s: any) => [s.coin, s.long, s.trigger, s.armed]).sort(), [['BTC', false, 49_500, true], ['BTC', true, 40_400, true]]);
    const n = said.length;
    await clock.advance(20_000);
    assertEquals(said.length, n);
    x.liq.long = 41_000;
    x.say.position('long');
    await clock.advance(5_000);
    assertEquals(stops(), ['long 41410 0.02', 'short 49500 0.02']);
    // Off: what stands there stays, and nothing more is done.
    hub.protect({ rules: null, lead: true, guards });
    x.liq.long = 42_000;
    x.say.position('long');
    await clock.advance(10_000);
    assertEquals(stops(), ['long 41410 0.02', 'short 49500 0.02']);
  }));

test('a core that stops on a fault knows its guards as it is opened again: moved then, never placed twice', () =>
  trip(false, async ({ hub, clock, x }, { enter, stops }) => {
    await enter('long', 40_000);
    hub.protect({ rules: RULES, lead: true, guards, kept: [] });
    await clock.advance(5_000);
    assertEquals(stops(), ['long 40400 0.02']);
    // As one that was started.
    hub.started = true;
    const [first, was] = [hub.core, console.error];
    console.error = () => {};
    hub.core.tell({ do: 'poke', what: 'fault', v: 0 });
    console.error = was;
    x.liq.long = 41_000;
    await clock.advance(40_000);
    assert(hub.core !== first);
    assertEquals(stops(), ['long 41410 0.02']);
    assertEquals(x.stops.filter((a) => a.reduce).length, 1);
  }));

test('a guard known from before a reload is taken up as it stands; one that does not lead touches nothing', () =>
  trip(false, async ({ hub, clock, x, c, until }, { said, enter, stops }) => {
    await enter('long', 43_500);
    assertEquals(await until(c.place({ coin: 'BTC', buy: false, size: 0.02, kind: 'stop', trigger: 43_935, reduceOnly: true, guards })), null);
    const kept = [{ account: 'acct', coin: 'BTC', long: true, trigger: 43_935, warned: false, armed: true, inside: false }];
    hub.protect({ rules: RULES, lead: false, guards, kept });
    x.liq.long = 43_000;
    x.say.position('long');
    await clock.advance(10_000);
    assertEquals(stops(), ['long 43935 0.02']);
    assertEquals(said.filter((m) => m.t === 'protect').map((m) => [m.what, m.deep, m.long, m.liq]), [['near', false, true, 43_000]]);
    hub.protect({ rules: RULES, lead: true, guards });
    await clock.advance(5_000);
    assertEquals(stops(), ['long 43430 0.02']);
    assertEquals(x.stops.filter((a) => a.reduce).length, 1);
    // Gone, its guard goes with it, and nothing of it is kept.
    assertEquals(await until(c.flatten('BTC', guards)), null);
    await clock.advance(20_000);
    assertEquals([stops(), said.at(-1)], [[], { t: 'guarded', account: 'acct', sides: [] }]);
  }));
