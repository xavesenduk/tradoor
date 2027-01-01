// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! An account's perpetuals on Bitunix. Orders go over REST alone; what comes
//! of them is on the account's stream. Its lists come from another place than
//! that and may be a moment behind: what was just heard outweighs them, and
//! they are read once more when they have surely caught up.

use crate::cell::{Cell, RefCell};
use std::rc::Rc;

use super::api::{no_in, rows, Got, Op};
use super::exits::{exit_of, exits_in, leg_at, legs_of, parts, there, unsized_of, worded, Exit, Legs as Carried, SL, TP};
use super::words::{refused, GONE, NO_POSITION};
use super::Bitunix;
use crate::account::{Account, Desk};
use crate::digits::read;
use crate::figures::{fixed, most, or, print, some};
use crate::hub::Markets;
use crate::json::{at, num, Json, Query, Row};
use crate::kinds::{is_market_id, is_usdc, Ask, Fill, Held, Legs, Market, Name, No, Order, Paid, Past, Ref, StopAsk, Tif, Told};
use crate::ledger::{dir_of, left, Ledger, Whole};
use crate::map::{Map, Set};
use crate::pace::Pace;
use crate::run::{all, pooled, Soon};
use crate::time::iso;
use crate::words::{gone, key_refused, own_fault, unanswered};

/// Its one line.
const USER: usize = 0;
/// How long its lists may be behind its stream; and a little past that.
const LAG_MS: f64 = 2_000.0;
const PAST_MS: f64 = 100.0;
/// Requests at once: their pace is kept by each kind's own.
const AT_ONCE: usize = 8;
/// The most orders in one cancel.
const CANCELS: usize = 20;
const DAY_MS: f64 = 86_400_000.0;
const NO_ENTRY: &str = "Bitunix takes no stop that opens a position over its API: use a limit order here, or place the stop on Bitunix's own site";
/// So many orders are remembered by what the stream leaves out of them.
const KEPT: usize = 1000;
/// What was heard is held against a list for so long at most.
const HEARD_MS: f64 = 60_000.0;
/// Once an order was moved, when its size there is looked at, each so long after the last.
const LOOKS: [f64; 6] = [100.0, 300.0, 300.0, 600.0, 1_000.0, 2_000.0];
/// How often the list of fills is read again for one the stream told of, and the list of orders for one it said too little of.
const TRIES: u32 = 8;
const LISTINGS: u32 = 5;

/// What tradoor asked of an order, by its client id: the stream does not say what it reduces.
#[derive(Clone, Copy)]
struct Sent {
    buy: bool,
    reduce: bool,
    at: f64,
}

/// One of its two wallets: its equity, what is locked, what is free.
#[derive(Clone, Copy, Default)]
struct Wallet {
    value: f64,
    locked: f64,
    free: f64,
}

/// An order moved, whose size there is still to be looked at.
struct Moved {
    r: Ref,
    price: f64,
    /// Its whole size, what has filled with it; and whether some had.
    size: f64,
    partly: bool,
    legs: Carried,
    /// What it is looked at as, and its number among the moves.
    name: Name,
    n: u32,
}

/// Something read again in a moment, once however often it is asked for by then.
#[derive(Clone, Copy)]
pub enum Soonest {
    Open,
    Fills,
}

/// What was heard of something, and when.
type Heard<T> = RefCell<Map<(f64, T)>>;

pub struct State {
    own: Bitunix,
    pub pace: Pace,
    soon: [Cell<bool>; 2],
    /// The lists are to be read once more.
    late: Cell<bool>,
    usdc: Cell<Wallet>,
    filled_to: Cell<f64>,

    sent: RefCell<Map<Sent>>,
    /// Orders tradoor asked to have cancelled: the end of one needs no explaining.
    asked: RefCell<Set>,
    /// Each open position's id and whether it is a short, by the key it is held under: a close names it in hedge mode, a
    /// TP / SL always.
    pids: RefCell<Map<(Name, bool)>>,
    pub exits: RefCell<Map<Exit>>,
    pub heard_exits: Heard<Option<Exit>>,
    /// A position's size and its id.
    heard_sizes: Heard<(f64, Name)>,
    /// The TP / SL an open order carries: a move that leaves them out would drop them.
    carried: RefCell<Map<Carried>>,
    /// How much of an order the stream said has filled, until the list of fills has it all.
    owed: RefCell<Map<f64>>,
    owed_tries: Cell<u32>,
    /// What each market last filled at, for a position told without its entry.
    last_fill: RefCell<Map<(f64, f64)>>,
    /// Orders the stream told of that only the list says enough of, and how often it was read for them.
    unlisted: RefCell<Map<u32>>,
    /// A move takes what is left of an order, not its whole size: found out on the first one filled in part.
    takes_left: Cell<Option<bool>>,
    /// Orders moved whose size is still to be looked at, each with its last move: a later one looks for itself.
    looking: RefCell<Map<u32>>,
}

impl State {
    fn mark(&self, set: &RefCell<Set>, id: &Name) {
        let mut set = set.borrow_mut();
        set.set(id, ());
        set.keep(KEPT);
    }
}

#[derive(Clone)]
pub struct BitunixDesk(pub Rc<State>);

/// A time: its lists' are in ms, its stream's are written out to the nanosecond.
pub fn when(v: &Json) -> f64 {
    if v.text().contains('T') { iso(v.text()).unwrap_or(0.0) } else { v.num() }
}

/// A status, which it has sent with a line after it (`NEW_`).
pub fn plain<'j>(s: &'j Json) -> &'j str {
    s.text().trim_end_matches('_')
}

/// A field that goes by one name or another.
pub fn or_text<'j>(x: &'j Json, name: &str, other: &str) -> &'j str {
    let text = at(x, name).text();
    if text.is_empty() { at(x, other).text() } else { text }
}

fn is_open(status: &str) -> bool {
    matches!(status, "INIT" | "NEW" | "PART_FILLED")
}

