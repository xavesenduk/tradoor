// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The share card's designs. Each draws the whole card at a moment of its loop, `t` from 0 to 1, and
 * ends where it began, so a GIF of it runs on without a jump. All of it is drawn here, from shapes:
 * nothing is downloaded, and nobody else's picture is on it. Each has a face for a gain and one for a loss;
 * where a price is drawn going somewhere it goes where it went, so a short gains on its way down.
 */
import { arcade } from './arcade';
import { edge, fit, INK, rose, sizeOf, words, type Ctx, type Face, type Ink } from './face';
import { candle, chance, coin, disc, line, owl, round, shape, slab, wave } from './owl';
import { banknote, chart, classic, contour, minimal, poster, statement } from './plain';

export interface Design {
  id: string;
  name: string;
  /** How long its loop is; 0 for one that stands still. */
  ms: number;
  /** The moment a still picture of it shows. */
  pose: number;
  draw(c: Ctx, f: Face, t: number): void;
}

/** Where a scene stands on a wide card, right of the words. */
const ROOM = 560;

/** How far the card goes round a scene, in the scene's own measure, which is the wide card's. */
interface Stage {
  tall: boolean;
  left: number;
  right: number;
  top: number;
  foot: number;
  /** The lines between which it thins out under a tall card's words. */
  fade: [number, number];
}
/**
 * Draws a scene: on a wide card where it is, and on a tall one under the words, `k` times as large, its
 * point `x`, `y` in the middle of the place there. `dark`: its foot is, as the prices are written over it.
 */
function stage(c: Ctx, f: Face, [x, y, k]: readonly [number, number, number], draw: (s: Stage) => void, dark = true): void {
  const [w, h] = sizeOf(f.tall);
  if (!f.tall) return draw({ tall: false, left: 0, right: w, top: 0, foot: h, fade: [0, 0] });
  const MID = 910;
  const at = (v: number) => y + (v - MID) / k;
  c.save();
  c.translate(w / 2 - x * k, MID - y * k);
  c.scale(k, k);
  draw({ tall: true, left: x - w / 2 / k, right: x + w / 2 / k, top: at(0), foot: at(h), fade: [at(600), at(740)] });
  c.restore();
  if (!dark) return;
  const g = c.createLinearGradient(0, 1130, 0, 1230);
  g.addColorStop(0, 'rgba(6,8,10,0)');
  g.addColorStop(1, 'rgba(6,8,10,0.84)');
  c.fillStyle = g;
  c.fillRect(0, 1130, w, h - 1130);
}

/** The ground from top to foot. */
function ground(c: Ctx, s: Stage, top: string, foot: string): void {
  const g = c.createLinearGradient(0, s.top, 0, s.foot);
  g.addColorStop(0, top);
  g.addColorStop(1, foot);
  c.fillStyle = g;
  c.fillRect(s.left, s.top, s.right - s.left, s.foot - s.top);
}
/** The ground again over what was drawn, so that nothing runs under the words: on a wide card left of `from`, thinning out until `to`; on a tall one from its top down. */
function clear(c: Ctx, s: Stage, top: string, foot: string, from: number, to: number): void {
  const g = c.createLinearGradient(0, s.top, 0, s.foot);
  if (s.tall) {
    const [a, b] = s.fade.map((v) => (v - s.top) / (s.foot - s.top)) as [number, number];
    // The ground's own colour at that height, so that it is not seen.
    const rgb = (p: number, thin: number) => `rgba(${[1, 3, 5].map((i) => Math.round(Number.parseInt(top.slice(i, i + 2), 16) * (1 - p) + Number.parseInt(foot.slice(i, i + 2), 16) * p)).join()},${thin})`;
    g.addColorStop(0, rgb(0, 1));
    g.addColorStop(a, rgb(a, 1));
    g.addColorStop(b, rgb(b, 0));
    c.fillStyle = g;
    c.fillRect(s.left, s.top, s.right - s.left, s.fade[1] - s.top);
    return;
  }
  g.addColorStop(0, top);
  g.addColorStop(1, foot);
  c.fillStyle = g;
  c.fillRect(0, 0, from, s.foot);
  // In strips as wide as whole pixels, whatever the canvas's scale: no seam between two.
  const px = 1 / c.getTransform().a;
  const step = Math.max(1, Math.round(6 / px)) * px;
  for (let x = Math.floor(from / px) * px; x < to; x += step) {
    c.globalAlpha = Math.min(1, Math.max(0, 1 - (x - from + step / 2) / (to - from)));
    c.fillRect(x, 0, step, s.foot);
  }
  c.globalAlpha = 1;
}
// ---------------------------------------------------------------- to the moon

