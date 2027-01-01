// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
/** What each drawing's lines are, by the rule its name stands for. */
import { assert, assertAlmostEquals, assertEquals } from 'jsr:@std/assert@1';
import { figure, keeping, triangles } from './figures.ts';

type Pt = [number, number];
const [LEFT, TOP, WIDE, HIGH] = [0, 0, 1000, 600];
const MARK = 10;

/** A kind's runs, each with what it is, and its marks: ratio and place. Bars 5 wide and 20 tall. */
function made(kind: string, points: Pt[], flags = 0) {
  const v = figure(kind, [LEFT, TOP, WIDE, HIGH, 5, 20, flags, 1, 0, ...points.flat()]);
  assertEquals(v.length % 3, 0);
  assert(v.every(Number.isFinite), `${kind} gives a number for every point`);
  const runs: { what: number; points: Pt[] }[] = [];
  const marks: { ratio: number; x: number; y: number }[] = [];
  for (let i = 0; i < v.length; i += 3) {
    const [what, x, y] = [v[i]!, v[i + 1]!, v[i + 2]!];
    if (what >= MARK) marks.push({ ratio: Math.round((what - MARK) * 1000) / 1000, x, y });
    else if (what === 1) runs.at(-1)!.points.push([x, y]);
    else runs.push({ what, points: [[x, y]] });
  }
  return { runs, marks };
}
const [GUIDE, MAIN, FILL] = [0, 2, 3];
const main = (r: ReturnType<typeof made>) => r.runs.find((x) => x.what === MAIN)!.points;
const guides = (r: ReturnType<typeof made>) => r.runs.filter((x) => x.what === GUIDE).map((x) => x.points);
/** Whether a line goes through a point. */
const through = ([a, b]: Pt[], p: Pt) => Math.abs((b![0] - a![0]) * (p[1] - a![1]) - (b![1] - a![1]) * (p[0] - a![0])) < 1e-6 * (Math.hypot(b![0] - a![0], b![1] - a![1]) + 1);
const slope = ([a, b]: Pt[]) => (b![1] - a![1]) / (b![0] - a![0]);
const uprights = (r: ReturnType<typeof made>) => r.runs.filter((x) => x.points.length === 2 && x.points[0]![0] === x.points[1]![0]).map((x) => x.points[0]![0]);

const [A, B, C]: Pt[] = [[100, 400], [200, 200], [300, 320]];

Deno.test('a pitchfork: its median from the pivot through the middle of the swing, the tines beside it through its ends', () => {
  for (const [kind, from] of [['pitchfork', A], ['schiff', [100, 300]], ['mschiff', [150, 300]]] as [string, Pt][]) {
    const r = made(kind, [A!, B!, C!]);
    const median = main(r);
    assertEquals(median[0], from, kind);
    assert(through(median, [250, 260]), `${kind} runs through the middle of B and C`);
    const [up, down, swing] = guides(r);
    assertEquals([up![0], down![0], swing], [B, C, [B, C]], kind);
    for (const tine of [up!, down!]) assertAlmostEquals(slope(tine), slope(median), 1e-9);
    for (const line of [median, up!, down!]) assertAlmostEquals(line[1]![0], LEFT + WIDE, 1e-6);
  }
});

Deno.test('an inside pitchfork: its median from halfway up the first swing through the end of the second, tines as far either side', () => {
  const r = made('insidepitchfork', [A!, B!, C!]);
  const median = main(r);
  assertEquals(median[0], [150, 300]);
  assert(through(median, C!), 'the median runs through C');
  const [near, far] = guides(r);
  assertEquals([near![0], far![0]], [B, [400, 440]], 'the far tine as far past C as B is before it');
  assertAlmostEquals(slope(near!), slope(median), 1e-9);
  assertAlmostEquals(slope(far!), slope(median), 1e-9);
});

Deno.test('a pitchfan: five lines from the pivot, across the swing at its ends, quarters and middle', () => {
  const r = made('pitchfan', [A!, B!, C!]);
  const lines = [main(r), ...guides(r).filter((g) => g[0]![0] === A![0])];
  assertEquals(lines.length, 5);
  const cuts = [[250, 260], B!, C!, [225, 230], [275, 290]] as Pt[];
  lines.forEach((line, i) => assert(line[0]![1] === A![1] && through(line, cuts[i]!), `line ${i}`));
});

