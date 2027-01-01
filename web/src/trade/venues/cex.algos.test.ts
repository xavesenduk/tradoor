// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The algorithms on every exchange, under a price that moves and a line that
 * fails: whatever is lost on the way, one never fills more than it was asked
 * for, leaves no order behind, and says what it filled.
 *
 * They are the core's own, or with `algos=ts` the page's (`../algos.ts`, which
 * runs Training's and a basket over several exchanges) on the same accounts.
 * And the same one sends the same orders at the same moments, whichever of the
 * two runs it.
 *
 * Longer: `deno test … cex.algos.test.ts -- runs=60 only=okx kind=bad`.
 */
import './alone.ts';
import { Runner } from '../algos.ts';
import { DEFAULT_GUARDS, type AlgoSpec, type AlgoState, type Condition, type Guards, type Timeframe } from '../protocol.ts';
import { NAMES } from './cex.harness.ts';
import { CALM, IN_USDC, open, OWN, ROUGH, type Any } from './cex.trip.ts';
import { q8, r1, rng, type Nature } from './cex.world.ts';

const test = (name: string, fn: () => Promise<void> | void) => Deno.test({ name, fn, sanitizeOps: false, sanitizeResources: false });
const arg = (k: string) => Deno.args.find((a) => a.startsWith(`${k}=`))?.slice(k.length + 1);
const RUNS = Number(arg('runs') ?? 3);
const FROM = Number(arg('from') ?? 1);
const EACH = Number(arg('each') ?? 4);
/** With perpetuals alone, a coin held one way, and no server in between. */
const ALONE: Any[] = ['hyperliquid', 'lighter'];

async function run(name: Any, seed: number, nature: Nature): Promise<string[]> {
  const t = await open(name, seed, nature);
  const { c, hub, x, net, clock, problems, notes, price } = t;
  const random = rng(seed ^ 0xa190);
  const pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)]!;
  const rough = nature.lose > 0;
  const chance = Math.random;
  Math.random = rng(seed ^ 0xbeef);
  let algos: AlgoState[] = [];
  const own = arg('algos') !== 'ts';
  const older = new Runner({ conn: () => c, books: () => hub.books, market: (_: string, coin: string) => hub.markets.get(coin), want: () => {}, candles: async () => [] }, (m) => m.t === 'algos' && (algos = m.algos));
  const runner = own ? { start: (spec: AlgoSpec, g: Guards) => t.until<string | null>(c.algoStart(spec, g)), stop: (id: string) => hub.algoStop(id) } : older;
  try {
    for (let n = 0; n < EACH; n++) {
      const spot = random() < 0.3 && name !== 'bitunix' && !ALONE.includes(name);
      const buy = spot ? random() < 0.5 : random() < 0.5;
      const coin = spot ? 'BTC/USDT' : t.coin;
      const size = q8(0.02 + Math.floor(random() * 30) / 1000);
      const base = { account: c.ref.id, coin, buy, size, reduceOnly: false };
      const kind = pick(['chase', 'twap', 'twap', 'swarm', 'scale'] as const);
      const spec: AlgoSpec =
        kind === 'chase'
          ? { ...base, kind, aggressive: random() < 0.5, offset: Math.floor(random() * 3), stalk: random() < 0.2 ? { mode: pick(['maintain', 'trail'] as const), distance: 0.001 } : null, chaseTo: random() < 0.3 ? 0.004 : 0, minutes: random() < 0.7 ? 1 + random() * 3 : 0, onEnd: pick(['cancel', 'market'] as const) }
          : kind === 'twap'
            ? { ...base, kind, minutes: 0.5 + random() * 3, lots: 2 + Math.floor(random() * 6), jitter: random() * 0.5, irregular: random() * 0.5, bounds: null, slice: pick(['market', 'chase'] as const), timeout: 0.3 + random() * 0.6, onTimeout: pick(['market', 'next'] as const) }
            : kind === 'swarm'
              ? { ...base, kind, lots: 2 + Math.floor(random() * 6), irregular: random() * 0.5 }
              : { ...base, kind, from: r1(x.mark * (buy ? 0.999 : 1.001)), to: r1(x.mark * (buy ? 0.99 : 1.01)), count: 2 + Math.floor(random() * 6), priceSkew: 0, sizeSkew: random() - 0.5, postOnly: random() < 0.5 };
      const before = new Set(x.all.map((o) => o.id));
      const since = (clock.now - 1_766_534_400_000) / 1000;
      notes.length = 0;
      const no = await runner.start(spec, { ...DEFAULT_GUARDS, maxUsd: 0 });
      if (no) {
        // A line that dropped takes its prices with it, and none is asked for while the network blocks the exchange.
        const bare = rough && /^No price/.test(no);
        if (bare) await clock.advance(20_000), price(x.mark);
        else if (!/free on spot/.test(no)) problems.push(`${name} seed ${seed} ${kind}: not started: ${no}`);
        continue;
      }
      const state = () => (own ? (hub.core.look({ of: 'algos' }) as AlgoState[]) : algos).at(-1)!;
      await clock.advance(200);
      const id = state().id;
      const quits = random() < 0.25 ? clock.now + random() * 60_000 : 0;
      let killed = 0;
      for (let i = 0; i < 1200 && /running|paused/.test(state().status); i++) {
        await clock.advance(rough ? 250 + random() * 700 : 500);
        if (random() < 0.6) price(r1(x.mark * (1 + (random() - 0.5) * 0.0012)));
        if (rough && random() < 0.02) (net.downUntil = clock.now + (random() < 0.5 ? random() * 15_000 : 0)), net.drop(pick(['user', 'orders', null, name === 'okx' ? 'algos' : 'spot']));
        if (rough && random() < 0.01) net.sleep();
        if (nature.block && random() < nature.block) net.block(random() * 90_000);
        if (quits && clock.now > quits && /running|paused/.test(state().status)) {
          if (random() < 0.5) await t.until(runner.stop(id));
          else await t.until(((killed = clock.now), Promise.all([own || older.stopAccount(c.ref.id), c.flatten(null, { ...DEFAULT_GUARDS, maxUsd: 0 })])));
        }
      }
      const end = state();
      // One with no time of its own goes on for as long as the price runs from it.
      const [how, why] = [end.status, end.detail];
      if (/running|paused/.test(how)) await t.until(runner.stop(id));
      await clock.advance(rough ? 60_000 : 5_000);
      // Where no server is in between, the network has to let it through again.
      while (ALONE.includes(name) && net.blocked) await clock.advance(20_000);
      for (let i = 0; i < 8 && c.unreadUntil; i++) await clock.advance(20_000);
      // The kill switch's own closes are not its.
      const mine = x.all.filter((o) => !before.has(o.id) && !o.reduce);
      const filled = q8(mine.reduce((sum, o) => sum + o.filled, 0));
      const left = mine.filter((o) => o.state === 'open');
      // One that was moved may be another there, in its place.
      const asked = q8(mine.filter((o) => !o.root).reduce((sum, o) => sum + o.first, 0));
      const what = `${name} seed ${seed} ${kind} ${buy ? 'buy' : 'sell'} ${size}${spot ? ' spot' : ''} ${JSON.stringify({ ...spec, account: undefined, coin: undefined, buy: undefined, size: undefined, kind: undefined, reduceOnly: undefined })}: ${how} "${why}"`;
      const tell = (s: string) => problems.push(`${what}: ${s}\n    ${x.log.filter((l) => parseFloat(l) >= since).slice(-Number(arg('log') ?? 24)).join(' | ')}`);
      const off = 1e-7;
      if (filled > size + off) tell(`filled ${filled} of ${size}`);
      // What was on its way as it was pressed may still arrive.
      const after = killed ? mine.filter((o) => o.at > killed + 2 * nature.latency[1]) : [];
      if (after.length) tell(`${after.length} orders sent after the kill switch: ${after.map((o) => `${o.size} @${o.price} ${((o.at - killed) / 1000).toFixed(2)} s after`).join(', ')}`);
      if ((kind !== 'scale' || killed) && left.length) tell(`${left.length} orders left open`);
      if (kind !== 'scale' && Math.abs(state().filled - filled) > off) tell(`says ${q8(state().filled)}, the exchange filled ${filled}`);
      if (end.status === 'done' && kind === 'scale' && Math.abs(asked - size) > off) tell(`its orders come to ${asked}`);
      const kept = await t.until(c.flatten(null, { ...DEFAULT_GUARDS, maxUsd: 0 }));
      await clock.advance(rough ? 30_000 : 3_000);
      if (!rough && kept === null && !notes.length && (x.pos.long.size || x.pos.short.size)) tell(`the kill switch left ${x.pos.long.size}/${x.pos.short.size}, nothing said`);
    }
    const round = nature.block ? await t.home() : [];
    if (round.length) problems.push(`${name} seed ${seed}: still on the relay: ${round.join(', ')}`);
  } catch (e) {
    problems.push(`${name} seed ${seed}: ${(e as Error).stack}`);
  } finally {
    Math.random = chance;
    t.close();
  }
  return problems;
}