/** `speed` below zero: going down past them. */
function stars(c: Ctx, s: Stage, t: number, speed: number): void {
  c.save();
  c.translate((s.left + s.right) / 2, (s.top + s.foot) / 2);
  c.rotate(speed < 0 ? -0.6 : 0.6);
  for (let i = 0; i < 90; i++) {
    const x = (chance(i) - 0.5) * 1500;
    const pace = speed * (1 + (i % 3));
    const y = (round(t, pace, chance(i + 500)) - 0.5) * 1500;
    const bright = 0.25 + 0.5 * chance(i + 900) + (speed ? 0 : 0.25 * wave(t, 1 + (i % 2), chance(i)));
    c.fillStyle = `rgba(214,226,255,${Math.max(0.08, bright).toFixed(2)})`;
    const long = speed ? 8 + Math.abs(pace) * 9 : 3;
    c.fillRect(x, y, 2.4, long);
  }
  c.restore();
}
function moonFace(c: Ctx, x: number, y: number, r: number, t: number): void {
  disc(c, x, y, r * 1.22, 'rgba(255,246,214,0.07)');
  disc(c, x, y, r, '#f1ead2');
  for (const [mx, my, mr] of [[-0.45, -0.42, 0.2], [0.42, -0.5, 0.13], [0.55, 0.32, 0.17], [-0.2, 0.62, 0.12]] as const) disc(c, x + mx * r, y + my * r, mr * r, '#ddd3b2');
  const shut = Math.abs(t - 0.75) < 0.03;
  for (const side of [-1, 1]) {
    if (shut) line(c, `M${x + side * r * 0.28 - 6} ${y - 2}h12`, '#4c452f', 5);
    else disc(c, x + side * r * 0.28, y - 2, r * 0.075, '#4c452f');
    disc(c, x + side * r * 0.48, y + r * 0.2, r * 0.11, '#efb59b');
  }
  line(c, `M${x - r * 0.16} ${y + r * 0.18}Q${x} ${y + r * 0.38} ${x + r * 0.16} ${y + r * 0.18}`, '#4c452f', 5);
}
/** A rocket whose nose is up, its middle at 0, 0; `burn` is how long its flame is. */
function rocket(c: Ctx, t: number, burn: number): void {
  if (burn > 0)
    for (const [wide, long, color] of [[34, 170, '#ff5a2c'], [24, 122, '#ffb020'], [13, 74, '#fff2b8']] as const) {
      const l = long * burn * (1 + 0.14 * wave(t, 9, long) + 0.07 * wave(t, 14));
      shape(c, `M${-wide} 104C${-wide} ${104 + l * 0.5} ${-wide * 0.3} ${104 + l * 0.7} 0 ${104 + l}C${wide * 0.3} ${104 + l * 0.7} ${wide} ${104 + l * 0.5} ${wide} 104Z`, color);
    }
  shape(c, 'M-40 40L-84 104L-80 128L-34 100ZM40 40L84 104L80 128L34 100Z', '#e23d4f');
  slab(c, -26, 92, 52, 18, 5, '#5a6472');
  shape(c, 'M0 -160C40 -122 50 -72 50 -10C50 40 42 78 34 100H-34C-42 78 -50 40 -50 -10C-50 -72 -40 -122 0 -160Z', '#eef3f1');
  shape(c, 'M0 -160C40 -122 50 -72 50 -10C50 40 42 78 34 100H12C24 60 28 -80 0 -160Z', '#c9d4d0');
  shape(c, 'M0 -160C22 -139 35 -114 42 -86H-42C-35 -114 -22 -139 0 -160Z', '#e23d4f');
  disc(c, 0, -28, 27, '#5a6472');
  disc(c, 0, -28, 20, '#7fd3ff');
  line(c, 'M-10 -34Q-6 -42 3 -42', '#ffffff', 5);
  slab(c, -46, 48, 92, 16, 3, '#93dc12');
}

/** Where a short is bound: the ground, and it is glad to see who comes. */
function earth(c: Ctx, x: number, y: number, r: number): void {
  disc(c, x, y, r * 1.1, 'rgba(120,200,255,0.10)');
  disc(c, x, y, r, '#2a6fb8');
  c.save();
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.clip();
  for (const [mx, my, rx, ry] of [[-0.62, -0.5, 0.34, 0.2], [-0.4, -0.72, 0.26, 0.14], [0.5, -0.66, 0.36, 0.17], [0.86, -0.3, 0.24, 0.3], [-0.95, -0.05, 0.22, 0.26]] as const) disc(c, x + mx * r, y + my * r, rx * r, '#5fae3a', ry * r);
  c.restore();
}