Deno.test('fib times: zones at whole fib spans, and a trend-based one at fib ratios from its third point', () => {
  const zones = made('fibtime', [[100, 300], [150, 300]]);
  assertEquals(zones.marks.map((m) => m.ratio), [0, 1, 2, 3, 5, 8, 13], 'as many as the plot has room for');
  assertEquals(uprights(zones), [0, 1, 2, 3, 5, 8, 13].map((n) => 100 + 50 * n));
  const times = made('fibtimeext', [[100, 400], [300, 200], [400, 300]]);
  assertEquals(times.marks.map((m) => m.ratio), [0, 0.382, 0.5, 0.618, 1, 1.382, 1.618, 2, 2.382, 2.618, 3]);
  times.marks.forEach((m) => assertAlmostEquals(m.x - 3, 400 + 200 * m.ratio, 1e-9));
});

Deno.test('fib arcs are half circles on the side of the move, and a wedge ends its arcs at its two sides', () => {
  for (const to of [[300, 250], [300, 550]] as Pt[]) {
    const from: Pt = [200, 400];
    const far = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const r = made('fibarcs', [from, to]);
    assertEquals(r.marks.length, guides(r).length);
    guides(r).forEach((arc, i) => {
      for (const [x, y] of arc) {
        assertAlmostEquals(Math.hypot(x - from[0], y - from[1]), far * r.marks[i]!.ratio, 1e-3 * far);
        assert((y - from[1]) * (to[1] - from[1]) >= -1e-6, 'on the side the move went');
      }
    });
  }
  const w = made('fibwedge', [A!, B!, C!]);
  const far = Math.hypot(100, 200);
  const [side, ...arcs] = guides(w);
  assertAlmostEquals(Math.hypot(side![1]![0] - A![0], side![1]![1] - A![1]), far, 1e-9, 'both sides as long');
  assertEquals(w.marks.map((m) => m.ratio), [0.236, 0.382, 0.5, 0.618, 0.786, 1]);
  arcs.forEach((arc, i) => {
    const k = w.marks[i]!.ratio;
    assertAlmostEquals(arc[0]![0], A![0] + 100 * k, 1e-6);
    assertAlmostEquals(arc.at(-1)![0], A![0] + (side![1]![0] - A![0]) * k, 1e-6);
  });
});

Deno.test('a fib spiral passes through its second point and is wider by the golden ratio every quarter turn', () => {
  const [a, b]: Pt[] = [[500, 300], [560, 300]];
  for (const flags of [0, 1]) {
    const turns = made('fibspiral', [a!, b!], flags).runs.at(-1)!.points;
    assert(turns.some(([x, y]) => Math.hypot(x - b![0], y - b![1]) < 1e-6));
    const far = turns.map(([x, y]) => Math.hypot(x - a![0], y - a![1]));
    for (let i = 0; i + 12 < far.length; i++) assertAlmostEquals(far[i + 12]! / far[i]!, (1 + Math.sqrt(5)) / 2, 1e-9);
  }
});

Deno.test('a Gann square is cut in fifths, its rings a fifth apart and its angles by halves, thirds, quarters and eighths', () => {
  const r = made('gannsquare', [[100, 500], [300, 400]]);
  const g = guides(r);
  for (let n = 0; n <= 5; n++) {
    assert(g.some((l) => l.length === 2 && l[0]![0] === 100 + 40 * n && l[1]![0] === 100 + 40 * n), `upright ${n}`);
    assert(g.some((l) => l.length === 2 && l[0]![1] === 500 - 20 * n && l[1]![1] === 500 - 20 * n), `level ${n}`);
  }
  const rings = g.filter((l) => l.length > 2);
  assertEquals(rings.length, 5);
  rings.forEach((ring, i) => {
    assertAlmostEquals(ring[0]![0], 100 + 40 * (i + 1), 1e-9);
    assertAlmostEquals(ring.at(-1)![1], 500 - 20 * (i + 1), 1e-9);
  });
  const angles = g.filter((l) => l.length === 2 && l[0]![0] === 100 && l[0]![1] === 500 && l[1]![0] !== 100 && l[1]![1] !== 500);
  assertEquals(angles.length, 8);
});

