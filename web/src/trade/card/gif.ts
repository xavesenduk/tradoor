// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A moving card written as a GIF: one table of 255 colours for all of it, picked from a few of its
 * frames, and after the first frame only what changed. Runs of its frames can be written apart, by
 * several workers at once, and put together. No page is needed: run in card/gif-worker.
 */

/** Of every 256 numbers a pixel can be, the one that says "as it was". */
const SAME = 255;
const MOST = 255;

export interface Colours {
  /** r, g, b of each, 256 of them. */
  table: Uint8Array;
  /** How many of them are colours. */
  many: number;
  /** r, g, b of each colour of 5 bits a channel as the samples have it, on average; the middle of it where they have none. */
  true: Uint8Array;
}

/** The nearest of the table to a colour. */
function nearest(table: Uint8Array, many: number, r: number, g: number, b: number): number {
  let [best, far] = [0, Infinity];
  for (let i = 0; i < many; i++) {
    const [x, y, z] = [r - table[i * 3]!, g - table[i * 3 + 1]!, b - table[i * 3 + 2]!];
    // The eye tells greens best and blues least.
    const d = 3 * x * x + 6 * y * y + z * z;
    if (d < far) [best, far] = [i, d];
  }
  return best;
}

/** The colours that say most of the samples: boxes of like colours, the most uneven split until there are enough, then each moved to the middle of what fell to it. */
export function coloursOf(samples: readonly Uint8ClampedArray[]): Colours {
  // How many pixels there are of each colour of 5 bits a channel, and their true sum.
  const count = new Float64Array(32768);
  const sum = [new Float64Array(32768), new Float64Array(32768), new Float64Array(32768)] as const;
  for (const px of samples)
    for (let i = 0; i < px.length; i += 4) {
      const k = ((px[i]! >> 3) << 10) | ((px[i + 1]! >> 3) << 5) | (px[i + 2]! >> 3);
      count[k]!++;
      sum[0][k]! += px[i]!;
      sum[1][k]! += px[i + 1]!;
      sum[2][k]! += px[i + 2]!;
    }
  const used: number[] = [];
  for (let k = 0; k < 32768; k++) if (count[k]) used.push(k);
  const at = (c: number, k: number) => sum[c]![k]! / count[k]!;
  // A colour of many pixels counts for more, but not in full: a small bright thing is what the eye goes to.
  const weight = (k: number) => Math.sqrt(count[k]!);
  interface Box {
    keys: number[];
    axis: number;
    mid: number;
    off: number;
  }
  const box = (keys: number[]): Box => {
    let [axis, mid, off] = [0, 0, -1];
    for (let c = 0; c < 3; c++) {
      let [n, s, q] = [0, 0, 0];
      for (const k of keys) {
        const w = weight(k);
        const v = at(c, k);
        n += w;
        s += w * v;
        q += w * v * v;
      }
      const spread = q - (s * s) / n;
      if (spread > off) [axis, mid, off] = [c, s / n, spread];
    }
    return { keys, axis, mid, off: keys.length > 1 ? off : 0 };
  };
  const boxes = used.length ? [box(used)] : [];
  while (boxes.length < MOST) {
    let worst = 0;
    boxes.forEach((b, i) => b.off > boxes[worst]!.off && (worst = i));
    const b = boxes[worst];
    if (!b || b.off <= 1e-6) break;
    const low = b.keys.filter((k) => at(b.axis, k) <= b.mid);
    const high = b.keys.filter((k) => at(b.axis, k) > b.mid);
    if (!low.length || !high.length) {
      b.off = 0;
      continue;
    }
    boxes[worst] = box(low);
    boxes.push(box(high));
  }
  const table = new Uint8Array(768);
  const mean = (keys: number[], i: number) => {
    let n = 0;
    const s = [0, 0, 0];
    for (const k of keys) {
      const w = weight(k);
      n += w;
      for (let c = 0; c < 3; c++) s[c]! += w * at(c, k);
    }
    for (let c = 0; c < 3; c++) table[i * 3 + c] = Math.round(s[c]! / n);
  };
  boxes.forEach((b, i) => mean(b.keys, i));
  for (let round = 0; round < 2; round++) {
    const mine: number[][] = boxes.map(() => []);
    for (const k of used) mine[nearest(table, boxes.length, at(0, k), at(1, k), at(2, k))]!.push(k);
    mine.forEach((keys, i) => keys.length && mean(keys, i));
  }
  const own = new Uint8Array(32768 * 3);
  for (let k = 0; k < 32768; k++) for (let c = 0; c < 3; c++) own[k * 3 + c] = count[k] ? Math.round(at(c, k)) : (((k >> (10 - c * 5)) & 31) << 3) | 4;
  return { table, many: boxes.length, true: own };
}

