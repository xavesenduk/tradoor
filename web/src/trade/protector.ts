// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Liquidation protection's decisions, with nothing of the page in them: where
 * a guard stop goes and when it moves, when to warn, and when to act. The page
 * (trade/protect) shows what is said here and keeps what is to be kept; the
 * order core has the same in Rust (crates/order, `protect`), and a test holds
 * the two to the same orders at the same moments.
 */
import { covers, distance, guardAt, inGuardRange, markOf, stopsOf } from './liq';
import type { AccountState, OpenOrder, Position } from './protocol';

/** Distances and the part closed in percent, as they are set (trade/client). */
export interface ProtectRules {
  buffer: number;
  warn: number;
  act: number;
  action: 'reduce' | 'margin' | 'close' | 'none';
  part: number;
  times: number;
  addUsd: number;
}

/** What is kept of one side of a coin on an account, over a reload too. */
export interface Guarded {
  account: string;
  coin: string;
  long: boolean;
  /** Its guard stop's trigger; 0 for none. */
  trigger: number;
  warned: boolean;
  /** The price has been outside the act distance of it since it opened: only then is it acted on. One opened
   *  inside it (50× and over, at the defaults) was cut by a quarter a second after opening, three times over; it
   *  keeps its guard stop, and the warning says why nothing more acts. */
  armed: boolean;
  /** It was said to be inside that distance from the start. */
  inside: boolean;
}

/** Something to tell of a position, the distance a fraction of its price. */
export type ProtectNotice = { account: string; coin: string; long: boolean; distance: number; liq: number } & (
  | { what: 'near'; deep: boolean }
  | { what: 'inside' }
  | { what: 'unguarded'; why: string }
  | { what: 'margin'; usd: number }
  | { what: 'closed'; all: boolean; why: string | null }
);

/** What it is to be told, and what it may do. */
export interface ProtectWorld {
  now(): number;
  /** The accounts that trade. */
  accounts(): { id: string; state: AccountState | undefined }[];
  liqOf(account: string, p: Position): number | null;
  /** What is free to add to a coin's margin, and the decimals its size and price may have. */
  free(account: string, coin: string): number;
  decimals(account: string, coin: string): { size: number; price: number };
  /** Each its refusal, or null. */
  stop(account: string, coin: string, buy: boolean, size: number, trigger: number): Promise<string | null>;
  reduce(account: string, coin: string, buy: boolean, size: number): Promise<string | null>;
  move(account: string, o: OpenOrder, price: number): Promise<string | null>;
  cancel(account: string, coin: string, oids: number[]): Promise<unknown>;
  close(account: string, coin: string, long: boolean): Promise<string | null>;
  margin(account: string, coin: string, usd: number): Promise<string | null>;
  tell(n: ProtectNotice): void;
  /** Something of what is kept changed. */
  keep(): void;
}

/** One of tradoor's own guards by its trigger: an exchange rounds it to its step. */
export const near = (a: number, b: number) => a > 0 && Math.abs(a - b) <= Math.max(a, b) * 0.0005;

/** Whether a stop at `b` is the one sent for `a`: moved onto the market's step at most, whose last decimal is `step`. One
 *  of the person's own a little beside it is not. */
const stands = (a: number, b: number, step: number) => a > 0 && Math.abs(a - b) <= Math.max(3 * step, b * 1e-5);

/** How often each position is looked at. */
export const LOOK_MS = 2_000;
/** A guard just sent, until the exchange lists it: not sent again meanwhile. */
const LISTED_MS = 10_000;
/** After a refusal a guard is left alone so long: no order a second sent again and again. */
const REST_MS = 60_000;
/** Between two times it acts. */
const ACT_MS = 20_000;

interface Side extends Guarded {
  /** Where its guards were sent to: one may stand at any of them, its answer or its cancel lost. */
  placed: number[];
  /** The size the last was sent for, and when. */
  size: number;
  sent: number;
  /** When any too many were last taken off. */
  tidied: number;
  busy: boolean;
  /** Left alone until then, unless the account has fewer orders open than it had (a refusal for "at most N open
   *  orders", then some cancelled): then there may be room, and the guard is tried at once. */
  rest: { until: number; orders: number } | null;
  acts: number;
  acted: number;
  acting: boolean;
}