Deno.test('a sector is a slice of a circle: its arc as far from the corner as its first side is long', () => {
  const r = made('sector', [A!, B!, C!]);
  const edge = r.runs.at(-1)!.points;
  assertEquals([edge[0], edge.at(-1)], [A, A]);
  for (const [x, y] of edge.slice(1, -1)) assertAlmostEquals(Math.hypot(x - A![0], y - A![1]), Math.hypot(100, 200), 1e-9);
  assertEquals(r.runs[0]!.what, FILL);
});

/** What a run of triangles covers. */
const area = (p: Pt[]) => p.reduce((sum, [x, y], i) => sum + (x * p[(i + 1) % p.length]![1] - p[(i + 1) % p.length]![0] * y) / 2, 0);

Deno.test('a closed polyline is filled by what it encloses, bent inwards too; an open one is a line', () => {
  const shapes: Pt[][] = [
    [[0, 0], [100, 0], [100, 100], [0, 100]],
    // An arrowhead, and a U.
    [[0, 0], [100, 50], [0, 100], [30, 50]],
    [[0, 0], [90, 0], [90, 90], [60, 90], [60, 30], [30, 30], [30, 90], [0, 90]],
  ];
  for (const shape of shapes) {
    for (const way of [shape, shape.toReversed()]) {
      const cut = triangles(way);
      assertEquals(cut.length, way.length - 2);
      assertAlmostEquals(cut.reduce((sum, t) => sum + Math.abs(area(t as unknown as Pt[])), 0), Math.abs(area(way)), 1e-9);
    }
    const closed = made('polyline', shape, 2);
    assertEquals(closed.runs.at(-1)!.points, [...shape, shape[0]!]);
    const open = made('polyline', shape);
    assertEquals(open.runs.length, 1);
    assertEquals(open.runs[0]!.points, shape);
  }
  // Sides that cross leave some of it unfilled, and end all the same.
  assert(triangles([[0, 0], [100, 100], [100, 0], [0, 100]]).length <= 2);
});

Deno.test('a ghost feed makes a bar for every bar of time on its way, each opening where the last closed, and keeps to its turns', () => {
  const turns: Pt[] = [[100, 400], [200, 300], [300, 380]];
  const v = figure('ghostfeed', [LEFT, TOP, WIDE, HIGH, 5, 20, 0, 1, 0, ...turns.flat()]);
  const bars = Array.from({ length: v.length / 6 }, (_, i) => ({ x: v[i * 6]!, high: v[i * 6 + 1]!, low: v[i * 6 + 2]!, open: v[i * 6 + 4]!, close: v[i * 6 + 5]! }));
  assertEquals(bars.length, 40);
  bars.forEach((b, i) => {
    assertEquals(b.open, i ? bars[i - 1]!.close : 400);
    assert(b.high <= Math.min(b.open, b.close) && b.low >= Math.max(b.open, b.close), 'its wick holds its body');
  });
  assertEquals([bars[19]!.x, bars[19]!.close, bars[39]!.close], [200, 300, 380]);
  assertEquals(v, figure('ghostfeed', [LEFT, TOP, WIDE, HIGH, 5, 20, 0, 1, 0, ...turns.flat()]), 'the same however often it is drawn');
});

Deno.test('cycles and waves keep their span across the plot', () => {
  const lines = uprights(made('cyclic', [[100, 300], [160, 300]]));
  assertEquals(lines, Array.from({ length: 16 }, (_, i) => 100 + 60 * i));
  const arcs = made('timecycles', [[100, 300], [200, 250]]).runs.filter((r) => r.what === -1);
  assert(arcs.length >= 10);
  for (const { points: [middle, ...points] } of arcs) {
    assertAlmostEquals(middle![0], (points[0]![0] + points.at(-1)![0]) / 2, 1e-6, 'filled from its middle');
    assertAlmostEquals(Math.abs(points[0]![0] - points.at(-1)![0]), 100, 1e-6);
    assertAlmostEquals(Math.min(...points.map((p) => p[1])), 250, 1e-6, 'as tall as the second point stands');
  }
  const wave = made('sine', [[100, 200], [200, 400]]).runs[0]!.points;
  assert(wave[0]![0] <= LEFT && wave.at(-1)![0] >= LEFT + WIDE);
  for (const [x, y] of wave) assertAlmostEquals(y, 300 - 100 * Math.cos(((x - 100) * Math.PI) / 100), 1e-6);
});

