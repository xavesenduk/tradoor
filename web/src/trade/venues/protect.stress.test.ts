// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Liquidation protection on a pretend exchange, a price that goes for the
 * liquidation and back, and a line that fails: a position has its guard, one
 * and whole, and one that is gone leaves none; it acts no more often than it
 * may, and never opens anything.
 *
 * And the core's (crates/order, `protect`) and the page's, which guards
 * Training's positions (`../protector.ts`), place, move and close the same at
 * the same moments on the same account, and say the same.
 *
 * Longer: `deno test … protect.stress.test.ts -- runs=60 only=okx kind=bad`.
 */
import './alone.ts';
import { covers, guardAt, liqIn } from '../liq.ts';
import { Protector, type Guarded, type ProtectNotice, type ProtectRules } from '../protector.ts';
import { DEFAULT_GUARDS } from '../protocol.ts';
import { NAMES } from './cex.harness.ts';
import { CALM, IN_USDC, open, OWN, ROUGH, type Any, type Trip } from './cex.trip.ts';
import { q8, r1, rng, SIDES, type Nature, type Side } from './cex.world.ts';

const test = (name: string, fn: () => Promise<void> | void) => Deno.test({ name, fn, sanitizeOps: false, sanitizeResources: false });
const arg = (k: string) => Deno.args.find((a) => a.startsWith(`${k}=`))?.slice(k.length + 1);
const RUNS = Number(arg('runs') ?? 3);
const FROM = Number(arg('from') ?? 1);
const ALONE: Any[] = ['hyperliquid', 'lighter'];
/** With no stop of its own in tradoor: said, and all else protects it. */
const NO_STOPS: Any[] = ['bitget'];
const START = 1_766_534_400_000;

/** The protection over an account: the core's `own`, or the page's. */
function protection(t: Trip, own: boolean, rules: ProtectRules, g: typeof DEFAULT_GUARDS): { told: string[]; kept: () => Guarded[]; stop: () => void } {
  const { c, hub, clock } = t;
  const told: string[] = [];
  const tell = ({ account: _, ...n }: ProtectNotice) => told.push(`${((clock.now - START) / 1000).toFixed(2)} told ${JSON.stringify(Object.entries({ ...n, distance: n.distance.toFixed(6), liq: r1(n.liq) }).filter(([k]) => k !== 't').sort())}`);
  if (own) {
    let kept: Guarded[] = [];
    const say = hub.env.say;
    hub.env.say = (m: any) => (m.t === 'protect' ? tell(m) : m.t === 'guarded' ? (kept = m.sides) : say(m));
    hub.protect({ rules, lead: true, guards: g, kept: [] });
    return { told, kept: () => kept, stop: () => hub.protect({ rules: null, lead: true, guards: g }) };
  }
  const most = (coin: string) => hub.markets.get(coin)?.maxLeverage ?? 0;
  const p = new Protector({
    now: () => clock.now,
    accounts: () => [{ id: c.ref.id, state: c.state }],
    liqOf: (_, pos) => liqIn(pos, c.state, most),
    free: () => c.state.withdrawable,
    decimals: (_, coin) => (({ szDecimals: size, pxDecimals: price }) => ({ size, price }))(hub.markets.get(coin)),
    stop: (_, coin, buy, size, trigger) => c.place({ coin, buy, size, kind: 'stop', trigger, reduceOnly: true, guards: g }),
    reduce: (_, coin, buy, size) => c.place({ coin, buy, size, kind: 'market', reduceOnly: true, guards: g }),
    move: (_, o, price) => c.move(o, price),
    cancel: (_, coin, oids) => c.cancel(oids.map((oid) => ({ coin, oid }))),
    close: (_, coin, long) => c.flatten(coin, g, long),
    margin: (_, coin, usd) => c.margin(coin, usd),
    tell,
    keep: () => {},
  });
  const every = setInterval(() => p.check(rules, true), 2_000);
  return { told, kept: () => p.kept(), stop: () => clearInterval(every) };
}

