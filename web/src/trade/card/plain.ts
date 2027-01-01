// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** The share card's plain designs: no owl at play and no joke, and they stand still. In the theme's own colours, where those can be seen. */
import { blank, edge, fit, foot, head, INK, sizeOf, words, type Ctx, type Face, type Ink } from './face';
import { chance, disc } from './owl';

/** How wide the words are where something stands right of them. */
const ROOM = 520;

/** A theme's colour, or tradoor's own where the theme's is too dark for the card's black: `least` from 0, black, to 1, white. */
function lit(color: string, otherwise: string, least: number): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!m) return otherwise;
  const [r, g, b] = m.slice(1).map((v) => (Number.parseInt(v, 16) / 255) ** 2.2) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > least ? color : otherwise;
}
/** The theme's colours as a card shows them. Read by the page, as a worker that draws one has no theme. */
export function themed(): Ink {
  const of = getComputedStyle(document.documentElement);
  const get = (name: string, otherwise: string, least: number) => lit(of.getPropertyValue(name).trim(), otherwise, least);
  return { bull: get('--bull', INK.bull, 0.1), bear: get('--bear', INK.bear, 0.1), text: get('--text', '#e6e8e6', 0.4), muted: get('--muted', '#8a908a', 0.18) };
}
/** `#rrggbb` as see-through as `a`, from 0 to 1. */
const thin = (color: string, a: number): string => color + Math.round(a * 255).toString(16).padStart(2, '0');

function fill(c: Ctx, color: string | CanvasGradient): void {
  c.fillStyle = color;
  // More than either shape of card.
  c.fillRect(0, 0, 1350, 1350);
}
function glow(c: Ctx, color: string, x: number, y: number, r: number, a: number): void {
  const g = c.createRadialGradient(x, y, 20, x, y, r);
  g.addColorStop(0, thin(color, a));
  g.addColorStop(1, thin(color, 0));
  fill(c, g);
}
/** The coin, its side and its leverage, as one line of words: for designs that have no box for the side. */
const sides = (f: Face): string => [f.long ? 'LONG' : 'SHORT', f.leverage].filter(Boolean).join(' ');

// ---------------------------------------------------------------- classic: a faint grid, a glow of the result's colour

export function classic(c: Ctx, f: Face): void {
  const { ink } = f;
  const [W, H] = sizeOf(f.tall);
  const tone = f.gain ? ink.bull : ink.bear;
  fill(c, '#070907');
  c.strokeStyle = 'rgba(255,255,255,0.035)';
  c.lineWidth = 1;
  c.beginPath();
  for (let x = 0; x <= W; x += 40) (c.moveTo(x + 0.5, 0), c.lineTo(x + 0.5, H));
  for (let y = 0; y <= H; y += 40) (c.moveTo(0, y + 0.5), c.lineTo(W, y + 0.5));
  c.stroke();
  if (f.tall) glow(c, tone, 760, 640, 820, 0.2);
  else glow(c, tone, 936, 283.5, 520, 0.2);
  edge(c, f, thin(tone, 0.53));
  words(c, f, ink, { at: 590 });
}

// ---------------------------------------------------------------- chart: the price's own way, from the exchange

