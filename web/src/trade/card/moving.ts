// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** The page's side of card/gif-worker: a card packed as a PNG, drawn into a GIF, and a GIF of yours read. */
import type { Face } from './face';
import { type Colours, gifOf } from './gif';
import type { Ask, Of, Told } from './gif-worker';

/** A picture behind the words: one frame, or those of a loop `ms` long. */
export interface Picture {
  w: number;
  h: number;
  ms: number;
  frames: CanvasImageSource[];
}

function open() {
  const worker = new Worker(new URL('./gif-worker.ts', import.meta.url), { type: 'module', name: 'tradoor-gif' });
  // Answered in the order asked; `one` more frame done is no answer yet.
  const waiting: ((t: Told) => void)[] = [];
  let one = () => {};
  let dead = false;
  worker.onmessage = ({ data }: MessageEvent<Told>) => (data.kind === 'one' ? one() : waiting.shift()?.(data));
  const end = () => {
    dead = true;
    worker.terminate();
    for (const done of waiting.splice(0)) done({ kind: 'no' });
  };
  worker.onerror = end;
  return {
    ask: <K extends Told['kind']>(kind: K, what: Ask, with_: Transferable[] = []) =>
      new Promise<Extract<Told, { kind: K }>>((done, no) => {
        if (dead) return no(new Error('gone'));
        waiting.push((t) => (t.kind === kind ? done(t as Extract<Told, { kind: K }>) : no(new Error(t.kind))));
        worker.postMessage(what, with_);
      }),
    each: (f: () => void) => void (one = f),
    dead: () => dead,
    end,
  };
}
type Hand = ReturnType<typeof open>;

/** Null for a file that is no GIF, or one its worker could not read. */
export async function readMoving(file: ArrayBuffer): Promise<Picture | null> {
  const worker = open();
  const told = await worker.ask('read', { kind: 'read', file, w: 800, h: 560 }).catch(() => null);
  worker.end();
  return told;
}

/** Kept for the next one: opened as the first card is, so that it is there when a file is wanted. */
let packer: Hand | undefined;
let turn: Promise<unknown> = Promise.resolve();
export const readyPacker = (): Hand => (packer = packer?.dead() === false ? packer : open());
/** A canvas as a PNG. The page's own `toBlob` waits until the page has nothing else to do, and beside a live market it hardly ever has. */
export function pngOf(canvas: HTMLCanvasElement): Promise<Blob | null> {
  const made = (async () => {
    const [is] = await Promise.all([createImageBitmap(canvas), turn]);
    return (await readyPacker().ask('png', { kind: 'png', is }, [is])).file;
  })();
  turn = made.catch(() => {});
  return made.catch(() => new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png')));
}

/** A design drawn small, off the page's thread: a dozen of them would hold up the market. Null where no worker can. */
export async function smallOf(design: string, face: Face, w: number, h: number): Promise<ImageBitmap | null> {
  try {
    const logo = face.logo && (await owlOf(face.logo));
    return (await readyPacker().ask('small', { kind: 'small', design, face: { ...face, logo }, w, h })).is;
  } catch {
    return null;
  }
}

/** How large a GIF is, wide and tall: a photograph's is smaller, as each of its frames is new all over. */
const SIZES = { drawn: [[960, 504], [720, 900]], photo: [[640, 336], [480, 600]] } as const;
/** Workers at one GIF: one alone would keep it waiting, and more would keep the market waiting. */
const HANDS = Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1));

/** What to draw: a design, or your own loop, all of its pictures. */
export type Loop = { design: string } | { pictures: ImageBitmap[]; w: number; h: number; x: number; y: number };

/** Kept while a card is open: starting them takes as long as a third of a GIF does. */
let crew: Hand[] = [];
let picked: { loop: Loop; gain: boolean; tall: boolean; colours: Promise<Colours> } | undefined;
function ready(): Hand[] {
  if (!crew.length || crew.some((x) => x.dead())) {
    endGifs();
    crew = Array.from({ length: HANDS }, open);
  }
  return crew;
}
export function endGifs(): void {
  for (const x of crew.splice(0)) x.end();
  picked = undefined;
}