/** A few minutes of a position, or two, the price on its way to the liquidation and back. */
async function walk(name: Any, seed: number, nature: Nature, own = true): Promise<{ out: string[]; problems: string[] }> {
  const t = await open(name, seed, nature);
  const { c, x, net, clock, price, problems, coin } = t;
  const random = rng(seed ^ 0x5afe);
  const pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)]!;
  const chance = Math.random;
  Math.random = rng(seed ^ 0xbeef);
  const rough = nature.lose > 0;
  const g = { ...DEFAULT_GUARDS, maxUsd: 0 };
  const rules: ProtectRules = { buffer: pick([0.5, 1, 1, 2]), warn: pick([3, 5]), act: pick([1, 2]), action: pick(['reduce', 'reduce', 'close', 'margin', 'none'] as const), part: pick([10, 25, 50]), times: pick([1, 3]), addUsd: 50 };
  const sign = (side: Side) => (side === 'long' ? 1 : -1);
  const set = (side: Side) => (x.liq[side] = r1(x.mark * (1 - sign(side) * (0.015 + random() * 0.05))));
  const enter = async (side: Side) => {
    set(side);
    return t.until(c.place({ coin, buy: side === 'long', size: q8(0.02 + Math.floor(random() * 30) / 1000), kind: 'market', reduceOnly: false, guards: g }));
  };
  const say = (s: string) => out.push(`${((clock.now - START) / 1000).toFixed(2)} ${s}`);
  const out: string[] = [];
  try {
    const first = pick(SIDES);
    await enter(first);
    if (nature.hedge && random() < 0.5) await enter(first === 'long' ? 'short' : 'long');
    await clock.advance(rough ? 20_000 : 3_000);
    // Its looks at whole half seconds, whatever the entry took: every step below comes 137 ms after them.
    await clock.advance(500 - ((clock.now - START) % 500));
    x.log.length = 0;
    const p = protection(t, own, rules, g);
    // Between two of its looks, never at the moment of one.
    await clock.advance(137);
    let way = 1;
    for (let i = 0; i < 260; i++) {
      await clock.advance(500);
      const held = SIDES.filter((s) => x.pos[s].size > 0);
      if (!held.length) {
        if (random() < 0.05) await enter(pick(SIDES));
        // To the same half of a second as before, however long the entry took.
        await clock.advance(500 - ((clock.now - START - 137) % 500));
        continue;
      }
      const at = held[0]!;
      if (random() < 0.02) way = -way;
      if (random() < 0.7) {
        const to = r1(x.mark * (1 - sign(at) * way * (random() * 0.004 - 0.0012)));
        // As far as the liquidation, and no further.
        if (held.every((s) => sign(s) * (to - x.liq[s]) > x.mark * 0.002)) price(to);
        else way = -1;
      }
      const chanced = random();
      if (chanced < 0.02) (x.liq[at] = r1(x.liq[at] * (1 + (random() - 0.5) * 0.008))), x.say.position(at);
      else if (chanced < 0.035) await t.until(c.place({ coin, buy: at === 'long', size: 0.01, kind: 'market', reduceOnly: false, guards: g }));
      else if (chanced < 0.04) await t.until(c.place({ coin, buy: at !== 'long', size: x.pos[at].size, kind: 'stop', trigger: r1(x.liq[at] * (1 + sign(at) * 0.012)), reduceOnly: true, guards: g }));
      else if (chanced < 0.045) await t.until(c.flatten(coin, g, at === 'long'));
      else if (chanced < 0.055) {
        const one = c.state.orders.filter((o: any) => o.trigger !== null).sort((a: any, b: any) => a.trigger - b.trigger)[0];
        if (one) await t.until(c.cancel([{ coin, oid: one.oid }]));
      }
      if (rough && random() < 0.02) (net.downUntil = clock.now + (random() < 0.5 ? random() * 15_000 : 0)), net.drop(pick(['user', 'orders', null, name === 'okx' ? 'algos' : 'spot']));
      await clock.advance((500 - ((clock.now - START - 137) % 500)) % 500);
    }
    // All of it quiet, for as long as a refused guard is left alone and a line takes to come back.
    net.downUntil = 0;
    Object.assign(nature, { lose: 0, miss: 0, hang: 0, refuse: 0 });
    for (const s of SIDES) if (x.pos[s].size) x.say.position(s);
    await clock.advance(rough ? 200_000 : 12_000);
    const what = `${name} seed ${seed} ${JSON.stringify(rules)}`;
    const kept = p.kept();
    if (arg('wrote')) Deno.writeTextFileSync(arg('wrote')!, [...net.wrote, JSON.stringify(c.state, null, 1)].join('\n'));
    for (const side of SIDES) {
      const [size, long] = [x.pos[side].size, side === 'long'];
      const guards = [...x.algos.values()].filter((a) => a.reduce && a.side === side && a.sl && kept.some((k) => k.long === long && Math.abs(k.trigger - a.sl!.trigger) < 0.35));
      const stops = [...x.algos.values()].filter((a) => a.reduce && a.side === side && a.sl);
      const tell = (s: string) => problems.push(`${what}: the ${side} of ${size} @${x.pos[side].avg}, liquidated at ${x.liq[side]}, the price ${x.mark}: ${s}\n    kept ${JSON.stringify(kept)}\n    ${stops.map((a) => `stop ${a.sl!.trigger} of ${a.sl!.size}`).join(', ')}\n    ${x.log.filter((l) => !/ price /.test(l)).slice(-Number(arg('log') ?? 14)).join(' | ')}`);
      if (!size) {
        if (guards.length) tell('it is gone, and its guard is there');
        continue;
      }
      if (guards.length > 1) tell(`${guards.length} guards`);
      const to = guardAt(long, x.liq[side], x.mark, rules.buffer / 100);
      const there = to && stops.some((a) => (a.sl!.size === 0 || a.sl!.size >= size * 0.98) && (covers({ trigger: a.sl!.trigger }, long, to.at) || Math.abs(a.sl!.trigger - to.at) / x.mark <= 0.003 || to.tight));
      // A stop of the person's own stands in for it, whatever its size.
      if (to && !there && !stops.some((a) => !guards.includes(a)) && !NO_STOPS.includes(name)) tell(`it has no guard at ${to.at}`);
    }
    p.stop();
    for (const l of x.log) if (!/ price /.test(l)) out.push(l);
    out.push(...p.told);
    say(`kept ${JSON.stringify(kept.map(({ account: _, ...k }) => Object.entries(k).sort()))}`);
    say(`holds ${x.pos.long.size}/${x.pos.short.size}, open ${x.orders.size}/${x.algos.size}`);
  } catch (e) {
    problems.push(`${name} seed ${seed}: ${(e as Error).stack}`);
  } finally {
    Math.random = chance;
    t.close();
  }
  return { out, problems };
}