export function chart(c: Ctx, f: Face): void {
  const { ink } = f;
  const tone = f.gain ? ink.bull : ink.bear;
  fill(c, '#070907');
  if (f.tall) glow(c, tone, 640, 860, 700, 0.12);
  else glow(c, tone, 960, 315, 460, 0.12);
  // Right of the words, or under them, its lines and dots `z` times as large there.
  const [x0, x1, y0, y1, z] = f.tall ? [66, 996, 716, 1096, 1.5] : [648, 1124, 188, 474, 1];
  const way = f.way;
  const at = way?.trace.at ?? [];
  // A position's line runs on to the price it is at now, which moves after the bars were read.
  const now = way && f.last !== null && way.trace.at.length ? f.last : null;
  const all = [f.entry, f.last ?? f.entry, ...(way?.trace.price ?? [])];
  const [lo, hi] = [Math.min(...all), Math.max(...all)];
  const y = (v: number) => (hi > lo ? y1 - ((v - lo) / (hi - lo)) * (y1 - y0) : (y0 + y1) / 2);
  const end = way ? Math.max(at.at(-1) ?? 0, way.closed) : 1;
  const from = at[0] ?? 0;
  const x = (ms: number) => x0 + ((ms - from) / (end - from || 1)) * (x1 - x0);
  const level = y(f.entry);
  c.lineJoin = 'round';
  c.lineCap = 'round';
  if (way && at.length) {
    // A position ends at now's price; a trade closed goes on a little after it, as the market did.
    const points = way.trace.at.map((ms, i) => ({ ms, v: way.trace.price[i]! }));
    const over = points.at(-1)!.ms > way.closed + 60_000;
    if (!over && now !== null) points.push({ ms: end, v: now });
    const inside = points.filter((p) => p.ms >= (way.opened ?? 0) && p.ms <= way.closed);
    const held = [...(way.opened === null ? [] : [{ ms: Math.max(from, way.opened), v: f.entry }]), ...inside, ...(over && f.last !== null ? [{ ms: way.closed, v: f.last }] : [])];
    const trail = (of: typeof points) => of.forEach((p, i) => (i ? c.lineTo(x(p.ms), y(p.v)) : c.moveTo(x(p.ms), y(p.v))));
    const stroke = (of: typeof points, color: string, width: number) => {
      c.beginPath();
      trail(of);
      c.strokeStyle = color;
      c.lineWidth = width * z;
      c.stroke();
    };
    stroke(points, thin(ink.muted, 0.55), 2.5);
    if (held.length > 1) {
      c.beginPath();
      trail(held);
      c.lineTo(x(held.at(-1)!.ms), level);
      c.lineTo(x(held[0]!.ms), level);
      c.closePath();
      c.fillStyle = thin(tone, 0.16);
      c.fill();
      stroke(held, tone, 4.5);
    }
    if (way.opened !== null) (disc(c, x(held[0]!.ms), level, 9 * z, '#070907'), disc(c, x(held[0]!.ms), level, 6 * z, ink.text));
    const last = held.at(-1);
    if (last) (disc(c, x(last.ms), y(last.v), 18 * z, thin(tone, 0.25)), disc(c, x(last.ms), y(last.v), 8 * z, tone));
  } else if (f.last !== null) {
    // No prices of then: where it went in and where it is, and no way between them made up.
    const to = y(f.last);
    const g = c.createLinearGradient(0, to, 0, level);
    g.addColorStop(0, thin(tone, 0.3));
    g.addColorStop(1, thin(tone, 0));
    c.fillStyle = g;
    c.fillRect(x0, Math.min(level, to), x1 - x0, Math.abs(level - to));
    c.fillStyle = tone;
    c.fillRect(x0, to - 2 * z, x1 - x0, 4 * z);
    disc(c, x1, to, 18 * z, thin(tone, 0.25));
    disc(c, x1, to, 8 * z, tone);
  }
  c.setLineDash([3 * z, 9 * z]);
  c.strokeStyle = thin(ink.text, 0.6);
  c.lineWidth = 2 * z;
  c.beginPath();
  c.moveTo(x0, level);
  c.lineTo(x1, level);
  c.stroke();
  c.setLineDash([]);
  c.font = `400 ${f.tall ? 25 : 18}px ${f.font}`;
  c.fillStyle = ink.muted;
  if (way) {
    c.textAlign = 'right';
    c.fillText(way.said, f.tall ? 1016 : 1136, f.tall ? 1168 : 594);
  }
  edge(c, f, thin(tone, 0.35));
  words(c, f, ink, { room: ROOM, foot: 'left' });
}

// ---------------------------------------------------------------- minimal: the figure and nothing else