/// How an order ended, in the ledger's words.
pub fn ended(status: &str) -> Name {
    match status {
        "FILLED" => "filled".into(),
        "CANCELED" | "PART_FILLED_CANCELED" | "SYSTEM_CANCELED" => "canceled".into(),
        "EXPIRED" => "expired".into(),
        "FAILED" => "rejected".into(),
        other => other.to_ascii_lowercase().into(),
    }
}

fn tif_in(tif: Tif) -> &'static str {
    match tif {
        Tif::Gtc => "GTC",
        Tif::Alo => "POST_ONLY",
        Tif::Ioc => "IOC",
    }
}

fn short(x: &Json) -> bool {
    let side = at(x, "side").text();
    side.starts_with("SHORT") || side.starts_with("SELL")
}

fn key_of(l: &Ledger, m: &Market, short: bool) -> Name {
    match (l.hedge, short) {
        (false, _) => m.symbol.clone(),
        (true, true) => format!("{}:short", m.symbol).into(),
        (true, false) => format!("{}:long", m.symbol).into(),
    }
}

/// The dollar a market is margined in, each a wallet of its own.
fn margin_of(m: &Market) -> &'static str {
    if m.usdc() { "USDC" } else { "USDT" }
}

/// What one of its wallets says.
fn money(x: &Json) -> Wallet {
    let (cross, locked) = (num(x, "crossUnrealizedPNL"), num(x, "frozen") + num(x, "margin"));
    let (mut free, out) = (num(x, "available"), num(x, "transfer"));
    // Now and then it counts what is locked as free as well, for a moment: what can be moved out tells the two apart.
    let sure = out + num(x, "bonus") - cross.min(0.0);
    if out > 0.0 && locked > 0.0 && (free - locked - sure).abs() < 0.01 {
        free = sure;
    }
    Wallet { value: free + locked + cross + num(x, "isolationUnrealizedPNL"), locked, free: free + cross }
}

/// A wallet's row, in a list of them or by itself.
fn wallet<'j, 'a>(d: &'j Json<'a>, coin: &str) -> &'j Json<'a> {
    let is = |x: &&Json| matches!(at(x, "marginCoin").text(), c if c == coin || c.is_empty());
    let one = if let Json::List(l) = d { l.iter().find(|x| at(x, "marginCoin").text() == coin) } else { Some(d).filter(is) };
    one.unwrap_or(&Json::Null)
}

/// What funding came to over one position: taken above zero, paid below.
fn payment(ms: &Markets, x: &Json, time: f64) -> Option<Paid> {
    let (m, amount) = (ms.symbol(at(x, "symbol").text(), false)?, num(x, "funding"));
    some(amount).then(|| Paid { coin: m.coin.clone(), time, amount, rate: f64::NAN, size: 0.0 })
}

/// What was heard so lately that a list asked for then may not have it yet.
fn fresh<T: Clone>(heard: &Heard<T>, l: &Ledger, asked: u64) -> Vec<(Name, T)> {
    let mut heard = heard.borrow_mut();
    let old: Vec<Name> = heard.iter().filter(|(_, h)| l.now - h.0 >= HEARD_MS).map(|(k, _)| k.clone()).collect();
    old.iter().for_each(|k| drop(heard.take(k)));
    let from = l.as_of(asked);
    heard.iter().filter(|(_, h)| h.0 > from).map(|(k, h)| (k.clone(), h.1.clone())).collect()
}

impl BitunixDesk {
    pub fn new(own: Bitunix) -> BitunixDesk {
        BitunixDesk(Rc::new(State {
            own,
            pace: Pace::default(),
            soon: Default::default(),
            late: Cell::new(false),
            usdc: Cell::default(),
            filled_to: Cell::new(0.0),
            sent: RefCell::default(),
            asked: RefCell::default(),
            pids: RefCell::default(),
            exits: RefCell::default(),
            heard_exits: RefCell::default(),
            heard_sizes: RefCell::default(),
            carried: RefCell::default(),
            owed: RefCell::default(),
            owed_tries: Cell::new(0),
            last_fill: RefCell::default(),
            unlisted: RefCell::default(),
            takes_left: Cell::new(None),
            looking: RefCell::default(),
        }))
    }

    /// With its stream down, the lists say what came of what was asked.
    fn see(&self, a: &Account) {
        if !a.line(USER) {
            a.snapshot();
        }
    }

    pub fn soon(&self, a: &Account, what: Soonest) {
        if self.0.soon[what as usize].replace(true) {
            return;
        }
        let me = self.clone();
        a.go(|a| async move {
            a.hub.run.sleep(if let Soonest::Open = what { 120.0 } else { 150.0 }).await;
            me.0.soon[what as usize].set(false);
            match what {
                Soonest::Open => me.read_open(&a).await,
                Soonest::Fills => me.read_fills(&a).await,
            }
        });
    }

    /// The lists and the stream say different things: read once more when the lists have surely caught up.
    fn once_more(&self, a: &Account) {
        if self.0.late.replace(true) {
            return;
        }
        let me = self.clone();
        a.go(|a| async move {
            let lag = a.ledger.borrow().lag;
            a.hub.run.sleep(lag + PAST_MS).await;
            me.0.late.set(false);
            if !a.stopped() {
                a.refresh();
                me.soon(&a, Soonest::Open);
            }
        });
    }

    // ---- its positions ----

