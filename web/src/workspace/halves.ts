// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A phone's two halves, one over the other: which panels they show, and what
 * picking one does. One of them is always a chart, for the bottom bar to act
 * on. No page here: MobileShell draws them.
 */
import type { PanelType } from './model';

export type Halves = readonly [top: string, bottom: string];
type Panels = Readonly<Record<string, { id: string; type: PanelType } | undefined>>;

const isChart = (panels: Panels, id: string): boolean => panels[id]?.type === 'chart';

/** The two kept (`top,bottom`), a chart in place of one that is gone; null when one panel is all there is to show. */
export function halvesOf(kept: string | null, panels: Panels): Halves | null {
  if (!kept) return null;
  const [a = '', b = ''] = kept.split(',');
  const spare = (not?: string) => Object.values(panels).find((p) => p?.type === 'chart' && p.id !== not)?.id;
  let bottom = panels[b] && b !== a ? b : undefined;
  const top = panels[a] ? a : spare(bottom);
  if (!top) return null;
  if (!bottom || !(isChart(panels, top) || isChart(panels, bottom))) bottom = spare(top);
  return bottom ? [top, bottom] : null;
}

/**
 * A panel picked for one half. The one in the other half changes places with
 * it; one that would leave no chart sends this half's chart to the other.
 */
export function pickHalf(now: Halves, at: 0 | 1, id: string, panels: Panels): Halves {
  const here = now[at];
  let other = now[at === 0 ? 1 : 0];
  if (id === other || !(isChart(panels, id) || isChart(panels, other))) other = here;
  return id === here ? now : at === 0 ? [id, other] : [other, id];
}

/** What the chart and the panel in the other half each show. */
export interface Tickers {
  chart: string;
  panel: string;
  chartMarket: string;
  panelMarket: string;
}

/** Who goes to whose ticker: the chart to the panel's when a coin was just picked there, else the panel to the chart's. */
export function follows(now: Tickers, was: Tickers | null | undefined): 'chart' | 'panel' | null {
  if (now.chartMarket === now.panelMarket) return null;
  const same = was?.chart === now.chart && was.panel === now.panel;
  return same && was.chartMarket === now.chartMarket && was.panelMarket !== now.panelMarket ? 'chart' : 'panel';
}

/** The least a half is dragged to, px: its toolbar and a few rows. */
const LEAST = 96;

/** A share dragged near the middle holds there while the finger is about it: half and half, found without looking. */
export const holdMiddle = (share: number): number => (Math.abs(share - 0.5) < 0.02 ? 0.5 : share);

/** The top half's share of a stack this tall, held to what leaves both of them usable, and to the middle when near it. */
export function shareAt(y: number, height: number): number {
  const least = Math.min(0.4, LEAST / Math.max(1, height));
  const share = Math.min(1 - least, Math.max(least, y / Math.max(1, height)));
  return Math.round(holdMiddle(share) * 1000) / 1000;
}

/** The share kept, or half and half. */
export const keptShare = (v: string | null): number => ((n) => (n >= 0.1 && n <= 0.9 ? n : 0.5))(Number(v ?? 0.5));
