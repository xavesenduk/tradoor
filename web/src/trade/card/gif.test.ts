// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
/**
 * A card's GIF, written and read again.
 *
 * Run with `deno task test`; tsc skips this file (see tsconfig exclude).
 */
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { coloursOf, gifMaker, gifOf } from './gif.ts';
import { momentsOf, readGif } from './gif-read.ts';

const [W, H] = [120, 80];
/** A picture of `W` × `H`, each pixel as `of` says. */
const picture = (of: (x: number, y: number) => [number, number, number]) => {
  const px = new Uint8ClampedArray(W * H * 4);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) px.set([...of(x, y), 255], i);
  return px;
};
const written = (all: Uint8ClampedArray[], ms: number[], how = {}) => {
  const colours = coloursOf(all);
  const gif = gifMaker(W, H, colours, how);
  all.forEach((px, i) => gif.add(px, ms[i]!));
  return joined(gifOf(W, H, colours, [gif.end()]));
};
const joined = (parts: Uint8Array[]) => new Uint8Array(parts.flatMap((p) => [...p]));
/** The furthest any channel of any pixel is from what it was. */
const off = (a: Uint8ClampedArray, b: Uint8ClampedArray) => a.reduce((most, v, i) => Math.max(most, Math.abs(v - b[i]!)), 0);

Deno.test('frames of flat colours come back as they were, and stand as long', () => {
  const box = (at: number) => picture((x, y) => (x >= at && x < at + 20 && y > 30 && y < 50 ? [170, 253, 53] : y > 60 ? [255, 77, 95] : [7, 9, 7]));
  const all = [box(0), box(30), box(30), box(77)];
  const read = readGif(written(all, [80, 120, 80, 200]))!;
  assertEquals([read.w, read.h, read.times], [W, H, [80, 120, 80, 200]]);
  let i = 0;
  for (const f of read.frames()) assertEquals(off(f.px, all[i++]!), 0);
  assertEquals(i, 4);
});

Deno.test('noise, which fills and empties the table of runs, is read whole', () => {
  let seed = 7;
  const next = () => (seed = (seed * 48271) % 2147483647) % 4;
  // Four levels a channel, 64 colours: all of them fit.
  const all = [0, 1, 2].map(() => picture(() => [next() * 80, next() * 80, next() * 80]));
  let i = 0;
  for (const f of readGif(written(all, [80, 80, 80]))!.frames()) assertEquals(off(f.px, all[i++]!), 0);
});

Deno.test('more colours than a GIF has are near what they were', () => {
  const all = [picture((x, y) => [x * 2, y * 3, (x + y) % 256])];
  for (const f of readGif(written(all, [80]))!.frames()) assert(off(f.px, all[0]!) < 32);
});

Deno.test('what stands still costs next to nothing, and is not touched', () => {
  const still = picture((x, y) => [(x * y) % 256, x, y]);
  const one = written([still], [80]).length;
  assert(written([still, still, still], [80, 80, 80]).length - one < 120);
  // A shimmer too small to see is left out, one that is seen is not.
  const shimmer = still.map((v, i) => (i % 4 < 3 && v < 250 ? v + 2 : v));
  assert(written([still, shimmer], [80, 80], { calm: 40 }).length < one * 1.1);
  const frames = readGif(written([still, still.map((v, i) => (i % 4 < 3 ? 255 - v : v))], [80, 80], { calm: 40 }))!.frames();
  frames.next();
  assert(off((frames.next().value as { px: Uint8ClampedArray }).px, still) > 100);
});

Deno.test('runs of frames written apart are the same file as all of them written in one go', () => {
  const all = [0, 9, 9, 30, 55, 70, 0].map((at) => picture((x, y) => (x >= at && x < at + 25 && y > 20 && y < 60 ? [170, 253, 53] : [(x * 2) & 0xf0, y & 0xf0, 40])));
  const colours = coloursOf(all);
  const parts = [[0, 3], [3, 4], [4, 7]].map(([from, to]) => {
    const gif = gifMaker(W, H, colours);
    if (from) gif.after(all[from - 1]!);
    for (const px of all.slice(from, to)) gif.add(px, 80);
    return gif.end();
  });
  assertEquals(joined(gifOf(W, H, colours, parts)), written(all, all.map(() => 80)));
});

Deno.test('a file that is no GIF, or is cut short, breaks nothing', () => {
  assertEquals(readGif(new Uint8Array(0)), null);
  assertEquals(readGif(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  const whole = written([picture((x) => [x, x, x]), picture((_, y) => [y, y, y])], [80, 80]);
  for (const cut of [5, 13, 700, 800, 812, 900, whole.length - 40]) for (const f of readGif(whole.subarray(0, cut))?.frames() ?? []) assertEquals(f.px.length, W * H * 4);
});

Deno.test("another program's GIF: clear pixels, a part put back, one cleared, and rows out of order", () => {
  // 4 × 4 in black, red, green and blue; the pixels as runs of one, the table cleared before it grows.
  const pack = (px: number[]) => {
    let [held, bits] = [0, 0];
    const out: number[] = [];
    const put = (c: number) => {
      held |= c << bits;
      for (bits += 3; bits >= 8; bits -= 8) (out.push(held & 255), (held >>>= 8));
    };
    for (const p of px) (put(4), put(p));
    put(5);
    if (bits) out.push(held & 255);
    return [2, out.length, ...out, 0];
  };
  const part = (after: number, clear: number, [x, y, w, h]: number[], px: number[], woven = 0) => [0x21, 0xf9, 4, (after << 2) | (clear < 0 ? 0 : 1), 0, 0, Math.max(0, clear), 0, 0x2c, x!, 0, y!, 0, w!, 0, h!, 0, woven, ...pack(px)];
  const file = new Uint8Array([
    ...new TextEncoder().encode('GIF89a'), 4, 0, 4, 0, 0x81, 0, 0, ...[0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255],
    ...part(1, -1, [0, 0, 4, 4], [1, 1, 1, 1, 0, 0, 0, 0, 2, 2, 2, 2, 3, 3, 3, 3], 0x40),
    ...part(3, 0, [1, 1, 2, 2], [3, 0, 0, 3]),
    ...part(2, -1, [0, 0, 1, 1], [2]),
    ...part(1, -1, [3, 3, 1, 1], [1]),
    0x3b,
  ]);
  const read = readGif(file)!;
  assertEquals(read.times, [100, 100, 100, 100]);
  const says = [...read.frames()].length && [...(function* () { for (const f of read.frames()) yield Array.from({ length: 16 }, (_, i) => (f.px[i * 4 + 3] ? (f.px[i * 4] ? 'r' : f.px[i * 4 + 1] ? 'g' : f.px[i * 4 + 2] ? 'b' : 'k') : '.')).join(''); })()];
  // Woven, the rows come 0, 2, 1, 3.
  assertEquals(says, ['rrrrggggkkkkbbbb', 'rrrrgbggkkbkbbbb', 'grrrggggkkkkbbbb', '.rrrggggkkkkbbbr']);
});

Deno.test('the moments a long GIF is drawn at', () => {
  assertEquals(momentsOf([100, 100, 100], 50, 60, 6000), { step: 50, pick: [0, 0, 1, 1, 2, 2] });
  assertEquals(momentsOf([1000, 40, 60], 100, 60, 6000).pick, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  const long = momentsOf(Array(300).fill(100), 80, 60, 6000);
  assertEquals([long.step, long.pick.length, long.pick.at(-1)], [100, 60, 59]);
  assertEquals(momentsOf([100], 80, 60, 6000).pick, [0]);
});
