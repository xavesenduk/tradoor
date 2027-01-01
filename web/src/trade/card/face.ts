// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** What a share card says, and the words every design of it writes the same way: wide, or tall as a phone's screen is. Drawn on the page and in a worker alike. */
import type { Trace } from '../../journal/trace';
import type { ExchangeMark } from '../../lib/exchange-marks';
import { VENUE_NAME, type Venue } from '../protocol';

/** The price over the time a card is about. */
export interface Way {
  trace: Trace;
  /** Null where it is not known: the way is then the last day's. */
  opened: number | null;
  closed: number;
  /** What time it is of, in words. */
  said: string;
}

/** A card's size: wide, as a post shows it whole, or tall (4:5), which fills a phone's. */
export const sizeOf = (tall: boolean): [w: number, h: number] => (tall ? [1080, 1350] : [1200, 630]);
export type Ctx = CanvasRenderingContext2D;

/** The shot in the words and figures drawn. */
export interface Face {
  tall: boolean;
  name: string;
  long: boolean;
  leverage: string | null;
  gain: boolean;
  /** Its return, `+93.24%`. */
  pct: string;
  /** Null where it is not to be shown, as with the prices. */
  money: string | null;
  prices: [string, string][] | null;
  entry: number;
  last: number | null;
  /** Null until it is read, and where the exchange has none. */
  way: Way | null;
  /** The theme's colours, for the designs in them (card/plain). */
  ink: Ink;
  venue: Venue;
  day: string;
  logo: CanvasImageSource | null;
  mark: ExchangeMark | null;
  font: string;
}

export interface Ink {
  bull: string;
  bear: string;
  text: string;
  muted: string;
}
/** The designs' own colours, whatever the theme: their grounds are their own too. */
export const INK: Ink = { bull: '#aafd35', bear: '#ff4d5f', text: '#eef2ee', muted: '#a3aca6' };

/** The exchange's own mark, its paths filled in a square of `size` at x, y. */
export function drawMark(c: Ctx, m: ExchangeMark, x: number, y: number, size: number): void {
  c.save();
  c.translate(x, y);
  c.scale(size / m.box, size / m.box);
  for (const p of m.paths) {
    c.save();
    if (p.t) (c.translate(p.t[0], p.t[1]), c.scale(p.t[2], p.t[2]));
    c.fillStyle = p.fill;
    c.fill(new Path2D(p.d));
    c.restore();
  }
  c.restore();
}

/** A line around the card. */
export function edge(c: Ctx, f: Pick<Face, 'tall'>, color: string): void {
  const [W, H] = sizeOf(f.tall);
  c.strokeStyle = color;
  c.lineWidth = 3;
  c.strokeRect(1.5, 1.5, W - 3, H - 3);
}

/** `size`, or as much smaller as `text` needs to be no wider than `room`. */
export function fit(c: Ctx, font: string, weight: number, size: number, text: string, room: number): number {
  c.font = `${weight} ${size}px ${font}`;
  const w = c.measureText(text).width;
  const fits = w > room ? Math.floor((size * room) / w) : size;
  c.font = `${weight} ${fits}px ${font}`;
  return fits;
}

/** Another canvas to draw on, on the page or in a worker. */
export function blank(w: number, h: number): Ctx {
  const of = typeof document === 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  return of.getContext('2d', { alpha: false }) as Ctx;
}

/** Whether the price went up from where it went in: what a scene goes by, as a short gains on its way down. */
export const rose = (f: Pick<Face, 'entry' | 'last' | 'long' | 'gain'>): boolean => (f.last === null || f.last === f.entry ? f.long === f.gain : f.last > f.entry);

/**
 * The mark and the name as the top bar has them (components/Brand, and `.brand` in styles.css): its sizes
 * there, `k` times as large, from x on, their middle at `mid`.
 */
export function brand(c: Ctx, f: Pick<Face, 'logo' | 'font'>, color: string, x = 64, mid = 84, k = 2.5): void {
  const cap = () => c.measureText('H').actualBoundingBoxAscent;
  c.textBaseline = 'alphabetic';
  c.textAlign = 'left';
  if (f.logo) c.drawImage(f.logo, x, mid - 11.5 * k, 29 * k, 23 * k);
  const x0 = f.logo ? x + 35 * k : x;
  const [name, under] = [`700 ${12.5 * k}px ${f.font}`, `600 ${8 * k}px ${f.font}`];
  c.font = under;
  const low = cap();
  c.font = name;
  const high = cap();
  const top = mid - (high + 3.5 * k + low) / 2;
  c.fillStyle = color;
  let at = x0;
  for (const l of 'TRADOOR') {
    c.fillText(l, at, top + high);
    at += c.measureText(l).width + 1.5 * k;
  }
  // The line under it as wide as it is, its letters spread evenly.
  const wide = at - 1.5 * k - x0;
  c.font = under;
  const letters = [...'TERMINAL'];
  const each = letters.map((l) => c.measureText(l).width);
  const gap = (wide - each.reduce((a, b) => a + b, 0)) / (letters.length - 1);
  c.globalAlpha = 0.75;
  at = x0;
  letters.forEach((l, i) => {
    c.fillText(l, at, top + high + 3.5 * k + low);
    at += each[i]! + gap;
  });
  c.globalAlpha = 1;
}

/**
 * Runs `write` at the wide card's own places. On a tall one it comes out `k` times as large, the left
 * margin kept and the line at `y` moved to `to`; it is told where the right margin is then.
 */
function set(c: Ctx, f: Face, k: number, y: number, to: number, write: (right: number) => void): void {
  if (!f.tall) return write(1136);
  c.save();
  c.translate(64 - 64 * k, to - y * k);
  c.scale(k, k);
  write(64 + 952 / k);
  c.restore();
}

