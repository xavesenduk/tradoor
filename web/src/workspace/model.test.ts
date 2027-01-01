// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
/** Moving panels: onto a group, beside it, and among a strip's tabs. */
import { assertEquals } from 'jsr:@std/assert@1';
import { addDocked, dockPanel, undock } from './dock.ts';
import { defaultWorkspace, FOOTPRINT_STATS, footprintMoreText, footprintStatOn, footprintUnder, inDock, movePanel, newPanel, panelTimeframe, removePanel, shares, tabsOf, toggleFootprintStat, toggleFootprintUnder, validate, type BookPanelState, type ChartPanelState, type FlowPanelState, type LayoutNode, type LiqMapPanelState, type SplitNode, type WatchlistPanelState, type WorkspaceDoc } from './model.ts';

const types = (doc: WorkspaceDoc, n: LayoutNode): string => (n.kind === 'tabs' ? `[${n.panels.map((p) => doc.panels[p]!.type).join(',')}]` : `${n.dir}(${n.children.map((c) => types(doc, c)).join(' ')})`);
const idOf = (doc: WorkspaceDoc, type: string) => Object.values(doc.panels).find((p) => p.type === type)!.id;

Deno.test('a tab dropped among a strip\'s tabs takes that place, in its own group or another', () => {
  const doc = defaultWorkspace();
  const group = tabsOf(doc.root, idOf(doc, 'watchlist'))!;
  movePanel(doc, idOf(doc, 'alerts'), group.id, 'center', 0);
  assertEquals(group.panels.map((p) => doc.panels[p]!.type), ['alerts', 'watchlist', 'flow', 'signals']);
  movePanel(doc, idOf(doc, 'alerts'), group.id, 'center', 4);
  assertEquals(group.panels.map((p) => doc.panels[p]!.type), ['watchlist', 'flow', 'signals', 'alerts'], 'to the end');
  movePanel(doc, idOf(doc, 'values'), group.id, 'center', 1);
  assertEquals(group.panels.map((p) => doc.panels[p]!.type), ['watchlist', 'values', 'flow', 'signals', 'alerts'], 'from another group, between two');
  assertEquals(group.active, idOf(doc, 'values'));
});

Deno.test('two tabs of one group set side by side, either way round', () => {
  const doc = defaultWorkspace();
  const liq = () => tabsOf(doc.root, idOf(doc, 'liquidations'))!.id;
  movePanel(doc, idOf(doc, 'values'), liq(), 'center');
  movePanel(doc, idOf(doc, 'values'), liq(), 'left');
  assertEquals(types(doc, doc.root).endsWith('row([values] [liquidations])))'), true, types(doc, doc.root));
  movePanel(doc, idOf(doc, 'values'), liq(), 'right');
  assertEquals(types(doc, doc.root).endsWith('row([liquidations] [values])))'), true, types(doc, doc.root));
});

Deno.test('the height dragged on a footprint table comes back with the layout, if it is one the chart can draw', () => {
  const row = (saved: unknown) => {
    const doc = defaultWorkspace();
    const chart = Object.values(doc.panels).find((p) => p.type === 'chart')!;
    const back = validate(JSON.parse(JSON.stringify({ ...doc, panels: { ...doc.panels, [chart.id]: { ...chart, footprintStatsRow: saved } } })))!;
    return (back.panels[chart.id] as ChartPanelState).footprintStatsRow;
  };
  assertEquals(row(34), 34);
  assertEquals(row(undefined), undefined, 'a chart saved before there was one has none');
  assertEquals(row(500), undefined);
  assertEquals(row('tall'), undefined);
});

