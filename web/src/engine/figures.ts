// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * What the engine's own file leaves out: the lines, arcs and fills of pitchforks, fib and Gann tools, cycles, sectors,
 * polylines and ghost feeds, worked out from where their points stand on screen. The engine asks for them as it
 * places a drawing (chart.rs, `make`) and draws and picks what comes back, so they look and behave as its own do.
 * Fetched with the first chart that has one: a chart without never pays for them.
 */

type Pt = readonly [x: number, y: number];

/** The engine's kinds of drawing in its own order (drawings.rs, `DrawingKind`, whose test holds this to it): it asks by number, for a name takes longer to hand over than most lines do to make. */
export const KINDS: readonly string[] = 'path brush trendline horizontal vertical cross ray rect fib text measure long short channel circle disk ellipse triangle rotrect arc curve dcurve regression flat disjoint pitchfork schiff mschiff marker markup markdown pricelabel pricenote callout flag pin fibext fibtime fibcircles fibfan gannbox gannfan signpost comment avwap vprofile avprofile barspattern xabcd cypher headshoulders abcd tripattern threedrives elliott5 elliott3 elliotttri elliottwxy elliottwxyxz cyclic timecycles sine insidepitchfork pitchfan fibtimeext fibspiral fibarcs fibwedge gannsquare sector ghostfeed polyline note table emoji image'.split(' ');

/** What a run of points is (drawings.rs, `runs`). A mark is its ratio and ten. */
const [GUIDE, NEXT, MAIN, FILL, SOLID, WIDE, WIDE_SOLID, FAINT, PICKED, BASE, ARC] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, -1];
const MARK = 10;
/** Steps round a circle. */
const ROUND = 48;
const TURN = (2 * Math.PI) / ROUND;
const [COS, SIN] = [Math.cos, Math.sin].map((f) => Float64Array.from({ length: ROUND + 1 }, (_, i) => f(i * TURN))) as [Float64Array, Float64Array];
/** How near its middle a circle of radius one comes, drawn in straight steps. */
const INSIDE = Math.cos(TURN / 2);
/** A wave's height, thirty-two steps from crest to crest. */
const WAVE = Float64Array.from({ length: 32 }, (_, i) => Math.cos((i * Math.PI) / 16));
const PHI = (1 + Math.sqrt(5)) / 2;

const LEVELS = [0.236, 0.382, 0.5, 0.618, 0.786, 1];
/** A fib fan's cuts of its move's rise and of its run. */
const FAN = [0.382, 0.5, 0.618, 0.786];
/** A fib circle's rings, as parts of the distance to its second point; then the speed resistance arcs'. */
const RINGS = [0.382, 0.5, 0.618, 1, 1.618, 2.618];
const ARCS = [0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618];
/** A trend-based fib time's lines, as parts of its move's time; a time zone's, as whole spans. */
const TIMES = [0, 0.382, 0.5, 0.618, 1, 1.382, 1.618, 2, 2.382, 2.618, 3];
const ZONES = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144, 233];
/** The most bars a ghost feed makes up, and the most corners a polyline is filled by. */
const GHOSTS = 500;
const CORNERS = 200;