/** The top line: tradoor's own mark and name, and the exchange or Training's stamp. `note`: whether the stamp says where its prices came from. */
export function head(c: Ctx, f: Face, { bull, text, muted }: Pick<Ink, 'bull' | 'text' | 'muted'>, { note = true } = {}): void {
  const { font } = f;
  set(c, f, 1.25, 84, 104, (right) => {
    brand(c, f, text);
    c.fillStyle = muted;
    c.font = `400 20px ${font}`;
    c.textAlign = 'right';
    if (f.venue === 'paper') {
      // Training's: a stamp that says so, its letters' capitals in the box's exact middle, and where its prices came from.
      c.font = `700 22px ${font}`;
      const word = 'TRAINING';
      const cap = c.measureText('H').actualBoundingBoxAscent;
      const bw = c.measureText(word).width + 32;
      const bh = 44;
      const mid = 84;
      c.strokeStyle = bull;
      c.lineWidth = 2;
      c.strokeRect(right - bw + 1, mid - bh / 2, bw - 2, bh);
      c.fillStyle = bull;
      c.fillText(word, right - 16, mid + cap / 2);
      c.fillStyle = muted;
      c.font = `400 18px ${font}`;
      if (note) c.fillText("Paper trade at Binance's prices", right, mid + bh / 2 + 30);
    } else {
      // The exchange by its name and its own mark, the mark to the name's left. Test or real money is not said.
      const venue = VENUE_NAME[f.venue];
      c.fillText(venue, right, 92);
      // The mark's middle on the name's capitals' middle, not on its line box.
      const cap = c.measureText('H').actualBoundingBoxAscent;
      if (f.mark) drawMark(c, f.mark, right - c.measureText(venue).width - 44, 92 - cap / 2 - 17, 34);
    }
  });
  c.textAlign = 'left';
}

/** The prices and, on the right, the day; or all of it on the left, where a picture has the right of a wide card. */
export function foot(c: Ctx, f: Face, { text, muted }: Pick<Ink, 'text' | 'muted'>, side: 'wide' | 'left' = 'wide'): void {
  const { font } = f;
  const left = side === 'left' && !f.tall;
  const up = left ? 18 : 0;
  set(c, f, 1.25, 566, 1286, (right) => {
    f.prices?.forEach(([name, value], i) => {
      c.font = `400 22px ${font}`;
      c.fillStyle = muted;
      c.fillText(name, 64 + i * 280, 528 - up);
      c.fillStyle = text;
      c.font = `600 30px ${font}`;
      c.fillText(value, 64 + i * 280, 566 - up);
    });
    c.fillStyle = muted;
    if (left) {
      c.font = `400 18px ${font}`;
      c.fillText(`tradoorterminal.com  ${f.day}`, 64, f.prices ? 594 : 566);
      return;
    }
    c.textAlign = 'right';
    c.font = `400 20px ${font}`;
    c.fillText(f.day, right, 566);
    c.fillText('tradoorterminal.com', right, 536);
  });
  c.textAlign = 'left';
}

/**
 * The words. `room`: how wide the coin and its return may be, a picture standing right of them on a wide
 * card; a tall one has it under them. `quip`: a line of the design's own over the coin. `note`: as the top
 * line's, where there is no quip. `foot`: where the prices and the day are, over the whole width, or all on
 * the left where a picture has the right, or not at all. `at`: where the coin's line is on a tall card.
 */
export function words(c: Ctx, f: Face, ink: Ink, { room = 1072, quip = '', note = true, foot: where = 'wide' as 'wide' | 'left' | 'none', at = 308 } = {}): void {
  const { font } = f;
  const { text, muted } = ink;
  const tone = f.gain ? ink.bull : ink.bear;
  // A picture has the note's place where there is one: the stamp says enough.
  head(c, f, ink, { note: note && !quip });
  set(c, f, 1.45, 230, at, (right) => {
    const wide = f.tall ? right - 64 : room;
    if (quip) {
      c.font = `600 19px ${font}`;
      c.fillStyle = muted;
      c.fillText(quip, 64, 158);
    }
    // The coin, the side, the leverage: on one line, as large as the room has.
    const side = f.long ? 'LONG' : 'SHORT';
    c.font = `700 26px ${font}`;
    const sw = c.measureText(side).width + 36;
    const lw = f.leverage ? c.measureText(f.leverage).width + 18 : 0;
    const size = fit(c, font, 700, 64, f.name, wide - 28 - sw - lw);
    c.fillStyle = text;
    c.fillText(f.name, 64, 230);
    const x0 = 64 + c.measureText(f.name).width + 28;
    // Level with the name's capitals, whatever size it came to.
    const mid = 230 - (size / 64) * 20;
    c.fillStyle = f.long ? ink.bull : ink.bear;
    c.fillRect(x0, mid - 24, sw, 48);
    c.fillStyle = '#070907';
    c.font = `700 26px ${font}`;
    c.fillText(side, x0 + 18, mid + 10);
    c.fillStyle = muted;
    if (f.leverage) c.fillText(f.leverage, x0 + sw + 18, mid + 10);
    // The result, large: on a tall card as large as its width has.
    c.fillStyle = tone;
    fit(c, font, 700, f.tall ? 156 : 132, f.pct, wide + 8);
    c.fillText(f.pct, 60, 390);
    if (f.money) {
      fit(c, font, 600, 36, f.money, wide);
      c.fillText(f.money, 64, 450);
    }
  });
  if (where !== 'none') foot(c, f, ink, where);
}
