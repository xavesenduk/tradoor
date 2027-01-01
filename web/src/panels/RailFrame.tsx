// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * What the page knows of the drawing tools before they have come: whether their rail is shown and on which side,
 * which are starred, and how one is picked. The rail itself (DrawingRail.tsx), its tools and their icons are a file
 * of their own, which the page fetches beside its first: the rail's place is kept for it, so no chart moves.
 */
import { createSignal, Show, Suspense } from 'solid-js';
import { armedTool, setArmedTool, type ChartController } from '../app/ui';
import { tl } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { withKey } from '../lib/keys';
import { lazy } from '../lib/lazy';
import { readJson, readPref, writePref } from '../lib/prefs';

const tools = () => import('./DrawingRail');
const Rail = lazy(() => tools().then((m) => ({ default: m.Rail })));
/** A wide screen's starred tools over the chart; a phone's in its bottom bar. */
export const FavBar = lazy(() => tools().then((m) => ({ default: m.FavBar })));
export const DrawFavs = lazy(() => tools().then((m) => ({ default: m.DrawFavs })));

/** The starred tools, and whether they sit over the chart for one tap. */
const savedFavs = readJson('drawFavs');
export const [drawFavs, setDrawFavs] = createSignal<string[]>(Array.isArray(savedFavs) ? savedFavs : ['trendline', 'horizontal', 'rect']);
export const [favsOnChart, setFavsOnChart] = createSignal(readPref('drawFavsOnChart') !== '0');

/** What an armed tool's clicks are for, out of its title: known once the tools have come. */
export const [hintOf, setHintOf] = createSignal<(kind: string) => string>(() => '');

/** The one group whose list is open, and where. */
export const [flyout, setFlyout] = createSignal<{ rail: object; group: string; x: number; y: number } | null>(null);

/** The rail is put away from its right-click menu; the strip left in its place brings it back. */
export const [railHidden, setRailHidden] = createSignal(readPref('railHidden') === '1');
export const hideRail = (hide: boolean) => {
  setRailHidden(hide);
  writePref('railHidden', hide ? '1' : '0');
  setFlyout(null);
};
/** Down the right instead of the left, from the same menu: its lists then open to its left. */
export const [railRight, setRailRight] = createSignal(readPref('railRight') === '1');

/** A tool picked: armed, or put down where it is the one armed. An emoji and a picture are chosen first (components/Stamps.tsx). */
export const pickTool = (kind: string, target?: ChartController): void => {
  if (armedTool() === kind) setArmedTool('');
  else if (kind === 'emoji' || kind === 'image') void import('../components/Stamps').then((m) => m.choose(kind, target));
  else setArmedTool(kind);
};

/** `target`: the chart the undo, delete and clear act on — its own, or the one in use. */
export function DrawingRail(props: { target: () => ChartController | undefined }) {
  return (
    <Show
      when={railHidden()}
      fallback={
        <Suspense fallback={<div class="rail" classList={{ right: railRight() }} />}>
          <Rail target={props.target} />
        </Suspense>
      }
    >
      <button class="rail-show" classList={{ right: railRight() }} aria-label={tl('Show drawing tools')} data-tip={withKey(tl('Show drawing tools (Alt+D)'), 'rail')} onClick={() => hideRail(false)}>
        <Icon name="chevron" size={10} />
      </button>
    </Show>
  );
}