/** What a GIF is written into, longer as it fills. */
class Bytes {
  private held = new Uint8Array(1 << 16);
  private n = 0;
  room(more: number): void {
    if (this.n + more <= this.held.length) return;
    const next = new Uint8Array(Math.max(this.held.length * 2, this.n + more));
    next.set(this.held);
    this.held = next;
  }
  byte(...all: number[]): void {
    this.room(all.length);
    for (const b of all) this.held[this.n++] = b;
  }
  short(...all: number[]): void {
    for (const v of all) this.byte(v & 255, v >> 8);
  }
  set(all: ArrayLike<number>, length = all.length): void {
    this.room(length);
    for (let i = 0; i < length; i++) this.held[this.n++] = all[i]!;
  }
  done(): Uint8Array<ArrayBuffer> {
    return this.held.slice(0, this.n);
  }
}

/** Each run of pixels known, by the run before it and its last pixel: 0 where there is none. Wiped by what was written, not whole. */
let runs: Uint16Array | undefined;
const written = new Uint32Array(4096);
/** The pixels packed as a GIF packs them (LZW, 8 bits), in blocks of 255 bytes. */
function pack(out: Bytes, px: Uint8Array): void {
  const [CLEAR, END] = [256, 257];
  const codes = (runs ??= new Uint16Array(4096 << 8));
  const wipe = () => {
    for (let c = 258; c < next; c++) codes[written[c]!] = 0;
  };
  let [next, size, held, bits, filled] = [258, 9, 0, 0, 0];
  const block = new Uint8Array(255);
  const flush = () => {
    if (!filled) return;
    out.byte(filled);
    out.set(block, filled);
    filled = 0;
  };
  const put = (code: number) => {
    held |= code << bits;
    bits += size;
    while (bits >= 8) {
      block[filled++] = held & 255;
      held >>>= 8;
      bits -= 8;
      if (filled === 255) flush();
    }
  };
  out.byte(8);
  put(CLEAR);
  let run = px[0]!;
  for (let i = 1; i < px.length; i++) {
    const p = px[i]!;
    const key = (run << 8) | p;
    const known = codes[key]!;
    if (known) {
      run = known;
      continue;
    }
    put(run);
    run = p;
    if (next < 4096) {
      if (next === 1 << size) size++;
      written[next] = key;
      codes[key] = next++;
    } else {
      put(CLEAR);
      wipe();
      [next, size] = [258, 9];
    }
  }
  put(run);
  wipe();
  if (next === 1 << size && size < 12) size++;
  put(END);
  if (bits > 0) block[filled++] = held & 255;
  flush();
  out.byte(0);
}

export interface GifMaker {
  /** The frame before the first of these, written by another. Without it they are the GIF's first. */
  after(px: Uint8ClampedArray): void;
  /** The next frame, r g b a a pixel, and how long it stands. */
  add(px: Uint8ClampedArray, ms: number): void;
  /** What they came to: a part for `gifOf`. */
  end(): Uint8Array<ArrayBuffer>;
}

/** The parts, in their order, as a file that starts over for ever. */
export function gifOf(w: number, h: number, { table }: Colours, parts: readonly Uint8Array<ArrayBuffer>[]): Uint8Array<ArrayBuffer>[] {
  const out = new Bytes();
  out.set([...'GIF89a'].map((c) => c.charCodeAt(0)));
  out.short(w, h);
  out.byte(0xf7, 0, 0);
  out.set(table, 768);
  out.byte(0x21, 0xff, 11);
  out.set([...'NETSCAPE2.0'].map((c) => c.charCodeAt(0)));
  out.byte(3, 1, 0, 0, 0);
  return [out.done(), ...parts, new Uint8Array([0x3b])];
}