/** Whether its position is there. */
const held = (st: AccountState, s: Side) => st.positions.some((p) => p.coin === s.coin && p.size !== 0 && p.size > 0 === s.long);

export class Protector {
  private sides: Side[] = [];
  constructor(private w: ProtectWorld) {}

  /** What was kept, in the place of what is known of it here. */
  recall(kept: Guarded[]): void {
    for (const s of this.sides) Object.assign(s, { trigger: 0, warned: false, armed: false, inside: false });
    for (const k of kept) Object.assign(this.side(k.account, k.coin, k.long), k);
  }

  kept(): Guarded[] {
    return this.sides.filter((s) => s.trigger > 0 || s.warned || s.armed || s.inside).map(({ account, coin, long, trigger, warned, armed, inside }) => ({ account, coin, long, trigger, warned, armed, inside }));
  }

  private side(account: string, coin: string, long: boolean): Side {
    let s = this.sides.find((x) => x.account === account && x.coin === coin && x.long === long);
    if (!s) this.sides.push((s = { account, coin, long, trigger: 0, warned: false, armed: false, inside: false, placed: [], size: 0, sent: -Infinity, tidied: -Infinity, busy: false, rest: null, acts: 0, acted: -Infinity, acting: false }));
    return s;
  }

  /** `lead`: this tab places, moves and acts; else it only warns. */
  check(o: ProtectRules, lead: boolean): void {
    for (const { id, state: s } of this.w.accounts()) {
      // Not read yet: it holds nothing that is known, which is not nothing. Its guards were forgotten so after
      // a reload, and stood where they were from then on.
      if (!s?.at) continue;
      for (const p of s.positions) {
        if (p.size === 0) continue;
        const [liq, mark] = [this.w.liqOf(id, p), markOf(p)];
        if (!liq || !(liq > 0) || !(mark > 0)) continue;
        const side = this.side(id, p.coin, p.size > 0);
        const d = distance(mark, liq);
        const tell = { account: id, coin: p.coin, long: side.long, distance: d, liq };
        if (lead) this.guard(side, s.orders, p, liq, mark, o, tell);
        // Warned once each time it comes near; acted again only after it has moved well away.
        // Already inside the distance it is acted on at, and never outside it: `inside` below says so.
        if (d < o.warn / 100 && !side.warned) {
          side.warned = true;
          this.w.tell({ ...tell, what: 'near', deep: d < o.act / 100 && !side.armed && !side.inside });
        } else if (d > (o.warn / 100) * 1.2) {
          side.warned = false;
          side.acts = 0;
          side.acted = -Infinity;
        }
        if (d >= o.act / 100) side.armed = true;
        else if (side.armed) {
          if (lead) this.act(side, p, o, tell);
        } else if (!side.inside) {
          side.inside = true;
          this.w.tell({ ...tell, what: 'inside' });
        }
      }
      for (const side of this.sides) {
        if (side.account !== id || held(s, side)) continue;
        // What was refused, and how often it acted, is of the position that is gone: the next one starts anew.
        Object.assign(side, { warned: false, armed: false, inside: false, rest: null, acts: 0, acted: -Infinity });
        if (!lead || side.busy || !(side.trigger || side.placed.length)) continue;
        // A guard whose position is gone is taken off, and forgotten once it is seen to be.
        const left = this.ours(side, s.orders);
        if (left.length) void this.off(side, left);
        else if (this.w.now() - side.sent >= LISTED_MS) Object.assign(side, { trigger: 0, placed: [] });
      }
    }
  }

  /** Its guards among the stops listed: any standing where one was sent. */
  private ours(side: Side, orders: OpenOrder[]): OpenOrder[] {
    const step = 10 ** -this.w.decimals(side.account, side.coin).price;
    return stopsOf(orders, side.coin, side.long).filter((s) => [side.trigger, ...side.placed].some((at) => stands(at, s.trigger!, step)));
  }

  /** Taken off, and looked for again a while later: one whose cancel was lost is still there then. */
  private async off(side: Side, list: OpenOrder[]): Promise<void> {
    if (!list.length || this.w.now() - side.tidied < LISTED_MS) return;
    side.tidied = this.w.now();
    await this.w.cancel(side.account, side.coin, list.map((x) => x.oid));
  }