Deno.test('a footprint keeps its own settings, and the chart is told them in the order it reads them', () => {
  const doc = defaultWorkspace();
  const chart = Object.values(doc.panels).find((p) => p.type === 'chart')!;
  const back = (footprintMore: unknown, footprintUnit = 'usd') => validate(JSON.parse(JSON.stringify({ ...doc, panels: { ...doc.panels, [chart.id]: { ...chart, footprintUnit, footprintMore } } })))!.panels[chart.id] as ChartPanelState;
  assertEquals(footprintMoreText(back(undefined)), ';;;;0;', 'left alone, every place is the engine’s default');
  const all = { centre: true, ratio: 4, minUsd: 250_000, minCoins: 3, stack: 5, nakedPoc: true, nakedStacks: true };
  assertEquals(back(all).footprintMore, all);
  assertEquals(footprintMoreText(back(all)), '1;4;250000;5;3;');
  assertEquals(footprintMoreText(back(all, 'coins')), '1;4;3;5;3;', 'the least is kept for each of what it can count in');
  assertEquals(footprintMoreText(back({ pocOff: true })), ';;;;4;', 'no box round the busiest row');
  assertEquals(footprintMoreText(back({ ...all, imbalancesOff: true })), '1;0;250000;5;3;', 'off is a ratio of none, the one set kept for when it is on again');
  assertEquals(back({ centre: 'yes', ratio: 0.2, stack: 90, minUsd: -1, minCoins: 'x', other: 1 }).footprintMore, {}, 'nothing the chart could not draw');
  assertEquals(back('text').footprintMore, undefined);
});

Deno.test('the rows of a footprint table hide one by one, and come back with the layout', () => {
  const all = { footprintStats: true };
  const noPct = toggleFootprintStat(all, 'pct');
  assertEquals(noPct, { footprintStats: true, footprintStatsOff: ['pct'] });
  assertEquals(toggleFootprintStat(noPct, 'pct'), { footprintStats: true, footprintStatsOff: [] });
  const onlyVol = { footprintStats: true, footprintStatsOff: ['delta', 'pct', 'max', 'min'] };
  assertEquals(toggleFootprintStat(onlyVol, 'vol'), { footprintStats: false, footprintStatsOff: [] }, 'the last one takes the table with it');
  assertEquals(toggleFootprintStat({ footprintStats: false }, 'vol'), onlyVol, 'one picked with the table off shows alone');
  // Bought and sold are left out until picked, so a layout kept from before them is drawn as it was.
  const sold = toggleFootprintStat(noPct, 'sell');
  assertEquals(sold, { footprintStats: true, footprintStatsOff: ['pct', 'sell'] });
  assertEquals(FOOTPRINT_STATS.filter((s) => footprintStatOn(sold, s.key)).map((s) => s.key), ['vol', 'delta', 'max', 'min', 'sell']);
  assertEquals(toggleFootprintStat(sold, 'sell'), noPct);

  const back = (saved: object) => {
    const doc = defaultWorkspace();
    const chart = Object.values(doc.panels).find((p) => p.type === 'chart')!;
    const read = validate(JSON.parse(JSON.stringify({ ...doc, panels: { ...doc.panels, [chart.id]: { ...chart, ...saved } } })))!;
    return read.panels[chart.id] as ChartPanelState;
  };
  assertEquals(back({ footprintStatsOff: ['pct', 'nonsense'] }).footprintStatsOff, ['pct']);
  assertEquals(FOOTPRINT_STATS.filter((s) => !footprintStatOn(back({}), s.key)).map((s) => s.key), ['buy', 'sell'], 'every row by default but what was bought and sold');
  assertEquals(back({ footprintUnit: 'coins' }).footprintUnit, 'coins', 'a chart kept in coins stays in coins');
});

Deno.test('linked charts share a market and keep their own timeframes; a linked side panel goes by the group', () => {
  const d = defaultWorkspace();
  const chart = newPanel('chart', { link: 'green', market: 'binance-perp:BTCUSDT', timeframe: '5m' });
  const values = newPanel('values', { link: 'green', market: 'binance-perp:BTCUSDT', timeframe: '5m' });
  d.links.green.timeframe = '1h';
  assertEquals(panelTimeframe(d.links, chart), '5m');
  assertEquals(panelTimeframe(d.links, values), '1h');
  assertEquals(panelTimeframe(d.links, { ...chart, link: null }), '5m');
});

