// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A position, or a trade closed, as a picture to share: the coin, which way and how levered, its
 * return in large figures, the money (or not), its entry and mark (or exit), the exchange with its
 * mark, and the day. In a design picked under it (trade/card/designs), or over a picture of your own;
 * wide, or tall for a phone.
 * Copied to the clipboard, or saved as a PNG or, where it moves, a GIF: made in this browser.
 *
 * It opens at once: its code and its artwork are read before it is asked for, a price that moves
 * draws it again once a second at most, and a file is made of it only when one is wanted.
 */
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack } from 'solid-js';
import { idle } from '../app/ui';
import { readJson, writePref } from '../lib/prefs';
import { copyPicture, savePicture } from '../lib/save-picture';
import type { ExchangeMark } from '../lib/exchange-marks';
import { tl, tlf } from '../lib/i18n';
import { toast } from '../lib/toasts';
import { DESIGNS, drawOwn, type Design } from './card/designs';
import { type Ctx, type Face, sizeOf, type Way } from './card/face';
import { endGifs, type Loop, makeGif, type Picture, pngOf, readyGif, smallOf } from './card/moving';
import { forget, themed } from './card/plain';
import { dropOwn, keepOwn, MOST_MB, MOST_OWN, type Own, ownPictures, pictureOf, takeIn } from './card/own';
import { faceOf, type Shot } from './card/shot';
import { wayOf } from './card/way-store';

/** The ticks, the design and the shape as last left, in this browser. */
const KEPT = 'pnlCard';
const kept = () => readJson(KEPT) as { money?: unknown; prices?: unknown; design?: unknown; tall?: unknown } | null;
/** Wide until it is asked to be tall. */
const tallAtFirst = (): boolean => kept()?.tall === true;

// ---- its artwork, read once for the page, as this code comes in
const [logo, setLogo] = createSignal<HTMLImageElement | null>(null);
const [marks, setMarks] = createSignal<Record<string, ExchangeMark>>({});
const [own, setOwn] = createSignal<Own[]>();
const pageFont = () => getComputedStyle(document.body).fontFamily || 'monospace';
const owl = new Image();
owl.onload = () => {
  setLogo(owl);
  // Drawn once out of sight: the first card of all has the letters, the date's words and the owl worked out, which is most of its time.
  idle(() => {
    const c = document.createElement('canvas');
    const tall = tallAtFirst();
    [c.width, c.height] = sizeOf(tall);
    const f = faceOf({ coin: 'BTC', long: true, leverage: 1, pct: 0, pnl: 0, entry: 1, last: 1, closed: false, venue: 'paper' }, { money: true, prices: true, tall }, { logo: owl, mark: null, way: null, ink: themed(), font: pageFont() });
    (DESIGNS.find((d) => d.id === kept()?.design) ?? DESIGNS[0]!).draw(c.getContext('2d')!, f, 0);
  });
};
owl.src = '/mark.svg';
import('../lib/exchange-marks').then((m) => setMarks(m.MARKS), () => {});
void ownPictures().then((all) => {
  setOwn(all);
  const last = all.find((o) => o.id === kept()?.design);
  if (last) void pictureOf(last);
});

/** How far apart the frames are drawn: on the screen, and in a GIF. */
const [SCREEN_MS, GIF_MS] = [50, 60];
/** A design's small picture, wide and tall. */
const THUMB = { wide: { w: 224, h: 118 }, tall: { w: 176, h: 220 } };

/** The card as it is drawn now: standing still, or a loop `ms` long. */
interface Look {
  ms: number;
  pose: number;
  /** Frames in its GIF, and what they are of; null where it stands still. */
  frames: number;
  loop: Loop | null;
  draw(c: Ctx, f: Face, t: number): void;
}