    /// The position of an id, where it is held: one turned over may be known by its new id before it shows.
    pub fn held_as<'l>(&self, l: &'l Ledger, pid: &str) -> Option<&'l Held> {
        let pids = self.0.pids.borrow();
        let (key, (_, short)) = pids.iter().find(|(_, (id, _))| **id == *pid)?;
        l.positions.get(key).filter(|p| (p.size < 0.0) == *short)
    }

    pub fn pid_of(&self, a: &Account, m: &Market, short: bool) -> Option<Name> {
        let key = key_of(&a.ledger.borrow(), m, short);
        self.0.pids.borrow().get(&key).filter(|(_, is)| *is == short).map(|(id, _)| id.clone())
    }

    fn held(&self, a: &Account, l: &mut Ledger, ms: &Markets, x: &Json) -> Option<(Name, Held)> {
        let m = ms.symbol(at(x, "symbol").text(), false)?;
        let (amount, short) = (num(x, "qty").abs(), short(x));
        let size = if short { -amount } else { amount };
        let (entry, pnl, leverage, margin) = (num(x, "avgOpenPrice"), num(x, "unrealizedPNL"), num(x, "leverage"), num(x, "margin"));
        let (cross, value) = (at(x, "marginMode").text() != "ISOLATION", (size * entry + pnl).abs());
        let key = key_of(l, m, short);
        self.0.pids.borrow_mut().set(&key, (at(x, "positionId").text().into(), short));
        l.set_up.set(&m.symbol, (leverage, cross));
        let p = Held {
            coin: m.coin.clone(),
            size,
            entry,
            value,
            pnl,
            roe: if margin > 0.0 { pnl / margin } else { 0.0 },
            liquidation: Some(num(x, "liqPrice")).filter(|v| *v > 0.0),
            leverage,
            cross,
            margin,
            funding: num(x, "funding"),
            maint: self.0.own.maint_of(&a.hub, &m.symbol, value),
            ratio: None,
        };
        Some((key, p))
    }

    // ---- the account, read ----

    fn figures(&self, a: &Account, w: &Got, p: &Got, u: Option<&Got>, asked: u64) -> bool {
        let (wd, pd, ud) = (w.data(), p.data(), u.filter(|u| u.no.is_none()).map(Got::data));
        let (x, s) = (wallet(&wd, "USDT"), &*self.0);
        let (mut strange, mut late): (Vec<&str>, bool) = (Vec::new(), false);
        a.keep(|l, ms| {
            if w.no.is_none() {
                l.set_hedge(at(x, "positionMode").text() == "HEDGE");
            }
            if p.no.is_none() {
                s.pids.borrow_mut().clear();
                let mut held: Vec<(Name, Held)> = Vec::new();
                for r in pd.list().iter().filter(|r| some(num(r, "qty"))) {
                    match self.held(a, l, ms, r) {
                        Some(p) => held.push(p),
                        None => strange.push(at(r, "symbol").text()),
                    }
                }
                for (key, (size, pid)) in fresh(&s.heard_sizes, l, asked) {
                    let (now, listed) = (l.positions.get(&key).filter(|p| p.size == size), held.iter().position(|(k, _)| *k == key));
                    if listed.map_or(0.0, |i| held[i].1.size) == size || (some(size) && now.is_none()) {
                        continue;
                    }
                    late = true;
                    match (now, listed) {
                        (Some(now), Some(i)) => held[i].1 = now.clone(),
                        (Some(now), None) => held.push((key.clone(), now.clone())),
                        (None, Some(i)) => drop(held.remove(i)),
                        (None, None) => {}
                    }
                    let mut pids = s.pids.borrow_mut();
                    if some(size) {
                        pids.set(&key, (pid, size < 0.0));
                    } else {
                        pids.take(&key);
                    }
                }
                l.hold(ms, held, Some(asked));
            }
            // An account that never had USDC there may be told so as an error: none, then.
            if let Some(ud) = &ud {
                s.usdc.set(money(wallet(ud, "USDC")));
            }
            if w.no.is_none() {
                let (usdt, usdc) = (money(x), s.usdc.get());
                l.balance(ms, usdt.value + usdc.value, usdt.locked + usdc.locked, usdt.free, Some(usdc.free));
            }
        });
        for symbol in strange {
            a.complain(&format!("Bitunix holds a position in {symbol}, which it lets no API trade: close it on Bitunix"), f64::INFINITY);
        }
        if late {
            self.once_more(a);
        }
        p.no.is_none() && w.no.is_none()
    }

    /// The open orders and the TP / SL alone.
    pub async fn read_open(&self, a: &Account) {
        let asked = a.keep(|l, _| l.asking());
        let lists = all(vec![Box::pin(self.pages(a, Op::Open, "", "orderList")) as Soon<_>, Box::pin(self.pages(a, Op::Exits, "", ""))]).await;
        if lists.iter().any(|l| no_in(l).is_some()) {
            a.unread();
        }
        self.listed(a, &lists[0], &lists[1], asked);
    }

    fn listed(&self, a: &Account, open: &[Got], exits: &[Got], asked: u64) {
        let s = &*self.0;
        let late = a.keep(|l, ms| {
            let mut late = false;
            let mut take = |l: &mut Ledger, list: Vec<Told>, waits: bool| {
                let mut ids = Set::default();
                list.iter().for_each(|t| ids.set(&t.id, ()));
                let of = |o: &Order| o.trigger.is_some() == waits;
                l.tell(list, Some(Whole { of: &of, asked }));
                let now: Vec<&Name> = l.open.iter().filter(|(_, o)| of(o)).map(|(id, _)| id).collect();
                late |= now.len() != ids.len() || now.iter().any(|id| !ids.has(id));
            };
            let (listed, waiting) = (no_in(open).is_none(), no_in(exits).is_none());
            if listed {
                s.carried.borrow_mut().clear();
                let list = open.iter().flat_map(|g| rows(&g.data(), "orderList").iter().filter_map(|o| self.told(l, ms, o)).collect::<Vec<_>>()).collect();
                take(l, list, false);
                let mut unlisted = s.unlisted.borrow_mut();
                let tried: Vec<(Name, u32)> = unlisted.iter().map(|(id, n)| (id.clone(), *n)).collect();
                for (id, tries) in tried {
                    if l.open.has(&id) || tries > LISTINGS {
                        unlisted.take(&id);
                    } else {
                        unlisted.set(&id, tries + 1);
                    }
                }
            }
            if waiting {
                let mut now = s.exits.borrow_mut();
                now.clear();
                for e in exits.iter().flat_map(|g| g.data().list().iter().map(exit_of).collect::<Vec<_>>()) {
                    now.set(&e.id.clone(), e);
                }
                for (id, e) in fresh(&s.heard_exits, l, asked) {
                    match e {
                        Some(e) => now.set(&id, e),
                        None => drop(now.take(&id)),
                    }
                }
                let list = now.values().flat_map(|e| self.told_exit(l, ms, e, "NEW")).collect();
                take(l, list, true);
            }
            late || (listed && !s.unlisted.borrow().is_empty())
        });
        if late {
            self.once_more(a);
        }
    }

    /// The latest fills: a week's at first, then what came since the last.
    async fn read_fills(&self, a: &Account) {
        let (s, to) = (&*self.0, self.0.filled_to.get());
        let since = if some(to) { to - 60_000.0 } else { a.now() - 7.0 * DAY_MS };
        let pages = self.pages(a, Op::Fills, &print(since), "tradeList").await;
        if no_in(&pages).is_some() {
            return a.unread();
        }
        a.keep(|l, ms| {
            let mut fills: Vec<Fill> = Vec::new();
            for got in &pages {
                fills.extend(rows(&got.data(), "tradeList").iter().filter_map(|f| fill(l, ms, f)));
            }
            tradoor_core::sort::insertion_sort_by(&mut fills, |x, y| x.time < y.time);
            l.filled(fills);
            s.filled_to.set(l.fills.iter().fold(to, |t, f| most(t, f.time)));
            // The stream tells of a fill before the list has it: read again until it does.
            let mut owed = s.owed.borrow_mut();
            let had: Vec<Name> = owed.iter().filter(|(id, size)| l.fills.iter().filter(|f| f.order == **id).fold(0.0, |n, f| n + f.size) >= **size * 0.999_999).map(|(id, _)| id.clone()).collect();
            for id in &had {
                owed.take(id);
            }
        });
        let tries = s.owed_tries.get();
        if s.owed.borrow().is_empty() || tries >= TRIES {
            s.owed.borrow_mut().clear();
            return s.owed_tries.set(0);
        }
        s.owed_tries.set(tries + 1);
        let me = self.clone();
        a.go(|a| async move {
            a.hub.run.sleep(250.0 * f64::from(tries + 1)).await;
            if !a.stopped() {
                me.soon(&a, Soonest::Fills);
            }
        });
    }

    // ---- what the account stream says ----

    fn heard_order(&self, a: &Account, d: &Json) {
        let s = &*self.0;
        let id: Name = at(d, "orderId").text().into();
        let (status, filled) = (plain(at(d, "orderStatus")), num(d, "dealAmount"));
        let was = a.ledger.borrow().open.get(&id).map(|o| o.whole - o.size);
        let sent = s.sent.borrow().get(at(d, "clientId").text()).copied();
        if filled > was.unwrap_or(0.0) + 1e-12 || status.starts_with("FILLED") || status.starts_with("PART_FILLED") {
            let price = num(d, "averagePrice");
            if price > 0.0 {
                s.last_fill.borrow_mut().set(&at(d, "symbol").text().into(), (a.now(), price));
            }
            if filled > 0.0 {
                s.owed.borrow_mut().set(&id, filled);
            }
            s.owed_tries.set(0);
            self.soon(a, Soonest::Fills);
            a.refresh();
        }
        // One made elsewhere: the stream leaves out what it reduces, so it is read from the list.
        if was.is_none() && sent.is_none() {
            if !is_open(status) {
                // Over before a list showed it: one from a moment before is not to bring it on.
                s.unlisted.borrow_mut().take(&id);
                return a.keep(|l, _| l.forget(&id));
            }
            s.unlisted.borrow_mut().set(&id, 0);
            return self.soon(a, Soonest::Open);
        }
        a.keep(|l, ms| {
            let Some(mut t) = self.told(l, ms, d) else { return };
            if !t.open {
                s.carried.borrow_mut().take(&id);
                if status != "FILLED" && !s.asked.borrow().has(&id) {
                    t.why = match (t.past.order.tif, t.past.order.kind) {
                        (Some(Tif::Ioc), _) | (_, "Market") => Some("what did not fill at once was cancelled".into()),
                        (Some(Tif::Alo), _) if !some(filled) && sent.is_some_and(|s| l.now - s.at < 5_000.0) => Some("post only, and it would have crossed the book".into()),
                        _ => None,
                    };
                }
            }
            l.tell(vec![t], None);
        });
    }

    /// A position's new size comes at once, without its entry or its liquidation price: those are read again.
    fn heard_position(&self, a: &Account, d: &Json) {
        let s = &*self.0;
        a.refresh();
        a.keep(|l, ms| {
            let Some(m) = ms.symbol(at(d, "symbol").text(), false) else { return };
            let (mode, short, pid) = (at(d, "positionMode").text(), short(d), at(d, "positionId").text());
            if !mode.is_empty() {
                l.set_hedge(mode == "HEDGE");
            }
            let key = key_of(l, m, short);
            let amount = if at(d, "event").text() == "CLOSE" { 0.0 } else { num(d, "qty").abs() };
            let size = if short { -amount } else { amount };
            {
                let mut pids = s.pids.borrow_mut();
                if some(amount) {
                    pids.set(&key, (pid.into(), short));
                } else if pids.get(&key).is_some_and(|(id, _)| **id == *pid) {
                    pids.take(&key);
                } else {
                    // One-way, a position turned over: the old one's end is not the new one's.
                    return;
                }
            }
            s.heard_sizes.borrow_mut().set(&key, (l.now, (size, pid.into())));
            let was = l.positions.get(&key).filter(|p| (p.size < 0.0) == short);
            let before = was.map_or(0.0, |w| w.size.abs());
            let (pnl, leverage, margin) = (num(d, "unrealizedPNL"), num(d, "leverage"), num(d, "margin"));
            let price = match s.last_fill.borrow().get(&m.symbol) {
                Some((at, price)) if l.now - at < 3_000.0 => *price,
                _ => ms.marks.get(&m.coin).copied().unwrap_or(0.0) - if some(size) { pnl / size } else { 0.0 },
            };
            let entry = match was {
                Some(was) if amount <= before => was.entry,
                _ if some(amount) => (before * was.map_or(0.0, |w| w.entry) + (amount - before) * price) / amount,
                _ => 0.0,
            };
            if some(amount) && !(entry > 0.0) {
                return;
            }
            let p = Held {
                coin: m.coin.clone(),
                size,
                entry,
                value: (size * entry + pnl).abs(),
                pnl,
                roe: if margin > 0.0 { pnl / margin } else { 0.0 },
                liquidation: was.and_then(|w| w.liquidation),
                leverage,
                cross: at(d, "marginMode").text() != "ISOLATION",
                margin,
                funding: num(d, "funding"),
                maint: None,
                ratio: None,
            };
            l.hold(ms, vec![(key, p)], None);
        });
    }

    /// An order as a list or the stream has it.
    fn told(&self, l: &Ledger, ms: &Markets, o: &Json) -> Option<Told> {
        let m = ms.symbol(at(o, "symbol").text(), false)?;
        let text = |k: &str| at(o, k).text();
        let (id, cid): (Name, &str) = (text("orderId").into(), text("clientId"));
        let (was, sent) = (l.open.get(&id), self.0.sent.borrow().get(cid).copied());
        // The stream has names of its own for some of it.
        let (status, size, filled) = (or_text(o, "status", "orderStatus").trim_end_matches('_'), num(o, "qty"), or(num(o, "tradeQty"), num(o, "dealAmount")));
        let market = or_text(o, "orderType", "type") == "MARKET" || is_market_id(cid);
        let (legs, open) = (legs_of(o), is_open(status));
        if open && legs.iter().any(there) {
            self.0.carried.borrow_mut().set(&id, legs);
        }
        let made = when(at(o, "ctime"));
        let order = Order {
            coin: m.coin.clone(),
            oid: 0,
            cloid: Some(cid).filter(|c| !c.is_empty()).map(Into::into),
            buy: was.map(|w| w.buy).or(sent.map(|s| s.buy)).unwrap_or(text("side") == "BUY"),
            price: if market { 0.0 } else { num(o, "price") },
            size: left(size, filled, m.grid.sz_decimals),
            whole: size,
            kind: if market { "Market" } else { "Limit" },
            trigger: None,
            condition: String::new(),
            reduce_only: match at(o, "reduceOnly") {
                Json::Bool(is) => *is,
                _ => was.map(|w| w.reduce_only).or(sent.map(|s| s.reduce)).unwrap_or(false),
            },
            of_position: false,
            tif: match text("effect") {
                _ if market => None,
                "POST_ONLY" => Some(Tif::Alo),
                "IOC" | "FOK" => Some(Tif::Ioc),
                _ => Some(Tif::Gtc),
            },
            time: made,
        };
        Some(Told { id, open, past: Past { order, status: ended(status), at: or(when(at(o, "mtime")), made) }, why: None, avg: 0.0 })
    }

    // ---- orders ----

    /// One by one: twenty go in a second so, and ten in its batches of five.
    async fn send_one(&self, a: &Account, k: &Ask, halts: u32) -> No {
        {
            let mut sent = self.0.sent.borrow_mut();
            sent.set(&k.id, Sent { buy: k.buy, reduce: k.reduce_only, at: a.now() });
            sent.keep(KEPT);
        }
        let hedge = a.ledger.borrow().hedge;
        let pid = if hedge && k.reduce_only { self.pid_of(a, &k.m, k.buy) } else { None };
        if hedge && k.reduce_only && pid.is_none() {
            return Some(NO_POSITION.into());
        }
        let g = &k.m.grid;
        let mut row = Row::default().text("clientId", &k.id).text("effect", tif_in(k.tif)).text("orderType", "LIMIT");
        if let Some(pid) = &pid {
            row = row.text("positionId", pid);
        }
        row = row.text("price", &g.px(k.price)).text("qty", &g.qty(k.size));
        if k.reduce_only {
            row = row.yes("reduceOnly", true);
        }
        // In hedge mode a close goes by its position's side: a long is closed with BUY and CLOSE.
        let buy = k.buy != (hedge && k.reduce_only);
        let mut legs = Carried::default();
        for (side, at) in [(TP, k.tp), (SL, k.sl)] {
            if some(at) {
                legs[side] = leg_at(g, at);
            }
        }
        row = worded(row.text("side", if buy { "BUY" } else { "SELL" }), &k.m.symbol, &legs, true);
        if hedge {
            row = row.text("tradeSide", if k.reduce_only { "CLOSE" } else { "OPEN" });
        }
        let no = self.enter(a, Op::Order, Query::default(), row.end(), (!k.reduce_only).then_some(halts)).await.no;
        // It may be a mode or a position changed elsewhere: read again, so the next goes right.
        if no.as_deref().is_some_and(|no| !unanswered(no)) {
            a.refresh();
        }
        no
    }

    /// An order as it is asked for: by its id there, or by tradoor's.
    fn by(row: Row, r: &Ref) -> Row {
        match (&r.id, &r.cid) {
            (Some(id), _) => row.text("orderId", id),
            (None, cid) => row.text("clientId", cid.as_deref().unwrap_or("")),
        }
    }

    async fn move_of(&self, a: &Account, w: &Moved, size: f64) -> No {
        let g = &w.r.m.grid;
        self.post(a, Op::Move, worded(Self::by(Row::default(), &w.r).text("price", &g.px(w.price)).text("qty", &g.qty(size)), &w.r.m.symbol, &w.legs, true)).await
    }

    /// Bitunix's page does not say whether a move's size is the order's whole one or what is left of it, and more may have
    /// filled on the way: looked at once it is there, while nobody waits for it, and put right.
    async fn size_of(&self, a: &Account, w: &Moved) {
        let (s, r, m) = (&*self.0, &w.r, &w.r.m);
        let last = || s.looking.borrow().get(&w.name) == Some(&w.n);
        let mut no: No = None;
        for ms in LOOKS {
            a.hub.run.sleep(ms).await;
            if !last() {
                return;
            }
            let q = match (&r.id, &r.cid) {
                (Some(id), _) => Query::default().with("orderId", id),
                (None, cid) => Query::default().with("clientId", cid.as_deref().unwrap_or("")),
            };
            let got = self.get(a, Op::Detail, q).await;
            if !last() {
                return;
            }
            let now = got.data();
            if now == Json::Null || Some(num(&now, "price")) != read(&m.grid.px(w.price)) {
                continue;
            }
            if !is_open(plain(at(&now, "status"))) {
                return;
            }
            if num(&now, "qty") <= w.size + m.grid.step / 2.0 {
                if w.partly && s.takes_left.get().is_none() {
                    s.takes_left.set(Some(false));
                }
                return;
            }
            s.takes_left.set(Some(true));
            let rest = m.grid.on_step(w.size - num(&now, "tradeQty"));
            // Refused, it is looked at and asked for again; put right, it is looked at once more.
            let right = |x: Ref| -> Soon<'_, No> {
                Box::pin(async move {
                    if !last() {
                        None
                    } else if rest >= m.grid.min_qty {
                        self.move_of(a, w, rest).await
                    } else {
                        self.take_off(a, std::slice::from_ref(&x)).await.pop().flatten()
                    }
                })
            };
            no = a.shift(r.clone(), right).await;
            if no.as_deref().is_some_and(gone) {
                return;
            }
        }
        if let Some(no) = no {
            a.complain(&format!("Bitunix made your {} order larger than {} as it was moved, and it could not be put right: {no}", m.coin, print(w.size)), 60_000.0);
        }
    }

    async fn cancel(&self, a: &Account, list: &[&Ref]) -> Vec<No> {
        let names: Vec<String> = list.iter().map(|r| Self::by(Row::default(), r).end()).collect();
        let row = Row::default().raw("orderList", &format!("[{}]", names.join(","))).text("symbol", &list[0].m.symbol);
        let got = self.enter(a, Op::Cancel, Query::default(), row.end(), None).await;
        let d = got.data();
        let of = |r: &Ref| match (&got.no, row_of(&d, "failureList", r)) {
            (Some(no), _) => Some(no.clone()),
            (None, Some(failed)) => Some(refused(failed)),
            // One that its answer passes over may stand.
            (None, None) => row_of(&d, "successList", r).is_none().then(|| own_fault("Bitunix")),
        };
        list.iter().map(|r| of(r)).collect()
    }
}