/** The lines being made, three numbers a point: one block written over each time, for a chart asks for thousands with every frame it is moved. */
let made = new Float64Array(3 * 2048);
let n = 0;
/** The block, with room for so many points more. */
function room(points: number): Float64Array {
  if (n + 3 * points > made.length) {
    const more = new Float64Array(Math.max(made.length * 2, n + 3 * points));
    more.set(made);
    made = more;
  }
  return made;
}
function put(what: number, x: number, y: number): void {
  const made = room(1);
  made[n] = what;
  made[n + 1] = x;
  made[n + 2] = y;
  n += 3;
}
function line(what: number, x0: number, y0: number, x1: number, y1: number): void {
  put(what, x0, y0);
  put(NEXT, x1, y1);
}
function run(what: number, points: readonly Pt[]): void {
  for (let i = 0; i < points.length; i++) put(i ? NEXT : what, points[i]![0], points[i]![1]);
}
/** So many steps of a circle round a place, from its right. */
function arc(what: number, x: number, y: number, rx: number, ry: number, steps: number): void {
  const to = room(steps + 1);
  let k = n;
  for (let i = 0; i <= steps; i++, k += 3) {
    to[k] = NEXT;
    to[k + 1] = x + rx * COS[i]!;
    to[k + 2] = y + ry * SIN[i]!;
  }
  to[n] = what;
  n = k;
}
const mark = (ratio: number, x: number, y: number) => put(MARK + ratio, x, y);
/** Further off the plot than a drawing's words reach, and than a ring's number, a line's width or a finger does: nothing there is seen or picked. */
const OFF = 400;
const NEAR = 80;
/** Four corners: two triangles, as the engine's own bands are. */
function band(x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number): void {
  line(FILL, x0, y0, x1, y1);
  put(NEXT, x2, y2);
  put(NEXT, x3, y3);
}

const mid = (a: Pt, b: Pt): Pt => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const round = (at: Pt, rx: number, ry: number, angle: number): Pt => [at[0] + rx * Math.cos(angle), at[1] + ry * Math.sin(angle)];

/** The angles from one direction to another, the short way, a step of a circle each. */
function sweep(from: number, to: number): number[] {
  let by = (to - from) % (2 * Math.PI);
  if (by > Math.PI) by -= 2 * Math.PI;
  if (by < -Math.PI) by += 2 * Math.PI;
  const steps = Math.max(1, Math.ceil(Math.abs(by) / TURN));
  return Array.from({ length: steps + 1 }, (_, i) => from + (by * i) / steps);
}

/**
 * A closed shape, bent inwards or not, as triangles: corner by corner, one whose triangle holds no other corner
 * is cut off until three are left. Where its sides cross there may be none to cut: the rest is left unfilled.
 */
export function triangles(points: readonly Pt[]): [Pt, Pt, Pt][] {
  const p = points.slice(0, CORNERS);
  const turn = (a: Pt, b: Pt, c: Pt) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  let area = 0;
  for (let i = 1; i < p.length - 1; i++) area += turn(p[0]!, p[i]!, p[i + 1]!);
  const way = Math.sign(area);
  const out: [Pt, Pt, Pt][] = [];
  // A cut changes only the corners beside it: the search goes on from there.
  for (let i = 0, missed = 0; p.length > 3 && missed < p.length; ) {
    const n = p.length;
    i %= n;
    const [a, b, c] = [p[(i + n - 1) % n]!, p[i]!, p[(i + 1) % n]!];
    const ear = turn(a, b, c) * way >= 0 && !p.some((q) => q !== a && q !== b && q !== c && turn(a, b, q) * way > 0 && turn(b, c, q) * way > 0 && turn(c, a, q) * way > 0);
    if (ear) {
      out.push([a, b, c]);
      p.splice(i, 1);
      missed = 0;
    } else {
      i++;
      missed++;
    }
  }
  if (p.length === 3) out.push([p[0]!, p[1]!, p[2]!]);
  return out;
}

/** The whole numbers `k` from `least` on for which `x0 + k·step` falls between `from` and `to`: the first, and how many, at most `most` of them. */
function stepsOn(x0: number, step: number, from: number, to: number, least: number, most: number): [first: number, count: number] {
  if (Math.abs(step) < 0.5) return [0, 0];
  const t0 = (from - x0) / step, t1 = (to - x0) / step;
  const first = Math.max(Math.ceil(Math.min(t0, t1)), least);
  return [first, Math.max(0, Math.min(Math.floor(Math.max(t0, t1)) - first + 1, most))];
}

/**
 * Bars along a path, as the engine draws a bars pattern: each bar's place, high and low, then its place, open and
 * close. Each opens where the last closed and strays from the path by chance, back on it at each of its turns. The
 * chance goes by the bar's place in the feed, so a feed looks the same however often it is drawn.
 */