export function minimal(c: Ctx, f: Face): void {
  const { ink } = f;
  const [W] = sizeOf(f.tall);
  fill(c, '#0b0c0b');
  head(c, f, ink);
  // The coin's line, the figure's middle and the money's line, and how large the lines are.
  const [coin, mid, under, small] = f.tall ? [510, 680, 868, 50] : [208, 330, 446, 34];
  const room = W - (f.tall ? 112 : 160);
  c.textAlign = 'center';
  c.fillStyle = f.gain ? ink.bull : ink.bear;
  const size = fit(c, f.font, 700, f.tall ? 236 : 196, f.pct, room);
  c.fillText(f.pct, W / 2, mid + size * (f.tall ? 0.36 : 0.24));
  if (f.money) {
    fit(c, f.font, 500, small + (f.tall ? 4 : 2), f.money, room);
    c.fillText(f.money, W / 2, under);
  }
  // The coin and its side as one line, its middle the card's.
  fit(c, f.font, 600, small, `${f.name}  ${sides(f)}`, room);
  const [name, rest] = [f.name, `  ${sides(f)}`];
  const [a, b] = [c.measureText(name).width, c.measureText(rest).width];
  c.textAlign = 'left';
  c.fillStyle = ink.text;
  c.fillText(name, (W - a - b) / 2, coin);
  c.fillStyle = ink.muted;
  c.fillText(rest, (W - a - b) / 2 + a, coin);
  foot(c, f, ink);
}

// ---------------------------------------------------------------- contour: a map's lines, each coin its own hills

const [STEP, LINES] = [10, 22];
let hills: { of: string; levels: Path2D[] } | undefined;
/** The lines of equal height over a ground made of a few hills, where they stand worked from the coin's name. */
function heights(name: string, tall: boolean): Path2D[] {
  const of = `${name} ${tall}`;
  if (hills?.of === of) return hills.levels;
  const [W, H] = sizeOf(tall);
  let seed = 7;
  for (const ch of name) seed = (seed * 31 + ch.codePointAt(0)!) % 9973;
  // One in each part of the side the words are not on, so that no coin's is bare.
  const [x0, dx, y0, dy, wide] = tall ? [-0.04, 0.27, 0.4, 0.2, 1.35] : [0.42, 0.16, -0.04, 0.36, 1];
  const tops = Array.from({ length: 12 }, (_, i) => ({
    x: W * (x0 + dx * (i % 4) + dx * chance(seed + i * 3)),
    y: H * (y0 + dy * Math.floor(i / 4) + dy * chance(seed + i * 3 + 1)),
    r: wide * (70 + 75 * chance(seed + i * 3 + 2)),
    up: i % 3 === 2 ? -0.8 : 0.6 + 0.7 * chance(seed + i * 5),
  }));
  const [n, m] = [W / STEP + 1, Math.ceil(H / STEP) + 1];
  const z = new Float64Array(n * m);
  for (const t of tops) {
    // A hill's height is that along x times that along y.
    const along = (to: number, middle: number) => Float64Array.from({ length: to }, (_, i) => Math.exp(-((i * STEP - middle) ** 2) / (2 * t.r * t.r)));
    const [ex, ey] = [along(n, t.x), along(m, t.y)];
    for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) z[j * n + i]! += t.up * ex[i]! * ey[j]!;
  }
  const [low, high] = [z.reduce((a, b) => Math.min(a, b)), z.reduce((a, b) => Math.max(a, b))];
  const levels = Array.from({ length: LINES }, (_, k) => {
    const at = low + ((k + 0.5) / LINES) * (high - low);
    // Where the level crosses a side of a square, by that side's number, and the crossings it goes on to.
    const point = new Map<number, [number, number]>();
    const links = new Map<number, number[]>();
    for (let j = 0; j < m - 1; j++) {
      for (let i = 0; i < n - 1; i++) {
        // The square's sides, going round it: those crossed are joined two by two.
        const [a0, b0, c0, d0] = [z[j * n + i]!, z[j * n + i + 1]!, z[(j + 1) * n + i + 1]!, z[(j + 1) * n + i]!];
        if (a0 > at === b0 > at && b0 > at === c0 > at && c0 > at === d0 > at) continue;
        const q = [a0, b0, c0, d0];
        const side = [2 * (j * n + i), 2 * (j * n + i + 1) + 1, 2 * ((j + 1) * n + i), 2 * (j * n + i) + 1];
        const cut: number[] = [];
        for (let s = 0; s < 4; s++) {
          const [a, b] = [q[s]!, q[(s + 1) % 4]!];
          if (a > at === b > at) continue;
          const k2 = (at - a) / (b - a);
          point.set(side[s]!, [(i + [k2, 1, 1 - k2, 0][s]!) * STEP, (j + [0, k2, 1, 1 - k2][s]!) * STEP]);
          cut.push(side[s]!);
        }
        for (let s = 0; s + 1 < cut.length; s += 2) {
          for (const [a, b] of [[cut[s]!, cut[s + 1]!], [cut[s + 1]!, cut[s]!]] as const) links.set(a, [...(links.get(a) ?? []), b]);
        }
      }
    }
    // Each line as one, from end to end or round: thousands of strokes of their own take a tenth of a second to draw.
    const path = new Path2D();
    const walk = (from: number) => {
      path.moveTo(...point.get(from)!);
      for (let id = from, to = links.get(id)!.pop(); to !== undefined; id = to, to = links.get(id)!.pop()) {
        const back = links.get(to)!;
        back.splice(back.indexOf(id), 1);
        path.lineTo(...point.get(to)!);
      }
    };
    for (const [id, to] of links) if (to.length === 1) walk(id);
    for (const [id, to] of links) if (to.length) walk(id);
    return path;
  });
  hills = { of, levels };
  return levels;
}