/** One of any kind there is, with nothing left to chance in it: both are to do the same. */
function anyOf(random: () => number, account: string, coin: string, mark: number, spot: boolean, candles: boolean): AlgoSpec {
  const pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)]!;
  const near = (by: number) => r1(mark * (1 + (random() - 0.5) * by));
  const buy = random() < 0.5;
  const base = { account, coin, buy, size: q8(0.02 + Math.floor(random() * 30) / 1000), reduceOnly: !spot && random() < 0.15 };
  const chase = (): AlgoSpec => ({ ...base, kind: 'chase', aggressive: random() < 0.5, offset: Math.floor(random() * 3), stalk: random() < 0.3 ? { mode: pick(['maintain', 'trail']), distance: pick([0.0005, 0.001]) } : null, chaseTo: random() < 0.4 ? 0.001 + random() * 0.003 : 0, minutes: random() < 0.7 ? 1 + random() * 3 : 0, onEnd: pick(['cancel', 'keep', 'market']) });
  const twap = (): AlgoSpec => ({ ...base, kind: 'twap', minutes: 0.5 + random() * 3, lots: 2 + Math.floor(random() * 6), jitter: 0, irregular: 0, bounds: random() < 0.5 ? { low: r1(mark * (1 - random() * 0.002)), high: r1(mark * (1 + random() * 0.002)), action: pick(spot ? ['pause', 'abort', 'finish'] : ['pause', 'abort', 'finish', 'close']) } : null, slice: pick(['market', 'chase']), timeout: 0.3 + random() * 0.6, onTimeout: pick(['market', 'next']) });
  const scale = (): AlgoSpec => ({ ...base, kind: 'scale', from: r1(mark * (buy ? 0.999 : 1.001)), to: r1(mark * (buy ? 0.99 : 1.01)), count: 2 + Math.floor(random() * 6), priceSkew: random() - 0.5, sizeSkew: random() - 0.5, postOnly: random() < 0.5 });
  const swarm = (): AlgoSpec => ({ ...base, kind: 'swarm', lots: 2 + Math.floor(random() * 6), irregular: 0 });
  const one = (): AlgoSpec => pick([chase, twap, twap, swarm, scale])();
  if (spot || random() < 0.65) return one();
  const waits = (): Condition => {
    const [kind, above] = [pick(['price', 'price', 'ratio', 'time', ...(candles ? (['close', 'volume'] as const) : [])] as const), random() < 0.5];
    if (kind === 'time') return { kind, at: Date.now() + random() * 120_000 };
    if (kind === 'price') return { kind, coin, above, value: near(0.003) };
    if (kind === 'ratio') return { kind, coin, of: 'BTC/USDT', above, value: 1 + (random() - 0.5) * 0.0005 };
    return { kind, coin, tf: pick(['1m', '5m'] as Timeframe[]), above, value: kind === 'close' ? near(0.003) : 1_000_000 * random() };
  };
  const then = one();
  const kind = pick(['market', 'limit'] as const);
  const { account: _, ...req } = { ...base, kind, ...(kind === 'limit' ? { price: near(0.004), tif: 'Gtc' as const } : {}) };
  return { ...base, kind: 'when', conditions: Array.from({ length: 1 + Math.floor(random() * 3) }, waits), join: pick(['and', 'or']), then: random() < 0.5 && then.kind !== 'when' ? { kind: 'algo', spec: then } : { kind: 'order', req } } as AlgoSpec;
}

