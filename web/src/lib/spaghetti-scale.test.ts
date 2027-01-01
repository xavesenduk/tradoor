// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
/// <reference lib="dom" />
import { assertAlmostEquals, assertEquals } from 'jsr:@std/assert@1';
import { pale, placeOf, steerScale } from './spaghetti-scale.ts';

Deno.test("a script's pane runs to the next one, or to the time axis", () => {
  const panes = [{ group: 'price', top: 0, over: false }, { group: 'fx1', top: 200.4, over: false }, { group: 'rsi', top: 300, over: false }, { group: 'volume', top: 150, over: true }];
  assertEquals(placeOf(panes, 'fx1', 422), { top: 200, bottom: 300, apart: true });
  assertEquals(placeOf(panes, 'rsi', 422), { top: 300, bottom: 400, apart: true });
  assertEquals(placeOf(panes, 'price', 422), { top: 0, bottom: 200, apart: false });
  assertEquals(placeOf(panes, 'volume', 422), { top: 150, bottom: 200, apart: false }, 'a strip under the candles is not its own');
  assertEquals(placeOf(panes, 'fx9', 422), null, 'folded away');
  assertEquals(placeOf([], 'price', 422), { top: 0, bottom: 400, apart: false });
});

Deno.test('letters are dark on a pale tag', () => {
  assertEquals([0xf7931a, 0x8a9bf0, 0x2030a0].map(pale), [true, true, false]);
});

/** A box 500 wide whose scale begins at 440, and what the presses on it asked for. */
function steered(glide?: (ms: number | null) => number | undefined) {
  const hears = new Map<string, (e: unknown) => void>();
  const said: string[] = [];
  const near: number[] = [];
  let panning = false;
  const box = { tagName: 'DIV', clientHeight: 400, getBoundingClientRect: () => ({ left: 0, top: 0, width: 500 }), setPointerCapture: () => {}, addEventListener: (k: string, f: (e: unknown) => void) => hears.set(k, f), removeEventListener: (k: string) => hears.delete(k) };
  const stop = steerScale({ box: box as unknown as HTMLElement, axis: () => 440, axisLeft: () => false, panes: () => [{ key: 'a', top: 100, bottom: 300, apart: true }, { key: 'b', top: 0, bottom: 100, apart: false }], panning: () => panning, glide, held: () => said.push('held'), stretch: (key, by) => (said.push(`stretch ${key}`), near.push(by)), slide: (key, down) => said.push(`slide ${key} ${down}`) });
  const fire = (kind: string, x: number, y: number, more: Record<string, unknown> = {}) => {
    let kept = true;
    hears.get(kind)?.({ target: { tagName: 'CANVAS' }, clientX: x, clientY: y, button: 0, pointerId: 1, deltaMode: 0, stopPropagation: () => (kept = false), preventDefault: () => {}, ...more });
    return kept;
  };
  return { fire, said, near, hears, stop, pan: (v: boolean) => (panning = v) };
}

Deno.test("the lines' scale is dragged, wheeled and fitted, and the chart hears none of it", () => {
  const page = globalThis as unknown as Record<string, unknown>;
  const names = ['dispatchEvent', 'PointerEvent', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const had = names.map((n) => page[n]);
  const frames: ((now: number) => void)[] = [];
  Object.assign(page, { dispatchEvent: () => true, PointerEvent: class {}, requestAnimationFrame: (f: (now: number) => void) => frames.push(f), cancelAnimationFrame: () => {} });
  try {
    const s = steered();
    assertEquals(s.fire('pointerdown', 470, 200), false);
    s.fire('pointermove', 470, 250);
    s.fire('pointerup', 470, 250);
    s.fire('pointermove', 470, 290);
    assertEquals(s.said.splice(0), ['held', 'stretch a']);
    assertAlmostEquals(s.near[0]!, Math.exp(0.2));
    s.fire('wheel', 470, 200, { deltaY: -100 });
    s.fire('dblclick', 470, 200);
    assertAlmostEquals(s.near[1]!, Math.exp(-0.2));
    assertEquals([s.near[2], s.said.splice(0)], [0, ['stretch a', 'stretch a']]);
    // The candles' own scale, the plot, a pane's edge and a button in the box are not theirs.
    for (const [x, y, more] of [[470, 50, {}], [200, 200, {}], [470, 102, {}], [470, 200, { target: { tagName: 'BUTTON' } }]] as const) assertEquals(s.fire('wheel', x, y, { deltaY: 9, ...more }), true);
    // A press on the plot is the engine's to pan, and takes the lines along once it does.
    assertEquals(s.fire('pointerdown', 200, 200), true);
    s.fire('pointermove', 200, 204);
    s.pan(true);
    s.fire('pointermove', 200, 212);
    assertEquals(s.said, ['slide a 12']);
    s.stop();
    assertEquals(s.hears.size, 0);
    // A mouse's notch is glided where that is on: half of what is left a frame here, all of it by the end.
    const g = steered(() => 0.5);
    g.fire('wheel', 470, 200, { deltaY: 100 });
    assertEquals([g.near.length, frames.length], [0, 1]);
    for (let now = 0; frames.length > 0; now += 16) frames.shift()!(now);
    assertEquals(g.near.length, 8);
    assertAlmostEquals(g.near.reduce((a, b) => a * b, 1), Math.exp(0.2));
  } finally {
    names.forEach((n, i) => (had[i] === undefined ? delete page[n] : (page[n] = had[i])));
  }
});