function moon(c: Ctx, f: Face, t: number): void {
  const up = rose(f);
  if (f.gain && !up) {
    // The moon left behind, and the ground coming.
    stage(c, f, [935, 298, 1.45], (s) => {
      ground(c, s, '#0c1638', '#070a18');
      stars(c, s, t, -1);
      earth(c, 1100, 700, 230);
      clear(c, s, '#0c1638', '#070a18', 480, 640);
      moonFace(c, 716, 196, 34, t);
      const [x, y] = [890 + wave(t, 2) * 5, 330 + wave(t, 1, 0.2) * 9];
      owl(c, x + 58, y - 58, 0.74, { mood: 'glad', t, lean: 0.34, wings: [0.88 + 0.1 * wave(t, 4), 0.88 + 0.1 * wave(t, 4, 0.5)], feet: false });
      c.save();
      c.translate(x, y);
      c.rotate(Math.PI - 0.62);
      rocket(c, t, 1);
      c.restore();
    });
    words(c, f, INK, { room: ROOM, foot: 'left', quip: 'NEXT STOP: THE BOTTOM' });
    return;
  }
  if (!f.gain && up) {
    // It went, and who bet against it was not on it.
    stage(c, f, [920, 372, 1.5], (s) => {
      ground(c, s, '#10131f', '#0a0c14');
      stars(c, s, t, 0);
      disc(c, 900, 1060, 540, '#1c2a22');
      disc(c, 900, 1068, 540, '#16211b');
      clear(c, s, '#10131f', '#0a0c14', 480, 720);
      moonFace(c, 1096, 214, 50, t);
      c.save();
      c.translate(1000 + wave(t, 2) * 3, 338 + wave(t, 1, 0.2) * 6);
      c.rotate(0.62);
      c.scale(0.56, 0.56);
      rocket(c, t, 1);
      c.restore();
      for (let i = 0; i < 7; i++) {
        const p = round(t, 1, i / 7);
        c.globalAlpha = Math.min(1, p * 5) * (1 - p) * 0.55;
        disc(c, 912 - p * 46 + wave(p, 1, i / 3) * 6, 462 + p * 44, 10 + p * 18, i % 2 ? '#7d8398' : '#626880');
      }
      c.globalAlpha = 1;
      owl(c, 776, 446, 0.86, { mood: 'sad', t, lean: 0.04 * wave(t), wings: [0.05, 0.62 + 0.08 * wave(t, 2)] });
    });
    words(c, f, INK, { room: ROOM, foot: 'left', quip: 'IT LEFT WITHOUT ME' });
    return;
  }
  if (f.gain) {
    stage(c, f, [930, 372, 1.45], (s) => {
      ground(c, s, '#0c1638', '#070a18');
      stars(c, s, t, 1);
      clear(c, s, '#0c1638', '#070a18', 480, 720);
      moonFace(c, 1068, 226, 74, t);
      c.save();
      c.translate(872 + wave(t, 2) * 5, 372 + wave(t, 1, 0.2) * 9);
      c.rotate(0.62);
      owl(c, -78, -22, 0.74, { mood: 'glad', t, lean: -0.5, wings: [0.86 + 0.1 * wave(t, 4), 0.86 + 0.1 * wave(t, 4, 0.5)], feet: false });
      rocket(c, t, 1);
      c.restore();
    });
    words(c, f, INK, { room: ROOM, foot: 'left', quip: 'NEXT STOP: THE MOON' });
    return;
  }
  stage(c, f, [925, 365, 1.45], (s) => {
    ground(c, s, '#10131f', '#0a0c14');
    stars(c, s, t, 0);
    clear(c, s, '#10131f', '#0a0c14', 480, 720);
    // Down on the moon, nose first.
    disc(c, 940, 1010, 520, '#2b3042');
    for (const [x, y, r] of [[760, 566, 26], [1096, 560, 20], [850, 604, 16]] as const) disc(c, x, y, r, '#232738', r * 0.36);
    disc(c, 982, 506, 118, '#1d2130', 24);
    c.save();
    c.beginPath();
    c.rect(600, 0, 600, 508);
    c.clip();
    c.translate(990, 402);
    c.rotate(Math.PI - 0.24);
    rocket(c, t, 0);
    c.restore();
    c.save();
    c.beginPath();
    c.ellipse(982, 506, 118, 24, 0, 0, Math.PI);
    c.rect(600, 0, 600, 506);
    c.clip();
    shape(c, 'M866 508Q890 484 924 500Q958 478 996 498Q1040 480 1100 508Q1040 536 982 532Q900 532 866 508Z', '#343a50');
    c.restore();
    // Its smoke.
    for (let i = 0; i < 9; i++) {
      const p = round(t, 1, i / 9);
      c.globalAlpha = Math.min(1, p * 5) * (1 - p) * 0.75;
      disc(c, 1016 + wave(p, 1, i / 3) * 14 + p * 40, 280 - p * 112, 13 + p * 26, i % 2 ? '#7d8398' : '#626880');
    }
    c.globalAlpha = 1;
    owl(c, 792, 452, 0.86, { mood: 'dizzy', t, lean: -0.1 + 0.05 * wave(t), wings: [0.12, 0.05] });
    for (let i = 0; i < 4; i++) {
      const a = (t + i / 4) * Math.PI * 2;
      star(c, 788 + Math.cos(a) * 84, 336 + Math.sin(a) * 20, 13, '#ffc531');
    }
  });
  words(c, f, INK, { room: ROOM, foot: 'left', quip: 'WE HAVE LANDED. SORT OF.' });
}
function star(c: Ctx, x: number, y: number, r: number, fill: string): void {
  c.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
    const d = i % 2 ? r * 0.45 : r;
    c.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
  }
  c.closePath();
  c.fillStyle = fill;
  c.fill();
}

