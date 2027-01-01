// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Which drawing is painted over which, and which are under the candles. A
 * drawing's style may carry `behind`, which puts it under them, and an `order`:
 * on its side of the candles it is painted after those with a lower one, and
 * among equals in the order they were made, so the later one is on top.
 */
type Shaped = { id: number; style: Record<string, string | number | boolean> };

export type OrderMove = 'front' | 'forward' | 'backward' | 'back';
export type Place = { order: number; behind: boolean };

export const orderOf = (d: Shaped): number => (typeof d.style.order === 'number' && Number.isFinite(d.style.order) ? d.style.order : 0);
export const isBehind = (d: Shaped): boolean => d.style.behind === true;

/** The drawings in the order they are painted, the last on top. */
export function painted<T extends Shaped>(list: T[]): T[] {
  return list.map((d, i) => [d, i] as const).sort(([a, i], [b, j]) => Number(isBehind(b)) - Number(isBehind(a)) || orderOf(a) - orderOf(b) || i - j).map(([d]) => d);
}

/** A drawing's style in its new place. */
export function placed<S extends Shaped['style']>(style: S, { order, behind }: Place): Shaped['style'] {
  const { behind: _, ...rest } = style;
  return behind ? { ...rest, order, behind } : { ...rest, order };
}

/**
 * Where the drawings that change go when one is moved: the candles are one of
 * the stack, so to the back is under them, and a step may cross them. Only the
 * one moved when its order fits between its new neighbours, else every drawing
 * on that side of the candles, numbered afresh. Empty when it is already there.
 */
export function reorder(list: Shaped[], id: number, move: OrderMove): Map<number, Place> {
  const now = painted(list);
  const out = new Map<number, Place>();
  const moved = now.find((d) => d.id === id);
  if (!moved) return out;
  // The candles, as null among the drawings.
  const stack: (Shaped | null)[] = [...now.filter(isBehind), null, ...now.filter((d) => !isBehind(d))];
  const from = stack.indexOf(moved);
  const to = move === 'front' ? stack.length - 1 : move === 'back' ? 0 : Math.max(0, Math.min(stack.length - 1, from + (move === 'forward' ? 1 : -1)));
  if (to === from) return out;
  stack.splice(from, 1);
  stack.splice(to, 0, moved);
  const behind = stack.indexOf(null) > to;
  const below = stack[to - 1];
  const above = stack[to + 1];
  // Between two of different orders, or at either end of its side: one value says it.
  const lo = below ? orderOf(below) : undefined;
  const hi = above ? orderOf(above) : undefined;
  if (lo === undefined || hi === undefined || lo < hi) {
    out.set(id, { order: lo !== undefined && hi !== undefined ? (lo + hi) / 2 : lo !== undefined ? lo + 1 : hi !== undefined ? hi - 1 : 0, behind });
    return out;
  }
  const side = behind ? stack.slice(0, stack.indexOf(null)) : stack.slice(stack.indexOf(null) + 1);
  side.forEach((d, i) => d && (d === moved || orderOf(d) !== i) && out.set(d.id, { order: i, behind }));
  return out;
}