function ghosts(p: readonly Pt[], bar: number, tall: number): void {
  let seed = 0x9e3779b9;
  const chance = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 0xffffffff;
  };
  let [x, open] = p[0]!;
  for (let i = 1; i < p.length; i++) {
    const [toX, toY] = p[i]!;
    const from = p[i - 1]![1];
    const bars = Math.round((toX - x) / bar);
    for (let k = 1; k <= bars && n < GHOSTS * 6; k++) {
      const close = k === bars ? toY : from + ((toY - from) * k) / bars + (chance() - 0.5) * tall;
      const at = x + ((toX - x) * k) / bars;
      const high = Math.min(open, close) - (chance() * tall) / 2;
      put(at, high, Math.max(open, close) + (chance() * tall) / 2);
      put(at, open, close);
      open = close;
    }
    // A turn placed back in time has no bars of its own.
    x = Math.max(x, toX);
  }
}

/**
 * A kind's lines, three numbers a point: what it is, and where. `v` is the plot's corner, width and height, a bar's
 * width, how tall its bars are, its marks (chart.rs, `make`), its id, where the plot starts on the page, and then its points.
 */
export function figure(kind: string, v: ArrayLike<number>): Float64Array {
  return fresh(kind, v).slice();
}

/** The same, still in the block they were written in: to be read before any others are made. */
function fresh(kind: string, v: ArrayLike<number>): Float64Array {
  n = 0;
  make(kind, v);
  return made.subarray(0, n);
}

