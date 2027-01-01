// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The picture a trade, or a stretch of them, is shared as: 1200 × 630, the size a
 * post shows whole, drawn at twice that so it stays sharp. It looks as the terminal
 * does in the theme in use, with the owl and the name over it and behind the chart.
 */
import type { CardFace, Tone } from './cards';
import { smoothPath } from './curve';
import type { Shape } from './trace';

export const [WIDE, HIGH] = [1200, 630];
const SHARP = 2;
/** The bars over and under what it tells, and the room at its sides. */
const [HEAD, FOOT, SIDE] = [84, 92, 48];
/** The chart's place, right of the words. */
export const PLOT = { x: 560, y: HEAD + 34, w: WIDE - SIDE - 560, h: HIGH - HEAD - FOOT - 68 };

/** What the picture says, in words and figures already chosen. */
export interface Face {
  /** The pair. */
  title: string;
  box?: { text: string; tone: Tone };
  /** Beside the title: `10×  Gate Perp`. */
  beside: string;
  /** The day it closed. */
  when: string;
  big: { text: string; tone: Tone };
  small: { text: string; tone: Tone }[];
  facts: [string, string][];
  setup: { name: string; sketch: HTMLImageElement | null } | null;
  /** Drawn in a box as large as `PLOT`. */
  chart: { shape: Shape; bare: boolean; tone: Tone } | null;
}

/** The theme's own colours, as a canvas takes them. */
function inks(): Record<string, string> {
  const probe = document.body.appendChild(document.createElement('i'));
  const of = (name: string) => ((probe.style.color = `var(--${name})`), getComputedStyle(probe).color);
  const all = Object.fromEntries(['bg', 'surface', 'border', 'text', 'muted', 'dim', 'bull', 'bear', 'even', 'primary'].map((n) => [n, of(n)]));
  probe.remove();
  return all;
}

/** The canvas made ready, and the few strokes every picture is made with. */
function brush(canvas: HTMLCanvasElement, owl: HTMLImageElement | null) {
  [canvas.width, canvas.height] = [WIDE * SHARP, HIGH * SHARP];
  const c = canvas.getContext('2d')!;
  const ink = inks();
  const family = getComputedStyle(document.body).fontFamily || 'monospace';
  c.scale(SHARP, SHARP);
  const box = (x: number, y: number, w: number, h: number, color: string, alpha = 1) => ((c.globalAlpha = alpha), (c.fillStyle = color), c.fillRect(x, y, w, h), (c.globalAlpha = 1));
  const type = (size: number, weight = 400) => (c.font = `${weight} ${size}px ${family}`);
  /** Text with the middle of its capitals on `y`; answers how wide it is. */
  const say = (text: string, x: number, y: number, color: string, align: CanvasTextAlign = 'left') => {
    c.textAlign = align;
    c.fillStyle = color;
    c.fillText(text, x, y + c.measureText('H').actualBoundingBoxAscent / 2);
    return c.measureText(text).width;
  };
  /** As large as it fits. */
  const fit = (text: string, size: number, room: number, weight = 400) => {
    type(size, weight);
    const w = c.measureText(text).width;
    if (w > room) type(Math.floor((size * room) / w), weight);
  };
  const owlAt = (x: number, y: number, h: number, alpha: number) => {
    if (!owl) return;
    c.globalAlpha = alpha;
    c.drawImage(owl, x, y, (h * owl.naturalWidth) / owl.naturalHeight, h);
    c.globalAlpha = 1;
  };
  const stroke = (d: string, color: string, width: number, dash: number[] = [], alpha = 1) => {
    [c.strokeStyle, c.lineWidth, c.globalAlpha] = [color, width, alpha];
    c.setLineDash(dash);
    c.stroke(new Path2D(d));
    c.globalAlpha = 1;
    c.setLineDash([]);
  };
  const dot = (x: number, y: number, r: number, color: string) => {
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fillStyle = color;
    c.fill();
  };
  /** The bars over and under it: the name as the top bar has it, when it was, and at the foot where to find it. */
  const frame = (when: string, foot: number) => {
    box(0, 0, WIDE, HIGH, ink.bg!);
    box(0, 0, WIDE, HEAD, ink.surface!);
    box(0, HEAD - 1, WIDE, 1, ink.border!);
    box(0, HIGH - foot, WIDE, foot, ink.surface!);
    box(0, HIGH - foot, WIDE, 1, ink.border!);
    const mid = HEAD / 2;
    owlAt(SIDE - 4, mid - 22, 44, 1);
    const at = owl ? SIDE + 64 : SIDE;
    type(25, 700);
    c.letterSpacing = '3px';
    const name = say('TRADOOR', at, mid - 9, ink.text!) - 3;
    c.letterSpacing = '0px';
    type(14, 600);
    const under = [...'TERMINAL'];
    const last = c.measureText('L').width;
    c.globalAlpha = 0.75;
    under.forEach((l, i) => say(l, at + (i * (name - last)) / (under.length - 1), mid + 14, ink.text!));
    c.globalAlpha = 1;
    type(20);
    say(when, WIDE - SIDE, mid, ink.muted!, 'right');
    say('tradoorterminal.com', WIDE - SIDE, HIGH - foot / 2, ink.text!, 'right');
  };
  /** A running total in a box, green over nothing and red under it, each thinned away on its way there. */
  const curve = (line: string, zero: number, end: { x: number; y: number }, w: number, h: number) => {
    for (const [color, from, to] of [[ink.bull!, 0, zero], [ink.bear!, zero, h]] as const) {
      c.save();
      c.beginPath();
      c.rect(-20, from === 0 ? -20 : from, w + 40, to - from + 20);
      c.clip();
      const shade = c.createLinearGradient(0, from === 0 ? 0 : h, 0, zero);
      shade.addColorStop(0, color);
      shade.addColorStop(1, 'transparent');
      c.globalAlpha = 0.26;
      c.fillStyle = shade;
      c.fill(new Path2D(`${line}L${w} ${zero}L0 ${zero}Z`));
      c.globalAlpha = 1;
      stroke(line, color, 4);
      c.restore();
    }
    stroke(`M0 ${zero}H${w}`, ink.dim!, 2, [1, 9]);
    const color = end.y > zero + 0.5 ? ink.bear! : ink.bull!;
    c.globalAlpha = 0.25;
    dot(end.x, end.y, 16, color);
    c.globalAlpha = 1;
    dot(end.x, end.y, 8, color);
  };
  return { c, ink, box, type, say, fit, owlAt, stroke, dot, frame, curve };
}

