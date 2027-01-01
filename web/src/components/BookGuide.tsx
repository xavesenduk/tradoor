// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * How to read an Order Book, for someone who never has: a line for each part
 * the panel shows as it is set up now, beside a small drawing of it, and none
 * for what it does not show.
 */
import { For, onCleanup, onMount, type JSX } from 'solid-js';
import type { Kind, Place } from '../lib/book-layout';
import type { BookSettings } from '../lib/book-settings';
import { tl, tlf } from '../lib/i18n';
import { Icon } from '../lib/icons';

const TALL = 16;
const WIDE = 34;
const BULL = 'var(--bull)';
const BEAR = 'var(--bear)';
/** A few rectangles: from the left, from the top, wide, tall, colour, and how solid. */
const drawn = (...parts: [number, number, number, number, string, number?][]): JSX.Element => (
  <svg width={WIDE} height={TALL} viewBox={`0 0 ${WIDE} ${TALL}`} aria-hidden="true">
    <For each={parts}>{([x, y, w, h, fill, solid]) => <rect x={x} y={y} width={w} height={h} style={{ fill }} opacity={solid ?? 1} />}</For>
  </svg>
);

export default function BookGuide(props: { settings: BookSettings; places: readonly Place[]; dollars: boolean; close(): void }) {
  let box!: HTMLDivElement;
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      props.close();
    };
    addEventListener('keydown', onKey, true);
    onCleanup(() => removeEventListener('keydown', onKey, true));
    box.focus({ preventScroll: true });
  });

  const parts = (): { name: string; say: string; draw: JSX.Element }[] => {
    const s = props.settings;
    const has = (kind: Kind) => props.places.some((p) => p.kind === kind);
    const ago = s.window < 60 ? tlf('{0} seconds', s.window) : s.window === 60 ? tl('1 minute') : tlf('{0} minutes', s.window / 60);
    const text = 'var(--text)';
    const side = s.shape === 'facing';
    const large = s.middle === 'band' || s.middle === 'row';
    return [
      { name: tl('Sellers'), say: tl('Orders waiting to sell. The cheapest is the one nearest the price.'), draw: side ? drawn([17, 1, 17, 4, BEAR, 0.8], [17, 6, 11, 4, BEAR, 0.6], [17, 11, 6, 4, BEAR, 0.4]) : drawn([0, 1, 14, 4, BEAR, 0.4], [0, 6, 22, 4, BEAR, 0.6], [0, 11, 30, 4, BEAR, 0.8]) },
      { name: tl('Buyers'), say: tl('Orders waiting to buy. The highest offer is the one nearest the price.'), draw: side ? drawn([0, 1, 17, 4, BULL, 0.8], [6, 6, 11, 4, BULL, 0.6], [11, 11, 6, 4, BULL, 0.4]) : drawn([0, 1, 30, 4, BULL, 0.8], [0, 6, 22, 4, BULL, 0.6], [0, 11, 14, 4, BULL, 0.4]) },
      ...(s.middle === 'off' ? [] : [{ name: tl('Last price'), say: tl('What it last traded at. The colour says whether that was up or down from the trade before.'), draw: drawn([0, 2, WIDE, 12, BULL]) }]),
      ...(large && s.spark ? [{ name: tl('The small chart'), say: tlf('What was bought, over the line, and sold, under it, in the last {0}: the newest at the right, taller for more. The number is bought less sold.', ago), draw: drawn([0, 8, WIDE, 1, text, 0.3], [2, 4, 4, 4, BULL, 0.5], [2, 9, 4, 2, BEAR, 0.5], [9, 6, 4, 2, BULL, 0.6], [9, 9, 4, 5, BEAR, 0.6], [16, 2, 4, 6, BULL, 0.75], [16, 9, 4, 2, BEAR, 0.75], [23, 5, 4, 3, BULL, 0.9], [23, 9, 4, 3, BEAR, 0.9], [30, 0, 4, 8, BULL], [30, 9, 4, 1, BEAR]) }] : []),
      ...(large && s.gauges
        ? [
            { name: 'IMB', say: `${tl('Imbalance: which side has more waiting.')} ${s.middle === 'row' && s.within > 0 ? `${tlf('Counted within ±{0}% of the price, in money.', s.within)} ${tl('≥ means at least, as some exchanges send only part of their book.')}` : tl('Counted over as many rows of each side as fit on screen. Green 60% means buyers hold 60 of every 100 waiting; red, sellers do.')}`, draw: drawn([0, 6, 22, 4, BULL], [22, 6, 12, 4, BEAR], [21, 3, 2, 10, text]) },
            { name: 'UPD', say: tl('Updates: which side has been growing these last 5 seconds, orders added less those taken or withdrawn. It jumps about.'), draw: drawn([0, 6, 12, 4, BULL], [12, 6, 22, 4, BEAR], [11, 3, 2, 10, text]) },
            { name: 'WGT', say: tl('Weighted: as IMB, but the closer a row is to the price, the more it counts.'), draw: drawn([0, 6, 26, 4, BULL], [26, 6, 8, 4, BEAR], [25, 3, 2, 10, text]) },
          ]
        : []),
      ...(large && !s.gauges
        ? [{ name: tl('Balance'), say: s.within > 0 ? `${tlf('Which side has more waiting within ±{0}% of the price: the longer colour.', s.within)} ${tl('≥ means at least, as some exchanges send only part of their book.')}` : tl('Which side has more waiting, over as many rows of each as fit on screen: the longer colour.'), draw: drawn([0, 6, 22, 4, BULL], [22, 6, 12, 4, BEAR], [21, 3, 2, 10, text]) }]
        : []),
      ...(has('bars') && s.bars !== 'off'
        ? [{ name: tl('Size and its bar'), say: `${tl('How much is waiting at that price: the longer the bar, the more.')}${s.big > 0 ? ` ${tl('The brightest rows hold several times the usual, and the price has to get through all of it to go past.')}` : ''}`, draw: drawn([0, 1, 12, 4, BULL, 0.4], [0, 6, WIDE, 4, BULL], [0, 11, 9, 4, BULL, 0.4]) }]
        : []),
      ...(has('total') ? [{ name: tl('Total'), say: tl('Everything waiting from the price out to that row: about how much it takes to move the price that far.'), draw: drawn([0, 1, 10, 4, BULL, 0.3], [0, 6, 20, 4, BULL, 0.3], [0, 11, WIDE, 4, BULL, 0.3]) }] : []),
      ...(s.ghost ? [{ name: tl('The small mark on a bar'), say: tlf('How long the bar was {0} ago. A bar past its mark has grown; a hollow end is what was taken or withdrawn.', ago), draw: drawn([0, 1, 26, 6, BULL, 0.7], [16, 1, 1, 6, text], [0, 9, 14, 6, BULL, 0.7], [14, 9, 12, 6, BULL, 0.2], [26, 9, 1, 6, text]) }] : []),
      ...(has('wing') || has('traded') ? [{ name: tl('Traded'), say: tlf('What really changed hands at that price in the last {0}: bought in one colour, sold in the other.', ago), draw: drawn([0, 3, 18, 10, BULL, 0.75], [18, 3, 10, 10, BEAR, 0.75]) }] : []),
      ...(s.sums && has('bars') ? [{ name: tl(props.dollars ? 'The $ lines' : 'The lines with a sum'), say: tl('Between the price and the line, that much money is waiting.'), draw: drawn([0, 2, 20, 4, BULL, 0.6], [0, 12, WIDE, 1, text, 0.6], [24, 5, 10, 4, text, 0.8]) }] : []),
      ...(has('cell') ? [{ name: tl('A column for each exchange'), say: tl('The same prices on every exchange: the longer the line under a number, the larger it is there. Point at an exchange to see its part of the book.'), draw: drawn([4, 12, 6, 2, BULL], [12, 12, 10, 2, BULL], [24, 12, 10, 2, BULL], [5, 4, 5, 4, text, 0.6], [15, 4, 7, 4, text, 0.6], [27, 4, 7, 4, text, 0.6]) }] : []),
      ...(has('strip') ? [{ name: tl('The map on the right'), say: tlf('The book much farther out, to ±{0}%, with the largest orders named by their price. The lit part is what the rows show.', s.strip), draw: drawn([10, 0, 9, 2, BEAR, 0.6], [10, 3, 16, 2, BEAR, 0.6], [10, 7, 24, 1, text], [10, 10, 14, 2, BULL, 0.6], [10, 13, 8, 2, BULL, 0.6]) }] : []),
      ...(s.hover && matchMedia('(hover: hover)').matches ? [{ name: tl('Point at a row'), say: tl('How far it is from the price, everything waiting up to it and what that is worth, and the average price of taking it all.'), draw: drawn([0, 6, WIDE, 4, text, 0.25], [2, 1, 30, 4, BULL, 0.9], [18, 7, 5, 8, text]) }] : []),
    ];
  };

  return (
    <div class="book-guide" ref={box} tabIndex={-1} role="dialog" aria-label={tl('How to read this')}>
      <header>
        <span>{tl('How to read this')}</span>
        <button class="x" aria-label={tl('Close')} onClick={() => props.close()}>
          <Icon name="close" size={12} />
        </button>
      </header>
      <div class="all">
        <For each={parts()}>
          {(p) => (
            <section>
              <i>{p.draw}</i>
              <b>{p.name}</b>
              <p>{p.say}</p>
            </section>
          )}
        </For>
      </div>
      <p class="note">{tl('Waiting orders can be withdrawn at any moment: it is a picture of now, not a promise of what comes next.')}</p>
    </div>
  );
}