Deno.test('points on one spot, or far off the plot, never run away', () => {
  const kinds = ['fibfan', 'gannfan', 'gannbox', 'gannsquare', 'fibcircles', 'fibarcs', 'fibspiral', 'fibtime', 'cyclic', 'timecycles', 'sine', 'polyline', 'ghostfeed', 'flat', 'disjoint', 'fibtimeext', 'fibwedge', 'pitchfan', 'sector', 'pitchfork', 'schiff', 'mschiff', 'insidepitchfork'];
  const spots: Pt[][] = [[[50, 50], [50, 50], [50, 50]], [[-1e7, 300], [1e7, 300], [5e6, -1e7]], [[500, 300], [500.01, 300.01], [499.99, 300]], [[1e7, 1e7], [1e7 + 3, 1e7], [0, 0]]];
  for (const kind of kinds) for (const points of spots) for (const flags of [0, 1, 2, 3]) {
    const started = performance.now();
    const v = figure(kind, [LEFT, TOP, WIDE, HIGH, 5, 20, flags, 1, 0, ...points.flat()]);
    assert(v.length < 200_000 && v.every(Number.isFinite), `${kind} ${points}`);
    assert(performance.now() - started < 200, `${kind} takes no time`);
  }
});

Deno.test('lines are made once while nothing moves, and anew only where the chart or the drawing did', () => {
  let made = 0;
  const ask = keeping((kind, v) => (made++, figure(kind, v)));
  /** How often they were made for being asked for three times: twice where they are new, as none is kept until it is asked for again. */
  const at = (id: number, over: Record<number, number> = {}, kind = 'fibcircles') => {
    const was = made;
    for (let times = 0; times < 3; times++) {
      const v = Float64Array.from([LEFT, TOP, WIDE, HIGH, 5, 20, 0, id, 0, 100, 300, 200, 250]);
      for (const [i, n] of Object.entries(over)) v[Number(i)] = n;
      const lines = ask(kind, v);
      assertEquals(lines, figure(kind, v), 'always what they are for what was asked');
      // The engine writes its next call over this one.
      v.fill(0);
    }
    return made - was;
  };
  assertEquals(at(1), 2);
  assertEquals([at(1), at(1, { 6: 8 }), at(1, { 6: 16 + 8 }), at(1, { 5: 33, 8: 60 })], [0, 0, 0, 0], 'picked, pointed at, or its bars taller');
  assertEquals(at(1, { 11: 210 }), 2, 'its second point moved');
  assertEquals(at(1, { 2: 900 }), 2, 'its chart narrower');
  assertEquals(at(1), 0, 'the chart beside it has the first still');
  assertEquals(at(2), 2, 'another drawing');
  assertEquals([at(1, { 6: 1 }), at(1, { 6: 2 })], [2, 2], 'reversed, or its other form');
  assertEquals([at(3, {}, 'ghostfeed'), at(3, { 5: 33 }, 'ghostfeed')], [2, 2], "a ghost feed's bars are as tall as the chart's");
  // However many are asked for, all are right and what is held stays bounded.
  for (let id = 10; id < 800; id++) for (let times = 0; times < 2; times++) ask('sine', Float64Array.from([LEFT, TOP, WIDE, HIGH, 5, 20, 0, id, 0, 100, 300, 104, 250]));
  assertEquals(at(1), 2, 'let go once too many were held');
});

Deno.test('with nothing counted in between, each is read before the next is made', () => {
  const ask = keeping();
  const v = (x: number, id: number) => Float64Array.from([LEFT, TOP, WIDE, HIGH, 5, 20, 0, id, 0, 100, 300, x, 250]);
  for (let x = 120; x < 900; x += 7) for (const [id, kind] of ['sine', 'timecycles', 'fibfan', 'fibcircles'].entries()) {
    assertEquals([...ask(kind, v(x, id))], [...figure(kind, v(x, id))]);
    if (x % 3 === 0) assertEquals([...ask(kind, v(x, id))], [...figure(kind, v(x, id))], 'asked for again');
  }
});