// ---------------------------------------------------------------- rollercoaster

function ride(c: Ctx, f: Face, t: number): void {
  const [up, glad] = [rose(f), f.gain];
  stage(c, f, [900, up ? 330 : 264, 1.45], (s) => {
    ground(c, s, glad ? '#1a1440' : '#2a1022', '#0c0a18');
    // Hills far off, going by.
    for (const [n, color, y] of [[1, glad ? '#221b52' : '#35152b', 430], [2, glad ? '#2a2163' : '#421a35', 500]] as const) {
      c.beginPath();
      c.moveTo(s.left, s.foot);
      for (let x = s.left; x < s.right + 20; x += 20) c.lineTo(x, y + Math.sin((x / 600 + t * n) * Math.PI * 2) * 34 + Math.sin((x / 300 + t * n) * Math.PI * 2) * 12);
      c.lineTo(s.right, s.foot);
      c.fillStyle = color;
      c.fill();
    }
    // The track runs under a car that stays where it is. A loop is one length of its wave.
    const [LONG, AT, HIGH] = [480, 900, up ? 372 : 330];
    const slope = up ? -0.5 : 0.62;
    const bend = (x: number) => Math.sin((x / LONG) * Math.PI * 2) * (up ? 26 : 34);
    const from = t * LONG;
    const [start, end] = s.tall ? [s.left - 24, s.right + 24] : [540, s.right];
    const track = (x: number) => HIGH + (x - AT) * slope + bend(x + from) - bend(AT + from);
    // It stands on candles.
    for (let k = -2; k < 12; k++) {
      const x = 560 + k * 80 - (from % 80);
      // Each its own height and colour, whichever post of the wave it is.
      const n = (((k + Math.floor(from / 80)) % 6) + 6) % 6;
      const top = track(x) + 16;
      const red = up ? n === 2 : n !== 4;
      const color = red ? '#c93a4b' : '#6fae1c';
      c.fillStyle = color;
      c.fillRect(x - 3, top, 6, s.foot - top);
      slab(c, x - 17, top + 34 + chance(n) * 40, 34, 90 + chance(n + 20) * 120, 5, color);
    }
    const path = (off: number) => {
      let d = '';
      for (let x = start; x <= end + 20; x += 12) d += `${d ? 'L' : 'M'}${x} ${(track(x) + off).toFixed(1)}`;
      return d;
    };
    for (let x = start - (from % 24); x <= end - 12; x += 24) {
      line(c, `M${x} ${track(x) - 2}V${track(x) + 16}`, '#8f97b8', 5);
    }
    line(c, path(16), '#5e6588', 6);
    line(c, path(0), '#dfe5ff', 7);
    clear(c, s, glad ? '#1a1440' : '#2a1022', '#0c0a18', 560, 740);
    // The car, and the wind of it.
    const lean = Math.atan(slope + (bend(AT + from + 8) - bend(AT + from - 8)) / 16);
    c.save();
    c.translate(AT, HIGH);
    c.rotate(lean);
    for (let i = 0; i < 6; i++) {
      const p = round(t, 3, chance(i + 40));
      c.globalAlpha = 0.5 * (1 - p);
      line(c, `M${-100 - p * 130} ${-120 + i * 24}h${-34 - 20 * chance(i)}`, '#ffffff', 4);
    }
    c.globalAlpha = 1;
    const flap = 0.08 * wave(t, 6);
    owl(c, 4, -98, 0.86, { mood: glad ? 'glad' : 'scared', t, lean: up ? 0.12 : -0.2, wings: [0.88 + flap, 0.88 - flap], feet: false });
    if (!glad)
      for (let i = 0; i < 4; i++) {
        const p = round(t, 2, i / 4);
        c.globalAlpha = 1 - p;
        disc(c, -46 - p * 70, -176 + i * 16 - p * 40, 6, '#8fd6ff', 9);
      }
    c.globalAlpha = 1;
    shape(c, 'M-92 -66H70C92 -66 100 -46 100 -20H-92Z', glad ? '#93dc12' : '#ff4d5f');
    shape(c, 'M-92 -36H98C100 -30 100 -26 100 -20H-92Z', glad ? '#6fae1c' : '#c93a4b');
    c.fillStyle = '#10180f';
    c.font = '800 30px sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'alphabetic';
    c.fillText(!glad ? 'YOLO' : f.long ? 'BULL' : 'BEAR', 0, -34);
    for (const x of [-58, 62]) {
      disc(c, x, -14, 16, '#20243a');
      disc(c, x, -14, 7, '#dfe5ff');
    }
    c.restore();
  });
  words(c, f, INK, { room: ROOM, foot: 'left', quip: !glad ? 'I WANT TO GET OFF' : up ? 'PLEASE REMAIN SEATED' : 'HANDS UP, GOING DOWN' });
}

