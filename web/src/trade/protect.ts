// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Liquidation protection: the exchange never liquidates a position, tradoor
 * acts first, in steps, and the last step lives on the exchange.
 *
 * - A guard stop for the whole position, reduce-only, a buffer before the
 *   liquidation price, kept there as that price moves. It is on the exchange,
 *   so it protects with the browser closed. A stop of the person's own that
 *   already sits before it stands in for it.
 * - A warning when the price comes within the warn distance of liquidation.
 * - Within the act distance: part of the position closed at the market (again
 *   each time it comes back, a few times at most), or all of it.
 *
 * Set in Settings › Trading › Protection. Runs while tradoor is open, as the
 * algos do; with it closed only the guard stop works. An account on the order
 * core is protected there (crates/order, `protect`), any other by `Protector`
 * here; both decide alike. This file says it aloud, and keeps what they know
 * over a reload.
 */
import { createEffect, createMemo, createRoot, createSignal } from 'solid-js';
import { authHeaders } from '../lib/owner';
import { readJson, writePref } from '../lib/prefs';
import { toast } from '../lib/toasts';
import { tlf } from '../lib/i18n';
import { addMargin, cancel, flatten, hearProtect, liqOf, move, onCore, order, placeOf, protectCore, protectPrefs, trade } from './client';
import { price } from './format';
import { LOOK_MS, near, Protector, type Guarded, type ProtectNotice } from './protector';
import { freeFor, type AccountRef } from './protocol';

/** The guard stops placed, by account, coin and side, and their triggers: kept so a reload still knows its own. */
const KEY = 'liqGuards';
/** The positions this tab has warned of, and armed, in sessionStorage: every reload warned of the same ones again, and on
 *  a phone three warnings stacked over Buy and Sell; one armed before a reload stays armed. */
const SEEN_KEY = 'tradoor:protectSeen';
const FLAGS = ['warned', 'armed', 'inside'] as const;

const nameOf = (s: Pick<Guarded, 'account' | 'coin' | 'long'>) => `${s.account}|${s.coin}${s.long ? '' : '|short'}`;
/** All that is known, by name. */
let kept = new Map<string, Guarded>();
const known = (name: string): Guarded => {
  let s = kept.get(name);
  const [account, coin, short] = name.split('|') as [string, string, string?];
  if (!s) kept.set(name, (s = { account, coin, long: !short, trigger: 0, warned: false, armed: false, inside: false }));
  return s;
};
/** The guards as this browser has them: another tab may have placed some. */
function readPlaced(): void {
  for (const s of kept.values()) s.trigger = 0;
  for (const [name, at] of Object.entries((readJson(KEY) as Record<string, number> | null) ?? {})) known(name).trigger = at;
}
function readSeen(): void {
  try {
    const seen = (JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? 'null') as Record<string, string[]> | null) ?? {};
    for (const flag of FLAGS) for (const name of seen[flag] ?? []) known(name)[flag] = true;
  } catch {
    // Unreadable: a warning may come again.
  }
}

/** Whether an open order is a guard stop tradoor placed: its line is named so on the chart. */
export const isGuard = (account: string, coin: string, trigger: number | null): boolean => trigger !== null && [true, false].some((long) => near(kept.get(nameOf({ account, coin, long }))?.trigger ?? 0, trigger));

/** A message to this browser's own Telegram, Discord and web push, where it linked them: the server sends it. */
const say = (a: AccountRef, text: string) =>
  void fetch('/api/notify/me', { method: 'POST', headers: { ...authHeaders(), 'content-type': 'application/json' }, body: JSON.stringify({ text: `⚠ ${text} · ${a.label}${a.network === 'testnet' ? ' (testnet)' : ''}` }) }).catch(() => {});

/**
 * Only one tab of the browser acts: with tradoor open twice, both tabs placed a guard stop for the same
 * position when they looked in the same moment, and each sent the same warning to Telegram. Every tab shows its
 * own warnings; the tab holding this lock places, moves and acts, and when it closes the next one takes over.
 * A browser without Web Locks acts in each tab, as before.
 */
const [leader, setLeader] = createSignal(typeof navigator === 'undefined' || !navigator.locks);

const accountOf = (id: string) => trade.accounts().find((a) => a.id === id);

