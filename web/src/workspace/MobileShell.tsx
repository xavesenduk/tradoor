// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** A phone's workspace: one chart, or two halves one over the other, each a chart or any panel, and the menu the rest waits behind. Loaded on a phone alone. */
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import { linked, setJournalOpen, setMobileMenu, setOverlay, setTrainingOpen, mobileMenu } from '../app/ui';
import { unread } from '../lib/alerts';
import { Icon } from '../lib/icons';
import { tl } from '../lib/i18n';
import { Brand } from '../components/Brand';
import { follows, halvesOf, keptShare, pickHalf, shareAt, type Halves } from './halves';
import { createSheet, SIDE_QUERY } from './sheet';
import { readPref, writePref } from '../lib/prefs';
import { ofMinutes } from '../lib/timeframes';
import { ChartPanel } from '../panels/ChartPanel';
import { PanelView, panelTitle } from './Layout';
import { addPanel, bareChart, newPanel, PANEL_TITLE, PANEL_TYPES, tabsOf, type ChartPanelState, type Panel, type PanelType } from './model';
import { activeDesktop, doc, focusPanel, marketOf, newcomer, setPanelLink, setPanelMarket, setSync, targetChart, timeframeOf, update } from './store';
import { SYNCS } from '../components/LayoutPicker';

/** The panels a phone docks under its chart, not over it. */
type Dock = 'trade' | 'positions';
const DOCKS: Dock[] = ['trade', 'positions'];
/** What a half offers besides the charts, which it lists by name. */
const HALF_PANELS = PANEL_TYPES.filter((t) => t !== 'chart' && t !== 'tpo');
/** The panels with something over their toolbar: at the top, the menu button takes a row of its own there, not its start. */
const ROWED: PanelType[] = ['alerts', 'econ'];

/** What kind of panel it is: a footprint is a chart, and nobody calls it one. */
const kindOf = (p: Panel): string => tl(p.type !== 'chart' ? PANEL_TITLE[p.type] : p.tpo ? 'TPO' : p.footprint && ofMinutes(timeframeOf(p)) ? 'Footprint' : 'Chart');

/**
 * A phone shows one chart and nothing else. The panels a wide screen keeps
 * beside it wait behind the menu button in the chart's toolbar, and open over
 * the chart until they are closed — the shape every phone charting app has,
 * for the reason all of them have it: splits and tab strips want a mouse and
 * a wide screen, and on a phone they leave no chart to read.
 *
 * The saved layout is untouched: turn the phone or widen the window and the
 * splits are back as they were. A panel the layout never had is added as a tab
 * beside the chart the first time it is asked for, which is where it belongs
 * when that window is wide again.
 */