// ---------------------------------------------------------------- kitchen

function kitchen(c: Ctx, f: Face, t: number): void {
  const up = f.gain;
  stage(c, f, [905, 352, 1.45], (s) => {
    ground(c, s, '#241610', '#170e0a');
    // The wall's tiles, the shelf, and the counter.
    c.strokeStyle = 'rgba(255,214,170,0.05)';
    c.lineWidth = 2;
    c.beginPath();
    const [x0, y0] = [Math.floor(s.left / 100) * 100, Math.floor(s.top / 50) * 50];
    for (let y = y0; y < 500; y += 50) {
      (c.moveTo(s.left, y), c.lineTo(s.right, y));
      for (let x = (y / 50) % 2 ? x0 + 50 : x0; x < s.right; x += 100) (c.moveTo(x, y), c.lineTo(x, y + 50));
    }
    c.stroke();
    const counter = (from: number) => {
      c.fillStyle = '#38220f';
      c.fillRect(from, 500, s.right - from, s.foot - 500);
      c.fillStyle = '#57371b';
      c.fillRect(from, 500, s.right - from, 8);
    };
    counter(s.left);
    clear(c, s, '#241610', '#170e0a', 480, 660);
    owl(c, 782, 398, 1, { mood: up ? 'glad' : 'sad', t, chef: true, soot: !up, lean: up ? 0.05 * wave(t, 2) : -0.05, wings: [up ? 0.2 + 0.15 * wave(t, 2) : 0, up ? 0.52 + 0.07 * wave(t, 2) : 0.42], feet: false });
    // The counter again, before the owl, and the stove on it.
    counter(s.tall ? s.left : 660);
    slab(c, 884, 476, 230, 26, 6, '#2b2f36');
    slab(c, 906, 468, 186, 10, 4, '#4a515c');
    const toss = up ? wave(t, 2) * 7 : 0;
    const [px, py] = [1000, 428 - Math.max(0, toss)];
    for (let i = 0; i < 7; i++) {
      const h = (up ? 34 : 13) * (1 + 0.3 * wave(t, 6 + (i % 3), i / 7));
      const x = 920 + i * 26.5;
      shape(c, `M${x - 13} 470C${x - 15} ${470 - h * 0.6} ${x - 2} ${470 - h * 0.7} ${x} ${470 - h}C${x + 4} ${470 - h * 0.7} ${x + 15} ${470 - h * 0.6} ${x + 13} 470Z`, up ? '#ff8a1f' : '#5a86ff');
    }
    // What is in the pan: thrown up, of the colour it was made with, or lying there black.
    const [most, one] = rose(f) ? ['#93dc12', '#ff4d5f'] : ['#ff4d5f', '#93dc12'];
    if (up)
      for (let i = 0; i < 6; i++) {
        const p = round(t, 1, i / 6);
        candle(c, px - 92 + 184 * p, py - 8 - Math.sin(p * Math.PI) * (150 + 96 * chance(i + 2)), 28, 44 + 18 * chance(i + 4), i === 3 ? one : most, (p * 2 + chance(i)) * Math.PI);
      }
    else {
      candle(c, px - 30, py - 12, 26, 60, '#3d2226', 1.2);
      candle(c, px + 34, py - 10, 24, 50, '#2c1c1e', -1.1);
    }
    line(c, `M${px - 96} ${py + 2}L${px - 166} ${py - 26 - toss}`, '#15171b', 15);
    shape(c, `M${px - 112} ${py - 6}H${px + 112}C${px + 104} ${py + 44} ${px + 58} ${py + 52} ${px} ${py + 52}C${px - 58} ${py + 52} ${px - 104} ${py + 44} ${px - 112} ${py - 6}Z`, '#1c1f24');
    slab(c, px - 116, py - 12, 232, 10, 5, '#59616d');
    if (!up)
      for (let i = 0; i < 12; i++) {
        const p = round(t, 1, i / 12);
        c.globalAlpha = Math.min(1, p * 6) * (1 - p) * 0.95;
        disc(c, px + (chance(i) - 0.5) * 70 + wave(p, 1, i / 4) * 18, py - 20 - p * 250, 20 + p * 46, ['#3b3533', '#4b4441', '#2d2826'][i % 3]!);
      }
    c.globalAlpha = 1;
  });
  words(c, f, INK, { room: ROOM, foot: 'left', quip: up ? 'NOW WE ARE COOKING' : 'WE ARE COOKED' });
}