const size = (loop: Loop, tall: boolean) => SIZES['design' in loop ? 'drawn' : 'photo'][tall ? 1 : 0];
const samplesOf = (n: number) => [0, 0.17, 0.34, 0.5, 0.67, 0.84].map((t) => Math.floor(t * n));
/** Gives a worker what it draws. `wanted`: which of your own loop's pictures it needs. */
async function give(hand: Hand, loop: Loop, face: Face, frames: number, wanted: Iterable<number>): Promise<unknown> {
  // A worker has no picture of an SVG: the owl goes as pixels, more of them than it is drawn with.
  const logo = face.logo && (await owlOf(face.logo));
  const of: Of = 'design' in loop ? loop : { ...loop, pictures: new Map([...wanted].map((i) => [i, loop.pictures[i]!])) };
  const [w, h] = size(loop, face.tall);
  return hand.ask('ready', { kind: 'card', card: { of, face: { ...face, logo, way: null }, w, h, frames } });
}
/** Its colours, from a few of its frames. They are the same whatever the price is, so they are picked once. */
function colours(loop: Loop, face: Face, frames: number): Promise<Colours> {
  if (picked?.loop !== loop || picked.gain !== face.gain || picked.tall !== face.tall) {
    const hand = ready()[0]!;
    const at = samplesOf(frames);
    const mine = { loop, gain: face.gain, tall: face.tall, colours: give(hand, loop, face, frames, new Set(at)).then(async () => (await hand.ask('colours', { kind: 'colours', at })).colours) };
    picked = mine;
    mine.colours.catch(() => picked === mine && (picked = undefined));
  }
  return picked.colours;
}
/** What a GIF of this needs before its first frame, so that a press has only the frames to wait for. */
export function readyGif(loop: Loop, face: Face, frames: number): void {
  colours(loop, face, frames).catch(() => {});
}

/**
 * The card as a GIF: its frames drawn and written by several workers, a run of them each, in colours one of
 * them picked. `told` hears how far it is, from 0 to 1. Null when it failed, or `off` was called.
 */
export async function makeGif(loop: Loop, face: Face, o: { ms: number; frames: number }, told: (part: number) => void, off: AbortSignal): Promise<Blob | null> {
  const n = o.frames;
  // Off is off at once: what they are at is thrown away with them.
  off.addEventListener('abort', endGifs);
  try {
    if (off.aborted) return null;
    const hands = ready().slice(0, n);
    const table = await colours(loop, face, n);
    let done = 0;
    const parts = await Promise.all(
      hands.map(async (hand, k) => {
        const [from, to] = [Math.round((k * n) / hands.length), Math.round(((k + 1) * n) / hands.length)];
        await give(hand, loop, face, n, Array.from({ length: to - from + 1 }, (_, i) => Math.max(0, from - 1 + i)));
        hand.each(() => told(++done / n));
        return (await hand.ask('part', { kind: 'frames', colours: table, from, to, ms: o.ms / n })).part;
      }),
    );
    const [w, h] = size(loop, face.tall);
    return new Blob(gifOf(w, h, table, parts), { type: 'image/gif' });
  } catch {
    return null;
  } finally {
    off.removeEventListener('abort', endGifs);
  }
}

let owl: { of: CanvasImageSource; is: Promise<ImageBitmap> } | undefined;
function owlOf(of: CanvasImageSource): Promise<ImageBitmap> {
  if (owl?.of !== of) {
    const c = document.createElement('canvas');
    [c.width, c.height] = [174, 138];
    c.getContext('2d')!.drawImage(of, 0, 0, 174, 138);
    owl = { of, is: createImageBitmap(c) };
  }
  return owl.is;
}