  private guard(side: Side, orders: OpenOrder[], p: Position, liq: number, mark: number, o: ProtectRules, tell: Omit<Extract<ProtectNotice, { what: 'inside' }>, 'what'>): void {
    const { account, coin, long } = side;
    // The buffer short of liquidation, never nearer the mark than halfway (liq.ts): one there is kept while it is
    // still between the two, not chased after the mark.
    const g = guardAt(long, liq, mark, o.buffer / 100);
    if (!g) return;
    const { at, tight } = g;
    const [now, size] = [this.w.now(), Math.abs(p.size)];
    const step = 10 ** -this.w.decimals(account, coin).price;
    const whole = (s: OpenOrder) => s.size >= size * 0.99;
    // There may be several: one placed again since the answer to the first was lost, or an old one whose cancel was.
    // The one that is kept is for all of it, and the nearest to where it goes.
    const mine = this.ours(side, orders);
    const better = (a: OpenOrder, b: OpenOrder) => (whole(a) !== whole(b) ? whole(a) : whole(a) ? Math.abs(a.trigger! - at) < Math.abs(b.trigger! - at) : a.size > b.size);
    const best = mine.reduce<OpenOrder | null>((b, x) => (!b || better(x, b) ? x : b), null);
    // One just sent, and not listed yet: what is listed is of before.
    if (now - side.sent < LISTED_MS && !mine.some((s) => stands(side.placed.at(-1)!, s.trigger!, step) && s.size >= side.size * 0.99)) return;
    if (side.busy || (!best && stopsOf(orders, coin, long).some((s) => covers(s, long, at)))) return;
    if (best) side.trigger = best.trigger!;
    const all = !!best && whole(best);
    if (all && (Math.abs(best.trigger! - at) <= Math.max(mark * 0.0025, step) || (tight && inGuardRange(long, liq, mark, best.trigger!)))) return void this.off(side, mine.filter((x) => x !== best));
    if (side.rest && side.rest.until > now && orders.length >= side.rest.orders) return;
    // Known from here on: it may be there whatever is answered.
    side.placed = [...side.placed.filter((x) => x !== at).slice(-7), at];
    Object.assign(side, { busy: true, sent: now, size });
    void (async () => {
      const no = all ? await this.w.move(account, best, at) : await this.w.stop(account, coin, !long, size, at);
      if (no !== null) {
        const [first, st] = [!side.rest, this.w.accounts().find((a) => a.id === account)?.state];
        side.rest = { until: this.w.now() + REST_MS, orders: st?.orders.length ?? 0 };
        // Closed while it was on its way, it needs none.
        if (first && st && held(st, side)) this.w.tell({ ...tell, what: 'unguarded', why: no });
        return;
      }
      // The position grew (a TWAP's slices, an add): the new guard first, then the old one off. The other
      // way round left it unguarded between the two, and its line went off and on with every slice.
      if (best && !all) await this.w.cancel(account, coin, [best.oid]);
      Object.assign(side, { trigger: at, sent: this.w.now(), rest: null });
      this.w.keep();
    })().finally(() => (side.busy = false));
  }

  private act(side: Side, p: Position, o: ProtectRules, tell: Omit<Extract<ProtectNotice, { what: 'inside' }>, 'what'>): void {
    const { account, coin, long } = side;
    if (o.action === 'none' || side.acts >= o.times || this.w.now() - side.acted < ACT_MS) return;
    side.acts++;
    side.acted = this.w.now();
    if (side.acting) return;
    side.acting = true;
    void (async () => {
      // Margin first where it is chosen and can be: an isolated position, money free. Else a reduce.
      const usd = Math.min(o.addUsd, Math.floor(this.w.free(account, coin) * 100) / 100);
      if (o.action === 'margin' && !p.cross && usd >= 1 && (await this.w.margin(account, coin, usd)) === null) return this.w.tell({ ...tell, what: 'margin', usd });
      const dec = this.w.decimals(account, coin).size;
      const part = Math.floor(Math.abs(p.size) * (o.part / 100) * 10 ** dec) / 10 ** dec;
      const all = o.action === 'close' || !(part > 0);
      const why = all ? await this.w.close(account, coin, long) : await this.w.reduce(account, coin, !long, part);
      this.w.tell({ ...tell, what: 'closed', all, why });
    })().finally(() => (side.acting = false));
  }
}