export function drawShare(canvas: HTMLCanvasElement, f: Face, owl: HTMLImageElement | null): void {
  const { c, ink, box, type, say, fit, owlAt, stroke, dot, frame } = brush(canvas, owl);
  frame(f.when, FOOT);

  // What it is of.
  const room = (f.chart ? PLOT.x - 40 : WIDE - SIDE) - SIDE;
  const lines = f.small.length;
  const size = f.chart ? 104 : 168;
  const step = f.chart ? 48 : 56;
  // All of it in the middle of the height between the bars.
  let y = HEAD + (HIGH - HEAD - FOOT - (34 + 58 + size * 0.7 + (lines > 0 ? 24 + lines * step : 0))) / 2 + 17;
  let x = SIDE;
  if (f.box) {
    type(18);
    const w = c.measureText(f.box.text).width + 28;
    box(x, y - 17, w, 34, ink[f.box.tone]!, 0.2);
    say(f.box.text, x + 14, y, ink[f.box.tone]!);
    x += w + 18;
  }
  const beside = f.chart ? 18 : 22;
  type(beside);
  const more = f.beside ? c.measureText(f.beside).width + 16 : 0;
  // The pair's name first: what is beside it goes under a long one's length.
  fit(f.title, 34, SIDE + room - x - (more < 190 ? more : 0));
  x += say(f.title, x, y, ink.text!) + 16;
  type(beside);
  if (f.beside && x + more - 16 <= SIDE + room) say(f.beside, x, y + 3, ink.muted!);
  y += 17 + 58 + (size * 0.7) / 2;
  fit(f.big.text, size, room);
  say(f.big.text, SIDE - size * 0.03, y, ink[f.big.tone]!);
  y += (size * 0.7) / 2 + 24 + step / 2;
  for (const s of f.small) {
    fit(s.text, f.chart ? 34 : 42, room);
    say(s.text, SIDE, y, ink[s.tone]!);
    y += step;
  }

  // The chart, the owl behind it: cut out of the picture, it still says where it is from.
  const mark = f.chart ? 190 : 330;
  const across = owl ? (mark * owl.naturalWidth) / owl.naturalHeight : 0;
  if (f.chart) owlAt(PLOT.x + (PLOT.w - across) / 2, PLOT.y + (PLOT.h - mark) / 2, mark, 0.09);
  else owlAt(WIDE - SIDE - across, HEAD + (HIGH - HEAD - FOOT - mark) / 2, mark, 0.16);
  if (f.chart) {
    c.save();
    c.translate(PLOT.x, PLOT.y);
    [c.lineJoin, c.lineCap] = ['round', 'round'];
    const { shape: s, tone } = f.chart;
    const color = ink[tone]!;
    c.globalAlpha = 0.16;
    c.fillStyle = color;
    c.fill(new Path2D(s.zone));
    c.globalAlpha = 1;
    stroke(`M${s.entry.x} ${s.entry.y}H${PLOT.w}`, ink.dim!, 2, [1, 9]);
    if (s.stop) stroke(`M${s.stop.from} ${s.stop.y}H${s.stop.to}`, ink.bear!, 2, [9, 9], 0.7);
    stroke(s.before, ink.dim!, 3, [], 0.6);
    stroke(s.after, ink.dim!, 3, [], 0.6);
    stroke(s.held, color, 4, f.chart.bare ? [3, 11] : []);
    s.dots.forEach((d, i) => {
      const r = i === 0 || i === s.dots.length - 1 ? 8 : 6;
      dot(d.x, d.y, r + 4, ink.bg!);
      dot(d.x, d.y, r, ink.text!);
    });
    c.restore();
  }

  // Under it: the facts.
  const foot = HIGH - FOOT / 2;
  x = SIDE;
  if (f.setup) {
    if (f.setup.sketch) (c.drawImage(f.setup.sketch, x, foot - 18, 60, 36), (x += 76));
    type(20);
    x += say(f.setup.name, x, foot, ink.text!) + 44;
  }
  for (const [label, value] of f.facts) {
    type(20);
    const w = c.measureText(value).width;
    type(15);
    const wide = Math.max(w, c.measureText(label).width);
    if (x + wide > WIDE - SIDE - 270) break;
    say(label, x, foot - 14, ink.muted!);
    type(20);
    say(value, x, foot + 13, ink.text!);
    x += wide + 40;
  }
}