/**
 * Frames that follow one another, written for a GIF. `grain`: how far a pixel is moved, up here and down
 * there, so that a photograph's soft shades are not steps; none for flat colours, which it would only speckle.
 * `calm`: how far a colour may be off what already stands there and still be left standing.
 */
export function gifMaker(w: number, h: number, { table, many, true: own }: Colours, { grain = 0, calm = 0 } = {}): GifMaker {
  const out = new Bytes();
  // Bayer's sixteen steps: the same pixel is moved the same way in every frame, so what stands still packs as nothing.
  const steps = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => ((v + 0.5) / 16 - 0.5) * grain);
  const shown = new Uint8Array(w * h);
  const now = new Uint8Array(w * h);
  /** The last frame's pixels, four bytes at once: one that is as it was needs no look at its colour. */
  let last: Uint32Array | null = null;
  /** The nearest of the table to each colour of 5, 6 and 5 bits, one more than it, worked out as each is first met; 0 until then. */
  const near = new Uint16Array(65536);
  const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);
  const pick = (r: number, g: number, b: number, s: number): number => {
    const [x, y, z] = s ? [clamp(r + s), clamp(g + s), clamp(b + s)] : [r, g, b];
    const k = ((x >> 3) << 11) | ((y >> 2) << 5) | (z >> 3);
    const had = near[k]!;
    if (had) return had - 1;
    // A colour the samples have is matched as it is, not as the middle of its bits: a flat ground stays its own.
    const five = (((x >> 3) << 10) | ((y >> 3) << 5) | (z >> 3)) * 3;
    const is = nearest(table, many, own[five]!, own[five + 1]!, own[five + 2]!);
    near[k] = is + 1;
    return is;
  };
  const whole = (px: Uint8ClampedArray) => new Uint32Array(px.buffer, px.byteOffset, w * h);
  return {
    after(px) {
      for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) shown[i] = pick(px[i * 4]!, px[i * 4 + 1]!, px[i * 4 + 2]!, grain ? steps[(y & 3) * 4 + (x & 3)]! : 0);
      last = whole(px);
    },
    add(px, ms) {
      const first = !last;
      const all = whole(px);
      let [x0, y0, x1, y1] = first ? [0, 0, w - 1, h - 1] : [w, h, -1, -1];
      for (let y = 0, i = 0; y < h; y++)
        for (let x = 0; x < w; x++, i++) {
          if (last && last[i] === all[i]) {
            now[i] = SAME;
            continue;
          }
          const [r, g, b] = [px[i * 4]!, px[i * 4 + 1]!, px[i * 4 + 2]!];
          let c = pick(r, g, b, grain ? steps[(y & 3) * 4 + (x & 3)]! : 0);
          if (!first) {
            const was = shown[i]! * 3;
            if (c * 3 === was || (calm && Math.abs(r - table[was]!) + Math.abs(g - table[was + 1]!) + Math.abs(b - table[was + 2]!) <= calm)) c = SAME;
            else {
              if (x < x0) x0 = x;
              if (x > x1) x1 = x;
              if (y < y0) y0 = y;
              y1 = y;
            }
          }
          now[i] = c;
          if (c !== SAME) shown[i] = c;
        }
      last = all;
      // Nothing moved: a frame of one pixel, for the time it stands.
      if (x1 < 0) [x0, y0, x1, y1] = [0, 0, 0, 0];
      const [fw, fh] = [x1 - x0 + 1, y1 - y0 + 1];
      const part = new Uint8Array(fw * fh);
      for (let y = 0; y < fh; y++) part.set(now.subarray((y0 + y) * w + x0, (y0 + y) * w + x0 + fw), y * fw);
      out.byte(0x21, 0xf9, 4, first ? 4 : 5);
      out.short(Math.max(2, Math.round(ms / 10)));
      out.byte(SAME, 0, 0x2c);
      out.short(x0, y0, fw, fh);
      out.byte(0);
      pack(out, part);
    },
    end: () => out.done(),
  };
}