function make(kind: string, v: ArrayLike<number>): void {
  const count = (v.length - 9) >> 1;
  if (count < 2) return;
  const left = v[0]!, top = v[1]!, right = left + v[2]!, foot = top + v[3]!, marks = v[6]!;
  const ax = v[9]!, ay = v[10]!, bx = v[11]!, by = v[12]!;
  const dx = bx - ax, dy = by - ay;
  const upright = (what: number, x: number) => line(what, x, top, x, foot);
  /** Whether a box is all off the plot, and whether a circle round the first point has no part of its line on it. */
  const off = (x0: number, y0: number, x1: number, y1: number, by = OFF) => Math.max(x0, x1) < left - by || Math.min(x0, x1) > right + by || Math.max(y0, y1) < top - by || Math.min(y0, y1) > foot + by;
  const unseen = (r: number) => off(ax - r, ay - r, ax + r, ay + r, NEAR) || Math.hypot(Math.max(Math.abs(left - ax), Math.abs(right - ax)), Math.max(Math.abs(top - ay), Math.abs(foot - ay))) < r * INSIDE - NEAR;
  /** How far out from the first point through another it is to the plot's edge, the way it runs: as so many times the way there. */
  const reach = (x: number) => (Math.abs(x) > 0.5 ? Math.max(1, ((x >= 0 ? right : left) - ax) / x) : 1);
  const ray = (what: number, x: number, y: number) => {
    const t = reach(x - ax);
    line(what, ax, ay, ax + (x - ax) * t, ay + (y - ay) * t);
  };

  switch (kind) {
    case 'fibfan':
      ray(MAIN, bx, by);
      for (const r of FAN) ray(GUIDE, bx, ay + dy * r);
      for (const r of FAN) ray(GUIDE, ax + dx * r, by);
      return;
    case 'gannfan':
      ray(MAIN, bx, by);
      for (const r of [2, 3, 4, 8]) {
        ray(GUIDE, ax + dx, ay + dy * r);
        ray(GUIDE, ax + dx * r, ay + dy);
      }
      return;
    case 'gannbox':
      if (off(ax, ay, bx, by)) return;
      band(ax, ay, bx, ay, bx, by, ax, by);
      line(MAIN, ax, ay, bx, by);
      line(GUIDE, bx, ay, ax, by);
      for (const r of [0, 0.25, 0.382, 0.5, 0.618, 0.75, 1]) {
        line(GUIDE, ax + dx * r, ay, ax + dx * r, by);
        line(GUIDE, ax, ay + dy * r, bx, ay + dy * r);
      }
      return;
    case 'gannsquare':
      if (off(ax, ay, bx, by)) return;
      // Cut in fifths both ways, with the Gann angles and quarter rings from its first corner.
      band(ax, ay, bx, ay, bx, by, ax, by);
      line(MAIN, ax, ay, bx, by);
      for (let k = 0; k <= 5; k++) {
        const x = ax + (dx * k) / 5, y = ay + (dy * k) / 5;
        line(GUIDE, x, ay, x, by);
        line(GUIDE, ax, y, bx, y);
        if (k) arc(GUIDE, ax, ay, (dx * k) / 5, (dy * k) / 5, ROUND / 4);
      }
      for (const r of [2, 3, 4, 8]) {
        line(GUIDE, ax, ay, bx, ay + dy / r);
        line(GUIDE, ax, ay, ax + dx / r, by);
      }
      return;
    case 'fibcircles': {
      const far = Math.hypot(dx, dy);
      line(BASE, ax, ay, bx, by);
      for (const r of RINGS) {
        if (unseen(far * r)) continue;
        arc(r === 1 ? SOLID : FAINT, ax, ay, far * r, far * r, ROUND);
        mark(r, ax + far * r + 3, ay);
      }
      return;
    }
    case 'fibarcs': {
      // Half circles round the first point on the second's side, each crossing the line between them at its ratio.
      const far = Math.hypot(dx, dy), side = dy < 0 ? -far : far;
      line(MAIN, ax, ay, bx, by);
      for (const r of ARCS) {
        if (unseen(far * r)) continue;
        arc(GUIDE, ax, ay, far * r, side * r, ROUND / 2);
        mark(r, ax + 3, ay + side * r);
      }
      return;
    }
    case 'fibspiral': {
      // Wider by the golden ratio each quarter turn: from two turns inside its second point, through it, and on past the plot.
      const far = Math.hypot(dx, dy), start = Math.atan2(dy, dx), grow = PHI ** (4 / ROUND), way = marks & 1 ? TURN : -TURN;
      const edge = 2 * Math.hypot(Math.max(Math.abs(left - ax), Math.abs(right - ax)), Math.max(Math.abs(top - ay), Math.abs(foot - ay)));
      line(MAIN, ax, ay, bx, by);
      if (!(far > 0.5)) return;
      const from = n;
      for (let i = -2 * ROUND, r = far * grow ** i; i < 4 * ROUND && r < edge; i++, r *= grow) put(n === from ? WIDE : NEXT, ax + r * Math.cos(start + way * i), ay + r * Math.sin(start + way * i));
      // One point is no line.
      if (n === from + 3) n = from;
      return;
    }
    case 'fibtime':
      for (const k of ZONES) {
        const x = ax + dx * k;
        if (k && !(Math.abs(dx) > 0.5 && x >= left && x <= right)) break;
        upright(k ? GUIDE : SOLID, x);
        mark(k, x + 3, top);
      }
      return;
    case 'cyclic': {
      if (Math.abs(dx) < 2) {
        upright(WIDE_SOLID, ax);
        upright(WIDE, bx);
        return;
      }
      const [first, steps] = stepsOn(ax, dx, left, right, 0, 2000);
      for (let i = 0; i < steps; i++) upright(i ? WIDE : WIDE_SOLID, ax + (first + i) * dx);
      return;
    }
    case 'timecycles': {
      // Arcs end to end across the plot, a span wide each on the first point's price, as tall as the second stands from it.
      const span = Math.abs(dx), ry = Math.abs(dy) > 4 ? dy : -span / 2;
      if (span < 4) return line(WIDE, ax, ay, bx, by);
      if (off(left, ay, right, ay + ry)) return;
      const [first, steps] = stepsOn(ax + span / 2, span, left - span, right + span, -Infinity, 1000);
      for (let i = 0; i < steps; i++) {
        const x = ax + span / 2 + (first + i) * span;
        // Filled from its middle, and lined round.
        put(ARC, x, ay);
        arc(NEXT, x, ay, span / 2, ry, ROUND / 2);
      }
      return line(PICKED, ax, ay, bx, by);
    }
    case 'sine': {
      // A crest at the first point, a trough at the second, sixteen steps to each half wave.
      const half = Math.abs(dx), x0 = ax + Math.floor((left - ax) / (2 * half)) * 2 * half, steps = Math.ceil((right - x0) / (half / 16));
      if (half < 2 || !(steps < 8192)) return line(WIDE, ax, ay, bx, by);
      if (off(left, ay, right, by)) return;
      const to = room(steps + 1), step = half / 16, middle = (ay + by) / 2, tall = dy / 2;
      let k = n;
      for (let i = 0; i <= steps; i++, k += 3) {
        to[k] = NEXT;
        to[k + 1] = x0 + i * step;
        to[k + 2] = middle - tall * WAVE[i & 31]!;
      }
      to[n] = WIDE;
      n = k;
      return;
    }
  }

  const p: Pt[] = [];
  for (let i = 9; i < v.length - 1; i += 2) p.push([v[i]!, v[i + 1]!]);
  const a = p[0]!, b = p[1]!, c = p[2];
  if (kind === 'polyline') {
    // Its other form is closed, and filled.
    const closed = (marks & 2) !== 0 && count > 2;
    if (closed) for (const t of triangles(p)) run(FILL, t);
    return run(WIDE, closed ? [...p, a] : p);
  }
  if (kind === 'ghostfeed') return ghosts(p, v[4]!, v[5]! || v[3]! / 100);

  // The rest take a third point: until it is placed, the line between the first two.
  if (!c) return line(MAIN, ax, ay, bx, by);
  const [cx, cy] = c;
  switch (kind) {
    case 'flat':
      if (off(ax, Math.min(ay, by, cy), bx, Math.max(ay, by, cy))) return;
      band(ax, ay, bx, by, bx, cy, ax, cy);
      line(MAIN, ax, ay, bx, by);
      return line(GUIDE, ax, cy, bx, cy);
    case 'disjoint':
      if (off(Math.min(ax, bx, cx, cx + dx), Math.min(ay, by, cy, cy - dy), Math.max(ax, bx, cx, cx + dx), Math.max(ay, by, cy, cy - dy))) return;
      band(ax, ay, bx, by, cx + dx, cy - dy, cx, cy);
      line(MAIN, ax, ay, bx, by);
      return line(GUIDE, cx, cy, cx + dx, cy - dy);
    case 'fibtimeext':
      // The first move's time, in fib ratios, counted from the third point.
      line(MAIN, ax, ay, bx, by);
      line(GUIDE, bx, by, cx, cy);
      for (const r of TIMES) {
        const x = cx + dx * r;
        if (x < left || x > right) continue;
        upright(GUIDE, x);
        mark(r, x + 3, top);
      }
      return;
    case 'fibwedge': {
      const far = Math.hypot(dx, dy), from = Math.atan2(dy, dx), to = Math.atan2(cy - ay, cx - ax);
      const turns = sweep(from, to).map((t) => round(a, 1, 1, t)).map(([x, y]): Pt => [x - ax, y - ay]);
      line(MAIN, ax, ay, bx, by);
      run(GUIDE, [a, round(a, far, far, to)]);
      for (const r of LEVELS) {
        for (let i = 0; i < turns.length; i++) put(i ? NEXT : GUIDE, ax + far * r * turns[i]![0], ay + far * r * turns[i]![1]);
        mark(r, ax + far * r * Math.cos(from) + 3, ay + far * r * Math.sin(from));
      }
      return;
    }
    case 'pitchfan': {
      const m = mid(b, c), [tb, tc] = [reach(dx), reach(cx - ax)];
      line(FILL, ax, ay, ax + dx * tb, ay + dy * tb);
      put(NEXT, ax + (cx - ax) * tc, ay + (cy - ay) * tc);
      for (const q of [b, c, mid(b, m), mid(m, c)]) ray(GUIDE, q[0], q[1]);
      line(GUIDE, bx, by, cx, cy);
      return ray(MAIN, m[0], m[1]);
    }
    case 'sector': {
      const far = Math.hypot(dx, dy), edge = sweep(Math.atan2(dy, dx), Math.atan2(cy - ay, cx - ax)).map((t) => round(a, far, far, t));
      run(FILL, [a, ...edge]);
      return run(WIDE, [a, ...edge, a]);
    }
    case 'pitchfork':
    case 'schiff':
    case 'mschiff':
    case 'insidepitchfork': {
      // Where the median starts: the pivot, or halfway up or along its swing.
      const pivot: Pt = kind === 'schiff' ? [ax, (ay + by) / 2] : kind === 'pitchfork' ? a : mid(a, b);
      // It runs through the middle of the swing; an inside fork's through its end, which is then the middle of the
      // fork, with the far tine as far beyond it as the near one is before.
      const inside = kind === 'insidepitchfork';
      const m = inside ? c : mid(b, c);
      const last: Pt = inside ? [2 * cx - bx, 2 * cy - by] : c;
      const [mx, my] = [m[0] - pivot[0], m[1] - pivot[1]];
      // Out to the plot's right edge, or as far again as it came where it runs left.
      const out = (from: Pt): Pt => {
        const t = mx > 0.5 ? Math.max(1, (right - from[0]) / mx) : 2;
        return [from[0] + mx * t, from[1] + my * t];
      };
      run(FILL, [b, out(b), out(last), last]);
      run(MAIN, [pivot, out(pivot)]);
      run(GUIDE, [b, out(b)]);
      run(GUIDE, [last, out(last)]);
      return run(GUIDE, [b, last]);
    }
  }
}