/** The foot of a card, lower than a trade's: one line stands on it. */
const LOW = 64;
/** Where a card's own part stands. */
const BODY = { y: 212, w: WIDE - 2 * SIDE, h: HIGH - LOW - 212 - 28 };

/** One of a stretch's cards: its title and what it came to over the figures, the bars, the rows or the curve it is of. */
export function drawCard(canvas: HTMLCanvasElement, f: CardFace, when: string, sketches: ReadonlyMap<string, HTMLImageElement>, owl: HTMLImageElement | null): void {
  const { c, ink, box, type, say, fit, owlAt, stroke, frame, curve } = brush(canvas, owl);
  frame(when, LOW);
  // As much of the line as what stands at its foot leaves.
  fit(f.note, 17, WIDE - 2 * SIDE - 270);
  say(f.note, SIDE, HIGH - LOW / 2, ink.muted!);

  type(48);
  const made = c.measureText(f.sum.text).width;
  say(f.sum.text, WIDE - SIDE, HEAD + 52, ink[f.sum.tone]!, 'right');
  type(17);
  say(f.sum.label, WIDE - SIDE, HEAD + 94, ink.muted!, 'right');
  fit(f.title, 40, BODY.w - Math.max(made, c.measureText(f.sum.label).width) - 48, 600);
  say(f.title, SIDE, HEAD + 60, ink.text!);

  const across = owl ? (230 * owl.naturalWidth) / owl.naturalHeight : 0;
  if (f.body.kind !== 'tiles') owlAt((WIDE - across) / 2, BODY.y + (BODY.h - 230) / 2, 230, 0.07);
  c.save();
  c.translate(SIDE, BODY.y);
  [c.lineJoin, c.lineCap] = ['round', 'round'];
  if (f.body.kind === 'tiles') {
    const [gap, cols] = [14, 4];
    const [w, h] = [(BODY.w - gap * (cols - 1)) / cols, (BODY.h - gap) / 2];
    f.body.tiles.forEach((t, i) => {
      const [x, y] = [(i % cols) * (w + gap), Math.floor(i / cols) * (h + gap)];
      box(x, y, w, h, ink.surface!);
      fit(t.value, 44, w - 44);
      say(t.value, x + 22, y + h / 2 - 16, ink[t.tone]!);
      fit(t.label, 18, w - 44);
      say(t.label, x + 22, y + h / 2 + 32, ink.muted!);
    });
  } else if (f.body.kind === 'curve') {
    const all = [0, ...f.body.totals];
    const [lo, hi] = [Math.min(...all), Math.max(...all)];
    const [w, h] = [BODY.w - 12, BODY.h - 12];
    const y = (v: number) => 6 + (hi > lo ? ((hi - v) / (hi - lo)) * h : h / 2);
    const points = all.map((v, i) => ({ x: (i / (all.length - 1)) * w, y: y(v) }));
    curve(smoothPath(points), y(0), points[points.length - 1]!, w, h + 12);
  } else if (f.body.kind === 'bars') {
    const { bars } = f.body;
    // Of more than eight side by side the line under each name would be too small to read.
    const under = bars.length <= 8 && bars.some((b) => b.sub !== '');
    const [lo, hi] = [Math.min(0, ...bars.map((b) => b.value)), Math.max(0, ...bars.map((b) => b.value))];
    const wide = BODY.w / bars.length;
    const w = Math.min(150, wide * 0.78);
    // Room for a figure past the end of the longest either way, and for the names under them all.
    const said = bars.some((b) => b.text !== '') ? 34 : 6;
    const [top, foot] = [said, BODY.h - (under ? 62 : 36) - (lo < 0 ? said : 0)];
    const zero = hi > lo ? top + (hi / (hi - lo)) * (foot - top) : foot;
    // All the figures as large as the longest of them allows.
    type(20);
    const longest = Math.max(1, ...bars.map((b) => c.measureText(b.text).width));
    const size = Math.max(12, Math.min(20, Math.floor((20 * (wide - 6)) / longest)));
    const small = (() => (type(15), Math.max(11, Math.min(15, Math.floor((15 * (wide - 8)) / Math.max(1, ...bars.map((b) => c.measureText(b.sub).width)))))))();
    const [best, worst] = [bars.reduce((m, b) => Math.max(m, b.value), 0), bars.reduce((m, b) => Math.min(m, b.value), 0)];
    bars.forEach((b, i) => {
      const mid = wide * (i + 0.5);
      const high = b.value === 0 ? 0 : Math.max(3, (Math.abs(b.value) / (hi - lo)) * (foot - top));
      const color = b.value < 0 ? ink.bear! : ink.bull!;
      // The best and the worst in full, the rest thinner behind them.
      if (b.value !== 0) box(mid - w / 2, b.value > 0 ? zero - high : zero, w, high, color, b.value === best || b.value === worst ? 1 : 0.55);
      type(size);
      if (b.text) say(b.text, mid, b.value < 0 ? zero + high + 20 : zero - high - 18, ink.text!, 'center');
      const y = BODY.h - (under ? 38 : 12);
      fit(b.label, 20, wide - 6);
      say(b.label, mid, y, b.sub ? ink.text! : ink.dim!, 'center');
      type(small);
      if (under && b.sub) say(b.sub, mid, y + 28, ink.muted!, 'center');
    });
    stroke(`M0 ${zero}H${BODY.w}`, ink.border!, 2);
  } else {
    const { head, rows } = f.body;
    // The names have the first part of the width, the figures stand at the right of even ones.
    const col = (i: number) => BODY.w * (0.36 + (0.64 * (i + 1)) / (head.length - 1));
    const h = Math.min(62, (BODY.h - 34) / rows.length);
    head.forEach((name, i) => {
      fit(name, 17, i === 0 ? BODY.w * 0.36 : (BODY.w * 0.64) / (head.length - 1) - 20);
      say(name, i === 0 ? 0 : col(i - 1), 6, ink.muted!, i === 0 ? 'left' : 'right');
    });
    rows.forEach((r, n) => {
      const y = 34 + h * (n + 0.5);
      box(0, 34 + h * n, BODY.w, 1, ink.border!);
      const sketch = r.setup === null ? undefined : sketches.get(r.setup);
      if (sketch) c.drawImage(sketch, 0, y - 16, 53, 32);
      fit(r.name, 23, BODY.w * 0.36 - 72);
      say(r.name, 70, y, r.dim ? ink.muted! : ink.text!);
      r.cells.forEach((v, i) => {
        fit(v, 22, (BODY.w * 0.64) / (head.length - 1) - 16);
        say(v, col(i), y, r.dim ? ink.muted! : ink.text!, 'right');
      });
    });
  }
  c.restore();
}