const KINDS: [string, Partial<Nature>][] = [
  ['a good line', {}],
  ['a bad line', ROUGH],
];
const how = (name: Any, i: number, nature: Partial<Nature>): Nature => ({ ...CALM, ...OWN[name], ...nature, hedge: !ALONE.includes(name) && i % 2 === 0, usdc: IN_USDC.includes(name) && i % 3 === 0 });
for (const name of [...NAMES, 'bitget', 'gate', ...ALONE] as Any[]) {
  if (arg('only') && arg('only') !== name) continue;
  for (const [what, nature] of KINDS) {
    if (arg('kind') && !what.includes(arg('kind')!)) continue;
    test(`${name} protection, ${what}: every position has its guard, and none is left behind`, async () => {
      const all: string[] = [];
      for (let i = 0; i < RUNS; i++) all.push(...(await walk(name, (FROM + i) * 7919, how(name, FROM + i, nature))).problems);
      if (all.length) throw new Error(`${all.length} problems:\n${all.slice(0, Number(arg('show') ?? 8)).join('\n')}`);
    });
  }
  if (arg('kind') && !'both'.includes(arg('kind')!)) continue;
  test(`${name} protection, the core's and the page's: the same is placed, moved and closed at the same moments, and the same is said`, async () => {
    const all: string[] = [];
    for (let i = 0; i < RUNS; i++) {
      const seed = (FROM + i) * 7919;
      const [ts, rust] = [(await walk(name, seed, how(name, FROM + i, {}), false)).out, (await walk(name, seed, how(name, FROM + i, {}))).out];
      const same = (a: string, b = '') => a === b || (a.replace(/^\S+/, '') === b.replace(/^\S+/, '') && Math.abs(parseFloat(a) - parseFloat(b)) < 0.1);
      const k = ts.findIndex((l, i) => !same(l, rust[i]));
      if (arg('tell')) for (const [by, l] of [['ts', ts], ['rust', rust]] as const) Deno.writeTextFileSync(`${arg('tell')}-${by}.txt`, l.join('\n'));
      if (k >= 0 || ts.length !== rust.length) all.push(`seed ${seed}, line ${k} of ${ts.length}/${rust.length}:\n  before ${ts.slice(Math.max(0, k - 3), k).join('\n         ')}\n  ts   ${ts[k]}\n  rust ${rust[k]}\n  then ${ts[k + 1]}\n  then ${rust[k + 1]}`);
    }
    if (all.length) throw new Error(`${all.length} differ:\n${all.slice(0, Number(arg('show') ?? 6)).join('\n')}`);
  });
}