/// An order in a list of a cancel's answer.
fn row_of<'j, 'a>(d: &'j Json<'a>, rows: &str, r: &Ref) -> Option<&'j Json<'a>> {
    let is = |o: &&Json| match (&r.id, &r.cid) {
        (Some(id), _) => *or_text(o, "orderId", "id") == **id,
        (None, cid) => Some(at(o, "clientId").text()) == cid.as_deref(),
    };
    at(d, rows).list().iter().find(is)
}

/// A trade as its list has it.
fn fill(l: &Ledger, ms: &Markets, f: &Json) -> Option<Fill> {
    let text = |k: &str| at(f, k).text();
    let (m, size, pnl, buy) = (ms.symbol(text("symbol"), false)?, num(f, "qty"), num(f, "realizedPNL"), text("side") == "BUY");
    if !(size > 0.0) {
        return None;
    }
    let closing = if at(f, "reduceOnly").yes() || some(pnl) { Some(true) } else { l.hedge.then_some(false) };
    Some(Fill {
        coin: m.coin.clone(),
        price: num(f, "price"),
        size,
        buy,
        time: when(at(f, "ctime")),
        dir: dir_of(&m.coin, buy, closing),
        pnl,
        fee: num(f, "fee"),
        oid: 0,
        tid: 0,
        xid: format!("{}:{}", m.symbol, text("tradeId")).into(),
        crossed: text("roleType") != "MAKER",
        cloid: Some(text("clientId")).filter(|c| !c.is_empty()).map(Into::into),
        order: text("orderId").into(),
    })
}