// ---------------------------------------------------------------- rain

function rain(c: Ctx, f: Face, t: number): void {
  if (f.gain) {
    stage(c, f, [918, 400, 1.45], (s) => {
      ground(c, s, '#0d2a1c', '#071009');
      const from = s.tall ? s.fade[1] - 30 : 116;
      const fall = (i: number, front: boolean) => {
        // Those in front go by on both sides of who sits there, not over its face; all come out of nothing under the exchange's name.
        const x = front ? (i % 2 ? 1060 : 660) + chance(i + 60) * 110 : s.tall ? s.left + chance(i) * (s.right - s.left) : 640 + chance(i) * 560;
        const p = round(t, front ? 2 : 1, chance(i * 3 + 5));
        const y = from + p * (s.foot + 46 - from);
        c.globalAlpha = Math.min(1, p * 8) * (front ? 1 : 0.5);
        if (i % 4 === 1) note(c, x + wave(t, 1, i / 5) * 18, y, 0.35 * wave(t, 1, i / 7), front ? 1 : 0.7);
        else coin(c, x, y, front ? 23 : 15, t * (1 + (i % 2)) + chance(i));
      };
      for (let i = 0; i < 16; i++) fall(i, false);
      c.globalAlpha = 1;
      // A heap of coins, and who sits on it.
      for (let row = 4; row >= (s.tall ? -4 : 0); row--)
        for (let k = 0; k <= 13 - row * 2; k++) {
          const x = 918 + (k - (13 - row * 2) / 2) * 40 + (chance(row * 20 + k) - 0.5) * 8;
          const y = 598 - row * 24 + (chance(row * 9 + k) - 0.5) * 6;
          disc(c, x, y + 5, 26, '#8a5a06', 14);
          disc(c, x, y, 26, '#ffc531', 14);
          disc(c, x, y, 18, '#eba51a', 9);
        }
      owl(c, 918, 392 + 4 * wave(t, 2), 1.08, { mood: 'cool', t, lean: 0.05 * wave(t, 1), wings: [0.74 + 0.06 * wave(t, 2), 0.74 + 0.06 * wave(t, 2, 0.5)] });
      for (let i = 0; i < 7; i++) fall(i, true);
      clear(c, s, '#0d2a1c', '#071009', 540, 690);
    });
    words(c, f, INK, { room: ROOM, foot: 'left', quip: 'MAKE IT RAIN' });
    return;
  }
  // One flash of the cloud in each loop.
  const flash = t > 0.42 && t < 0.46 ? 1 : t > 0.49 && t < 0.52 ? 0.6 : 0;
  stage(c, f, [918, 345, 1.25], (s) => {
    ground(c, s, flash ? '#2c3a58' : '#131c2e', '#0a0e18');
    disc(c, 920, 566, 250, '#1b2942', 34);
    for (let i = 0; i < 3; i++) {
      const p = round(t, 1, i / 3);
      c.strokeStyle = `rgba(143,190,240,${(0.4 * (1 - p)).toFixed(2)})`;
      c.lineWidth = 3;
      c.beginPath();
      c.ellipse(1050 - i * 130, 572, 12 + p * 54, 2 + p * 9, 0, 0, Math.PI * 2);
      c.stroke();
    }
    // One candle afloat: the kind that did it.
    c.save();
    c.translate(1092, 548 + 4 * wave(t, 1));
    c.rotate(1.35 + 0.07 * wave(t, 1, 0.25));
    candle(c, 0, 0, 26, 56, rose(f) ? '#93dc12' : '#ff4d5f');
    c.restore();
    owl(c, 906, 452, 1.02, { mood: 'sad', t, wings: [0.02, 0.02], lean: 0.02 * wave(t) });
    for (let i = 0; i < 46; i++) {
      const p = round(t, 3 + (i % 2), chance(i + 7));
      const [x, y] = [724 + chance(i) * 372, 250 + p * 316];
      line(c, `M${x} ${y}l-5 24`, i % 3 ? 'rgba(126,178,235,0.75)' : 'rgba(188,218,250,0.9)', 3.4);
    }
    // Its own cloud.
    const cx = 910 + 8 * wave(t);
    if (flash) shape(c, `M${cx + 96} 250L${cx + 58} 338H${cx + 88}L${cx + 62} 420L${cx + 134} 316H${cx + 100}L${cx + 130} 250Z`, '#ffe36b');
    for (const [dy, a, b] of [[10, '#46546f', '#46546f'], [0, flash ? '#c3d2ee' : '#6f7f9e', flash ? '#e6edfb' : '#8393b3']] as const) {
      for (const [x, y, r] of [[-126, 26, 44], [126, 26, 46], [-40, 24, 46], [44, 24, 46]] as const) disc(c, cx + x, 212 + y + dy, r, a);
      for (const [x, y, r] of [[-66, -8, 58], [64, -14, 62], [0, -30, 60]] as const) disc(c, cx + x, 212 + y + dy, r, b);
      slab(c, cx - 150, 212 + 22 + dy, 300, 48, 24, a);
    }
  });
  words(c, f, INK, { room: ROOM, foot: 'left', quip: 'IT IS JUST A SHOWER' });
}
/** A banknote, waving. */
function note(c: Ctx, x: number, y: number, turn: number, s: number): void {
  c.save();
  c.translate(x, y);
  c.rotate(turn);
  c.scale(s, s);
  slab(c, -42, -21, 84, 42, 4, '#3f9d52');
  c.strokeStyle = '#a7e0a0';
  c.lineWidth = 3;
  c.strokeRect(-35, -14, 70, 28);
  disc(c, 0, 0, 10, '#a7e0a0');
  c.restore();
}