/** What the protection has to tell, on the page; and by Telegram, from the tab that acts alone. */
function show(m: ProtectNotice): void {
  const a = accountOf(m.account);
  const far = `${(m.distance * 100).toFixed(1)}%`;
  const warn = (title: string, body: string, ms = 15_000) => toast({ tone: 'warn', title, body }, ms);
  const send = (text: string) => a && leader() && say(a, `${m.coin}${text}`);
  switch (m.what) {
    case 'near':
      if (!m.deep) warn(tlf('{0} near liquidation', m.coin), tlf('{0} from liquidation at {1}', far, price(m.liq)));
      return void send(` ${m.long ? 'long' : 'short'} is ${far} from liquidation at ${price(m.liq)}`);
    case 'inside':
      return void warn(tlf('{0} near liquidation', m.coin), tlf('{0} from liquidation at {1}: inside the {2} protection acts at, so only the guard stop protects it', far, price(m.liq), `${protectPrefs().act}%`));
    case 'unguarded':
      warn(tlf('{0}: liquidation guard not placed', m.coin), m.why, 10_000);
      return void send(`: liquidation guard not placed — ${m.why}`);
    case 'margin':
      warn(tlf('{0} protected from liquidation', m.coin), tlf('${0} margin added, {1} from liquidation', m.usd.toFixed(2), far));
      return void send(`: $${m.usd.toFixed(2)} margin added, ${far} from liquidation`);
    case 'closed': {
      const part = protectPrefs().part;
      if (m.why) warn(tlf('{0}: protection could not act', m.coin), m.why);
      else warn(tlf('{0} protected from liquidation', m.coin), m.all ? tlf('Closed at the market, {0} from liquidation', far) : tlf('{0}% closed at the market, {1} from liquidation', part, far));
      return void send(m.why ? `: protection could not act — ${m.why}` : `: ${m.all ? 'closed' : `${part}% closed`} at the market, ${far} from liquidation`);
    }
  }
}

let started = false;

export function startProtect(): void {
  if (started) return;
  started = true;
  readPlaced();
  readSeen();
  let wrote = ['', ''];
  const write = () => {
    const names = (of: (s: Guarded) => unknown) => [...kept].filter(([, s]) => of(s)).map(([name]) => name);
    const now = [JSON.stringify(Object.fromEntries(names((s) => s.trigger).map((n) => [n, kept.get(n)!.trigger]))), JSON.stringify(Object.fromEntries(FLAGS.map((f) => [f, names((s) => s[f])])))];
    if (leader() && now[0] !== wrote[0]) writePref(KEY, now[0]!);
    if (now[1] !== wrote[1])
      try {
        sessionStorage.setItem(SEEN_KEY, now[1]!);
      } catch {
        // Storage full or closed: warnings may repeat after a reload, nothing worse.
      }
    wrote = now;
  };
  /** What one of the two has of its accounts, in the place of what was known of them. */
  const keep = (mine: (account: string) => boolean, sides: Guarded[]) => {
    kept = new Map([...[...kept].filter(([, s]) => !mine(s.account)), ...sides.map((s) => [nameOf(s), { ...s }] as const)]);
    write();
  };

  hearProtect((m) => (m.t === 'protect' ? show(m) : keep((id) => id === m.account, m.sides)));
  const here = () => trade.accounts().filter((a) => a.mode === 'trade' && !onCore(a));
  const protector: Protector = new Protector({
    now: Date.now,
    accounts: () => here().map((a) => ({ id: a.id, state: trade.states()[a.id] })),
    liqOf: (id, p) => liqOf(accountOf(id)!, p),
    free: (id, coin) => freeFor(trade.states()[id], coin),
    decimals: (id, coin) => {
      const m = trade.markets()[placeOf(accountOf(id)!)]?.get(coin);
      return { size: m?.szDecimals ?? 4, price: m?.pxDecimals ?? 8 };
    },
    stop: (id, coin, buy, size, trigger) => order(id, { coin, buy, size, kind: 'stop', trigger, reduceOnly: true }),
    reduce: (id, coin, buy, size) => order(id, { coin, buy, size, kind: 'market', reduceOnly: true }),
    move,
    cancel: (id, coin, oids) => cancel(id, oids.map((oid) => ({ coin, oid }))),
    close: flatten,
    margin: addMargin,
    tell: show,
    keep: () => remember(),
  });
  const remember = () => {
    const ids = new Set(here().map((a) => a.id));
    keep((id) => ids.has(id), protector.kept().filter((s) => ids.has(s.account)));
  };
  protector.recall([...kept.values()]);

  createRoot(() => {
    const locked = createMemo(() => trade.vault().locked);
    /** The core has to be told what is known: at first, and once this tab takes over, as another has placed since. */
    let tell = true;
    createEffect(() => {
      const o = protectPrefs();
      protectCore({ rules: o.on && !locked() ? o : null, lead: leader(), guards: trade.guards(), ...(tell ? { kept: [...kept.values()] } : {}) });
      tell = false;
    });
    // Held until the tab closes.
    void navigator.locks?.request('tradoor-protect', () => {
      readPlaced();
      protector.recall([...kept.values()]);
      tell = true;
      setLeader(true);
      return new Promise<void>(() => {});
    });
    setInterval(() => {
      const o = protectPrefs();
      if (!o.on || locked()) return;
      protector.check(o, leader());
      remember();
    }, LOOK_MS);
  });
}