/** `market`: the one it was traded on, as the catalog names it, for its prices of then; null where there is none. */
export function PnlCard(props: { shot: Shot; market?: () => Promise<string | null>; onClose: () => void }) {
  let canvas!: HTMLCanvasElement;
  let picker!: HTMLInputElement;
  let dialog!: HTMLDivElement;
  // The money is off until it is ticked; both ticks are kept as they change, picture saved or not.
  const [money, setMoney] = createSignal(kept()?.money === true);
  const [prices, setPrices] = createSignal(kept()?.prices !== false);
  const [design, setDesign] = createSignal(String(kept()?.design ?? 'classic'));
  const [tall, setTall] = createSignal(tallAtFirst());
  const keep = () => writePref(KEPT, JSON.stringify({ money: money(), prices: prices(), design: design(), tall: tall() }));
  const pick = (id: string) => (setDesign(id), keep());

  // A position's price moves many times a second: the card follows it once in one.
  const [shot, setShot] = createSignal(untrack(() => props.shot), { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const follow = setInterval(() => setShot(props.shot), 1000);
  onCleanup(() => clearInterval(follow));

  const font = pageFont();
  const [way, setWay] = createSignal<Way | null>(null);
  const face = createMemo(() => faceOf(shot(), { money: money(), prices: prices(), tall: tall() }, { logo: logo(), mark: marks()[shot().venue] ?? null, way: way(), font, ink: themed() }));
  // Asked of the exchange once the card is up: it does not wait for it.
  let open = true;
  onCleanup(() => (open = false));
  onMount(() =>
    idle(async () => {
      const market = open ? await props.market?.().catch(() => null) : null;
      const is = market && open ? await wayOf(untrack(shot), market).catch(() => null) : null;
      if (is && open) setWay(is);
    }),
  );

  // ---- the design, or a picture of your own
  const mine = createMemo(() => own()?.find((o) => o.id === design()));
  /** The one that is on: the plain one where what was last on is no more. */
  const shown = () => mine()?.id ?? DESIGNS.find((d) => d.id === design())?.id ?? 'classic';
  const [picture, setPicture] = createSignal<{ of: string; is: Picture } | null>(null);
  createEffect(
    on(
      () => mine()?.id,
      (id) => {
        const o = untrack(mine);
        if (!id || !o || picture()?.of === id) return;
        // Its small picture stands in while the whole of it is read.
        const small = new Image();
        small.onload = () => picture()?.of !== id && mine()?.id === id && setPicture({ of: id, is: { ...THUMB.wide, ms: 0, frames: [small] } });
        small.src = o.thumb;
        void pictureOf(o).then((is) => is && mine()?.id === id && setPicture({ of: id, is }));
      },
    ),
  );
  const look = createMemo((): Look => {
    const o = mine();
    const p = picture();
    if (o) {
      const is = p?.of === o.id ? p.is : null;
      const n = is?.frames.length ?? 0;
      return { ms: is?.ms ?? 0, pose: 0, frames: n, loop: is?.ms ? { pictures: is.frames as ImageBitmap[], w: is.w, h: is.h, x: o.x, y: o.y } : null, draw: (c, f, t) => drawOwn(c, f, is && { of: is.frames[Math.min(n - 1, Math.floor(t * n + 1e-6))]!, w: is.w, h: is.h }, o) };
    }
    const d: Design = DESIGNS.find((e) => e.id === shown())!;
    return { ...d, frames: Math.round(d.ms / GIF_MS), loop: d.ms ? { design: d.id } : null, draw: (c, f, t) => d.draw(c, f, t) };
  });
  const moves = () => look().ms > 0;

  // ---- on the screen
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const began = performance.now();
  createEffect(() => {
    const [c, l, f] = [canvas.getContext('2d')!, look(), face()];
    const [w, h] = sizeOf(f.tall);
    if (canvas.width !== w) [canvas.width, canvas.height] = [w, h];
    let frame = 0;
    let due = 0;
    const paint = (now: number) => {
      if (l.ms && !still) frame = requestAnimationFrame(paint);
      if (now < due) return;
      l.draw(c, f, l.ms && !still ? (l.pose + Math.max(0, now - began) / l.ms) % 1 : l.pose);
      // Where drawing it is slow, less often: never more than a fifth of the page's time.
      due = now + Math.max(SCREEN_MS, (performance.now() - now) * 5) - 4;
    };
    paint(performance.now());
    onCleanup(() => cancelAnimationFrame(frame));
  });

  // ---- as a file
  let made: { l: Look; f: Face; file: Promise<Blob | null> } | undefined;
  /** Its picture. Begun as the pointer comes to the buttons, or as one goes down, so it is in hand at the press: a phone's share sheet and clipboard are only given then. */
  const file = (): Promise<Blob | null> => {
    const [l, f] = [look(), face()];
    if (made?.l !== l || made.f !== f) {
      const c = document.createElement('canvas');
      [c.width, c.height] = sizeOf(f.tall);
      l.draw(c.getContext('2d')!, f, l.pose);
      made = { l, f, file: pngOf(c) };
    }
    return made.file;
  };
  const name = (kind: string) => `tradoor ${shot().coin} ${shot().long ? 'long' : 'short'}.${kind}`;
  const save = async () => {
    const b = await file();
    if (b) savePicture(b, name('png'));
  };
  /** The pointer is over the buttons: the picture is kept as the card is, price by price, until it leaves. */
  const [near, setNear] = createSignal(false);
  createEffect(() => {
    look();
    face();
    if (near()) void untrack(file);
  });

  /** The GIF last begun: as the pointer comes to its button, and asked for by a press, now or later. */
  let gif: { l: Look; f: Face; at: number; off: AbortController; file: Promise<Blob | null> } | undefined;
  const [part, setPart] = createSignal(0);
  onCleanup(() => {
    gif?.off.abort();
    endGifs();
    forget();
  });
  // What it needs before its first frame is made ready once a moving design has stood a moment: at the buttons it would hold up a copy.
  createEffect(() => {
    const { loop, frames } = look();
    tall();
    if (!loop) return;
    const wait = setTimeout(() => readyGif(loop, untrack(face), frames), 500);
    onCleanup(() => clearTimeout(wait));
  });
  /** One begun this long ago is still the card's: its price has moved on by a second or two. */
  const RECENT = 2500;
  const begin = (): Promise<Blob | null> => {
    const [l, f] = [look(), face()];
    if (gif && gif.l === l && (gif.f === f || (f.day === gif.f.day && f.tall === gif.f.tall && f.gain === gif.f.gain && !f.money === !gif.f.money && !f.prices === !gif.f.prices && performance.now() - gif.at < RECENT))) return gif.file;
    gif?.off.abort();
    setPart(0);
    const off = new AbortController();
    const mine = { l, f, at: performance.now(), off, file: makeGif(l.loop!, f, l, (p) => gif === mine && setPart(p), off.signal) };
    gif = mine;
    // One that failed is not kept: the next press tries again.
    void mine.file.then((b) => !b && gif === mine && (gif = undefined));
    return mine.file;
  };
  const [saving, setSaving] = createSignal(false);
  const saveGif = async () => {
    const as = name('gif');
    setSaving(true);
    const b = await begin();
    setSaving(false);
    if (b) savePicture(b, as);
    else if (open) toast({ tone: 'warn', title: 'Not saved', body: 'This browser could not make the GIF: save the PNG instead' });
  };

  // ---- pictures of your own
  const add = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > MOST_MB * 1_048_576) return toast({ tone: 'warn', title: 'Too large', body: tlf('A picture may be {0} MB at most', MOST_MB) });
    const o = await takeIn(f).catch(() => null);
    if (!o) return toast({ tone: 'warn', title: 'Not a picture', body: 'This browser cannot draw that file: use a GIF, PNG, JPEG or WebP' });
    setOwn(await keepOwn(o));
    pick(o.id);
  };
  const drop = async (id: string) => {
    setOwn(await dropOwn(id));
    pick('classic');
  };
  /** Pulled along where it is larger than the card. */
  const pull = (e: PointerEvent) => {
    const [o, p] = [mine(), picture()];
    if (!o || p?.of !== o.id || e.button) return;
    const [W, H] = sizeOf(tall());
    const k = Math.max(W / p.is.w, H / p.is.h);
    const px = W / canvas.clientWidth;
    const [spareX, spareY] = [p.is.w * k - W, p.is.h * k - H];
    const to = (from: number, moved: number, spare: number) => (spare > 1 ? Math.min(1, Math.max(0, from - (moved * px) / spare)) : from);
    canvas.setPointerCapture(e.pointerId);
    let now = o;
    canvas.onpointermove = (m) => {
      now = { ...o, x: to(o.x, m.clientX - e.clientX, spareX), y: to(o.y, m.clientY - e.clientY, spareY) };
      setOwn((all) => all?.map((q) => (q.id === o.id ? now : q)));
    };
    canvas.onpointerup = canvas.onpointercancel = () => {
      canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
      if (now !== o) void keepOwn(now);
    };
  };

  // ---- the designs, each drawn small
  const small = new Map<string, HTMLCanvasElement>();
  const left: Design[] = [];
  let going = false;
  const again = async (these: readonly Design[]) => {
    left.push(...these.filter((d) => !left.includes(d)));
    if (going) return;
    going = true;
    for (let d = left.shift(); d && open; d = left.shift()) {
      const f = untrack(face);
      const { w, h } = f.tall ? THUMB.tall : THUMB.wide;
      const is = await smallOf(d.id, f, w, h);
      if (!open) return;
      // Turned to the other shape while it was drawn: drawn again.
      if (f.tall !== untrack(tall)) {
        if (!left.includes(d)) left.push(d);
        is?.close();
        continue;
      }
      const on = small.get(d.id)!;
      if (on.width !== w) [on.width, on.height] = [w, h];
      const c = on.getContext('2d')!;
      const k = w / sizeOf(f.tall)[0];
      c.setTransform(is ? 1 : k, 0, 0, is ? 1 : k, 0, 0);
      if (is) c.drawImage(is, 0, 0);
      else d.draw(c, f, d.pose);
      is?.close();
    }
    going = false;
  };
  createEffect(on(() => [face().gain, face().logo, face().mark, face().tall], () => void again(DESIGNS)));
  // The price's own way comes later, and one design draws it.
  createEffect(on(() => face().way, (way) => way && void again(DESIGNS.filter((d) => d.id === 'chart')), { defer: true }));
  onMount(() => dialog.focus({ preventScroll: true }));
  // On a phone the designs are one row to pull along: the one that is on is brought into it.
  createEffect(on(shown, () => queueMicrotask(() => dialog.querySelector('.om-card-designs [aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))));

  return (
    // The card is drawn from a row of a table, and a click on it would reach that row, which shows its coin on the chart.
    <div class="backdrop" onPointerDown={() => props.onClose()} onClick={(e) => e.stopPropagation()}>
      <div ref={dialog} class="dialog om-card" classList={{ tall: tall() }} onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === 'Escape' && props.onClose()} tabIndex={-1}>
        <header>
          <span class="title caps">{props.shot.closed ? tl('Share the trade') : tl('Share the position')}</span>
          <span class="spacer" />
          <span class="dim">{mine() ? tl('Drag the picture to move it') : tl('Your address is never on it')}</span>
          <button class="x" onClick={() => props.onClose()}>
            esc ✕
          </button>
        </header>
        <canvas ref={canvas} classList={{ own: !!mine() }} onPointerDown={pull} />
        <div class="om-card-designs" role="group" aria-label={tl('Design')}>
          <For each={DESIGNS}>
            {(d) => (
              <button class="om-card-design" aria-pressed={shown() === d.id} onClick={() => pick(d.id)}>
                <canvas ref={(el) => small.set(d.id, el)} width={THUMB.wide.w} height={THUMB.wide.h} />
                <span>{tl(d.name)}</span>
              </button>
            )}
          </For>
          <For each={own()?.map((o) => o.id)}>
            {(id) => (
              <span class="om-card-own">
                <button class="om-card-design" aria-pressed={shown() === id} onClick={() => pick(id)}>
                  <img src={own()!.find((o) => o.id === id)?.thumb} alt="" />
                  <span>{tl('Yours')}</span>
                </button>
                <button class="om-card-drop" aria-label={tl('Remove this picture')} data-tip="Remove this picture" onClick={() => void drop(id)}>
                  ✕
                </button>
              </span>
            )}
          </For>
          <Show when={(own()?.length ?? 0) < MOST_OWN}>
            <button class="om-card-design" data-tip="A picture or GIF of your own behind the figures. It stays in this browser" onClick={() => picker.click()}>
              <span class="om-card-add">+</span>
              <span>{tl('Add yours')}</span>
            </button>
          </Show>
          <input ref={picker} type="file" accept="image/gif,image/png,image/jpeg,image/webp,image/avif" hidden onChange={(e) => (void add(e.currentTarget.files?.[0]), (e.currentTarget.value = ''))} />
        </div>
        <footer>
          <span class="om-card-opts">
            <span class="om-seg" role="group" aria-label={tl('Shape')}>
              <For each={[false, true]}>
                {(is) => (
                  <button classList={{ on: tall() === is }} aria-pressed={tall() === is} data-tip={is ? 'Tall, to fill a phone' : 'Wide, as a post shows it whole'} onClick={() => (setTall(is), keep())}>
                    <i classList={{ tall: is }} />
                    {tl(is ? 'Mobile' : 'Wide')}
                  </button>
                )}
              </For>
            </span>
            <label class="om-check">
              <input type="checkbox" checked={money()} onChange={(e) => (setMoney(e.currentTarget.checked), keep())} /> {tl('The money')}
            </label>
            <label class="om-check">
              <input type="checkbox" checked={prices()} onChange={(e) => (setPrices(e.currentTarget.checked), keep())} /> {props.shot.closed ? tl('Entry and exit') : tl('Entry and mark')}
            </label>
          </span>
          <span class="om-card-acts" onPointerEnter={() => setNear(true)} onPointerLeave={() => setNear(false)} onFocusIn={() => setNear(true)} onFocusOut={() => setNear(false)}>
            <button class="dbtn" data-tip={moves() ? 'As a still picture: no browser copies a GIF' : undefined} onPointerDown={() => void file()} onClick={() => copyPicture(file())}>
              {tl('Copy')}
            </button>
            <button class="dbtn" onPointerDown={() => void file()} onClick={() => void save()}>
              {tl('Save PNG')}
            </button>
            <Show when={moves()}>
              <button class="dbtn primary" disabled={saving()} onPointerEnter={() => !saving() && void begin()} onPointerDown={() => !saving() && void begin()} onClick={() => void saveGif()}>
                {saving() ? tlf('Making… {0}%', Math.round(part() * 100)) : tl('Save GIF')}
              </button>
            </Show>
          </span>
        </footer>
      </div>
    </div>
  );
}