// ---------------------------------------------------------------- receipt

function receipt(c: Ctx, f: Face, t: number): void {
  const up = f.gain;
  stage(c, f, [898, 308, 1.35], (s) => {
    ground(c, s, up ? '#14290f' : '#33121a', up ? '#0a1408' : '#180a0e');
    const rows: ([string, string] | string)[] = [
      'TRADOOR TERMINAL',
      up ? '* PAID IN FULL *' : '* TUITION FEE *',
      '-',
      [`1 x ${f.long ? 'LONG' : 'SHORT'}`, f.name],
      ...(f.leverage ? [['LEVERAGE', f.leverage] as [string, string]] : []),
      ...(f.prices ?? []).map(([k, v]) => [k.toUpperCase(), v] as [string, string]),
      ['DATE', f.day.toUpperCase()],
      '-',
      ['TOTAL', f.pct],
      ...(f.money ? [['', f.money] as [string, string]] : []),
      '|',
      up ? 'THANK YOU, COME AGAIN' : 'NO REFUNDS',
    ];
    const [X, TOP, WIDE] = [812, 150, 300];
    const tall = (r: (typeof rows)[number], i: number) => (i === 0 ? 40 : r === '-' ? 18 : r === '|' ? 50 : Array.isArray(r) && r[0] === 'TOTAL' ? 36 : 25);
    const whole = rows.reduce((n, r, i) => n + tall(r, i), 0) + 38;
    // Printed a line at a time, left hanging, then torn off.
    const p = t < 0.5 ? Math.ceil((t / 0.5) * 14) / 14 : 1;
    const torn = t > 0.93 ? (t - 0.93) / 0.07 : 0;
    const out = 26 + (whole - 26) * p;
    owl(c, 726, 470, 0.8, { mood: up ? 'glad' : 'sad', t, wings: [0.05, up ? 0.62 + 0.06 * wave(t, 3) : 0.1], lean: up ? 0.03 * wave(t, 3) : 0 });
    c.save();
    c.beginPath();
    c.rect(X - 40, TOP, WIDE + 80, s.foot - TOP);
    c.clip();
    c.translate(0, TOP + out - whole + torn * torn * 560);
    // The paper, its foot cut in teeth.
    let d = `M${X} 0H${X + WIDE}V${whole}`;
    for (let x = X + WIDE; x > X; x -= 20) d += `L${x - 10} ${whole - 11}L${x - 20} ${whole}`;
    shape(c, `${d}Z`, '#f6f3e8');
    let y = 20;
    c.textBaseline = 'middle';
    rows.forEach((r, i) => {
      const h = tall(r, i);
      const mid = y + h / 2;
      y += h;
      c.fillStyle = '#23231f';
      if (r === '-') {
        for (let x = X + 20; x < X + WIDE - 20; x += 13) c.fillRect(x, mid - 1, 7, 2);
        return;
      }
      if (r === '|') {
        for (let x = X + 34, k = 0; x < X + WIDE - 38; k++) {
          const w = 2 + Math.floor(chance(k) * 4);
          c.fillRect(x, mid - 18, w, 36);
          x += w + 2 + Math.floor(chance(k + 70) * 4);
        }
        return;
      }
      if (typeof r === 'string') {
        c.textAlign = 'center';
        fit(c, f.font, i === 0 ? 800 : 600, i === 0 ? 30 : 17, r, WIDE - 40);
        c.fillText(r, X + WIDE / 2, mid);
        return;
      }
      const big = r[0] === 'TOTAL';
      c.font = `${big ? 800 : 500} ${big ? 24 : 16}px ${f.font}`;
      const name = c.measureText(r[0]).width;
      c.textAlign = 'left';
      c.fillText(r[0], X + 20, mid);
      if (big || !r[0]) c.fillStyle = up ? '#3a7d00' : '#d0142b';
      c.textAlign = 'right';
      fit(c, f.font, big ? 800 : 600, big ? 24 : 16, r[1], WIDE - 52 - name);
      c.fillText(r[1], X + WIDE - 20, mid);
    });
    c.restore();
    // What prints it, its light on while it does.
    slab(c, X - 34, TOP - 34, WIDE + 68, 44, 10, '#2a2f36');
    slab(c, X - 34, TOP - 34, WIDE + 68, 14, 7, '#424a55');
    slab(c, X - 10, TOP - 2, WIDE + 20, 7, 3, '#0c0e11');
    disc(c, X + WIDE + 14, TOP - 9, 5, p < 1 && Math.floor(t * 30) % 2 ? '#ffc531' : '#93dc12');
  }, false);
  words(c, f, INK, { room: ROOM, foot: 'none', quip: up ? 'KEEP THIS FOR YOUR RECORDS' : 'THE MARKET THANKS YOU' });
  c.fillStyle = INK.muted;
  c.font = `400 ${f.tall ? 25 : 20}px ${f.font}`;
  c.textAlign = 'left';
  c.fillText('tradoorterminal.com', 64, f.tall ? 1286 : 566);
}