impl Desk for BitunixDesk {
    fn begins(&self, l: &mut Ledger) {
        l.lag = LAG_MS;
    }

    fn patience(&self) -> u32 {
        2
    }

    fn at_once(&self) -> bool {
        true
    }

    fn behind(&self, a: &Account) {
        self.once_more(a);
    }

    fn anew(&self) -> bool {
        self.0.takes_left.get() != Some(false)
    }

    // ---- its line ----

    fn streaming(&self, a: &Account) -> bool {
        a.line(USER)
    }

    fn up(&self, a: &Account, _line: usize) {
        a.snapshot();
        // What happened just before the line was up, its lists may not have yet, and nothing tells it again.
        a.go(|a| async move {
            let lag = a.ledger.borrow().lag;
            a.hub.run.sleep(lag + PAST_MS).await;
            if a.line(USER) {
                a.snapshot();
            }
        });
    }

    fn down(&self, a: &Account, _line: usize, why: &str, first: bool) {
        // Refused, the key is asked about once a minute; else the account is read until the stream is there.
        a.down_every.set(if key_refused(why) { 12 } else { 2 });
        if first {
            a.complain(why, f64::INFINITY);
        }
        a.snapshot();
    }

    fn heard(&self, a: &Account, _line: usize, m: &Json) {
        let (what, d) = (at(m, "ch").text(), at(m, "data"));
        let list = if let Json::List(l) = d { l } else { std::slice::from_ref(d) };
        for d in list.iter().filter(|d| **d != Json::Null) {
            match what {
                "order" => self.heard_order(a, d),
                "position" => self.heard_position(a, d),
                "tpsl" => self.heard_exit(a, d),
                "balance" => a.refresh(),
                _ => {}
            }
        }
    }

