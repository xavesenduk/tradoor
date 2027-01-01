// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The trading journal, over the workspace: every long or short position drawn
 * on a chart and every trade of a linked account lands here (see
 * bins/server/src/journal.rs, web/src/trade/journal-sync.ts). It opens on the
 * diary, every trade by its day (`Diary.tsx`); what they add up to
 * (`Dashboard.tsx`) and the weekly review (`Review.tsx`) are a tab away. It is kept for an account: until the browser signs in with Telegram,
 * it shows how, and nothing is written down.
 */
import { batch, createEffect, createMemo, createSignal, lazy, Match, on, onCleanup, onMount, Show, Switch, untrack } from 'solid-js';
import { isTypingTarget, setDrawingsChanged, setJournalOpen, setShownPattern, setShownTrades } from '../app/ui';
import { AccountCard } from '../components/Account';
import { Tabs } from '../components/controls';
import { api, catalog, errorText, type AccountStatus } from '../lib/api';
import { formatPrice, roughDecimals } from '../lib/format';
import { tl } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { symbolOf } from '../lib/markets';
import { session } from '../lib/owner';
import { activate, tabsOf, type ChartPanelState } from '../workspace/model';
import { doc, focusPanel, marketOf, onShow, setPanelMarket, setPanelTimeframe, targetChart, update } from '../workspace/store';
import { Dashboard } from './Dashboard';
import { Diary, type View } from './Diary';
import { setupsOf } from './FillIn';
import { measureLift } from './lift';
import { isLive, journalApi, toFill, type Focus, type Trade } from './model';
import { ALL, type Period, rezoned } from './period';
import { frameFor, marketOf as marketOfTrades, summaryOf, tradePicture } from './picture';
import { Review } from './Review';
import { ready } from './trace-store';
import { TradeForm } from './TradeForm';
import { createWords, type Said } from './words';
import './journal.css';

const ShareCard = lazy(() => import('./ShareCard').then((m) => ({ default: m.ShareCard })));
const ShareRun = lazy(() => import('./ShareRun').then((m) => ({ default: m.ShareRun })));

type Tab = 'diary' | 'dashboard' | 'review';
const TABS: [Tab, string][] = [
  ['diary', 'Diary'],
  ['dashboard', 'Dashboard'],
  ['review', 'Review'],
];
/** The server weighs trades against price every minute; the page asks again twice in that. */
const REFRESH_MS = 30_000;

// Outside the page, so what could not be saved is still there when it is opened again.
const [trades, setTrades] = createSignal<Trade[]>([]);
const [said, setSaid] = createSignal(new Map<number, Said>());
/** Whose journal it is, as last read: opened again, it is there at once and read anew behind. Signing out loads the page again. */
const [account, setAccount] = createSignal<AccountStatus | null>(null);
/** Counts what this page has changed: a list asked for before a change is not shown after it. */
let changes = 0;
const replace = (t: Trade) => {
  changes++;
  setTrades((list) => list.map((x) => (x.id === t.id ? t : x)));
};
const words = createWords((id, w) => journalApi.update(id, w), {
  said: (id, state) => setSaid((m) => new Map(m).set(id, state)),
  kept: replace,
});

