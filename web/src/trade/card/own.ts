// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Pictures of your own for the share card, kept in this browser's database (IndexedDB) and sent nowhere.
 * Where the browser keeps none, as a private window may not, they last as long as the page.
 */
import { readGif } from './gif-read';
import { readMoving, type Picture } from './moving';

export interface Own {
  id: string;
  type: string;
  file: ArrayBuffer;
  /** A small picture of it for its tile, as a data URL. */
  thumb: string;
  /** The part of it kept where it is not of the card's shape, each from 0 to 1. */
  x: number;
  y: number;
}

export const MOST_OWN = 8;
export const MOST_MB = 25;
/** What a still picture must cover: the wide card's width and the tall one's height. */
const MOST_DRAWN = [1200, 1350] as const;

let opened: Promise<IDBDatabase | null> | null = null;
const open = (): Promise<IDBDatabase | null> =>
  (opened ??= new Promise((done) => {
    try {
      const req = indexedDB.open('tradoor-card', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('own', { keyPath: 'id' });
      req.onsuccess = () => done(req.result);
      req.onerror = req.onblocked = () => done(null);
    } catch {
      done(null);
    }
  }));
async function change(run: (store: IDBObjectStore) => void): Promise<void> {
  const db = await open();
  try {
    if (db) run(db.transaction('own', 'readwrite').objectStore('own'));
  } catch {
    // Full or closed: it still stands on the card till the page goes.
  }
}

let list: Promise<Own[]> | undefined;
/** Those kept, oldest first; read once, and held for the page's life. */
export const ownPictures = (): Promise<Own[]> =>
  (list ??= open().then(
    (db) =>
      new Promise<Own[]>((done) => {
        if (!db) return done([]);
        const req = db.transaction('own').objectStore('own').getAll();
        req.onsuccess = () => done(req.result as Own[]);
        req.onerror = () => done([]);
      }),
  ));
export async function keepOwn(o: Own): Promise<Own[]> {
  const all = await ownPictures();
  const next = all.some((p) => p.id === o.id) ? all.map((p) => (p.id === o.id ? o : p)) : [...all, o];
  list = Promise.resolve(next);
  void change((s) => s.put(o));
  return next;
}
export async function dropOwn(id: string): Promise<Own[]> {
  const next = (await ownPictures()).filter((p) => p.id !== id);
  list = Promise.resolve(next);
  pictures.delete(id);
  void change((s) => s.delete(id));
  return next;
}

/** A file as the browser draws it, turned the way a camera held it; null where it cannot. */
async function drawn(file: Blob): Promise<HTMLImageElement | null> {
  const img = new Image();
  const url = URL.createObjectURL(file);
  img.src = url;
  try {
    await img.decode();
    return img.naturalWidth && img.naturalHeight ? img : null;
  } catch {
    return null;
  } finally {
    // Decoded, it is in hand.
    URL.revokeObjectURL(url);
  }
}
/** As much of a picture as covers `w` × `h`, over the card's black. */
function cover(img: HTMLImageElement, w: number, h: number, whole: boolean): HTMLCanvasElement {
  const k = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const scale = whole ? Math.min(1, k) : k;
  const c = document.createElement('canvas');
  [c.width, c.height] = whole ? [Math.round(img.naturalWidth * scale), Math.round(img.naturalHeight * scale)] : [w, h];
  const on = c.getContext('2d')!;
  on.imageSmoothingQuality = 'high';
  on.fillStyle = '#070907';
  on.fillRect(0, 0, c.width, c.height);
  const [iw, ih] = [img.naturalWidth * scale, img.naturalHeight * scale];
  on.drawImage(img, (c.width - iw) / 2, (c.height - ih) / 2, iw, ih);
  return c;
}

/**
 * A file made one of yours; null for one this browser cannot draw. A GIF is kept as it is. A still
 * picture is kept no larger than the card needs, which also leaves out what a camera writes beside it,
 * such as where it was taken.
 */
export async function takeIn(file: File): Promise<Own | null> {
  const img = await drawn(file);
  if (!img) return null;
  let bytes = await file.arrayBuffer();
  let type = 'image/gif';
  if ((readGif(new Uint8Array(bytes))?.times.length ?? 0) < 2) {
    type = 'image/jpeg';
    const still = await new Promise<Blob | null>((done) => cover(img, ...MOST_DRAWN, true).toBlob(done, type, 0.92));
    if (!still) return null;
    bytes = await still.arrayBuffer();
  }
  return { id: `own-${Date.now()}`, type, file: bytes, thumb: cover(img, 224, 118, false).toDataURL('image/jpeg', 0.8), x: 0.5, y: 0.5 };
}

const pictures = new Map<string, Promise<Picture | null>>();
/** What a picture of yours is drawn with. The last one read is held, so the card opens on it at once. */
export function pictureOf(o: Own): Promise<Picture | null> {
  let p = pictures.get(o.id);
  if (!p) {
    const still = async (): Promise<Picture | null> => {
      const img = await drawn(new Blob([o.file], { type: o.type }));
      return img && { w: img.naturalWidth, h: img.naturalHeight, ms: 0, frames: [img] };
    };
    p = o.type === 'image/gif' ? readMoving(o.file.slice(0)).then((m) => m ?? still()) : still();
    pictures.clear();
    pictures.set(o.id, p);
  }
  return p;
}