    // ---- read ----

    fn read_account<'a>(&'a self, a: &'a Account) -> Soon<'a, bool> {
        Box::pin(async {
            let (asked, usdc) = a.keep(|l, _| (l.asking(), l.positions.values().any(|p| is_usdc(&p.coin))));
            let mut works: Vec<Soon<Got>> = vec![Box::pin(self.get(a, Op::Account, coin("USDT"))), Box::pin(self.get(a, Op::Positions, Query::default()))];
            // Its USDC wallet is asked for in every whole read, and here where there is anything in it.
            if usdc || self.0.usdc.get().value > 0.0 {
                works.push(Box::pin(self.get(a, Op::Account, coin("USDC"))));
            }
            let got = all(works).await;
            let known = self.figures(a, &got[0], &got[1], got.get(2), asked);
            // A position first seen here: its TP / SL could not be told before.
            let untold = {
                let l = a.ledger.borrow();
                let shown = |e: &Exit| l.open.iter().any(|(id, _)| parts(id).is_some_and(|(of, _)| *of == *e.id));
                self.0.exits.borrow().values().any(|e| self.held_as(&l, &e.pid).is_some() && !shown(e))
            };
            if untold {
                self.soon(a, Soonest::Open);
            }
            known
        })
    }

    fn read_all<'a>(&'a self, a: &'a Account) -> Soon<'a, bool> {
        Box::pin(async move {
            let asked = a.keep(|l, _| l.asking());
            let one = |op: Op, q: Query| Box::pin(async move { vec![self.get(a, op, q).await] }) as Soon<Vec<Got>>;
            let got = all(vec![
                one(Op::Account, coin("USDT")),
                one(Op::Account, coin("USDC")),
                one(Op::Positions, Query::default()),
                Box::pin(self.pages(a, Op::Open, "", "orderList")),
                Box::pin(self.pages(a, Op::Exits, "", "")),
            ])
            .await;
            let [w, u, p, open, exits] = &got[..] else { return false };
            if let Some(no) = [w, p, open, exits].into_iter().find_map(|g| no_in(g)) {
                a.complain(no, f64::INFINITY);
            }
            let known = self.figures(a, &w[0], &p[0], u.first(), asked);
            self.listed(a, open, exits, asked);
            let me = self.clone();
            a.go(|a| async move { me.read_fills(&a).await });
            known && no_in(open).is_none() && no_in(exits).is_none()
        })
    }

