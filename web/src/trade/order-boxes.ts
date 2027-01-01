// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The ticket's saved orders: up to ten boxes under the size slider, each an order value, a margin, an amount of a
 * coin, or a risk as a share of the account, with a stop so far from the entry. Kept in the workspace document (`orderBoxes`), so they go
 * where it is synced. Here what one says, reads and comes to; OrderBoxes.tsx draws them.
 */
export interface OrderBox {
  /** `value`: worth `amount` USD. `margin`: takes `amount` USD of margin. `coin`: `amount` of `coin`, on its markets
   *  alone. `risk`: sized so the stop loses `amount` percent of the account, before fees. */
  by: 'value' | 'margin' | 'coin' | 'risk';
  amount: number;
  coin?: string;
  /** How far the stop is from the entry, in percent: under it for a long, over it for a short. */
  sl: number;
  /** The margin mode and leverage its order goes out with, set on the exchange as it is sent; absent, the coin's own. */
  lever?: { cross: boolean; x: number };
}

/** Where one is used: the account's worth and what is free of it, the leverage and margin mode it has for the coin (0
 *  while not known), the most the coin takes, whether a position is open in it, the coin and its price. */
export interface BoxOn {
  account: number;
  free: number;
  leverage: number;
  cross: boolean;
  most: number;
  held: boolean;
  coin: string;
  price: number;
}

export const MAX_BOXES = 10;

/** One that can be used: a size over 0, a coin's with its coin, a stop between 0 and 100%. */
export const boxOk = (b: OrderBox): boolean => (b.by === 'value' || b.by === 'margin' || (b.by === 'coin' && typeof b.coin === 'string' && /^\S{1,40}$/.test(b.coin)) || (b.by === 'risk' && b.amount <= 100)) && Number.isFinite(b.amount) && b.amount > 0 && Number.isFinite(b.sl) && b.sl > 0 && b.sl < 100 && (b.lever === undefined || leverOk(b.lever));

/** A whole leverage from 1, and a margin mode. */
export const leverOk = (l: unknown): boolean => typeof l === 'object' && l !== null && typeof (l as { cross?: unknown }).cross === 'boolean' && Number.isInteger((l as { x?: unknown }).x) && (l as { x: number }).x >= 1 && (l as { x: number }).x <= 1000;

/** The boxes in a stored document, what does not read as one left out. */
export function readBoxes(raw: unknown): OrderBox[] {
  if (!Array.isArray(raw)) return [];
  const out: OrderBox[] = [];
  for (const b of raw) {
    if (typeof b !== 'object' || b === null) continue;
    const box = { by: b.by, amount: b.amount, sl: b.sl, ...(b.by === 'coin' ? { coin: b.coin } : {}), ...(b.lever === undefined ? {} : { lever: b.lever }) } as OrderBox;
    if (typeof box.amount === 'number' && typeof box.sl === 'number' && boxOk(box)) out.push(box);
  }
  return out.slice(0, MAX_BOXES);
}

/** Whether it can be used on a coin: one sized in BTC is no size for ETH. */
export const boxFits = (b: OrderBox, coin: string): boolean => b.by !== 'coin' || b.coin === coin;

/** The leverage its order is at there: its own, no more than the coin takes, or the coin's. */
export const boxLeverage = (b: OrderBox, on: BoxOn): number => (b.lever ? Math.min(b.lever.x, on.most || b.lever.x) : on.leverage);

/** Whether sending it changes what the coin is set to, and so a position open in it. */
export const boxTurns = (b: OrderBox, on: BoxOn): boolean => !!b.lever && (boxLeverage(b, on) !== on.leverage || b.lever.cross !== on.cross);

/** What its order is worth there, USD; 0 while what it is sized by is not known. */
export function boxWorth(b: OrderBox, on: BoxOn): number {
  if (b.by === 'value') return b.amount;
  const each = b.by === 'margin' ? boxLeverage(b, on) : b.by === 'coin' ? (boxFits(b, on.coin) ? on.price : 0) : on.account / b.sl;
  return each > 0 ? b.amount * each : 0;
}

/** Its stop from an entry: under it for a long, over it for a short. */
export const boxStop = (b: OrderBox, buy: boolean, entry: number): number => entry * (1 + ((buy ? -1 : 1) * b.sl) / 100);

/** Where a limit would fill: at its price, or at the book's where that is already better for it. */
export const limitFill = (buy: boolean, limit: number, best: number): number => (best > 0 ? (buy ? Math.min(limit, best) : Math.max(limit, best)) : limit);

/** A box's first line, short: $500, $12.5k, 0.01 BTC, Risk 1%; a margin's comes with the word for it. */
export function boxName(b: OrderBox, margin = 'Margin'): string {
  if (b.by === 'risk') return `Risk ${b.amount}%`;
  if (b.by === 'coin') return `${b.amount.toLocaleString('en-US', { maximumFractionDigits: 8 })} ${b.coin}`;
  if (b.by === 'margin') return `${margin} ${boxName({ ...b, by: 'value' })}`;
  if (b.amount >= 1e6) return `$${Number((b.amount / 1e6).toFixed(2))}M`;
  if (b.amount >= 1e4) return `$${Number((b.amount / 1e3).toFixed(2))}k`;
  return `$${b.amount.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}