/** What contour draws under its words, kept: the words change every second, and this takes longer to draw than a frame lasts. */
let kept: { of: string; is: CanvasImageSource } | undefined;
export const forget = (): void => void (kept = undefined);

export function contour(c: Ctx, f: Face): void {
  const { ink } = f;
  const tone = f.gain ? ink.bull : ink.bear;
  const [W, H] = sizeOf(f.tall);
  const k = c.getTransform().a;
  const of = [f.name, tone, k, f.tall].join();
  if (kept?.of !== of) {
    const sheet = blank(Math.ceil(W * k), Math.ceil(H * k));
    sheet.setTransform(k, 0, 0, k, 0, 0);
    land(sheet, f, tone);
    kept = { of, is: sheet.canvas };
  }
  c.drawImage(kept.is, 0, 0, Math.ceil(W * k) / k, Math.ceil(H * k) / k);
  words(c, f, ink);
}
function land(c: Ctx, { name, tall }: Face, tone: string): void {
  const [W, H] = sizeOf(tall);
  fill(c, '#080b09');
  if (tall) glow(c, tone, 640, 880, 720, 0.16);
  else glow(c, tone, 1008, 252, 560, 0.16);
  c.lineJoin = 'round';
  heights(name, tall).forEach((path, i) => {
    c.strokeStyle = thin(tone, i % 4 === 0 ? 0.75 : 0.34);
    c.lineWidth = (i % 4 === 0 ? 2.2 : 1.3) * (tall ? 1.3 : 1);
    c.stroke(path);
  });
  // Thinning out under the words.
  const g = tall ? c.createLinearGradient(0, 0, 0, H) : c.createLinearGradient(0, 0, W, 0);
  for (const [at, a] of tall ? ([[0, 'ff'], [0.38, 'f6'], [0.5, '99'], [0.6, '00'], [0.8, '00'], [0.9, 'cc'], [1, 'f2']] as const) : ([[0, 'ff'], [0.36, 'f2'], [0.62, '99'], [0.85, '00']] as const)) g.addColorStop(at, `#080b09${a}`);
  fill(c, g);
  if (tall) return;
  for (const [from, to] of [[0, 150], [H, H - 130]] as const) {
    const v = c.createLinearGradient(0, from, 0, to);
    v.addColorStop(0, '#080b09e6');
    v.addColorStop(1, '#080b0900');
    fill(c, v);
  }
}