export function MobileShell() {
  const [sheet, setSheet] = createSignal<string | null>(null);
  const charts = (): Panel[] => Object.values(doc.panels).filter((p) => p.type === 'chart');
  const chart = (): Panel | null => targetChart() ?? charts()[0] ?? null;

  // Two halves, one over the other: each desktop's own choice on this phone,
  // with which two, kept in this browser (a wide screen has its own layout).
  const pairKey = () => `phonePair:${activeDesktop()}`;
  const [saved, setSaved] = createSignal(0);
  const savePair = (ids: Halves | null) => {
    writePref(pairKey(), ids ? ids.join(',') : '');
    setSaved((n) => n + 1);
  };
  const isChart = (id: string | undefined): id is string => !!id && doc.panels[id]?.type === 'chart';
  // The chart shown is the one this phone last went to, each desktop's own,
  // kept in this browser: the layout's open tab is the wide screen's (its
  // chart and footprint side by side in one group), not where the phone was.
  const chartKey = (desk: string) => `phoneChart:${desk}`;
  let restored = '';
  createEffect(() => {
    const desk = activeDesktop();
    if (restored === desk) return;
    const id = readPref(chartKey(desk)) ?? undefined;
    if (isChart(id)) focusPanel(id);
    // Until the workspace has its charts, the one kept may still be on its way.
    if (isChart(id) || charts().length) restored = desk;
  });
  createEffect(() => {
    const id = chart()?.id;
    if (id && restored === activeDesktop()) writePref(chartKey(restored), id);
  });
  /** The two shown, top first; none when the phone shows one. */
  const pair = createMemo((): Halves | null => (saved(), halvesOf(readPref(pairKey()), doc.panels)), null, { equals: (x, y) => x?.join() === y?.join() });
  const setTwo = (on: boolean) => {
    setMobileMenu(false);
    if (!on) return savePair(null);
    const top = chart();
    if (!top) return;
    let other = charts().find((c) => c.id !== top.id);
    if (!other) {
      // One chart only: a second beside it, on its market, to have something under it.
      const fresh = bareChart({ market: marketOf(top), timeframe: timeframeOf(top) });
      update((d) => addPanel(d, fresh, tabsOf(d.root, top.id)?.id ?? null, 'center'));
      other = fresh;
    }
    savePair([top.id, other.id]);
    focusPanel(top.id);
  };
  // Two charts in one link group would take each other's ticker: the lower leaves it, keeping its market.
  createEffect(() => {
    const [top, bottom] = pair() ?? [];
    const link = isChart(top) && doc.panels[top]?.link;
    if (isChart(bottom) && link && doc.panels[bottom]?.link === link) setPanelLink(bottom, null);
  });
  /** The chart the bottom bar acts on: of two, the one a tap last went to. */
  const inUse = (): string | undefined => {
    const p = pair();
    const last = targetChart()?.id;
    return last && p?.includes(last) ? last : p?.find(isChart);
  };
  // What acts on "the chart" (a coin picked in the watchlist, an alert) goes to one on screen.
  createEffect(() => {
    const id = inUse();
    if (id && restored === activeDesktop() && targetChart()?.id !== id) focusPanel(id);
  });
  /** An account's own DOM stays on its exchange, whatever the chart shows. */
  const ownTicker = (id: string) => !!readPref(`domAccount:${id}`);
  // A chart and a panel are on one coin: the panel comes to the chart's, and the chart goes to one picked in the
  // panel. Nothing changes while they agree, so a wide screen's links stay as they were made.
  createEffect(
    on(
      () => {
        const p = pair();
        const chart = p?.find(isChart);
        const panel = p?.find((id) => !isChart(id));
        if (!chart || !panel || ownTicker(panel)) return null;
        return { chart, panel, chartMarket: marketOf(doc.panels[chart]!), panelMarket: marketOf(doc.panels[panel]!) };
      },
      (now, was) => {
        const goes = now && follows(now, was);
        if (!goes) return;
        if (goes === 'chart') return setPanelMarket(now.chart, now.panelMarket);
        const link = doc.panels[now.chart]!.link;
        if (doc.panels[now.panel]!.link !== link) setPanelLink(now.panel, link);
        if (!link) setPanelMarket(now.panel, now.chartMarket);
      },
    ),
  );
  /** The half whose picker is open. */
  const [picking, setPicking] = createSignal<0 | 1 | null>(null);
  const put = (at: 0 | 1, id: string) => {
    const p = pair();
    setPicking(null);
    if (!p) return;
    savePair(pickHalf(p, at, id, doc.panels));
    if (isChart(id)) focusPanel(id);
  };
  // The divider between them: the top half's share of the height, each desktop's own.
  const splitKey = () => `phoneSplit:${activeDesktop()}`;
  const [split, setSplit] = createSignal(0.5);
  createEffect(() => setSplit(keptShare(readPref(splitKey()))));
  const [dividing, setDividing] = createSignal(false);
  let stack!: HTMLDivElement;
  const divide = (e: PointerEvent) => {
    if (e.button !== 0 || dividing()) return;
    e.preventDefault();
    const bar = e.currentTarget as HTMLElement;
    bar.setPointerCapture(e.pointerId);
    const box = stack.getBoundingClientRect();
    const height = [...stack.children].reduce((n, c) => n + (c === bar ? 0 : (c as HTMLElement).offsetHeight), 0);
    // Held where the finger took it, so it never jumps to the finger.
    const held = e.clientY - bar.getBoundingClientRect().top;
    let y = e.clientY, frame = 0;
    const settle = () => ((frame = 0), setSplit(shareAt(y - held - box.top, height)));
    setDividing(true);
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      y = ev.clientY;
      frame ||= requestAnimationFrame(settle);
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      bar.removeEventListener('pointermove', move);
      bar.removeEventListener('pointerup', end);
      bar.removeEventListener('pointercancel', end);
      cancelAnimationFrame(frame);
      settle();
      setDividing(false);
      writePref(splitKey(), String(split()));
    };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', end);
    bar.addEventListener('pointercancel', end);
  };
  /** Another chart, on the market in use, beside it in the layout. */
  const freshChart = (): string => {
    const from = chart();
    const fresh = newPanel('chart', from ? { market: marketOf(from), timeframe: timeframeOf(from) } : undefined);
    update((d) => addPanel(d, fresh, from ? (tabsOf(d.root, from.id)?.id ?? null) : null, 'center'));
    return fresh.id;
  };
  const newChart = () => choose(freshChart());
  /** A chart chosen from the menu: with two halves on screen, in place of the chart in use. */
  const choose = (id: string) => {
    setMobileMenu(false);
    const p = pair();
    const at = p?.indexOf(inUse() ?? '');
    if (p && !p.includes(id) && (at === 0 || at === 1)) savePair(pickHalf(p, at, id, doc.panels));
    focusPanel(id);
  };
  const open = () => {
    const id = sheet();
    return id ? doc.panels[id] : undefined;
  };

  // Choosing a market in the watchlist is what the sheet was opened for, so it
  // closes itself rather than leaving the chart behind it unseen.
  createEffect(on(() => { const c = chart(); return c && marketOf(c); }, () => setSheet(null), { defer: true }));

  /** The panel of a type, the one the layout has or a new one beside the chart. */
  const panelOf = (type: PanelType): string => {
    const held = Object.values(doc.panels).find((p) => p.type === type);
    if (held) return held.id;
    const from = chart();
    const panel = newPanel(type, from ? { link: from.link, market: marketOf(from), timeframe: timeframeOf(from) } : undefined);
    update((d) => addPanel(d, panel, from ? (tabsOf(d.root, from.id)?.id ?? null) : null, 'center'));
    return panel.id;
  };

  // Trading on a phone: the chart stays on screen, the ticket and the positions in a sheet under it,
  // so a tap on the chart still gives a price (a limit's, a stop's, the Scale tab's ends). Kept in this browser.
  // A newcomer meets the ticket once, open under the chart, to see that tradoor trades; not one sent to a chart by a link.
  const keptDock = readPref('phoneDock');
  const greeted = keptDock === null && newcomer && !linked();
  if (greeted) writePref('phoneDock', '');
  const [dock, setDockSignal] = createSignal<Dock | null>(greeted ? 'trade' : DOCKS.includes(keptDock as Dock) ? (keptDock as Dock) : null);
  const setDock = (d: Dock | null) => (setDockSignal(d), writePref('phoneDock', d ?? ''));
  const docked = (): Panel | undefined => {
    const d = dock();
    return d ? Object.values(doc.panels).find((p) => p.type === d) : undefined;
  };
  // A layout without the panel (another desktop, one removed): the sheet closes rather than stand empty.
  createEffect(() => dock() && Object.keys(doc.panels).length && !docked() && setDock(null));
  // On its side the phone keeps the sheet beside the chart, with a size of its own (a share of the width).
  const sideMedia = matchMedia(SIDE_QUERY);
  const [side, setSide] = createSignal(sideMedia.matches);
  const turned = () => setSide(sideMedia.matches);
  sideMedia.addEventListener('change', turned);
  onCleanup(() => sideMedia.removeEventListener('change', turned));
  const { share, folded, sliding, held, toggle, grip, shell, shellStyle, sheetStyle } = createSheet({ key: 'phoneDockShare', sideKey: 'phoneDockSide', side });
  // The order system loads with the sheet, not with the phone's page.
  const [client, setClient] = createSignal<typeof import('../trade/client') | null>(null);
  createEffect(() => docked() && !client() && void import('../trade/client').then((m) => setClient(() => m)));
  /** The open positions the Positions panel lists: of the account picked in it, else of every one but training's. */
  const positions = (): number => {
    const c = client();
    if (!c) return 0;
    const id = Object.values(doc.panels).find((p) => p.type === 'positions')?.id;
    const picked = id ? c.pickedAccount(id) : '';
    return c.trade
      .accounts()
      .filter((a) => (picked ? a.id === picked : a.venue !== 'paper'))
      .reduce((n, a) => n + (c.trade.states()[a.id]?.positions.filter((p) => p.size !== 0).length ?? 0), 0);
  };

  const show = (type: PanelType) => {
    setMobileMenu(false);
    if (DOCKS.includes(type as Dock)) {
      if (!docked() && pair()?.some((id) => doc.panels[id]?.type === type)) return;
      panelOf(type);
      setSheet(null);
      setDock(type as Dock);
      return;
    }
    const id = panelOf(type);
    // In a half already: it is on screen, not to be drawn a second time over itself.
    if (docked() || !pair()?.includes(id)) setSheet(id);
  };

  // A workspace with no chart has nowhere to put the menu button, which the
  // chart's toolbar carries: it gets a chart, and the phone its top row back.
  const addChart = () => {
    const panel = newPanel('chart');
    update((d) => addPanel(d, panel, null, 'center'));
    focusPanel(panel.id);
  };

  const overlay = (kind: 'palette' | 'settings' | 'help' | 'referrals') => () => {
    setMobileMenu(false);
    setOverlay({ kind });
  };

  /** What a half shows, for the menu: a chart by its ticker and timeframe, a panel by its name. */
  const halfName = (id: string): string => {
    const p = doc.panels[id];
    return !p ? '' : p.type !== 'chart' ? kindOf(p) : panelTitle(p);
  };
  /** The menu button and the logo stand at the start of the top panel's toolbar, which leaves them that much room. */
  const measure = (el: HTMLElement) => {
    const seen = new ResizeObserver(() => el.parentElement?.style.setProperty('--head', `${el.offsetWidth}px`));
    seen.observe(el);
    onCleanup(() => seen.disconnect());
  };

  return (
    <>
      <div class="mshell" classList={{ sliding: !!sliding() || dividing(), side: side() && !!docked() }} ref={shell} style={shellStyle()}>
      <Show when={!docked() && pair()}>
        {(two) => (
          <div class="mstack" classList={{ two: two().every(isChart) }} ref={stack} style={{ '--top': split() }}>
            <For each={two()}>
              {(id, i) => {
                const type = doc.panels[id]!.type;
                return (
                  <>
                    <Show when={i() === 1}>
                      <div class="mdivide" classList={{ held: dividing() }} role="separator" aria-orientation="horizontal" aria-valuenow={Math.round(split() * 100)} aria-label={tl('Drag to resize')} onPointerDown={divide}>
                        <i />
                      </div>
                    </Show>
                    <div class="panelbody mhalf" classList={{ lower: i() === 1, headed: i() === 0 && type !== 'chart', rowed: ROWED.includes(type), own: type === 'trade' || ownTicker(id) }} onPointerDown={() => focusPanel(id)}>
                      {/* A chart's toolbar carries the menu itself. */}
                      <Show when={i() === 0 && type !== 'chart'}>
                        <div class="mhalf-head" ref={(el) => measure(el)}>
                          <button class="iconbtn burger" aria-label={tl('Menu')} onClick={() => setMobileMenu(true)}>
                            <Icon name="menu" size={17} />
                          </button>
                          <Brand />
                        </div>
                      </Show>
                      {type === 'chart' ? <ChartPanel panel={doc.panels[id] as ChartPanelState} lower={i() === 1} barless={id !== inUse()} paired /> : <PanelView panel={doc.panels[id]!} />}
                    </div>
                  </>
                );
              }}
            </For>
          </div>
        )}
      </Show>
      <Show when={!pair() || docked()}>
        {/* Keyed by id: a chart chosen from the menu is that chart, mounted afresh;
            the one left keeps its bars and lets go of its pictures (engine/worker). */}
        <Show
          when={pair() ? inUse() : chart()?.id}
          keyed
          fallback={
            <div class="mempty">
              <p>{tl('This workspace has no chart.')}</p>
              <button class="tb" onClick={addChart}>{tl('Open one')}</button>
            </div>
          }
        >
          {(id) => (
            <div class="panelbody" onPointerDown={() => focusPanel(id)}>
              <PanelView panel={doc.panels[id]!} />
            </div>
          )}
        </Show>
      </Show>

      <Show when={docked()}>
        {(panel) => (
          <section
            class="mdock"
            classList={{ folded: folded(), held: held() }}
            style={sheetStyle()}
            // Touched, it is theirs: open on the next load too (signing in loads the page again), until it is closed.
            onPointerDown={() => writePref('phoneDock', dock() ?? '')}
          >
            {/* On its side the grip is at the sheet's left edge. */}
            <Show when={side()}>
              <button class="mdock-grip" aria-label={tl(folded() ? 'Open' : 'Fold')} data-tip="Drag to resize, tap to fold or open" onPointerDown={grip} onClick={toggle}>
                <i />
              </button>
            </Show>
            <div class="mdock-head">
              <Show when={!side()}>
                <button class="mdock-grip" aria-label={tl(folded() ? 'Open' : 'Fold')} data-tip="Drag to resize, tap to fold or open" onPointerDown={grip} onClick={toggle}>
                  <i />
                </button>
              </Show>
              <header class="mdock-tabs" role="tablist">
                <For each={DOCKS}>
                  {(d) => (
                    <button role="tab" classList={{ on: dock() === d }} aria-selected={dock() === d} onClick={() => (panelOf(d), setDock(d), folded() && toggle())}>
                      <span>{tl(d === 'trade' ? 'Trade' : 'Positions')}</span>
                      <Show when={d === 'positions' && positions() > 0}>
                        <span class="mdock-n">
                          <span>{positions()}</span>
                        </span>
                      </Show>
                    </button>
                  )}
                </For>
                <span class="grow" />
                <button class="iconbtn" aria-label={tl('Close')} onClick={() => setDock(null)}>
                  <Icon name="close" size={15} />
                </button>
              </header>
            </div>
            <Show when={panel().id} keyed>
              {(id) => (
                <div class="panelbody">
                  <PanelView panel={doc.panels[id]!} />
                </div>
              )}
            </Show>
          </section>
        )}
      </Show>
      </div>

      <Show when={open()}>
        {(panel) => (
          <section class="msheet">
            <header class="mhead">
              <span class="grow">{panelTitle(panel())}</span>
              <button class="iconbtn" aria-label={tl('Close')} onClick={() => setSheet(null)}>
                <Icon name="close" size={15} />
              </button>
            </header>
            <div class="panelbody">
              <PanelView panel={panel()} />
            </div>
          </section>
        )}
      </Show>

      {/* What a half shows: a sheet under the thumb, the charts by name and every panel. */}
      <Show when={picking() !== null && pair()}>
        {(two) => {
          const at = () => picking() ?? 0;
          const here = () => two()[at()];
          const other = () => two()[at() === 0 ? 1 : 0];
          const Pick = (p: { id: string | undefined; label: string; kind?: string; onPick: () => void }) => (
            <button classList={{ cur: !!p.id && p.id === here() }} aria-current={!!p.id && p.id === here()} onClick={p.onPick}>
              <span class="grow">{p.label}</span>
              <Show when={p.kind}>{(kind) => <span class="kind"><span>{kind()}</span></span>}</Show>
              <Show when={!!p.id && p.id === other()}>
                {/* A mark, not the word: in some languages it is longer than the panel's own name beside it. */}
                <svg class="swap" role="img" aria-label={tl('Swap')} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M8 20V4M4 8l4-4 4 4M16 4v16M12 16l4 4 4-4" />
                </svg>
              </Show>
            </button>
          );
          return (
            <Portal>
              <div class="mscrim" onClick={() => setPicking(null)} />
              <section class="mdesks mpick" role="dialog" aria-label={tl(at() === 0 ? 'Top half' : 'Bottom half')}>
                <div class="cap">{tl(at() === 0 ? 'Top half' : 'Bottom half')}</div>
                <For each={charts()}>{(c) => <Pick id={c.id} label={panelTitle({ ...c, tpo: '', footprint: false } as Panel)} kind={kindOf(c)} onPick={() => put(at(), c.id)} />}</For>
                <button onClick={() => put(at(), freshChart())}>
                  <span class="grow">+ {tl('New chart')}</span>
                </button>
                <hr />
                <div class="mpick-grid">
                  <For each={HALF_PANELS}>
                    {(type) => <Pick id={Object.values(doc.panels).find((p) => p.type === type)?.id} label={tl(PANEL_TITLE[type])} onPick={() => put(at(), panelOf(type))} />}
                  </For>
                </div>
              </section>
            </Portal>
          );
        }}
      </Show>

      <Show when={mobileMenu()}>
        <div class="mscrim" onClick={() => setMobileMenu(false)} />
        <nav class="mdrawer">
          {/* Charts have their own section below: `tpo` is one of them, and
              asking for it here would make a new one every time. */}
          <For each={HALF_PANELS}>
            {(type) => (
              <button onClick={() => show(type)}>
                <span class="grow">{tl(PANEL_TITLE[type])}</span>
                <Show when={type === 'alerts' && unread() > 0}>
                  <span class="al-badge">{unread()}</span>
                </Show>
              </button>
            )}
          </For>
          <hr />
          <div class="cap">{tl('Charts')}</div>
          <button onClick={newChart}>
            <span class="grow">+ {tl('New chart')}</span>
          </button>
          <button onClick={() => setTwo(!pair())}>
            <span class="grow">{pair() ? tl('One chart on screen') : tl('Split screen: two panels, one over the other')}</span>
          </button>
          {/* With two, what each shows, a tap to change it; with one, the charts to go to. */}
          <For each={pair() ?? []}>
            {(id, i) => (
              <button class="mhalf-row" aria-haspopup="dialog" onClick={() => (setMobileMenu(false), setPicking(i() === 0 ? 0 : 1))}>
                <span class="grow">
                  <small>{tl(i() === 0 ? 'Top half' : 'Bottom half')}</small>
                  <b>{halfName(id)}</b>
                </span>
                <Icon name="chevron" size={12} />
              </button>
            )}
          </For>
          <Show when={charts().length > 1}>
            <Show when={!pair()}>
              <For each={charts()}>
                {(c) => (
                  <button classList={{ cur: c.id === chart()?.id }} onClick={() => choose(c.id)}>
                    {panelTitle(c)}
                  </button>
                )}
              </For>
            </Show>
            {/* The same switches as a wide screen's Charts on screen menu: all off, each chart is its own. */}
            <div class="cap">{tl('Keep in step')}</div>
            <For each={SYNCS}>
              {(sync) => (
                <button class="msync" role="switch" aria-checked={doc.sync[sync.key]} onClick={() => setSync(sync.key, !doc.sync[sync.key])}>
                  <span class="grow">{tl(sync.label)}</span>
                  <span class="mswitch" classList={{ on: doc.sync[sync.key] }} />
                </button>
              )}
            </For>
          </Show>
          <hr />
          <button
            onClick={() => {
              setTrainingOpen(false);
              setJournalOpen(true);
              setMobileMenu(false);
            }}
          >
            {tl('Journal')}
          </button>
          <button
            onClick={() => {
              setJournalOpen(false);
              setTrainingOpen(true);
              setMobileMenu(false);
            }}
          >
            {tl('Training')}
          </button>
          <button onClick={overlay('palette')}>{tl('Commands')}</button>
          <button onClick={overlay('settings')}>{tl('Settings')}</button>
          <button onClick={overlay('help')}>{tl('Shortcuts')}</button>
          <hr />
          <button class="ref-item" onClick={overlay('referrals')}>
            <Icon name="gift" size={15} />
            <span class="grow">{tl('Support tradoor')}</span>
          </button>
        </nav>
      </Show>
    </>
  );
}
