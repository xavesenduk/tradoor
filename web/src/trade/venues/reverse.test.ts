// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
/**
 * A position turned round on each exchange, played by a few lines: the old side
 * and its TP / SL gone, as much held the other way, and never both at once on
 * an account that holds a long and a short apart.
 */
import './alone.ts';
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { DEFAULT_GUARDS } from '../protocol.ts';
import { closedAnyway, turnRound } from '../reverse.ts';
import { CALM, open, OWN, type Any, type Trip } from './cex.trip.ts';
import { q8, type Nature } from './cex.world.ts';

const ALL: Any[] = ['bybit', 'gate', 'bitget', 'binance', 'okx', 'bingx', 'bitunix', 'hyperliquid', 'lighter'];
/** Those that hold a coin's long and short apart, where the account is set so. */
const APART: Any[] = ALL.filter((n) => n !== 'hyperliquid' && n !== 'lighter');

const held = (t: Trip) => ({ long: q8(t.x.pos.long.size), short: q8(Math.abs(t.x.pos.short.size)) });
const place = (t: Trip, buy: boolean, size: number) => t.until(t.c.place({ coin: t.coin, buy, size, kind: 'market', guards: DEFAULT_GUARDS }) as Promise<string | null>);

/** As the page does it: the position it shows, its close, and the order the other way. */
const turn = (t: Trip, long: boolean) =>
  t.until(
    turnRound(
      t.c.state.positions.find((p: any) => p.coin === t.coin && p.size > 0 === long),
      { market: t.hub.byCoin.get(t.coin), book: { bid: t.x.bid, ask: t.x.ask }, guards: DEFAULT_GUARDS },
      () => t.c.flatten(t.coin, DEFAULT_GUARDS, long),
      (req) => t.c.place({ ...req, guards: DEFAULT_GUARDS }),
    ),
  );

async function on(name: Any, nature: Partial<Nature>, seed: number, does: (t: Trip) => Promise<void>) {
  const t = await open(name, seed, { ...CALM, thin: 0, ...OWN[name], ...nature });
  try {
    await does(t);
    assertEquals(t.problems, [], name);
  } finally {
    t.close();
  }
}

for (const name of ALL) {
  for (const hedge of APART.includes(name) ? [false, true] : [false]) {
    Deno.test({
      name: `${name}${hedge ? ', long and short held apart' : ''}: a position turned round, there and back`,
      sanitizeOps: false,
      sanitizeResources: false,
      fn: () =>
        on(name, { hedge }, 7, async (t) => {
          assertEquals(await place(t, true, 0.02), null);
          await t.clock.advance(2500);
          assertEquals(await t.until(t.c.exits(t.coin, 50_000, 40_000)), null);
          await t.clock.advance(2500);
          assertEquals(held(t), { long: 0.02, short: 0 });
          assert(t.c.state.orders.length > 0, 'its TP / SL');
          assertEquals(await turn(t, true), null);
          await t.clock.advance(2500);
          assertEquals([held(t), t.c.state.orders.length, t.c.state.positions.map((p: any) => p.size)], [{ long: 0, short: 0.02 }, 0, [-0.02]]);
          assertEquals(await turn(t, false), null);
          await t.clock.advance(2500);
          assertEquals([held(t), t.c.state.positions.map((p: any) => p.size)], [{ long: 0.02, short: 0 }, [0.02]]);
        }),
    });
  }
}

for (const name of APART) {
  Deno.test({
    name: `${name}: with a long and a short held apart, only the side turned round is touched`,
    sanitizeOps: false,
    sanitizeResources: false,
    fn: () =>
      on(name, { hedge: true }, 11, async (t) => {
        assertEquals(await place(t, true, 0.02), null);
        assertEquals(await place(t, false, 0.01), null);
        await t.clock.advance(2500);
        assertEquals(held(t), { long: 0.02, short: 0.01 });
        assertEquals(await turn(t, true), null);
        await t.clock.advance(2500);
        assertEquals(held(t), { long: 0, short: 0.03 });
      }),
  });
}

for (const name of ALL) {
  Deno.test({
    name: `${name}: on a line that loses requests, what is held after is what was said`,
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      for (let seed = 1; seed <= 12; seed++) {
        const hedge = APART.includes(name) && seed % 2 === 0;
        await on(name, { hedge }, seed, async (t) => {
          assertEquals(await place(t, true, 0.02), null);
          await t.clock.advance(2500);
          Object.assign(t.x.nature, { refuse: 0.15, lose: 0.1, miss: 0.1, latency: [10, 600] });
          const no = await turn(t, true);
          Object.assign(t.x.nature, { refuse: 0, lose: 0, miss: 0, latency: [5, 40] });
          await t.clock.advance(60_000);
          const now = held(t);
          const said = `${name} ${seed}: ${no}, held ${JSON.stringify(now)}`;
          // Never more than was held, on either side, and never the long whole beside a short.
          assert(now.long <= 0.02 && now.short <= 0.02 && !(now.long > 0 && now.short > 0), said);
          if (no === null) assertEquals(now, { long: 0, short: 0.02 }, said);
          else if (closedAnyway(no)) assert(now.long === 0 && (now.short === 0 || /not known/.test(no)), said);
          else assertEquals(now.short, 0, said);
        });
      }
    },
  });
}