// ----------------------------------------------------------------

export const DESIGNS: readonly Design[] = [
  { id: 'classic', name: 'Classic', ms: 0, pose: 0, draw: classic },
  { id: 'chart', name: 'Chart', ms: 0, pose: 0, draw: chart },
  { id: 'minimal', name: 'Minimal', ms: 0, pose: 0, draw: minimal },
  { id: 'contour', name: 'Contour', ms: 0, pose: 0, draw: contour },
  { id: 'banknote', name: 'Banknote', ms: 0, pose: 0, draw: banknote },
  { id: 'statement', name: 'Statement', ms: 0, pose: 0, draw: statement },
  { id: 'poster', name: 'Poster', ms: 0, pose: 0, draw: poster },
  { id: 'moon', name: 'To the moon', ms: 2400, pose: 0.12, draw: moon },
  { id: 'ride', name: 'Rollercoaster', ms: 2400, pose: 0.3, draw: ride },
  { id: 'kitchen', name: 'Kitchen', ms: 2400, pose: 0.1, draw: kitchen },
  { id: 'rain', name: 'Rain', ms: 2400, pose: 0.44, draw: rain },
  { id: 'arcade', name: 'Arcade', ms: 4000, pose: 0.3, draw: arcade },
  { id: 'receipt', name: 'Receipt', ms: 4000, pose: 0.7, draw: receipt },
];

/** Your own picture behind the words: `x` and `y`, from 0 to 1, are the part of it kept where it is not of the card's shape. None yet, the ground alone. */
export function drawOwn(c: Ctx, f: Face, picture: { of: CanvasImageSource; w: number; h: number } | null, at: { x: number; y: number }): void {
  const [W, H] = sizeOf(f.tall);
  c.fillStyle = '#070907';
  c.fillRect(0, 0, W, H);
  if (picture) {
    const k = Math.max(W / picture.w, H / picture.h);
    c.imageSmoothingQuality = 'high';
    c.drawImage(picture.of, (W - picture.w * k) * at.x, (H - picture.h * k) * at.y, picture.w * k, picture.h * k);
  }
  // Dark enough where the words are for any picture, and hardly where they are not.
  const side = f.tall ? c.createLinearGradient(0, 0, 0, H) : c.createLinearGradient(0, 0, W, 0);
  for (const [at, a] of f.tall ? ([[0, 0.8], [0.38, 0.64], [0.58, 0.08], [1, 0.08]] as const) : ([[0, 0.86], [0.45, 0.62], [0.8, 0.08], [1, 0.08]] as const)) side.addColorStop(at, `rgba(5,8,6,${a})`);
  c.fillStyle = side;
  c.fillRect(0, 0, W, H);
  for (const [from, to] of [[0, 150], [H, H - (f.tall ? 260 : 170)]] as const) {
    const g = c.createLinearGradient(0, from, 0, to);
    g.addColorStop(0, 'rgba(5,8,6,0.72)');
    g.addColorStop(1, 'rgba(5,8,6,0)');
    c.fillStyle = g;
    c.fillRect(0, Math.min(from, to), W, Math.abs(from - to));
  }
  edge(c, f, f.gain ? `${INK.bull}88` : `${INK.bear}88`);
  words(c, f, { ...INK, muted: '#d3dad5' }, { room: 640 });
}
