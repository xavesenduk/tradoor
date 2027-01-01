// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="dom" />
import { assert, assertEquals } from 'jsr:@std/assert';
import { rose } from './face.ts';
import { heldFor, passes, spanOf } from './way.ts';

const [MIN, HOUR, DAY] = [60_000, 3_600_000, 86_400_000];
const now = 100 * DAY;

Deno.test('how long it was held: its two largest parts, and never nothing', () => {
  assertEquals([5_000, 42 * MIN, 3 * HOUR, 3 * HOUR + 20 * MIN, 2 * DAY, 2 * DAY + 5 * HOUR + 9 * MIN].map(heldFor), ['1m', '42m', '3h', '3h 20m', '2d', '2d 5h']);
});

Deno.test('a position: from before it was opened until now', () => {
  const { span, opened, said } = spanOf({ closed: false, opened: now - 10 * HOUR }, now);
  assertEquals([opened, said], [now - 10 * HOUR, 'Held 10h']);
  assert(span.from < span.opened);
  assertEquals([span.opened, span.closed, span.to], [now - 10 * HOUR, now, now]);
});

Deno.test('a closed trade: a little after it too, but nothing that has not been', () => {
  const long = spanOf({ closed: true, opened: now - 30 * HOUR, at: now - 20 * HOUR }, now).span;
  assert(long.to > long.closed && long.to < now);
  assertEquals(spanOf({ closed: true, opened: now - 10 * HOUR, at: now - MIN }, now).span.to, now);
  // One of a few seconds still has ten minutes on each side.
  const brief = spanOf({ closed: true, opened: now - HOUR - 5_000, at: now - HOUR }, now).span;
  assertEquals([brief.opened - brief.from, brief.to - brief.closed], [10 * MIN, 10 * MIN]);
});

Deno.test('not known when it was opened: a day, and it does not say it was held', () => {
  const held = spanOf({ closed: false, opened: null }, now);
  assertEquals([held.span.from, held.span.to, held.opened, held.said], [now - DAY, now, null, 'Last 24 hours']);
  assertEquals(spanOf({ closed: true, at: now - HOUR }, now).said, '24 hours to the exit');
  // A time of opening after the closing is a wrong one.
  assertEquals(spanOf({ closed: true, opened: now, at: now - HOUR }, now).opened, null);
});

Deno.test("prices of another market are not drawn as this one's", () => {
  const trace = { at: [0, 1, 2], price: [100, 110, 95] };
  assert(passes(trace, [104, 95]));
  assert(passes(trace, [94.5]));
  assert(!passes(trace, [104, 80]));
});

Deno.test('a scene goes where the price went, not where the money did', () => {
  assertEquals(rose({ entry: 100, last: 90, long: false, gain: true }), false);
  assertEquals(rose({ entry: 100, last: 110, long: false, gain: false }), true);
  assertEquals(rose({ entry: 100, last: 110, long: true, gain: true }), true);
  // Its gain eaten by its fees: the price rose all the same.
  assertEquals(rose({ entry: 100, last: 100.01, long: true, gain: false }), true);
  // No price to go by: the way that made it what it is.
  assertEquals(rose({ entry: 100, last: null, long: false, gain: true }), false);
});
