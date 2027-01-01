// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
/** A whole position's TP or SL moved on Gate, which keeps one of each a side: it is on the page all the while, and once. */
import { assertEquals } from 'jsr:@std/assert';
import { gate } from './gate.harness.ts';

const ACCOUNT = { total: '100000', unrealised_pnl: '0', available: '90000', currency: 'USDT', margin_mode: 1, position_mode: 'single' };
const POSITION = { contract: 'BTC_USDT', mode: 'single', size: 100, entry_price: '45000', mark_price: '45000', value: '450', margin: '45', leverage: '0', cross_leverage_limit: '10', unrealised_pnl: '0', realised_pnl: '0', liq_price: '0', maintenance_rate: '0.004' };
/** Gate's AUTO_ORDER_NOT_FOUND, as the account is told it. */
const GONE = 'Gate has no such order open: it fired, or was cancelled';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Way {
  /** Gate moves it where it stands; else it refuses to, and it is taken off and placed again. */
  moves: boolean;
  /** What moves goes on under a number of its own. */
  renumbers?: boolean;
  /** The answer says the number it has now. */
  says?: boolean;
  /** How long Gate's lists are behind, ms. */
  behind?: number;
  /** Its line says the old one is over before the answer comes, or after it. */
  over?: 'before' | 'after' | 'never';
  /** The new one is refused; and the old one too, put back. */
  refuses?: 'new' | 'both';
  /** It fires on Gate as the move is on its way, and how long the answer then takes; what follows it is let through, or not. */
  fires?: { slow: number; blocked?: boolean };
}

/** An SL at 44,000 and a TP at 46,000, on a Gate that moves one so. */
async function held(w: Way) {
  let there: { id: number; price: string }[] = [{ id: 77, price: '44000' }, { id: 70, price: '46000' }];
  let [listed, next] = [there, 78];
  const tp = (t: { price: string }) => +t.price > 45_000;
  const row = (t: { id: number; price: string }) => ({ id: t.id, id_string: String(t.id), status: 'open', create_time: 1, order_type: 'close-long-position', initial: { contract: 'BTC_USDT', size: 0, price: '0', tif: 'ioc', close: true, reduce_only: true }, trigger: { strategy_type: 0, price_type: 1, price: t.price, rule: tp(t) ? 1 : 2 } });
  const { c, state } = gate({ lists: { '/accounts': ACCOUNT, '/positions': [POSITION] } });
  await c.readAccount();
  c.readTriggers(there.map(row));
  const other = c.rest;
  const tell = (id: number, status: string) => c.onMessage({ time: 1, channel: 'futures.autoorders', event: 'update', result: [{ id, id_string: String(id), status }] });
  const now = (list: typeof there) => {
    there = list;
    setTimeout(() => (listed = list), w.behind ?? 0);
  };
  c.rest = async (method: string, path: string, params: any, json: any) => {
    if (!path.startsWith('/price_orders')) return other(method, path, params, json);
    await wait(12);
    if (method === 'GET') return { error: null, data: listed.map(row) };
    const id = Number(/(\d+)$/.exec(path)?.[1]);
    if (w.fires && method === 'PUT') {
      now(there.filter((t) => t.id !== id));
      tell(id, 'finished');
      await wait(w.fires.slow);
    }
    if (w.fires && method !== 'PUT') return w.fires.blocked ? { error: 'Server busy (SERVER_ERROR)', data: null } : method === 'POST' ? { error: 'empty position (POSITION_EMPTY)', data: null } : { error: GONE, data: null };
    if (method === 'PUT') {
      if (!w.moves) return { error: 'not supported (NOT_SUPPORTED)', data: null };
      if (!there.some((t) => t.id === id)) return { error: GONE, data: null };
      const price = JSON.parse(json).trigger_price as string;
      const to = w.renumbers ? next++ : id;
      now(there.map((t) => (t.id === id ? { id: to, price } : t)));
      const say = () => (w.over !== 'never' && tell(id, 'finished'), tell(to, 'open'));
      if (w.over === 'before') say(), await wait(30);
      else setTimeout(say, 30);
      return { error: null, data: { id: w.says ? to : id, id_string: String(w.says ? to : id) } };
    }
    if (method === 'DELETE') {
      if (!there.some((t) => t.id === id)) return { error: GONE, data: null };
      now(there.filter((t) => t.id !== id));
      setTimeout(() => tell(id, 'finished'), 5);
      return { error: null, data: { id } };
    }
    if (there.some((t) => tp(t) === tp(json.trigger))) return { error: 'Gate has one for the whole position already', data: null };
    if (w.refuses === 'both' || (w.refuses === 'new' && json.trigger.price === '44200.0')) return { error: 'too many (TOO_MANY)', data: null };
    const placed = { id: next++, price: json.trigger.price as string };
    now([...there, placed]);
    setTimeout(() => tell(placed.id, 'open'), 5);
    return { error: null, data: { id: placed.id } };
  };
  // Looked at as often as the page draws, and more.
  const seen: string[] = [];
  const look = () => {
    const { orders } = state();
    if (orders.filter((o) => o.trigger === 46_000).length !== 1) seen.push('the TP touched');
    const now = orders.filter((o) => o.trigger !== 46_000).map((o) => o.trigger).join('+') || 'none';
    if (seen.at(-1) !== now) seen.push(now);
  };
  const eye = setInterval(look, 2);
  look();
  const sl = () => state().orders.find((o) => o.trigger !== 46_000);
  return {
    c,
    seen,
    sl,
    move: async (to: number) => ((no) => (look(), no))(await c.move(sl(), to)),
    /** It fired there, or was taken off in Gate's own app. */
    ends: () => {
      const { id } = there.find((t) => !tp(t))!;
      now(there.filter((t) => t.id !== id));
      tell(id, 'finished');
    },
    /** Till all of it is told and read. */
    over: async (ms = 1_600) => {
      await wait(ms + (w.behind ?? 0));
      clearInterval(eye);
      look();
      c.unsubscribe();
      return there.filter((t) => !tp(t)).map((t) => +t.price);
    },
  };
}