Deno.test('a layout stored before charts kept their own timeframes stays as it showed, then each is its own', () => {
  const d = defaultWorkspace();
  const linked = Object.values(d.panels).find((p) => p.type === 'chart' && p.link)!;
  linked.timeframe = '5m';
  d.links.green.timeframe = '30m';
  const { ownTimeframes: _, ...before } = d;
  assertEquals(validate(before)?.panels[linked.id]?.timeframe, '30m', 'it was showing its group\'s');
  assertEquals(validate(d)?.panels[linked.id]?.timeframe, '5m', 'once its own, the group does not touch it');
  assertEquals(validate(validate(before))?.panels[linked.id]?.timeframe, '30m');
});

Deno.test('a chart keeps how its studies draw, and nothing that cannot be a style', () => {
  const doc = defaultWorkspace();
  const chart = Object.values(doc.panels).find((p) => p.type === 'chart')! as ChartPanelState;
  chart.studyStyles = { 'bb:20:2.5/upper': '#ff0000,2,', 'ribbon/fast': '9' };
  (chart.studyStyles as Record<string, unknown>)['bad key'] = '1';
  const back = validate(JSON.parse(JSON.stringify(doc)))!;
  assertEquals((back.panels[chart.id] as ChartPanelState).studyStyles, { 'bb:20:2.5/upper': '#ff0000,2,', 'ribbon/fast': '9' });
  // From before a chart had any.
  delete (chart as Partial<ChartPanelState>).studyStyles;
  assertEquals((validate(JSON.parse(JSON.stringify(doc)))!.panels[chart.id] as ChartPanelState).studyStyles, {});
});

Deno.test('a chart keeps what its price scale reads as and how it is fitted, one scale at a time', () => {
  const back = (patch: Record<string, unknown>) => {
    const doc = defaultWorkspace();
    const chart = Object.values(doc.panels).find((p) => p.type === 'chart')!;
    Object.assign(chart, patch);
    const p = validate(JSON.parse(JSON.stringify(doc)))!.panels[chart.id] as ChartPanelState;
    return [p.log, p.scaleAs, p.barsOnly, p.ratioLock];
  };
  assertEquals(back({}), [false, undefined, undefined, undefined]);
  assertEquals(back({ scaleAs: 'percent', barsOnly: true }), [false, 'percent', true, undefined]);
  assertEquals(back({ scaleAs: 'indexed', ratioLock: true }), [false, 'indexed', undefined, true]);
  assertEquals(back({ log: true, scaleAs: 'percent' }), [true, undefined, undefined, undefined]);
  assertEquals(back({ scaleAs: 'square', barsOnly: 1, ratioLock: 'yes' }), [false, undefined, undefined, undefined]);
});

Deno.test('a chart keeps what its bars are drawn as, a line’s looks with a line alone', () => {
  const back = (patch: Record<string, unknown>) => {
    const doc = defaultWorkspace();
    const chart = Object.values(doc.panels).find((p) => p.type === 'chart')!;
    Object.assign(chart, patch);
    const p = validate(JSON.parse(JSON.stringify(doc)))!.panels[chart.id] as ChartPanelState;
    return [p.line, p.look];
  };
  assertEquals(back({}), [false, undefined]);
  assertEquals(back({ line: true }), [true, undefined]);
  assertEquals(back({ line: true, look: 'step' }), [true, 'step']);
  assertEquals(back({ line: true, look: 'area' }), [true, 'area']);
  assertEquals(back({ look: 'volume' }), [false, 'volume']);
  assertEquals(back({ look: 'area' }), [false, undefined]);
  assertEquals(back({ line: true, look: 'volume' }), [true, undefined]);
  assertEquals(back({ line: true, look: 'bars' }), [true, undefined]);
});