export function Journal() {
  measureLift();
  const [error, setError] = createSignal<string | null>(null);
  const [loaded, setLoaded] = createSignal(false);
  const [tab, setTab] = createSignal<Tab>('diary');
  const [focus, setFocus] = createSignal<Focus | null>(null);
  let body: HTMLDivElement | undefined;
  const [picked, setPeriod] = createSignal<Period>(ALL);
  // It begins and ends by the zone's clock, which may be turned to another while this is open.
  const period = createMemo(() => rezoned(picked()));
  const [view, setView] = createSignal<View>('all');
  /** The chart in use if it draws candles, else the first on screen that does: a TPO profile draws no positions. */
  const candleChart = (): ChartPanelState | null => {
    const used = targetChart();
    if (used && !used.tpo) return used;
    const charts = Object.values(doc.panels).filter((p): p is ChartPanelState => p.type === 'chart' && !p.tpo);
    return charts.find(onShow) ?? charts[0] ?? used;
  };
  /** Trades drawn on the chart where each went, and the journal out of the way. */
  const showOnChart = (list: Trade[]) => {
    const chart = candleChart();
    const now = Date.now();
    const picture = tradePicture(list, now);
    const on = marketOfTrades(list);
    if (!chart || !picture || !on) return;
    const timeframe = frameFor(picture.from, picture.to, now);
    const tabs = tabsOf(doc.root, chart.id);
    batch(() => {
      if (tabs && tabs.active !== chart.id) update((d) => activate(d, tabs.id, chart.id));
      setShownPattern(null);
      setShownTrades({ market: on, timeframe, from: picture.from, to: picture.to, parts: picture.parts, title: symbolOf(on), summary: summaryOf(picture), tone: picture.pnl > 0 ? 'bull' : picture.pnl < 0 ? 'bear' : '' });
      if (marketOf(chart) !== on) setPanelMarket(chart.id, on);
      setPanelTimeframe(chart.id, timeframe);
      focusPanel(chart.id);
    });
    setJournalOpen(false);
  };
  /** The trades behind one row or one day of the figures. */
  const openFocus = (f: Focus) => {
    batch(() => {
      setFocus(f);
      setView('all');
      setSelected(null);
      setTab('diary');
    });
    body?.scrollTo({ top: 0 });
  };
  /** How many are still to fill in, one number wherever it is said: every button that says it opens all of them. */
  const left = createMemo(() => trades().filter(toFill).length);
  /** The trades still to fill in, and no others. */
  const openFill = () => {
    batch(() => {
      setFocus(null);
      setPeriod(ALL);
      setView('fill');
      setSelected(null);
      setTab('diary');
    });
  };
  // Each page from its top, however far down the one before it was read; a trade asked for is then brought into view.
  createEffect(on(tab, () => body?.scrollTo({ top: 0 }), { defer: true }));
  const [selected, setSelected] = createSignal<number | null>(null);
  /** The form open over it: for a new trade, or for one to change. */
  const [form, setForm] = createSignal<Trade | 'new' | null>(null);
  /** What is being made a picture of: one trade, or those of a period. */
  const [share, setShare] = createSignal<{ trade: Trade } | { trades: Trade[]; period: Period } | null>(null);
  const [decimals, setDecimals] = createSignal(new Map<string, number>());
  const signedIn = () => !!account()?.account;

  const load = async (asked = { before: changes, list: journalApi.trades() }): Promise<void> => {
    try {
      const list = await asked.list;
      // Their charts come with them, not a moment after.
      if (!loaded()) await ready(list);
      // Changed here while it was read: read again rather than shown as it was.
      if (asked.before !== changes) return void (await load());
      // What has not reached the server yet stays over what it answers, and is sent again.
      setTrades(list.map(words.over));
      void words.again();
      setError(null);
      // Only a list actually read can say there are no trades.
      setLoaded(true);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const readAccount = async () => {
    // Signed in, as far as this browser knows: the trades are asked for with the account, not after it.
    const asked = session() ? { before: changes, list: journalApi.trades() } : undefined;
    asked?.list.catch(() => {});
    try {
      setAccount(await api.account());
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
    if (signedIn()) await load(asked);
  };
  // Each market's tick, so a dragged anchor's 81,234.56789 reads as the exchange quotes it;
  // asked again with the trades while the first asking has not answered.
  const readDecimals = () =>
    void catalog()
      .then((c) => setDecimals(new Map(c.products.flatMap((p) => (p.priceDecimals === null ? [] : [[p.market, p.priceDecimals] as [string, number]])))))
      .catch(() => {});
  /** Whatever is still to be read: the account while that is unknown, then the trades. */
  const refresh = () => {
    if (decimals().size === 0) readDecimals();
    if (!account()) void readAccount();
    else if (signedIn()) void load();
  };
  onMount(() => {
    void ready([]);
    void readAccount();
    // Asked again only while the page is in view, and either a first read has
    // yet to answer or price still has a trade to decide; back in view, at once.
    const timer = setInterval(() => {
      if (!document.hidden && (!account() || (signedIn() && !loaded()) || trades().some((t) => t.auto && t.tracked && isLive(t)))) void refresh();
    }, REFRESH_MS);
    const shown = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener('visibilitychange', shown);
    onCleanup(() => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', shown);
    });
    readDecimals();
  });
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    if (share()) setShare(null);
    else if (form()) setForm(null);
    // Out of the box being typed in first, then the trade open in the diary closed, then out of the journal.
    else if (isTypingTarget(e.target)) (e.target as HTMLElement).blur();
    else if (tab() === 'diary' && selected() !== null) setSelected(null);
    else setJournalOpen(false);
  };
  onMount(() => {
    window.addEventListener('keydown', onKey);
    onCleanup(() => window.removeEventListener('keydown', onKey));
  });

  /** A market's own decimals; where those are not known, by the price's size, never by its float tail. */
  const digits = (market: string, v: number) => decimals().get(market) ?? roughDecimals(v);
  const price = (market: string, v: number | null) => formatPrice(v, v === null ? undefined : digits(market, v));
  const waiting = () => <p class="jr-empty muted">{error() ? tl('Not read yet. Asking again shortly…') : tl('Reading…')}</p>;

  return (
    <section class="journal">
      <header class="jr-head">
        <span class="jr-title">{tl('Journal')}</span>
        <Show when={signedIn()}>
          <Tabs items={TABS.map(([id, label]) => ({ id, label: <span>{tl(label)}</span> }))} value={tab()} onChange={setTab} />
        </Show>
        <span class="grow" />
        <Show when={signedIn()}>
          <button class="jx-go jr-add" aria-label={tl('Add a trade')} onClick={() => setForm('new')}>
            <Icon name="plus" size={12} />
            <span class="long">{tl('Add a trade')}</span>
            <span class="short">{tl('Trade')}</span>
          </button>
        </Show>
        <button class="iconbtn" aria-label={tl('Close the journal')} data-tip="Back to the charts (Esc)" onClick={() => setJournalOpen(false)}>
          <Icon name="close" size={15} />
        </button>
      </header>
      <Show when={error()}>
        {(e) => (
          <div class="banner jr-fail">
            <span>▲ {e()}</span>
            <button class="tb" onClick={() => void refresh()}>
              {tl('Try again')}
            </button>
          </div>
        )}
      </Show>
      <div class="jr-body" ref={body}>
        <Show when={account()} fallback={waiting()}>
          <Show when={signedIn()} fallback={<SignInFirst onSignedIn={() => void readAccount()} />}>
            <Show when={!loaded() && trades().length === 0 && tab() !== 'review'}>{waiting()}</Show>
            <Show when={loaded() && trades().length === 0 && tab() !== 'review'}>
              <div class="jr-empty jr-first">
                <h2>{tl('No trades yet')}</h2>
                <p class="muted">{tl('Three ways in, and each fills itself in as far as it can:')}</p>
                <ul>
                  <li>{tl('Link an exchange account in Trade: its trades land here by themselves.')}</li>
                  <li>{tl('Draw a Long or Short position on a chart (Alt+L, Alt+S): price decides how it went.')}</li>
                  <li>{tl('Add one by hand: an entry and an exit are enough.')}</li>
                </ul>
                <button class="jx-go" onClick={() => setForm('new')}>
                  <Icon name="plus" size={12} />
                  <span>{tl('Add a trade')}</span>
                </button>
              </div>
            </Show>
            <Switch>
              <Match when={tab() === 'diary' && trades().length > 0}>
                <Diary
                  trades={trades()}
                  left={left()}
                  price={price}
                  period={period()}
                  onPeriod={setPeriod}
                  view={view()}
                  onView={setView}
                  selected={selected()}
                  onSelect={setSelected}
                  focus={focus()}
                  onFocus={setFocus}
                  said={(id) => said().get(id)}
                  onSay={(id, w) => {
                    changes++;
                    setTrades((list) => list.map((t) => (t.id === id ? { ...t, ...w } : t)));
                    void words.say(id, w);
                  }}
                  onAgain={() => void words.again()}
                  onChange={replace}
                  onEdit={setForm}
                  onRemove={(ids) => {
                    changes++;
                    ids.forEach(words.drop);
                    const gone = new Set(ids);
                    // Their drawings, still on the chart, are set to be kept out of the journal: the chart reads that, a market at a time.
                    for (const market of new Set(trades().filter((t) => gone.has(t.id) && t.drawingId !== null).map((t) => t.market))) setDrawingsChanged({ market });
                    batch(() => {
                      setSelected(null);
                      setTrades((list) => list.filter((x) => !gone.has(x.id)));
                    });
                  }}
                  onChart={showOnChart}
                  onShare={(trade) => setShare({ trade })}
                  scroller={body}
                />
              </Match>
              <Match when={tab() === 'dashboard' && trades().length > 0}>
                <Dashboard trades={trades()} left={left()} period={period()} onPeriod={setPeriod} onFocus={openFocus} onFill={openFill} onShare={(trades) => setShare({ trades, period: period() })} />
              </Match>
              <Match when={tab() === 'review'}>
                <Review trades={trades()} left={left()} onFill={openFill} />
              </Match>
            </Switch>
          </Show>
        </Show>
      </div>
      <Show when={share()} keyed>{(s) => ('trade' in s ? <ShareCard trade={s.trade} price={price} onClose={() => setShare(null)} /> : <ShareRun {...s} onClose={() => setShare(null)} />)}</Show>
      <Show when={form()} keyed>
        {(f) => (
          <TradeForm
            trade={f === 'new' ? undefined : f}
            setups={untrack(() => setupsOf(trades()))}
            price={price}
            digits={digits}
            onClose={() => setForm(null)}
            onDone={(t) => {
              if (f !== 'new') return batch(() => (replace(t), setForm(null)));
              changes++;
              batch(() => {
                setTrades((list) => [t, ...list]);
                setForm(null);
                setFocus(null);
                setView('all');
                setPeriod(ALL);
                setTab('diary');
                // Open where it stands among the others, with what there is left to say of it.
                setSelected(t.id);
              });
              requestAnimationFrame(() => body?.querySelector(`[data-trade="${t.id}"]`)?.scrollIntoView({ block: 'start' }));
            }}
          />
        )}
      </Show>
    </section>
  );
}

/** Before the journal opens, signing in: it is kept for a Telegram account. */
function SignInFirst(props: { onSignedIn(): void }) {
  return (
    <div class="jr-gate">
      <h2>{tl('Sign in with Telegram to keep a journal')}</h2>
      <p class="muted">
        {tl('Once you are signed in, every Long or Short position you draw on a chart lands here, and price decides how it went — open at the entry, then the target or the stop. The journal is kept with your account, so it follows you to any device you sign in on.')}
      </p>
      <AccountCard onSignedIn={props.onSignedIn} />
    </div>
  );
}