// ---------------------------------------------------------------- banknote: the fine turned lines of paper money

let turned: { tall: boolean; rose: Path2D[]; border: Path2D } | undefined;
function engraving(tall: boolean): { rose: Path2D[]; border: Path2D } {
  if (turned?.tall === tall) return turned;
  const [W, H] = sizeOf(tall);
  const TAU = Math.PI * 2;
  /** One ring of lines: `lines` of them, each the one before turned a little. */
  const ring = (inner: number, outer: number, waves: number, lines: number) => {
    const p = new Path2D();
    for (let k = 0; k < lines; k++) {
      for (let i = 0; i <= 480; i++) {
        const a = (i / 480) * TAU;
        const r = (inner + outer) / 2 + ((outer - inner) / 2) * Math.sin(waves * a + (k / lines) * TAU);
        p[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r);
      }
      p.closePath();
    }
    return p;
  };
  const border = new Path2D();
  const [x0, y0, x1, y1] = [15, 15, W - 15, H - 15];
  for (let k = 0; k < 3; k++) {
    const off = (v: number) => 6 * Math.sin((v / 30) * TAU + (k / 3) * TAU);
    for (const y of [y0, y1]) for (let x = x0; x <= x1; x += 3) border[x === x0 ? 'moveTo' : 'lineTo'](x, y + off(x - x0));
    for (const x of [x0, x1]) for (let y = y0; y <= y1; y += 3) border[y === y0 ? 'moveTo' : 'lineTo'](x + off(y - y0), y);
  }
  turned = { tall, rose: [ring(150, 232, 12, 14), ring(96, 176, 9, 12), ring(70, 104, 18, 8)], border };
  return turned;
}

export function banknote(c: Ctx, f: Face): void {
  const { ink } = f;
  const tone = f.gain ? ink.bull : ink.bear;
  const g = c.createLinearGradient(0, 0, ...sizeOf(f.tall));
  g.addColorStop(0, f.gain ? '#07100b' : '#12080a');
  g.addColorStop(1, f.gain ? '#0d2015' : '#260d12');
  fill(c, g);
  const { rose, border } = engraving(f.tall);
  c.lineWidth = 1;
  c.strokeStyle = thin(tone, 0.32);
  c.stroke(border);
  c.save();
  if (f.tall) (c.translate(540, 922), c.scale(1.06, 1.06));
  else c.translate(886, 326);
  rose.forEach((p, i) => {
    c.strokeStyle = thin(tone, [0.34, 0.5, 0.7][i]!);
    c.stroke(p);
  });
  disc(c, 0, 0, 66, f.gain ? '#0a1810' : '#1c0b0e');
  c.strokeStyle = tone;
  c.lineWidth = 2;
  c.beginPath();
  c.arc(0, 0, 66, 0, Math.PI * 2);
  c.stroke();
  const coin = f.name.replace(/-PERP$/, '');
  c.textAlign = 'center';
  c.fillStyle = tone;
  const size = fit(c, f.font, 700, 44, coin, 104);
  c.fillText(coin, 0, size * 0.35);
  c.restore();
  words(c, f, ink, { room: ROOM, foot: 'left', note: false });
}

// ---------------------------------------------------------------- statement: a light sheet, its figures in rows

