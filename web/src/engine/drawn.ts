// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The drawings the engine leaves to the page, one file fetched with the first of them (worker.ts): figures, whose
 * lines it draws itself (figures.ts), and what stands on a layer of its own (stickers.ts).
 */
import { keeping, KINDS } from './figures';
import type { ToWorker } from './protocol';
import { hear, isSticker, paintStickers, place } from './stickers';

const scope = self as unknown as { tradoorFigure: (kind: number, v: Float64Array) => ArrayLike<number>; tradoorStickers: typeof paintStickers; addEventListener(type: 'message', f: (e: MessageEvent<ToWorker>) => void): void };

const figure = keeping();
scope.tradoorFigure = (number, v) => {
  const kind = KINDS[number]!;
  if (!isSticker(kind)) return figure(kind, v);
  place(kind, v);
  return [];
};
scope.tradoorStickers = paintStickers;
scope.addEventListener('message', (e) => hear(e.data));
