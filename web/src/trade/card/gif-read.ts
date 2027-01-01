// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A GIF read frame by frame, each as the whole picture stands then. Written here as not every
 * browser gives a page the frames of one (`ImageDecoder`), and an <img> only ever draws its first.
 */

export interface GifFrame {
  /** r, g, b, a of every pixel. The same array each time, written over by the next frame. */
  px: Uint8ClampedArray<ArrayBuffer>;
  ms: number;
}
export interface GifRead {
  w: number;
  h: number;
  /** How long each frame stands. */
  times: number[];
  frames(): Generator<GifFrame>;
}

/** Larger than this is no picture to put on a card, and more memory than a phone has. */
const MOST_PIXELS = 16_000_000;

interface Part {
  x: number;
  y: number;
  w: number;
  h: number;
  ms: number;
  /** What becomes of it before the next: left, cleared (2), or what was there before put back (3). */
  after: number;
  clear: number;
  table: Uint8Array | null;
  woven: boolean;
  /** Where its packed pixels start. */
  at: number;
}

/** Null for what is not a GIF, or holds no frame. One cut short is read as far as it goes. */
export function readGif(b: Uint8Array): GifRead | null {
  if (b.length < 13 || String.fromCharCode(...b.subarray(0, 4)) !== 'GIF8') return null;
  const short = (i: number) => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8);
  const [w, h] = [short(6), short(8)];
  if (!w || !h || w * h > MOST_PIXELS) return null;
  let i = 13;
  const colours = (flags: number): Uint8Array | null => {
    if (!(flags & 0x80)) return null;
    const n = 3 << ((flags & 7) + 1);
    i += n;
    return b.subarray(i - n, i);
  };
  const common = colours(b[10]!);
  const skip = () => {
    while (i < b.length && b[i]) i += b[i]! + 1;
    i++;
  };
  const parts: Part[] = [];
  let [ms, after, clear] = [100, 0, -1];
  while (i < b.length) {
    const kind = b[i++];
    if (kind === 0x21) {
      if (b[i++] === 0xf9) {
        const flags = b[i + 1] ?? 0;
        after = (flags >> 2) & 7;
        // Browsers take a time of nothing, or one too short, as a tenth of a second.
        const t = short(i + 2) * 10;
        ms = t < 20 ? 100 : t;
        clear = flags & 1 ? (b[i + 4] ?? -1) : -1;
      }
      skip();
    } else if (kind === 0x2c) {
      const [x, y, pw, ph, flags] = [short(i), short(i + 2), short(i + 4), short(i + 6), b[i + 8] ?? 0];
      i += 9;
      const table = colours(flags) ?? common;
      if (pw && ph && pw * ph <= MOST_PIXELS && i < b.length) parts.push({ x, y, w: pw, h: ph, ms, after, clear, table, woven: !!(flags & 0x40), at: i });
      i++;
      skip();
      [ms, after, clear] = [100, 0, -1];
    } else break;
  }
  if (!parts.length) return null;

  function* frames(): Generator<GifFrame> {
    const px = new Uint8ClampedArray(w * h * 4);
    let before: Uint8ClampedArray | null = null;
    for (const p of parts) {
      if (p.after === 3) before = px.slice();
      const seen = unpack(b, p.at, p.w * p.h);
      let from = 0;
      const row = (y: number) => {
        if (p.table && p.y + y < h)
          for (let x = 0; x < p.w && p.x + x < w; x++) {
            const c = seen[from + x]!;
            if (c === p.clear || c * 3 + 2 >= p.table.length) continue;
            const o = ((p.y + y) * w + p.x + x) * 4;
            px[o] = p.table[c * 3]!;
            px[o + 1] = p.table[c * 3 + 1]!;
            px[o + 2] = p.table[c * 3 + 2]!;
            px[o + 3] = 255;
          }
        from += p.w;
      };
      if (p.woven) for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]] as const) for (let y = start; y < p.h; y += step) row(y);
      else for (let y = 0; y < p.h; y++) row(y);
      yield { px, ms: p.ms };
      if (p.after === 2) for (let y = p.y; y < Math.min(h, p.y + p.h); y++) px.fill(0, (y * w + Math.min(w, p.x)) * 4, (y * w + Math.min(w, p.x + p.w)) * 4);
      else if (p.after === 3 && before) px.set(before);
    }
  }
  return { w, h, times: parts.map((p) => p.ms), frames };
}

/** `n` pixels unpacked from the blocks at `i`; what a broken file leaves out stays 0. */
function unpack(b: Uint8Array, i: number, n: number): Uint8Array {
  const out = new Uint8Array(n);
  const least = b[i++] ?? 0;
  if (least < 2 || least > 8) return out;
  const [CLEAR, END] = [1 << least, (1 << least) + 1];
  const before = new Uint16Array(4096);
  const last = new Uint8Array(4096);
  const long = new Uint16Array(4096);
  for (let c = 0; c < CLEAR; c++) (last[c] = c), (long[c] = 1);
  let [next, size, was, held, bits, left, at] = [END + 1, least + 1, -1, 0, 0, 0, 0];
  /** A run written from its end back; answers its first pixel. */
  const write = (code: number): number => {
    const len = long[code]!;
    let c = code;
    for (let k = len - 1; k > 0; k--) {
      if (at + k < n) out[at + k] = last[c]!;
      c = before[c]!;
    }
    if (at < n) out[at] = last[c]!;
    at += len;
    return last[c]!;
  };
  while (at < n) {
    while (bits < size) {
      if (!left) {
        left = b[i++] ?? 0;
        if (!left) return out;
      }
      if (i >= b.length) return out;
      held |= b[i++]! << bits;
      bits += 8;
      left--;
    }
    const code = held & ((1 << size) - 1);
    held >>>= size;
    bits -= size;
    if (code === CLEAR) {
      [next, size, was] = [END + 1, least + 1, -1];
      continue;
    }
    if (code === END) break;
    if (was < 0) {
      if (code >= CLEAR) return out;
      write(code);
    } else {
      if (code > next) return out;
      // A run not known yet is the last one and its own first pixel again.
      let first: number;
      if (code < next) first = write(code);
      else {
        first = write(was);
        if (at < n) out[at] = first;
        at++;
      }
      if (next < 4096) {
        before[next] = was;
        last[next] = first;
        long[next] = long[was]! + 1;
        next++;
        if (next === 1 << size && size < 12) size++;
      }
    }
    was = code;
  }
  return out;
}

/**
 * Which frame stands at each of the moments a card is drawn at: `step` apart, or further where the GIF
 * is so long that there would be more than `most`. What is past `longest` is left out.
 */
export function momentsOf(times: readonly number[], step: number, most: number, longest: number): { step: number; pick: number[] } {
  const whole = Math.min(longest, times.reduce((n, t) => n + t, 0));
  const n = Math.max(1, Math.min(most, Math.round(whole / step)));
  const each = whole / n;
  const pick: number[] = [];
  let [frame, ends] = [0, times[0] ?? 0];
  for (let k = 0; k < n; k++) {
    while (ends <= k * each + 1e-6 && frame < times.length - 1) ends += times[++frame]!;
    pick.push(frame);
  }
  return { step: each, pick };
}