/** Its fields in one order, whoever wrote them. */
const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sorted(v)])) : v);

/** What the exchange saw of a few algorithms, one after another, and what each said as it went: the core's `own`, or the page's. */
async function story(name: Any, seed: number, nature: Nature, own: boolean): Promise<string[]> {
  const out: string[] = [];
  const t = await open(name, seed, nature);
  const { c, hub, x, clock, price } = t;
  const random = rng(seed ^ 0xa190);
  const chance = Math.random;
  Math.random = rng(seed ^ 0xbeef);
  const older = new Runner({ conn: () => c, books: () => hub.books, market: (_: string, coin: string) => hub.markets.get(coin), want: (_: string, owner: string, coins: string[]) => hub.want(owner, coins), candles: (_: string, coin: string, tf: Timeframe, count: number) => hub.candles(coin, tf, count) }, () => {});
  // The page's own coins, which the core has been told of as they were set.
  if (!own) hub.follows.last = [[t.coin, 'BTC/USDT'], [], []];
  // As each stands this moment: the page is told a little later.
  const list = (): AlgoState[] => (own ? hub.core.look({ of: 'algos' }) : [...(older as any).algos.values()].map((a) => a.state));
  const say = (s: string) => out.push(`${((clock.now - 1_766_534_400_000) / 1000).toFixed(2)} ${s}`);
  try {
    let told = 0;
    for (let n = 0; n < EACH; n++) {
      const spot = random() < 0.25 && name !== 'bitunix';
      const spec = anyOf(random, c.ref.id, spot ? 'BTC/USDT' : t.coin, x.mark, spot, name === 'bybit');
      const g = { ...DEFAULT_GUARDS, maxUsd: 0, slippage: 0.002 + random() * 0.01 };
      const no = await t.until<string | null>(own ? c.algoStart(spec, g) : Promise.resolve(older.start(spec, g)));
      say(`asked ${JSON.stringify(spec)}: ${no}`);
      // The page has it back as it asked for it.
      const back = no ? spec : JSON.parse(JSON.stringify(list().at(-1)!.spec, (k, v) => (k === 'said' ? undefined : v)));
      if (JSON.stringify(sorted(back)) !== JSON.stringify(sorted(spec))) say(`shown as ${JSON.stringify(back)}`);
      const quits = random() < 0.25 ? clock.now + 137 + random() * 60_000 : 0;
      const kills = random() < 0.5;
      // Looked at between two of its steps, once what the last one sent is answered.
      await clock.advance(120);
      for (let i = 0; !no && i < 900 && (i < 2 || list().some((a) => /running|paused/.test(a.status))); i++) {
        await clock.advance(600);
        // The price as well: which of two things in one moment comes first is nobody's to say.
        if (random() < 0.5) price(r1(x.mark * (1 + (random() - 0.5) * 0.0012)));
        for (const a of list()) out.push(`${n}.${i} ${JSON.stringify([a.spec.kind, a.status, q8(a.filled), r1(a.avg), a.lotsDone, a.lotsTotal, a.detail, a.ended > 0, a.sliceAt ? Math.round((clock.now - a.sliceAt) / 1000) : 0, a.nextAt ? Math.round((a.nextAt - clock.now) / 1000) : 0])}`);
        if (quits && clock.now > quits && list().some((a) => /running|paused/.test(a.status))) {
          say(kills ? 'the kill switch' : 'stopped');
          if (kills) await t.until(Promise.all([own || older.stopAccount(c.ref.id), c.flatten(null, g)]));
          else for (const a of list()) if (/running|paused/.test(a.status)) await t.until(own ? hub.algoStop(a.id) : older.stop(a.id));
        }
      }
      for (const a of list()) if (/running|paused/.test(a.status)) await t.until(own ? hub.algoStop(a.id) : older.stop(a.id));
      await clock.advance(3_000);
      await t.until(c.flatten(null, g));
      await clock.advance(3_000);
      out.push(...x.log.slice(told).filter((l) => !/ price /.test(l)));
      out.push(`${n} holds ${x.pos.long.size}/${x.pos.short.size}, open ${x.orders.size}/${x.algos.size}`);
      x.log.length = told = 0;
    }
  } finally {
    Math.random = chance;
    t.close();
  }
  // A row that did not change is one.
  return out.filter((l, i) => !/^\d+\.\d+ \[/.test(l) || l.replace(/^\S+ /, '') !== out[i - 1]?.replace(/^\S+ /, ''));
}

const KINDS: [string, Partial<Nature>][] = [
  ['a good line', {}],
  ['a bad line', ROUGH],
  ['a network that blocks it at times', { ...ROUGH, block: 0.03 }],
];
const ALL: Any[] = [...NAMES, 'bitget', 'gate', ...ALONE];
for (const name of ALL) {
  if (arg('only') && arg('only') !== name) continue;
  for (const [what, nature] of KINDS) {
    // Gate's lines have no way round.
    if ((arg('kind') && !what.includes(arg('kind')!)) || (name === 'gate' && nature.block)) continue;
    test(`${name} algos, ${what}: no more than asked, nothing left behind, and it says what it filled`, async () => {
      const all: string[] = [];
      for (let i = 0; i < RUNS; i++) all.push(...(await run(name, (FROM + i) * 6151, { ...CALM, ...OWN[name], ...nature, hedge: !ALONE.includes(name) && (FROM + i) % 2 === 0, usdc: IN_USDC.includes(name) && (FROM + i) % 3 === 0 })));
      if (all.length) throw new Error(`${all.length} problems:\n${all.slice(0, Number(arg('show') ?? 12)).join('\n')}`);
    });
  }
}

for (const name of ALL) {
  if (arg('only') && arg('only') !== name) continue;
  test(`${name} algos, the core's and the page's: the same orders at the same moments, and the same is said`, async () => {
    const all: string[] = [];
    for (let i = 0; i < RUNS; i++) {
      const seed = (FROM + i) * 6151;
      const how = { ...CALM, ...OWN[name], hedge: (FROM + i) % 2 === 0, usdc: IN_USDC.includes(name) && (FROM + i) % 3 === 0 };
      const [ts, rust] = [await story(name, seed, how, false), await story(name, seed, how, true)];
      // Within a tenth of a second: how a kill switch's requests go out differs, and with it how long each is on its way.
      // The two ages a row ends on are in whole seconds, and may round to either side of one for it.
      const ages = /,(-?\d+),(-?\d+)\]$/;
      const near = (a: string, b: string) => {
        const [x, y] = [ages.exec(a), ages.exec(b)];
        return !!x && !!y && a.replace(ages, '') === b.replace(ages, '') && Math.abs(+x[1]! - +y[1]!) <= 1 && Math.abs(+x[2]! - +y[2]!) <= 1;
      };
      const same = (a: string, b = '') => a === b || near(a, b) || (a.replace(/^\S+/, '') === b.replace(/^\S+/, '') && Math.abs(parseFloat(a) - parseFloat(b)) < 0.1);
      const k = ts.findIndex((l, i) => !same(l, rust[i]));
      // For looking into: each told whole.
      if (arg('tell')) for (const [by, l] of [['ts', ts], ['rust', rust]] as const) Deno.writeTextFileSync(`${arg('tell')}-${by}.txt`, l.join('\n'));
      if (k >= 0 || ts.length !== rust.length) all.push(`seed ${seed}, line ${k} of ${ts.length}/${rust.length}:\n  asked ${ts.slice(0, k + 1).findLast((l) => / asked /.test(l))}\n  before ${ts[k - 1]}\n  ts   ${ts[k]}\n  rust ${rust[k]}\n  then ${ts[k + 1]}\n  then ${rust[k + 1]}`.replace(/"/g, ''));
    }
    // After a kill switch each goes on by a clock a little apart, now and then on either side of a second.
    if (all.length > Math.floor(RUNS / 20)) throw new Error(`${all.length} differ:\n${all.slice(0, Number(arg('show') ?? 6)).join('\n')}`);
  });
}
