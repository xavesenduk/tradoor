// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** What the two dialogs that share a picture have in common: the frame about it, a row of choices, and pictures read in. */
import { type JSX } from 'solid-js';
import { tl } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { HIGH, WIDE } from './share-draw';

export function image(src: string): Promise<HTMLImageElement | null> {
  return new Promise((done) => {
    const img = new Image();
    img.onload = () => done(img);
    img.onerror = () => done(null);
    img.src = src;
  });
}
export const owlPicture = (): Promise<HTMLImageElement | null> => image('/mark.svg');
/** A setup's own sketch, drawn in `el`, as a picture; null for one that has none. */
export function sketchPicture(el: HTMLElement): Promise<HTMLImageElement | null> {
  const svg = el.querySelector('svg[viewBox="0 0 60 36"]')?.cloneNode(true) as SVGElement | undefined;
  if (!svg) return Promise.resolve(null);
  for (const [k, v] of [['xmlns', 'http://www.w3.org/2000/svg'], ['width', '180'], ['height', '108'], ['color', getComputedStyle(el).color]] as const) svg.setAttribute(k, v);
  return image(`data:image/svg+xml,${encodeURIComponent(svg.outerHTML)}`);
}
/** A canvas as the file of it. */
export const fileOf = (canvas: HTMLCanvasElement): Promise<Blob | null> => new Promise((done) => canvas.toBlob(done, 'image/png'));

export const PickRow = (props: { name: string; children: JSX.Element }) => (
  <div>
    <span>{tl(props.name)}</span>
    {props.children}
  </div>
);

export function ShareBox(props: { says: string; canvas: (el: HTMLCanvasElement) => void; picks: JSX.Element; buttons: JSX.Element; children?: JSX.Element; onClose: () => void }) {
  return (
    <div class="backdrop" onPointerDown={() => props.onClose()}>
      <div class="dialog jy-share" role="dialog" aria-modal="true" aria-label={tl('Share as a picture')} onPointerDown={(e) => e.stopPropagation()}>
        <header>
          <h2>
            <span>{tl('Share as a picture')}</span>
          </h2>
          <button class="iconbtn" aria-label={tl('Close')} onClick={() => props.onClose()}>
            <Icon name="close" size={15} />
          </button>
        </header>
        <canvas ref={props.canvas} width={WIDE} height={HIGH} role="img" aria-label={props.says} />
        <div class="picks">{props.picks}</div>
        <footer>{props.buttons}</footer>
        {props.children}
      </div>
    </div>
  );
}