Deno.test('a chart keeps its heatmap settings, every exchange of Aggregate with them', async () => {
  const { HEAT_DEFAULTS, writeHeat } = await import('../lib/heatmap.ts');
  const exchanges = ['bybit', 'okx', 'bitget', 'kraken', 'gate', 'aster', 'htx', 'bitfinex', 'bitstamp', 'bingx'].flatMap((e) => [`${e}-perp`, `${e}-spot`]).join(',');
  const settings = writeHeat({ ...HEAT_DEFAULTS, exchanges: `${exchanges},coinbase-spot`, askColor: '#00ff88' });
  const doc = defaultWorkspace();
  const chart = Object.values(doc.panels).find((p) => p.type === 'chart')! as ChartPanelState;
  chart.heat = true;
  chart.heatSettings = settings;
  const back = validate(JSON.parse(JSON.stringify(doc)))!;
  const kept = back.panels[chart.id] as ChartPanelState;
  assertEquals([kept.heat, kept.heatSettings], [true, settings]);
});

Deno.test("a Flow panel's sort is kept, and only a column it has", () => {
  const doc = defaultWorkspace();
  const flow = Object.values(doc.panels).find((p) => p.type === 'flow')!;
  const sort = (saved: unknown) => {
    const back = validate(JSON.parse(JSON.stringify({ ...doc, panels: { ...doc.panels, [flow.id]: { ...flow, sort: saved } } })))!;
    return (back.panels[flow.id] as FlowPanelState | undefined)?.sort;
  };
  assertEquals(sort({ by: 'h4', dir: -1 }), { by: 'h4', dir: -1 });
  assertEquals(sort({ by: 'market', dir: 1 }), { by: 'market', dir: 1 });
  assertEquals(sort(undefined), undefined, 'none: the server\'s order');
  assertEquals(sort({ by: 'price', dir: 1 }), undefined);
  assertEquals(sort({ by: 'h1', dir: 2 }), undefined);
});

Deno.test('a ratio in a watchlist is there after a reload', () => {
  const doc = defaultWorkspace();
  const id = idOf(doc, 'watchlist');
  const markets = ['binance-perp:BTCUSDT', '#Ratios', 'binance-perp:BTCUSDT/binance-spot:EURUSDT'];
  Object.assign(doc.panels[id]!, { markets: [...markets, 'nowhere'] });
  const list = validate(JSON.parse(JSON.stringify(doc)))!.panels[id]!;
  assertEquals(list.type === 'watchlist' && list.markets, markets);
});

Deno.test('a group in the dock keeps its place and share, and comes back with a stored layout', () => {
  const doc = defaultWorkspace();
  const before = types(doc, doc.root);
  const group = tabsOf(doc.root, idOf(doc, 'watchlist'))!;
  group.dock = [300, 500];
  const root = doc.root as SplitNode;
  assertEquals(shares(root.children[1] as SplitNode), [0, 1], 'what is left fills the column');
  const back = validate(JSON.parse(JSON.stringify(doc)))!;
  const held = tabsOf(back.root, group.panels[0]!)!;
  assertEquals(held.dock, [300, 500]);
  undock(back, held.id);
  assertEquals(types(back, back.root), before);
});

Deno.test('one tab into the dock leaves its group the room it had', () => {
  const doc = defaultWorkspace();
  const group = tabsOf(doc.root, idOf(doc, 'watchlist'))!;
  assertEquals(dockPanel(doc, idOf(doc, 'alerts')), true);
  assertEquals(tabsOf(doc.root, idOf(doc, 'alerts'))!.dock !== undefined, true);
  assertEquals(group.dock, undefined);
  const near = (a: number[], b: number[]) => a.forEach((v, i) => assertEquals(Math.abs(v - b[i]!) < 1e-9, true, `${a} is not ${b}`));
  near(shares(doc.root as SplitNode).filter((s) => s > 0), [0.8, 0.2]);
  addDocked(doc, newPanel('tape'));
  near(shares(doc.root as SplitNode).filter((s) => s > 0), [0.8, 0.2]);
});

