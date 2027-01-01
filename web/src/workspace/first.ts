// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * What a first visit opens, kept apart from the Layouts menu's presets so the
 * page starts without them: two desktops, "Trading" laid out as Trading &
 * Order Book, then "Main" as Classic.
 */
import { DEFAULT_MARKET } from '../lib/markets';
import { bareChart, defaultWorkspace, newPanel, tabsFor, uid, type ChartPanelState, type LayoutNode, type WorkspaceDoc } from './model';

const split = (dir: 'row' | 'column', sizes: number[], children: LayoutNode[]): LayoutNode => ({ kind: 'split', id: uid('split'), dir, sizes, children });

/**
 * Trading & Order Book's panels: an hourly chart with the week's VWAP, its key
 * levels, where liquidations wait and Stoch RSI, a footprint and TPO in tabs
 * behind it, beside the Order Book, over the positions; the order ticket over
 * the watchlist. All on the green link.
 */
export function tradingBook(): Pick<WorkspaceDoc, 'root' | 'panels'> {
  const at = { link: 'green' as const, market: DEFAULT_MARKET, timeframe: '1h' };
  const chart: ChartPanelState = {
    ...bareChart(at),
    studies: 'stochrsi:14:14:3:3,vwap:1:1:0:0,keylevels,liqmap:1:25:0:0',
    hidden: 'ema200,volume,liquidations',
    // The month's and the year's open are often far off: the scale would reach for them and flatten the bars.
    studyStyles: { 'keylevels/mo': ',,1', 'keylevels/yo': ',,1' },
    paneWeights: 'price:6,pct:1',
  };
  const footprint: ChartPanelState = { ...bareChart({ ...at, timeframe: '15m' }), footprint: true };
  const tpo = { ...(newPanel('tpo', { ...at, timeframe: '30m' }) as ChartPanelState), legendShut: true };
  const [book, dom, positions, trade, alerts, watchlist, tape, liquidations] = (['book', 'dom', 'positions', 'trade', 'alerts', 'watchlist', 'tape', 'liquidations'] as const).map((type) => newPanel(type, at));
  return {
    root: split('row', [0.8, 0.2], [
      split('column', [0.68, 0.32], [split('row', [0.45, 0.55], [tabsFor(chart, footprint, tpo), tabsFor(book!, dom!)]), tabsFor(positions!)]),
      split('column', [0.64, 0.36], [tabsFor(trade!, alerts!), tabsFor(watchlist!, tape!, liquidations!)]),
    ]),
    panels: Object.fromEntries([chart, footprint, tpo, book!, dom!, positions!, trade!, alerts!, watchlist!, tape!, liquidations!].map((p) => [p.id, p])),
  };
}

export function firstWorkspace(): WorkspaceDoc {
  const doc = defaultWorkspace();
  const main = doc.desktops[0]!;
  Object.assign(doc, tradingBook());
  // A visitor's footprints, on either desktop: a bar a side of the candle, its naked levels carried on.
  for (const p of [doc.panels, main.panels].flatMap((panels) => Object.values(panels ?? {}))) {
    if (p.type === 'chart') Object.assign(p, { footprintMode: 'sides', footprintMore: { centre: true, nakedPoc: true, nakedStacks: true } });
  }
  doc.sync.symbol = true;
  doc.desktops = [{ id: uid('desk'), name: 'Trading', savedAt: 0, root: doc.root, panels: doc.panels, theme: doc.theme }, { ...main, name: 'Main', theme: {} }];
  return doc;
}