    fn read_set_up(&self, a: &Account, m: Rc<Market>) {
        let me = self.clone();
        a.go(|a| async move {
            let got = me.get(&a, Op::SetUp, Query::default().with("symbols", &m.symbol)).await;
            let d = got.data();
            let Some(x) = d.list().iter().find(|x| at(x, "symbol").text() == &*m.symbol) else { return };
            let leverage = or(or(num(x, "leverage"), num(x, "longLeverage")), num(x, "shortLeverage"));
            a.keep(|l, ms| {
                l.set_to(&m, leverage, at(x, "marginMode").text() != "ISOLATION");
                l.room(ms, true);
            });
            a.changed();
        });
    }

    // ---- orders ----

    fn send<'a>(&'a self, a: &'a Account, asks: &'a [Ask]) -> Soon<'a, Vec<No>> {
        let halts = a.halts.get();
        Box::pin(async move {
            let no = pooled(asks.len(), AT_ONCE, |i| Box::pin(self.send_one(a, &asks[i], halts))).await;
            self.see(a);
            no
        })
    }

    /// A stop here closes a position, all or part of it: Bitunix takes none that opens one.
    fn send_stop<'a>(&'a self, a: &'a Account, k: StopAsk) -> Soon<'a, No> {
        Box::pin(async move {
            if !k.reduce_only {
                return Some(NO_ENTRY.into());
            }
            let no = self.add_leg(a, &k.m, k.buy, k.tp, k.trigger, k.limit.then_some(k.price), "LAST_PRICE", k.size).await;
            if no.as_deref() != Some(NO_POSITION) {
                self.soon(a, Soonest::Open);
            }
            no
        })
    }

    fn amend<'a>(&'a self, a: &'a Account, r: Ref, price: f64, size: f64, _buy: bool) -> Soon<'a, No> {
        Box::pin(async move {
            let s = &*self.0;
            let Some(name) = r.id.clone().or_else(|| r.cid.clone()) else { return Some(GONE.into()) };
            let left = r.order.as_ref().map_or(size, |o| o.size);
            let partly = r.order.as_ref().is_some_and(|o| o.size < o.whole);
            let legs = r.id.as_ref().and_then(|id| s.carried.borrow().get(id).cloned()).map(unsized_of).unwrap_or_default();
            let w = Moved { r, price, size, partly, legs, n: a.hub.run.number(), name };
            let no = self.move_of(a, &w, if partly && s.takes_left.get() == Some(true) { left } else { size }).await;
            self.see(a);
            if no.is_some() || s.takes_left.get() == Some(false) {
                return no;
            }
            s.looking.borrow_mut().set(&w.name, w.n);
            let me = self.clone();
            a.go(|a| async move {
                me.size_of(&a, &w).await;
                let mut looking = me.0.looking.borrow_mut();
                if looking.get(&w.name) == Some(&w.n) {
                    looking.take(&w.name);
                }
            });
            None
        })
    }

    fn take_off<'a>(&'a self, a: &'a Account, refs: &'a [Ref]) -> Soon<'a, Vec<No>> {
        Box::pin(async move {
            refs.iter().filter_map(|r| r.id.as_ref()).for_each(|id| self.0.mark(&self.0.asked, id));
            let (exits, orders): (Vec<&Ref>, Vec<&Ref>) = refs.iter().partition(|r| r.id.as_deref().is_some_and(|id| id.starts_with('p')));
            let mut symbols = Set::default();
            orders.iter().for_each(|r| symbols.set(&r.m.symbol, ()));
            let mut lists: Vec<Vec<&Ref>> = Vec::new();
            for (symbol, ()) in symbols.iter() {
                let mine: Vec<&Ref> = orders.iter().filter(|r| r.m.symbol == *symbol).copied().collect();
                lists.extend(mine.chunks(CANCELS).map(<[&Ref]>::to_vec));
            }
            let ids = exits_in(&exits);
            let (lists, ids, exits) = (&lists, &ids, &exits);
            // Each with what it was refused, or not.
            type Said<'r> = Vec<(&'r Ref, No)>;
            let plain = async { pooled(lists.len(), AT_ONCE, |i| Box::pin(async move { lists[i].iter().copied().zip(self.cancel(a, &lists[i]).await).collect::<Said>() })).await };
            let waiting = async {
                pooled(ids.len(), AT_ONCE, |i| {
                    Box::pin(async move {
                        let mine: Vec<&Ref> = exits.iter().filter(|r| r.id.as_deref().and_then(parts).is_some_and(|(of, _)| *of == *ids[i])).copied().collect();
                        let no = self.off(a, &ids[i], &mine).await;
                        mine.into_iter().map(|r| (r, no.clone())).collect::<Said>()
                    })
                })
                .await
            };
            let said = all(vec![Box::pin(plain) as Soon<Vec<Said>>, Box::pin(waiting)]).await;
            if self.streaming(a) && !exits.is_empty() {
                self.soon(a, Soonest::Open);
            }
            self.see(a);
            refs.iter().map(|r| said.iter().flatten().flatten().find(|(of, _)| std::ptr::eq(*of, r)).and_then(|(_, no)| no.clone())).collect()
        })
    }

    fn move_trigger<'a>(&'a self, a: &'a Account, r: Ref, trigger: f64) -> Soon<'a, No> {
        Box::pin(async move { self.trigger_to(a, &r, trigger).await })
    }

    fn set_exits<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, tp: Option<f64>, sl: Option<f64>, there: Legs) -> Soon<'a, No> {
        Box::pin(async move { self.whole_exits(a, &m, &p, [tp, sl], [there.tp, there.sl]).await })
    }

    fn add_exit<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, tp: bool, at: f64, size: f64) -> Soon<'a, No> {
        Box::pin(async move { self.add_leg(a, &m, p.size < 0.0, tp, at, None, "MARK_PRICE", size).await })
    }

    fn set_leverage<'a>(&'a self, a: &'a Account, m: Rc<Market>, leverage: f64, cross: bool) -> Soon<'a, No> {
        Box::pin(async move {
            let was = a.ledger.borrow().set_up.get(&m.symbol).map(|s| s.1);
            if was != Some(cross) {
                let mode = if cross { "CROSS" } else { "ISOLATION" };
                let no = self.post(a, Op::MarginMode, Row::default().text("marginCoin", margin_of(&m)).text("marginMode", mode).text("symbol", &m.symbol)).await;
                if no.is_some() {
                    return no;
                }
            }
            self.post(a, Op::Leverage, Row::default().num("leverage", leverage).text("marginCoin", margin_of(&m)).text("symbol", &m.symbol)).await
        })
    }

    fn add_margin<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, usd: f64) -> Soon<'a, No> {
        Box::pin(async move {
            let mut row = Row::default().text("amount", &fixed(usd, 2)).text("marginCoin", margin_of(&m));
            if let Some(pid) = self.pid_of(a, &m, p.size < 0.0) {
                row = row.text("positionId", &pid);
            }
            self.post(a, Op::AddMargin, row.text("symbol", &m.symbol)).await
        })
    }

    // ---- what is over ----

    fn look_up<'a>(&'a self, a: &'a Account, _m: Rc<Market>, cid: Name) -> Soon<'a, Result<Option<Told>, String>> {
        Box::pin(async move {
            let got = self.get(a, Op::Detail, Query::default().with("clientId", &cid)).await;
            let d = got.data();
            if let Some(no) = got.no {
                return Err(no);
            }
            if at(&d, "orderId").text().is_empty() {
                return Ok(None);
            }
            Ok(self.told(&a.ledger.borrow(), &a.hub.markets.borrow(), &d).map(|t| Told { avg: num(&d, "avgPrice"), ..t }))
        })
    }

    fn past<'a>(&'a self, a: &'a Account) -> Soon<'a, Vec<Past>> {
        Box::pin(async {
            // Those cancelled are a list of their own.
            let of = |canceled: &str| Box::pin(self.get(a, Op::Past, Query::default().with("limit", "100").with("queryCanceled", canceled))) as Soon<Got>;
            let got = all(vec![of(""), of("true")]).await;
            a.keep(|l, ms| {
                let mut out = Vec::new();
                for g in &got {
                    let list: Vec<Told> = rows(&g.data(), "orderList").iter().filter_map(|o| self.told(l, ms, o)).filter(|t| !t.open).collect();
                    for mut t in list {
                        t.past.order.oid = l.id_of(&t.id);
                        out.push(t.past);
                    }
                }
                out
            })
        })
    }

    /// It lists no payments, only what each position took or paid in all: a row a position, as it closed, or now for an
    /// open one.
    fn funding<'a>(&'a self, a: &'a Account, since: f64) -> Soon<'a, Result<Vec<Paid>, String>> {
        Box::pin(async move {
            let since = print(since.floor());
            let open = async { vec![self.get(a, Op::Positions, Query::default()).await] };
            let got = all(vec![Box::pin(self.pages(a, Op::PastPositions, &since, "positionList")) as Soon<_>, Box::pin(open)]).await;
            if let Some(no) = got.iter().find_map(|g| no_in(g)) {
                return Err(no.clone());
            }
            let (ms, now) = (a.hub.markets.borrow(), a.now());
            let mut list: Vec<Paid> = got[1][0].data().list().iter().filter_map(|x| payment(&ms, x, now)).collect();
            for g in &got[0] {
                list.extend(rows(&g.data(), "positionList").iter().filter_map(|x| payment(&ms, x, most(when(at(x, "ctime")), when(at(x, "mtime")) - 1000.0))));
            }
            tradoor_core::sort::insertion_sort_by(&mut list, |x, y| x.time > y.time);
            Ok(list)
        })
    }

    #[cfg(feature = "checks")]
    fn poke(&self, a: &Account, what: &str, v: &Json) {
        let s = &*self.0;
        match what {
            "sent" => {
                let of = |i: usize| &v.list()[i];
                s.sent.borrow_mut().set(&of(0).text().into(), Sent { buy: of(1).yes(), reduce: of(2).yes(), at: a.now() });
            }
            "tell" => a.keep(|l, ms| {
                let list = v.list().iter().filter_map(|o| self.told(l, ms, o)).collect();
                l.tell(list, None);
            }),
            "hold" => a.keep(|l, ms| {
                let held = v.list().iter().filter_map(|x| self.held(a, l, ms, x)).collect();
                l.hold(ms, held, None);
            }),
            "readOpen" => {
                let me = self.clone();
                a.go(|a| async move { me.read_open(&a).await });
            }
            _ => {}
        }
    }
}

fn coin(name: &str) -> Query {
    Query::default().with("marginCoin", name)
}