/** What a drawing was last asked for, on each of the charts it is on, and its lines once asked for again. Its numbers
 *  in a plain array: a typed one this small takes the browser longer to make than most lines do. */
type Kept = { kind: string; v: number[]; lines?: Float64Array };
const CHARTS = 4;
/** The most numbers held of them all. */
const HELD = 1_500_000;

/**
 * `figure`, its lines made once: the engine asks for them anew with every frame and every move of the pointer, and
 * they are others only where the chart or the drawing has moved. While it moves none is asked for twice, so none is
 * kept until it is. What it is given lies in the engine's own memory, written over by its next call: a copy is kept.
 */
export function keeping(make: (kind: string, v: Float64Array) => Float64Array = fresh): (kind: string, v: Float64Array) => Float64Array {
  const kept = new Map<number, Kept[]>();
  let held = 0;
  return (kind, v) => {
    let mine = kept.get(v[7]!);
    if (!mine) kept.set(v[7]!, (mine = []));
    for (const k of mine) {
      if (k.kind !== kind || !same(k.v, v, kind)) continue;
      if (k.lines) return k.lines;
      const lines = make(kind, v).slice();
      held += lines.length;
      if (held > HELD) {
        for (const all of kept.values()) for (const one of all) one.lines = undefined;
        held = lines.length;
      }
      return (k.lines = lines);
    }
    const k: Kept = mine.length < CHARTS ? { kind, v: [] } : mine.pop()!;
    held -= k.lines?.length ?? 0;
    k.lines = undefined;
    k.kind = kind;
    k.v.length = Math.min(k.v.length, v.length);
    for (let i = 0; i < v.length; i++) k.v[i] = v[i]!;
    mine.unshift(k);
    return make(kind, v);
  };
}

/** Whether what a drawing's lines are made of is as it was: not whether it is picked or pointed at, nor how tall bars are but for a ghost feed's. */
function same(a: readonly number[], b: Float64Array, kind: string): boolean {
  if (a.length !== b.length) return false;
  // Its points first: they are what moves.
  for (let i = 9; i < a.length; i++) if (a[i] !== b[i]) return false;
  for (let i = 0; i < 5; i++) if (a[i] !== b[i]) return false;
  return (a[6]! & 3) === (b[6]! & 3) && (kind !== 'ghostfeed' || a[5] === b[5]);
}