Deno.test('a layout always shows something: the last group closed brings one out of the dock', () => {
  const doc = defaultWorkspace();
  for (const type of ['tpo', 'values', 'watchlist', 'liquidations']) {
    const id = type === 'tpo' ? Object.values(doc.panels).find((p) => p.type === 'chart' && p.tpo)!.id : idOf(doc, type);
    tabsOf(doc.root, id)!.dock = [300, 300];
  }
  const chart = Object.values(doc.panels).find((p) => p.type === 'chart' && !p.tpo)!.id;
  assertEquals(dockPanel(doc, chart), false, 'the last on show stays');
  removePanel(doc, chart);
  assertEquals(inDock(doc.root), false);
});

Deno.test('a watchlist keeps the columns chosen, in their order, and an old one the usual', () => {
  const cols = (saved: unknown) => {
    const doc = defaultWorkspace();
    const id = idOf(doc, 'watchlist');
    const back = validate(JSON.parse(JSON.stringify({ ...doc, panels: { ...doc.panels, [id]: { ...doc.panels[id], cols: saved } } })))!;
    return (back.panels[id] as WatchlistPanelState).cols;
  };
  assertEquals(cols(['pct', 'chg', 'last', 'junk']), ['last', 'chg', 'pct']);
  assertEquals(cols(undefined), undefined);
});

Deno.test('what is written under each candle is picked figure by figure, none to begin with', () => {
  const at = (key: string) => FOOTPRINT_STATS.findIndex((s) => s.key === key);
  const delta = toggleFootprintUnder({ footprintMore: { ratio: 4 } }, at('delta'));
  assertEquals(delta, { footprintMore: { ratio: 4, under: 2 } }, 'the rest of its settings stay');
  const both = toggleFootprintUnder(delta, at('vol'));
  assertEquals([footprintUnder(both, at('vol')), footprintUnder(both, at('delta')), footprintUnder(both, at('sell')), footprintUnder({}, 0)], [true, true, false, false]);
  assertEquals(footprintMoreText({ footprintUnit: 'usd', ...both }), ';4;;;0;3');
  assertEquals(toggleFootprintUnder(toggleFootprintUnder(both, at('vol')), at('delta')).footprintMore?.under, undefined, 'the last one off leaves nothing to keep');
});

Deno.test('a panel closed and added again starts as the last of its kind was set', () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const kept = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null } });
  try {
    const book = () => newPanel('book', { market: 'okx-perp:ETHUSDT' }) as BookPanelState;
    assertEquals([book().view, book().sets], ['advanced', {}]);
    const sets = { standard: { with: 'okx-perp@USDT,bybit-perp@USDT' } };
    kept.set('tradoor:last-book', JSON.stringify({ view: 'standard', sets, id: 'x', market: 'y', type: 'dom' }));
    const next = book();
    assertEquals([next.view, next.sets], ['standard', sets]);
    assertEquals([next.type, next.market, next.id === 'x'], ['book', 'okx-perp:ETHUSDT', false], 'what it is and shows stays its own');
    kept.set('tradoor:last-liqmap', JSON.stringify({ window: '7d', span: 5, lev: 3, off: ['okx'], heat: true, focus: 2 }));
    const map = newPanel('liqmap') as LiqMapPanelState;
    assertEquals([map.window, map.span, map.lev, map.off, map.heat, map.focus], ['7d', 5, 3, ['okx'], true, 2]);
    kept.set('tradoor:last-liqmap', '{broken');
    assertEquals((newPanel('liqmap') as LiqMapPanelState).window, '1d');
    // One already in the layout is read as it was saved, whatever another was set to since.
    const doc = defaultWorkspace();
    const id = Object.keys(doc.panels)[0]!;
    doc.panels[id] = { ...next, id, view: 'basic', sets: {} };
    const back = validate(JSON.parse(JSON.stringify(doc)))!.panels[id] as BookPanelState;
    assertEquals([back.view, back.sets], ['basic', {}]);
  } finally {
    if (had) Object.defineProperty(globalThis, 'localStorage', had);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});