/** The SL dragged to 44,200: what the page was shown on the way, and what Gate was left with. */
async function moved(w: Way) {
  const g = await held(w);
  const no = await g.move(44_200);
  const left = await g.over();
  return { no, seen: g.seen, left };
}

const WAYS: [string, Way][] = [
  ['moved under its own number', { moves: true, over: 'never' }],
  ['moved under its own number, its line saying over before the answer', { moves: true, over: 'before' }],
  ['moved under its own number, its line saying over after it', { moves: true, over: 'after' }],
  ['under a new number, told in the answer', { moves: true, renumbers: true, says: true, over: 'after' }],
  ['under a new number, told in the answer after its line', { moves: true, renumbers: true, says: true, over: 'before' }],
  ['under a new number the answer does not tell', { moves: true, renumbers: true, over: 'after' }],
  ['under a new number the answer does not tell, after its line', { moves: true, renumbers: true, over: 'before' }],
  ['under a new number, the lists late', { moves: true, renumbers: true, says: true, over: 'before', behind: 500 }],
  ['under a new number the answer does not tell, the lists late', { moves: true, renumbers: true, over: 'before', behind: 500 }],
  ['not moved: taken off and placed again', { moves: false }],
  ['not moved: taken off and placed again, the lists late', { moves: false, behind: 500 }],
];
/** Each on a Gate of its own, all at once: they mostly wait. */
const each = async <T,>(list: T[], what: (one: T) => Promise<void>): Promise<void> => void (await Promise.all(list.map(what)));

Deno.test('an SL moved is on the page all the while, and once', () =>
  each(WAYS, async ([what, w]) => {
    const { no, seen, left } = await moved(w);
    assertEquals([no, seen, left], [null, ['44000', '44200'], [44_200]], what);
  }));

Deno.test('the new one refused: the old one stays on the page; not put back either, it goes, and is said', async () => {
  const back = await moved({ moves: false, refuses: 'new' });
  assertEquals([back.no, back.seen, back.left], ['too many (TOO_MANY) (the one at 44000 stays)', ['44000'], [44_000]]);
  const lost = await moved({ moves: false, refuses: 'both' });
  assertEquals([/could not be placed again: set it again/.test(lost.no!), lost.seen, lost.left], [true, ['44000', 'none'], []]);
});

Deno.test('one that ends just after it was moved leaves the page: no line stands where Gate has nothing', () =>
  each([{ moves: true, over: 'never' }, { moves: true, renumbers: true, over: 'after' }, { moves: true, renumbers: true, says: true, over: 'before', behind: 300 }, { moves: false }] as Way[], async (w) => {
    const g = await held(w);
    assertEquals(await g.move(44_200), null);
    await wait(60);
    g.ends();
    assertEquals([await g.over(2_400), g.seen], [[], ['44000', '44200', 'none']], JSON.stringify(w));
  }));

Deno.test('one that fires while it is being moved leaves the page, however long the answer takes, and is not said to stay', () =>
  each([20, 2_200].flatMap((slow) => [{ slow }, { slow, blocked: true }]), async (fires) => {
    const { no, seen, left } = await moved({ moves: true, fires });
    assertEquals([/stays/.test(no ?? 'stays'), seen, left], [false, ['44000', 'none'], []], `${JSON.stringify(fires)}: ${no}`);
  }));

Deno.test('taken off here just after it was moved: gone at once, and not brought back', () =>
  each([{ moves: true, over: 'after' }, { moves: true, renumbers: true, says: true, over: 'after', behind: 300 }, { moves: false }] as Way[], async (w) => {
    const g = await held(w);
    assertEquals(await g.move(44_200), null);
    await wait(80);
    const { coin, oid } = g.sl()!;
    assertEquals(await g.c.cancel([{ coin, oid }]), null);
    assertEquals(g.sl(), undefined);
    const left = await g.over(2_400);
    assertEquals([g.seen.at(-1), left], ['none', []], JSON.stringify(w));
  }));

Deno.test('taken off before its new number is known: said, and it stays, as it does on Gate', async () => {
  const g = await held({ moves: true, renumbers: true, over: 'after', behind: 300 });
  assertEquals(await g.move(44_200), null);
  await wait(80);
  const { coin, oid } = g.sl()!;
  assertEquals(await g.c.cancel([{ coin, oid }]), GONE);
  assertEquals([await g.over(2_400), g.seen.at(-1)], [[44_200], '44200']);
});

Deno.test('moved again before the first was all told: at the last price, once', () =>
  each([{ moves: true, over: 'after' }, { moves: true, renumbers: true, says: true, over: 'after' }, { moves: true, renumbers: true, says: true, over: 'before', behind: 400 }, { moves: false, behind: 200 }] as Way[], async (w) => {
    const g = await held(w);
    for (const to of [44_200, 44_300, 44_100]) assertEquals(await g.move(to), null, JSON.stringify(w));
    const left = await g.over(2_400);
    assertEquals([g.seen, left], [['44000', '44200', '44300', '44100'], [44_100]], JSON.stringify(w));
  }));