export function statement(c: Ctx, f: Face): void {
  const [text, muted, rule] = ['#171a17', '#6d7069', '#d3d0c5'];
  const tone = f.gain ? '#13713f' : '#b4232c';
  const { tall } = f;
  const [W] = sizeOf(tall);
  fill(c, '#f5f3ec');
  head(c, f, { bull: text, text, muted }, { note: false });
  c.fillStyle = text;
  c.fillRect(64, tall ? 176 : 140, W - 128, 4);
  // The lines of the name, the return and the money, each with the most it is large.
  const [name, pct, money, room] = tall ? ([[290, 68], [526, 230], [630, 56], 952] as const) : ([[226, 44], [384, 136], [450, 40], 560] as const);
  fit(c, f.font, 700, name[1], f.name, room);
  c.fillText(f.name, 64, name[0]);
  c.fillStyle = tone;
  fit(c, f.font, 700, pct[1], f.pct, room + (tall ? 8 : 20));
  c.fillText(f.pct, 58, pct[0]);
  if (f.money) {
    fit(c, f.font, 600, money[1], f.money, room);
    c.fillText(f.money, 64, money[0]);
  }
  const rows: [string, string][] = [['Side', f.long ? 'Long' : 'Short'], ...(f.leverage ? [['Leverage', f.leverage] as [string, string]] : []), ...(f.prices ?? []), ['Date', f.day]];
  // Right of them, or under them: there to the sheet's foot, however many they are.
  const [x0, x1, y0, each, z] = tall ? [64, 1016, 1136 - (rows.length - 1) * 98, 98, 1.45] : [716, 1136, 206, 68, 1];
  rows.forEach(([what, value], i) => {
    const y = y0 + i * each;
    c.textAlign = 'left';
    c.font = `400 ${22 * z}px ${f.font}`;
    c.fillStyle = muted;
    c.fillText(what, x0, y);
    c.textAlign = 'right';
    c.fillStyle = what === 'Side' ? (f.long ? '#13713f' : '#b4232c') : text;
    c.font = `600 ${26 * z}px ${f.font}`;
    c.fillText(value, x1, y);
    c.fillStyle = rule;
    c.fillRect(x0, y + 22 * z, x1 - x0, 1.5);
  });
  c.textAlign = 'left';
  c.fillStyle = muted;
  c.font = `400 ${tall ? 25 : 20}px ${f.font}`;
  c.fillText(f.venue === 'paper' ? "tradoorterminal.com · Paper trade at Binance's prices" : 'tradoorterminal.com', 64, tall ? 1286 : 566);
}

// ---------------------------------------------------------------- poster: all of it in the result's colour

export function poster(c: Ctx, f: Face): void {
  const { ink } = f;
  const tone = f.gain ? lit(ink.bull, INK.bull, 0.3) : lit(ink.bear, INK.bear, 0.2);
  const black = '#070907';
  const { tall } = f;
  const [W, H] = sizeOf(tall);
  fill(c, tone);
  // Along the top as the terminal has it: its own bar, dark.
  c.fillStyle = black;
  c.fillRect(0, 0, W, tall ? 176 : 136);
  // The coin again, larger than the card.
  const coin = f.name.replace(/-PERP$/, '');
  c.textAlign = 'right';
  c.fillStyle = thin(black, 0.07);
  c.font = `700 ${tall ? 640 : 480}px ${f.font}`;
  c.fillText(coin, W + 30, H - (tall ? 190 : 40));
  head(c, f, { ...ink, bull: tone, muted: '#a3aca6' }, { note: false });
  // The lines of the coin, the return and the money, and how much larger the first is there.
  const [at, pct, money, z] = tall ? [400, 660, 790, 1.5] : [214, 412, 470, 1];
  c.fillStyle = black;
  fit(c, f.font, 700, tall ? 250 : 224, f.pct, W - (tall ? 112 : 120));
  c.fillText(f.pct, 54, pct);
  c.font = `700 ${26 * z}px ${f.font}`;
  const wide = c.measureText(sides(f)).width + 32 * z;
  const size = fit(c, f.font, 700, 52 * z, f.name, tall ? 952 - 24 * z - wide : 700);
  c.fillText(f.name, 64, at);
  const x = 64 + c.measureText(f.name).width + 24 * z;
  const mid = at - size * 0.32;
  c.fillRect(x, mid - 23 * z, wide, 46 * z);
  c.fillStyle = tone;
  c.font = `700 ${26 * z}px ${f.font}`;
  c.fillText(sides(f), x + 16 * z, mid + 9 * z);
  c.fillStyle = black;
  if (f.money) {
    fit(c, f.font, 700, 38 * z, f.money, W - 128);
    c.fillText(f.money, 64, money);
  }
  foot(c, f, { text: black, muted: thin(black, 0.75) });
}
