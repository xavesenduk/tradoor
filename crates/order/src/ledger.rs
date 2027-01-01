// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! What an account holds, kept as the exchange tells of it: its money, its
//! positions, orders and fills. Nothing here waits or asks. What follows from
//! something told (the page to be told, a read to be made) is left in `wants`.
//!
//! An exchange tells of one thing twice over, by its stream and by its lists,
//! and either may be late. So what was pushed is numbered, and a list asked for
//! before a push is older than it.

use std::rc::Rc;

use tradoor_core::sort::insertion_sort_by;

use crate::figures::{least, most, print, round_to, some};
use crate::hub::Markets;
use crate::json::Row;
use crate::kinds::{base_of, is_spot, is_usdc, rows, spot_pair, ChildNow, Fill, Held, Holding, Market, Name, Order, Paid, Past, Room, Told, SPOT_QUOTE};
use crate::map::{Map, Set};
use crate::price::{mid_of, reprice, Worth};
use crate::words::has;

/// What is to follow from something told.
pub enum Want {
    /// The page is told how the account looks, soon.
    Changed,
    /// The figures and the positions are read again soon.
    Refresh,
    /// Everything is, in a second: two lists did not agree.
    Third,
    /// A list says other than what was heard after it, or just before: it is read again where an exchange's lists trail.
    Behind,
    /// A coin's leverage and margin mode, for an exchange that lists them one coin at a time.
    SetUp(Rc<Market>),
    /// An order the exchange undid after taking it: what it was, and why.
    Undone(String, String),
}

/// A list of every one there is: asked for as number `asked`.
#[derive(Clone, Copy)]
pub struct Whole<'a> {
    /// The orders it would have.
    pub of: &'a dyn Fn(&Order) -> bool,
    pub asked: u64,
}

/// The names an algo's order may be under now (more than one where a move was not answered), and the orders it was
/// before, whose end is not its end.
struct Aka {
    names: Vec<Name>,
    past: Vec<u32>,
}

#[derive(Default)]
pub struct Ledger {
    pub now: f64,
    /// The exchange, by name.
    pub at: &'static str,
    pub wants: Vec<Want>,

    // ---- as the page sees it ----
    value: f64,
    margin_used: f64,
    withdrawable: f64,
    /// The same for the perpetuals priced in USDC, where an exchange has them apart.
    pub usdc_free: Option<f64>,
    pub fills: Vec<Fill>,
    /// Goes up with every change of the fills: they cross to the page only then.
    pub fills_at: u32,
    pub rooms: Map<Room>,
    /// The exchange says itself how much of a coin can be bought and sold: none is worked out here.
    pub rooms_told: bool,
    holdings: Option<Vec<(Holding, Option<Name>)>>,
    two_sided: Option<bool>,
    /// The account's number there, where the exchange says it.
    pub uid: Option<Name>,

    /// The exchange's ids are past what a number holds: each gets a small one of tradoor's, its place here and one.
    ids: Map<u32>,
    names: Vec<Name>,
    /// Each order's client id, for a fill that does not say it.
    pub cids: Map<Name>,
    /// By the market, and the side where both are held.
    pub positions: Map<Held>,
    /// Every open order, TP / SL and stop, by its id.
    pub open: Map<Order>,
    /// Orders seen leaving the open list this session, newest first.
    pub closed: Vec<Past>,
    /// A coin's long and short are held apart.
    pub hedge: bool,
    /// Each market's leverage and margin as set on the exchange, by symbol: a coin with no position keeps what was set.
    pub set_up: Map<(f64, bool)>,
    set_up_asked: Set,
    /// Those may be asked for now.
    pub asks_set_up: bool,
    /// Nothing else says one with no position open: none is shown till the exchange has, and it is asked again as a
    /// position closes. Left unread, 10 was shown for a coin that opens at 200 (Gate, 2026-12-30).
    pub set_up_unsaid: bool,
    /// The equity less the positions' PnL when last read: as each position is priced again, equity moves with it.
    base: Option<f64>,
    owned: Map<Holding>,
    /// What is owned comes without its worth there: each is taken at its spot market's bid, once that is known.
    pub unpriced: bool,
    /// Its open spot orders were read, or the key may not trade spot.
    pub spot_known: bool,
    /// Something is held in the perpetuals priced in USDC that could not be read.
    pub usdc_unread: bool,

    // ---- which word is the newer one ----
    /// What was pushed of each order and position, numbered, with every list asked for.
    pub pushes: u64,
    pushed: Map<(u64, f64)>,
    asks: Vec<(u64, f64)>,
    /// How long the exchange's lists may be behind its own stream, in ms: a push that fresh outweighs a list asked for after it.
    pub lag: f64,
    /// Orders that are over, the latest of them.
    ended: Set,
    /// The number the last whole list of positions was asked under, and the latest given out as it landed.
    held_at: u64,
    held_seen: u64,

    // ---- algos' own orders, by tradoor's id ----
    pub kids: Set,
    /// The exchange refused them.
    pub untaken: Set,
    /// What those asked about, and over, traded at.
    pub looked: Map<f64>,
    /// What each has filled, by the exchange's id of every order it has been: a move may make another of it.
    got: Map<Map<f64>>,
    aka: Map<Aka>,
    /// The names tradoor's orders were sent by in the place of others, and what each is known by here.
    pub ours: Map<Name>,

    /// Funding is added up here from its payments, where the exchange does not say a position's.
    pub funding_apart: bool,
    paid: Vec<Paid>,
}

/// The oldest is forgotten past so many.
const PUSHED: usize = 2000;
const ENDED: usize = 500;
const KIDS: usize = 500;
const CLOSED: usize = 100;
pub const FILLS: usize = 2000;

impl Ledger {
    pub fn new(at: &'static str) -> Ledger {
        Ledger { at, ..Ledger::default() }
    }

    // ---- numbers for things ----

    pub fn id_of(&mut self, id: &str) -> u32 {
        if let Some(n) = self.ids.get(id) {
            return *n;
        }
        let name: Name = id.into();
        self.names.push(name.clone());
        let n = self.names.len() as u32;
        self.ids.set(&name, n);
        n
    }

    /// The exchange's id for a number given out here.
    pub fn named(&self, n: u32) -> Option<&Name> {
        self.names.get((n as usize).checked_sub(1)?)
    }

    /// A list is asked for now: its place among what is pushed, and among the other lists.
    pub fn asking(&mut self) -> u64 {
        self.pushes += 1;
        if self.lag > 0.0 {
            self.asks.push((self.pushes, self.now));
            if self.asks.len() > 200 {
                self.asks.remove(0);
            }
        }
        self.pushes
    }

    /// What a list tells is of this time at the oldest: the exchange's own lists may be a moment behind.
    pub fn as_of(&self, asked: u64) -> f64 {
        self.asks.iter().find(|a| a.0 == asked).map_or(self.now, |a| a.1) - self.lag
    }

    /// Pushed since a list was asked for, or a moment before it, or told by a list asked for later: the newer word.
    /// The wallet's list says all of it, its push only what it was sent for: a moment's lead does not count there.
    pub fn newer(&self, id: &str, asked: u64) -> bool {
        let trails = self.lag > 0.0 && id != "wallet";
        self.pushed.get(id).is_some_and(|&(n, at)| n > asked || (trails && at > self.as_of(asked)))
    }

    /// `news`: a list said it, and it was news, as late as it came. Where lists trail, one asked for after it may still be of before.
    fn heard(&mut self, id: &Name, asked: Option<u64>, news: bool) {
        self.pushed.take(id);
        let what = match asked {
            Some(n) => (n, if news { self.now } else { 0.0 }),
            None => {
                self.pushes += 1;
                (self.pushes, self.now)
            }
        };
        self.pushed.set(id, what);
        self.pushed.keep(PUSHED);
    }

    fn changed(&mut self) {
        self.wants.push(Want::Changed);
    }

    // ---- orders ----

    /// Orders told of. Pushed, or (`whole`) every open one of a kind as listed: any other of that kind is then gone,
    /// but for one pushed since the list was asked for, whose push is the newer word.
    pub fn tell(&mut self, list: Vec<Told>, whole: Option<Whole>) {
        // One order may be told twice over, as filled and as gone: what is newer is seen before any of it is taken in.
        let known: Vec<bool> = list.iter().map(|t| whole.is_some_and(|w| self.newer(&t.id, w.asked))).collect();
        if let Some(w) = whole {
            let mut there = Set::default();
            list.iter().for_each(|t| there.set(&t.id, ()));
            let (behind, gone): (Vec<Name>, Vec<Name>) = self.open.iter().filter(|(id, o)| (w.of)(o) && !there.has(id)).map(|(id, _)| id.clone()).partition(|id| self.newer(id, w.asked));
            if !behind.is_empty() {
                self.wants.push(Want::Behind);
            }
            for id in gone {
                self.over(&id);
                self.heard(&id, Some(w.asked), true);
            }
        }
        for (Told { id, open, mut past, why, .. }, known) in list.into_iter().zip(known) {
            let news = self.open.get(&id).is_none_or(|was| was.size != past.order.size || was.price != past.order.price || was.trigger != past.order.trigger);
            if open && known {
                if news && self.open.has(&id) {
                    self.wants.push(Want::Behind);
                }
                continue;
            }
            past.order.oid = self.id_of(&id);
            past.order.cloid = self.known_as(past.order.cloid);
            // One over is over for good: a list still showing it open, asked for since, is behind.
            self.heard(&id, whole.filter(|_| open).map(|w| w.asked), news);
            let mut kid = false;
            if let Some(cid) = past.order.cloid.clone() {
                kid = self.kids.has(&cid);
                if kid {
                    self.gets(&cid, &id, past.order.whole - past.order.size);
                }
                self.cids.set(&id, cid);
            }
            if open {
                // Back from the dead: one of the two lists was late on its way, and a third says which.
                if self.ended.take(&id).is_some() && whole.is_some() {
                    self.wants.push(Want::Third);
                }
                self.open.set(&id, past.order);
                continue;
            }
            self.over(&id);
            // An order the exchange undid after taking it is said aloud, but not an algo's: a chase places its own again.
            if let Some(why) = why.filter(|_| whole.is_none() && !kid && (past.order.size > 0.0 || past.order.of_position)) {
                self.wants.push(Want::Undone(said(&past.order), undone(self.at, &past.order, &why)));
            }
            self.closed.retain(|c| c.order.oid != past.order.oid);
            self.closed.insert(0, past);
            self.closed.truncate(CLOSED);
        }
        self.changed();
    }

    /// A list just taken in was behind what is known: it is to be read once more, for whoever reads it only when due.
    pub fn once_more(&self) -> bool {
        self.wants.iter().any(|w| matches!(w, Want::Behind | Want::Third))
    }

    fn over(&mut self, id: &Name) {
        if self.open.take(id).is_some() {
            self.ended.set(id, ());
            self.ended.keep(ENDED);
        }
    }

    /// Another is there in its place: a list on its way from before does not bring it back.
    pub fn forget(&mut self, id: &Name) {
        self.over(id);
        self.heard(id, None, false);
        self.changed();
    }

    /// Whether an order was open once and is no more.
    pub fn is_over(&self, id: &str) -> bool {
        self.ended.has(id)
    }

    /// An open order by the client id it has there.
    pub fn by_cid(&self, cid: &str) -> Option<(&Name, &Order)> {
        self.open.iter().find(|(_, o)| o.cloid.as_deref() == Some(cid))
    }

    /// The position a whole one's TP / SL closes.
    fn position_of(&self, o: &Order) -> Option<&Held> {
        self.positions.values().find(|p| p.coin == o.coin && (p.size < 0.0) == o.buy)
    }

    // ---- positions ----

    /// Positions told of: those that changed (gone at a size of 0), or (`whole`, asked for as that number) every one
    /// there is, as listed. One pushed since the list was asked for stays as it was pushed: one just closed would come
    /// back for a moment.
    pub fn hold(&mut self, ms: &Markets, list: Vec<(Name, Held)>, whole: Option<u64>) {
        // Two lists on their way at once may come in the other order.
        if whole.is_some_and(|asked| asked < self.held_at) {
            return;
        }
        // Both on their way at once, the one asked for later may have been made first: where they differ, one more says.
        let was = whole.filter(|asked| *asked <= self.held_seen).map(|_| self.sizes_now());
        if let Some(asked) = whole {
            (self.held_at, self.held_seen) = (asked, self.pushes);
            let gone: Vec<(Name, Name)> = self.positions.iter().filter(|(k, _)| !list.iter().any(|(there, _)| there == *k)).map(|(k, p)| (k.clone(), p.coin.clone())).collect();
            for (key, coin) in gone {
                if self.newer(&key, asked) {
                    self.wants.push(Want::Behind);
                } else {
                    self.shut(&key, &coin);
                    self.heard(&key, whole, true);
                }
            }
        }
        for (key, mut p) in list {
            if self.funding_apart {
                p.funding = self.funding_of(&p);
            }
            let same = self.positions.get(&key).is_some_and(|was| was.size == p.size);
            // Of the same size as pushed, the list says more of it: its margin, its liquidation price.
            if !same && whole.is_some_and(|asked| self.newer(&key, asked)) {
                self.wants.push(Want::Behind);
                continue;
            }
            if !same || whole.is_none() {
                self.heard(&key, whole, true);
            }
            if !some(p.size) {
                self.shut(&key, &p.coin);
                continue;
            }
            // A push does not say its maintenance: as last listed, until the next list.
            p.maint = p.maint.or(self.positions.get(&key).and_then(|was| was.maint));
            let prev = self.rooms.get(&p.coin).copied();
            if prev.is_some() || !self.rooms_told {
                let prev = prev.unwrap_or_default();
                self.rooms.set(&p.coin, Room { leverage: if some(p.leverage) { p.leverage } else { prev.leverage }, guess: prev.guess && !some(p.leverage), cross: p.cross, ..prev });
            }
            self.positions.set(&key, p);
        }
        if was.is_some_and(|was| was != self.sizes_now()) {
            self.wants.push(Want::Refresh);
        }
        self.room(ms, false);
        self.changed();
    }

    /// A position is no more, or an empty one was told of: what its coin is set to is asked for again.
    fn shut(&mut self, key: &str, coin: &str) {
        self.positions.take(key);
        if !self.positions.values().any(|p| *p.coin == *coin) {
            self.ask_set_up(coin);
        }
    }

    /// A coin's leverage is to be asked for again, or every one's (``), where only an answer says it.
    pub fn ask_set_up(&mut self, coin: &str) {
        if !self.set_up_unsaid {
            return;
        }
        if coin.is_empty() {
            self.set_up_asked.clear();
        } else {
            self.set_up_asked.take(coin);
        }
    }

    fn sizes_now(&self) -> Vec<String> {
        let mut out: Vec<String> = self.positions.iter().map(|(k, p)| format!("{k} {}", print(p.size))).collect();
        insertion_sort_by(&mut out, |a, b| a < b);
        out
    }

    /// The payments since each position opened, read again.
    pub fn paid(&mut self, paid: Vec<Paid>) {
        self.paid = paid;
        let of: Vec<f64> = self.positions.values().map(|p| self.funding_of(p)).collect();
        for (p, funding) in self.positions.values_mut().zip(of) {
            p.funding = funding;
        }
        self.changed();
    }

    fn funding_of(&self, p: &Held) -> f64 {
        if self.paid.is_empty() {
            return p.funding;
        }
        let since = self.opened(&p.coin, p.size);
        self.paid.iter().filter(|f| f.coin == p.coin && f.time >= since).map(|f| f.amount).sum::<f64>() + 0.0
    }

    /// When a position opened, by the fills that built it, walked back from the newest until they are all of it; or 0.
    fn opened(&self, coin: &str, size: f64) -> f64 {
        let (long, want) = (size > 0.0, size.abs());
        let (own, other) = if long { ("Long", "Short") } else { ("Short", "Long") };
        let (mut built, mut n, mut first) = (0.0, 0, f64::INFINITY);
        // In hedge mode a coin has a long and a short: a fill told as the other side's alone is not this one's.
        for f in self.fills.iter().filter(|f| *f.coin == *coin && !(has(f.dir, other) && !has(f.dir, own))) {
            first = least(first, f.time);
            built += if f.buy == long { f.size } else { -f.size };
            n += 1;
            if built >= want - want * 1e-9 || n >= 200 {
                break;
            }
        }
        if first.is_finite() { first } else { 0.0 }
    }

    pub fn set_hedge(&mut self, on: bool) {
        if self.hedge != on {
            // It is read another way there.
            self.ask_set_up("");
        }
        self.hedge = on;
        self.two_sided = Some(on);
    }

    /// The equity as it is now, the positions at the mark.
    pub fn equity(&self) -> f64 {
        self.value
    }

    fn pnl(&self) -> f64 {
        self.positions.values().fold(0.0, |s, p| s + p.pnl)
    }

    /// A position's liquidation price: the exchange's or, where it gives none, worked out. Isolated, from the leverage: the
    /// margin gone but the maintenance part, half the initial margin at the coin's most leverage. Cross, from the whole
    /// account: where this coin's move takes its value down to the maintenance of what is held cross, the others held
    /// where they are; none where that is at or past zero. None where neither can say.
    pub fn liquidation(&self, ms: &Markets, p: &Held) -> Option<f64> {
        let most = |coin: &str| ms.by_coin.get(coin).map_or(0.0, |m| m.max_leverage.get());
        if let Some(said) = p.liquidation.filter(|l| some(*l)) {
            return Some(said);
        }
        if p.cross {
            if !(self.value > 0.0) || !some(p.size) {
                return None;
            }
            let kept = |x: &Held| if most(&x.coin) > 0.0 { x.value.abs() * 0.5 / most(&x.coin) } else { 0.0 };
            let kept = self.positions.values().filter(|x| x.cross && some(x.size)).fold(0.0, |n, x| n + kept(x));
            let at = p.entry + p.pnl / p.size - (self.value - kept) / p.size;
            return (at > 0.0 && at.is_finite()).then_some(at);
        }
        let (part, side) = (0.5 / most(&p.coin), if p.size > 0.0 { 1.0 } else { -1.0 });
        (p.leverage > 0.0 && most(&p.coin) > 0.0).then(|| p.entry * (1.0 - side / p.leverage + side * part))
    }

    // ---- money ----

    /// The account's figures: its equity with the positions' PnL in it, the margin in use, what is free; and what is
    /// free for the perpetuals priced in USDC, where the exchange keeps its two dollars apart.
    pub fn balance(&mut self, ms: &Markets, value: f64, margin_used: f64, available: f64, usdc: Option<f64>) {
        self.value = value;
        self.margin_used = margin_used;
        self.withdrawable = most(0.0, available);
        self.usdc_free = usdc.map(|v| most(0.0, v));
        self.base = Some(value - self.pnl());
        self.room(ms, true);
        self.changed();
    }

    /// What is owned on spot: all of it (`whole`, as listed), or the coins that changed. A list asked for before the
    /// last change is of before it.
    pub fn own(&mut self, ms: &Markets, list: Vec<Holding>, whole: Option<u64>) {
        if whole.is_some_and(|asked| self.newer("wallet", asked)) {
            return;
        }
        self.heard(&"wallet".into(), whole, false);
        if whole.is_some() {
            self.owned.clear();
            self.holdings.get_or_insert_default();
        }
        for mut h in list {
            if h.amount > 0.0 {
                h.available = least(h.amount, most(0.0, h.available));
                self.owned.set(&h.asset.clone(), h);
            } else {
                self.owned.take(&h.asset);
            }
        }
        self.list_holdings(ms);
        self.room(ms, true);
        self.changed();
    }

    /// What is owned, the most worth first, each with its market where tradoor trades one.
    pub fn list_holdings(&mut self, ms: &Markets) {
        if self.owned.is_empty() && self.holdings.is_none() {
            return;
        }
        if self.unpriced {
            for h in self.owned.values_mut() {
                h.value = h.amount * if &*h.asset == SPOT_QUOTE { 1.0 } else { ms.best(&spot_pair(&h.asset)).map_or(0.0, |b| b.bid) };
            }
        }
        let mut list: Vec<_> = self.owned.values().map(|h| (h.clone(), Some(spot_pair(&h.asset)).filter(|c| ms.by_coin.has(c)))).collect();
        insertion_sort_by(&mut list, |a, b| a.0.value > b.0.value);
        self.holdings = Some(list);
    }

    /// How much of an asset is free on spot; none while what is owned there is not known.
    pub fn spot_free(&self, asset: &str) -> Option<f64> {
        let held = self.holdings.as_ref()?;
        Some(held.iter().find(|(h, _)| *h.asset == *asset).map_or(0.0, |(h, _)| h.available))
    }

    /// What one of a coin is worth in USD, for a fee paid in it: the coin traded at its fill's price, another at its
    /// holding's, or its market's.
    pub fn usd_of(&self, ms: &Markets, asset: &str, coin: &str, at: f64) -> f64 {
        if matches!(asset, "" | "USDT" | "USDC" | "FDUSD" | "USD1") {
            return 1.0;
        }
        if asset == base_of(coin) {
            return at;
        }
        if let Some(h) = self.owned.get(asset).filter(|h| h.value > 0.0) {
            return h.value / h.amount;
        }
        let spot = mid_of(ms.best(&spot_pair(asset)));
        if some(spot) { spot } else { mid_of(ms.best(asset)) }
    }

    // ---- fills ----

    /// Whether a fill was told of already.
    pub fn has_fill(&self, f: &Fill) -> bool {
        self.ids.has(&trade(f))
    }

    /// Fills told of, the oldest first, once each however often they are.
    pub fn filled(&mut self, list: Vec<Fill>) {
        let mut fresh: Vec<Fill> = Vec::new();
        for mut f in list {
            f.tid = self.id_of(&trade(&f));
            if self.fills.iter().chain(&fresh).any(|have| have.tid == f.tid) {
                continue;
            }
            f.cloid = self.known_as(f.cloid).or_else(|| self.cids.get(&f.order).cloned());
            f.oid = self.id_of(&f.order);
            fresh.push(f);
        }
        if fresh.is_empty() {
            return;
        }
        fresh.reverse();
        fresh.append(&mut self.fills);
        // Nearly in order already, the newest first.
        insertion_sort_by(&mut fresh, |a, b| a.time > b.time);
        fresh.truncate(FILLS);
        self.fills = fresh;
        self.fills_at += 1;
        self.changed();
    }

    /// Fills told of already, put right by what a list says of them now. One it says no PnL of keeps what it had.
    pub fn corrected(&mut self, list: &[Fill]) {
        let mut any = false;
        for f in list {
            let tid = self.id_of(&trade(f));
            let Some(had) = self.fills.iter_mut().find(|x| x.tid == tid) else { continue };
            let pnl = if some(f.pnl) { f.pnl } else { had.pnl };
            if had.size != f.size || had.pnl != pnl {
                (had.size, had.pnl, had.fee) = (f.size, pnl, f.fee);
                any = true;
            }
        }
        if any {
            self.fills_at += 1;
            self.changed();
        }
    }

    /// Open orders, by the exchange's ids, brought down by what filled of them, where the exchange tells of a fill and not
    /// of what it leaves. One with nothing left is filled, told or not: those, given back.
    pub fn eaten(&mut self, orders: &[Name]) -> Vec<Name> {
        let mut whole: Vec<Told> = Vec::new();
        for id in orders {
            let Some(o) = self.open.get(id) else { continue };
            let done = self.fills.iter().filter(|f| f.oid == o.oid).fold(0.0, |s, f| s + f.size);
            let size = least(o.size, left(o.whole, done, 10));
            if !some(done) || size >= o.size {
                continue;
            }
            if !some(size) {
                let past = Past { order: Order { size, ..o.clone() }, status: "filled".into(), at: self.now };
                whole.push(Told { id: id.clone(), open: false, past, why: None, avg: 0.0 });
                continue;
            }
            if let Some(o) = self.open.get_mut(id) {
                o.size = size;
            }
            self.heard(id, None, true);
            self.changed();
        }
        let over = whole.iter().map(|t| t.id.clone()).collect();
        if !whole.is_empty() {
            self.tell(whole, None);
        }
        over
    }

    // ---- prices ----

    /// A new price: each position at it, and the most a buy or a sell can be.
    pub fn priced(&mut self, ms: &Markets) {
        let sized = self.room(ms, false);
        if self.unpriced && self.holdings.iter().flatten().any(|(h, coin)| h.value == 0.0 && coin.as_deref().is_some_and(|c| ms.best(c).is_some())) {
            self.list_holdings(ms);
            self.changed();
        }
        if self.repriced(ms) || sized {
            self.changed();
        }
    }

    /// Each position at the mark now: the exchange sends one when it changes, not as the price moves.
    fn repriced(&mut self, ms: &Markets) -> bool {
        let mut any = false;
        for p in self.positions.values_mut() {
            if let Some(w) = reprice(p.size, p.entry, p.margin, Worth { pnl: p.pnl, roe: p.roe, value: p.value }, ms.price(&p.coin)) {
                (p.pnl, p.roe, p.value) = (w.pnl, w.roe, w.value);
                any = true;
            }
        }
        if let Some(base) = self.base.filter(|_| any) {
            self.value = base + self.pnl();
        }
        any
    }

    /// The most a buy or a sell can be, in coins, for each priced market: what is free times the leverage; on spot,
    /// what USDT buys and what is owned.
    pub fn room(&mut self, ms: &Markets, force: bool) -> bool {
        if self.rooms_told {
            return false;
        }
        let mut any = false;
        let owns = |coin: &str| self.owned.get(coin).map_or(0.0, |h| h.available);
        for (coin, b) in ms.books.iter() {
            let mid = mid_of(Some(*b));
            let Some(m) = ms.by_coin.get(coin).filter(|_| mid > 0.0) else { continue };
            let spot = is_spot(coin);
            let prev = self.rooms.get(coin).copied();
            let set = self.set_up.get(&m.symbol).copied();
            if !spot && (set.is_none() || self.set_up_unsaid) && self.asks_set_up && !self.set_up_asked.has(coin) {
                self.set_up_asked.set(coin, ());
                self.wants.push(Want::SetUp(m.clone()));
            }
            let said = [prev.filter(|r| !r.guess).map_or(0.0, |r| r.leverage), set.map_or(0.0, |s| s.0)].into_iter().find(|l| some(*l));
            let guess = !spot && said.is_none() && !self.set_up_unsaid;
            let leverage = if spot { 1.0 } else { said.unwrap_or(if guess { least(10.0, m.max_leverage.get()) } else { 0.0 }) };
            let free = if spot { owns(SPOT_QUOTE) } else { self.free_for(coin) };
            let buy = free * leverage / mid;
            let sell = if spot { owns(base_of(coin)) } else { buy };
            if !force && prev.is_some_and(|p| p.guess == guess && (p.buy - buy).abs() <= buy * 1e-4 && (!spot || p.sell == sell)) {
                continue;
            }
            let cross = !spot && prev.map(|p| p.cross).or(set.map(|s| s.1)).unwrap_or(true);
            self.rooms.set(coin, Room { leverage, guess, cross, buy, sell });
            any = true;
        }
        any
    }

    /// The same as the exchange tells it.
    pub fn room_is(&mut self, coin: &Name, room: Room) {
        self.rooms.set(coin, room);
        self.changed();
    }

    /// What is free to open a position of a coin with.
    pub fn free_for(&self, coin: &str) -> f64 {
        self.usdc_free.filter(|_| is_usdc(coin)).unwrap_or(self.withdrawable)
    }

    /// A coin's leverage and margin mode, as the exchange has them: shown and used with no position open.
    pub fn set_to(&mut self, m: &Market, leverage: f64, cross: bool) {
        self.set_up.set(&m.symbol, (leverage, cross));
        // A position's own, where one is open, is the one it is at.
        if !self.positions.values().any(|p| p.coin == m.coin) {
            let prev = self.rooms.get(&m.coin).copied().unwrap_or_default();
            self.rooms.set(&m.coin, Room { leverage, guess: false, cross, ..prev });
        }
    }

    // ---- algos' own orders ----

    fn gets(&mut self, cid: &Name, id: &Name, filled: f64) {
        if !self.got.has(cid) {
            self.got.set(cid, Map::default());
        }
        if let Some(all) = self.got.get_mut(cid) {
            let had = all.get(id).copied().unwrap_or(0.0);
            all.set(id, most(had, filled));
        }
        self.got.keep(KIDS);
    }

    /// The order to go in another's place goes out under a name of its own, `name`: whatever is told of that is told of `cid`.
    pub fn goes_as(&mut self, cid: &Name, name: &Name) {
        self.ours.set(name, cid.clone());
        self.ours.keep(KIDS);
        self.renamed(cid, name, None, None);
    }

    /// It never got there: what is known by `cid` is what was before.
    pub fn not_as(&mut self, cid: &Name, name: &Name) {
        if let Some(a) = self.aka.get_mut(cid) {
            a.names.retain(|n| n != name);
        }
    }

    /// The name an order is known by here, by the one an exchange has it under.
    pub fn known_as(&self, name: Option<Name>) -> Option<Name> {
        name.map(|n| self.ours.get(&n).cloned().unwrap_or(n))
    }

    /// The name the exchange has it under last.
    pub fn latest(&self, cid: &Name) -> Name {
        self.aka.get(cid).and_then(|a| a.names.last()).unwrap_or(cid).clone()
    }

    /// Moved to another name, the order it was (`id`) forgotten with what that had filled; or none: asked to, and not answered.
    pub fn renamed(&mut self, cid: &Name, to: &Name, id: Option<&Name>, filled: Option<f64>) {
        if let (Some(id), Some(filled)) = (id, filled.filter(|f| some(*f))) {
            self.gets(cid, id, filled);
        }
        let next = if filled.is_some() {
            let old: Vec<Name> = self.cids.iter().filter(|(x, c)| *c == cid && !self.open.has(x)).map(|(x, _)| x.clone()).collect();
            Aka { names: vec![to.clone()], past: old.iter().map(|x| self.id_of(x)).collect() }
        } else {
            let mut was = self.aka.take(cid).unwrap_or_else(|| Aka { names: vec![cid.clone()], past: Vec::new() });
            was.names.push(to.clone());
            was
        };
        self.aka.set(cid, next);
        self.aka.keep(KIDS);
    }

    /// The names an algo's order may be under there.
    pub fn names_of(&self, cid: &Name) -> Vec<Name> {
        self.aka.get(cid).map_or_else(|| vec![cid.clone()], |a| a.names.clone())
    }

    /// Asked about, and over: what it traded at.
    pub fn looked(&mut self, cid: &Name, avg: f64) {
        self.looked.set(cid, avg);
        self.looked.keep(KIDS);
    }

    /// How an algo's order stands, as its fills and, once it is over, the order itself say: an exchange may tell of its
    /// end before its last fills, and read by those alone it had filled nothing, so a chase would buy the same again.
    pub fn child(&self, cid: &str) -> ChildNow {
        if self.untaken.has(cid) {
            return ChildNow { known: true, sure: true, ..ChildNow::default() };
        }
        let aka = self.aka.get(cid);
        let (mut told, mut cost) = (0.0, 0.0);
        for f in self.fills.iter().filter(|f| f.cloid.as_deref() == Some(cid)) {
            told += f.size;
            cost += f.size * f.price;
        }
        let looked = self.looked.get(cid).copied();
        let got = self.got.get(cid).map_or(0.0, |all| round_to(all.values().sum::<f64>() + 0.0, 10));
        let avg = if told > 0.0 { cost / told } else { looked.unwrap_or(0.0) };
        if let Some((_, o)) = self.by_cid(cid) {
            return ChildNow { open: true, remaining: o.size, filled: most(most(told, o.whole - o.size), got), avg, known: true, sure: true };
        }
        let over = self.closed.iter().map(|p| &p.order).find(|o| o.cloid.as_deref() == Some(cid) && !aka.is_some_and(|a| a.past.contains(&o.oid)));
        let filled = over.map_or(told, |o| most(told, o.whole - o.size));
        // Under more names than one, the end of the one heard of is not the end of it all.
        let one = aka.is_none_or(|a| a.names.len() == 1);
        ChildNow { open: false, remaining: 0.0, filled: most(filled, got), avg, known: told > 0.0 || over.is_some() || looked.is_some(), sure: looked.is_some() || (over.is_some() && one) }
    }

    // ---- as the page has it ----

    /// The account as it looks now; its fills only where they changed since `seen`.
    pub fn json(&self, seen: u32) -> String {
        let of = |o: &Order| if o.of_position { self.position_of(o).map(|p| p.size.abs()) } else { None };
        let notional = self.positions.values().fold(0.0, |s, p| s + p.value);
        let mut row = Row::default().num("value", self.value).num("marginUsed", self.margin_used).num("notional", notional).num("withdrawable", self.withdrawable);
        if let Some(v) = self.usdc_free {
            row = row.num("usdcFree", v);
        }
        row = row.raw("positions", &rows(self.positions.values().map(Held::row))).raw("orders", &rows(self.open.values().map(|o| o.row(of(o)))));
        if seen != self.fills_at {
            row = row.raw("fills", &rows(self.fills.iter().map(Fill::row)));
        }
        let room = |r: &Room| {
            let row = Row::default().num("leverage", r.leverage).yes("cross", r.cross).num("maxBuy", r.buy).num("maxSell", r.sell);
            if r.guess { row.yes("guess", true) } else { row }.end()
        };
        row = row.num("fillsAt", self.fills_at.into()).raw("assetData", &self.rooms.iter().fold(Row::default(), |row, (c, r)| row.raw(c, &room(r))).end());
        if let Some(list) = &self.holdings {
            let one = |(h, coin): &(Holding, Option<Name>)| Row::default().text("asset", &h.asset).maybe("coin", coin.as_deref()).num("amount", h.amount).num("available", h.available).num("value", h.value);
            row = row.raw("holdings", &rows(list.iter().map(one)));
        }
        if let Some(on) = self.two_sided {
            row = row.yes("twoSided", on);
        }
        if let Some(uid) = &self.uid {
            row = row.text("uid", uid);
        }
        row.num("at", self.now).end()
    }
}

/// A fill's number here, apart from an order's: spot's trades and the perpetuals' may share theirs.
fn trade(f: &Fill) -> String {
    format!("x{}{}", if is_spot(&f.coin) { "s" } else { "" }, f.xid)
}

/// An order in the activity list's words.
fn said(o: &Order) -> String {
    match o.trigger {
        Some(at) => format!("{} {} at {}", o.coin, o.kind, print(at)),
        None => {
            let at = if some(o.price) && o.kind != "Market" { format!(" @ {}", print(o.price)) } else { String::new() };
            format!("{} {} {}{at}", if o.buy { "Buy" } else { "Sell" }, print(o.whole), o.coin)
        }
    }
}

fn undone(exchange: &str, o: &Order, why: &str) -> String {
    let what = if o.size < o.whole { format!("the {} left", print(round_to(o.size, 10))) } else { "it".into() };
    format!("{exchange} cancelled {what}: {why}")
}

/// A size less what filled of it, never below none, in a market's decimals.
pub fn left(size: f64, filled: f64, decimals: i32) -> f64 {
    most(0.0, round_to(size - filled, decimals))
}

/// What a fill did, in words; `closing` none: the exchange does not say, and it is the buy or the sell it was.
pub fn dir_of(coin: &str, buy: bool, closing: Option<bool>) -> &'static str {
    match (closing.filter(|_| !is_spot(coin)), buy) {
        (None, true) => "Buy",
        (None, false) => "Sell",
        (Some(true), true) => "Close Short",
        (Some(true), false) => "Close Long",
        (Some(false), true) => "Open Long",
        (Some(false), false) => "Open Short",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn told(id: &str, cid: &str, open: bool) -> Told {
        let order = Order { coin: "BTC".into(), oid: 0, cloid: Some(cid.into()), buy: true, price: 44_000.0, size: 0.01, whole: 0.01, kind: "Limit", trigger: None, condition: String::new(), reduce_only: false, of_position: false, tif: None, time: 0.0 };
        Told { id: id.into(), open, past: Past { order, status: "open".into(), at: 0.0 }, why: None, avg: 0.0 }
    }

    fn open(l: &Ledger) -> Vec<&str> {
        l.open.values().filter_map(|o| o.cloid.as_deref()).collect()
    }

    #[test]
    fn a_list_asked_for_before_a_push_does_not_undo_it() {
        let mut l = Ledger::new("Bybit");
        l.tell(vec![told("1", "td1", true)], None);
        let asked = l.asking();
        l.tell(vec![told("1", "td1", false)], None);
        l.tell(vec![told("2", "td2", true)], None);
        // The list has the first, which is gone since, and not the second, which came since.
        l.tell(vec![told("1", "td1", true)], Some(Whole { of: &|o| o.trigger.is_none(), asked }));
        assert_eq!(open(&l), ["td2"]);
        // One asked for later is the newer word.
        let asked = l.asking();
        l.tell(Vec::new(), Some(Whole { of: &|o| o.trigger.is_none(), asked }));
        assert!(open(&l).is_empty());
    }

    #[test]
    fn a_list_that_trails_does_not_undo_one_that_came_just_before() {
        let mut l = Ledger::new("Gate");
        (l.lag, l.now) = (1_000.0, 10_000.0);
        let slow = l.asking();
        l.now = 11_100.0;
        let quick = l.asking();
        // Asked for first and long on its way, it has what the other, up to a second behind as it was made, may not.
        l.now = 11_900.0;
        l.tell(vec![told("1", "td1", true)], Some(Whole { of: &|_| true, asked: slow }));
        l.tell(Vec::new(), Some(Whole { of: &|_| true, asked: quick }));
        assert_eq!(open(&l), ["td1"]);
        assert!(l.wants.iter().any(|w| matches!(w, Want::Behind)));
        // One asked for once that second is over is believed.
        l.now = 13_000.0;
        let next = l.asking();
        l.tell(Vec::new(), Some(Whole { of: &|_| true, asked: next }));
        assert!(open(&l).is_empty());
    }

    #[test]
    fn two_lists_of_positions_at_once_that_differ_have_one_more_read() {
        let (mut l, ms) = (Ledger::new("OKX"), Markets::default());
        let of = |size: f64| vec![("p1".into(), Held { coin: "BTC".into(), size, ..Held::default() })];
        let first = l.asking();
        l.hold(&ms, of(0.03), Some(first));
        let (a, b) = (l.asking(), l.asking());
        l.hold(&ms, of(0.03), Some(a));
        l.hold(&ms, of(0.02), Some(b));
        let again = |l: &Ledger| l.wants.iter().filter(|w| matches!(w, Want::Refresh)).count();
        assert_eq!(again(&l), 1);
        let next = l.asking();
        l.hold(&ms, of(0.01), Some(next));
        assert_eq!((again(&l), l.positions.get("p1").map(|p| p.size)), (1, Some(0.01)));
    }

    /// Every order there is, as a list asked for as this number tells it.
    fn all(asked: u64) -> Option<Whole<'static>> {
        Some(Whole { of: &|_| true, asked })
    }

    /// A line down, on an exchange whose lists may be two seconds behind.
    fn trailing() -> Ledger {
        let mut l = Ledger::new("Bitunix");
        (l.lag, l.now) = (2_000.0, 10_000.0);
        l
    }

    #[test]
    fn an_order_learnt_to_be_over_by_asking_stays_so_and_what_it_filled_is_counted() {
        let mut l = trailing();
        l.kids.set(&"td1".into(), ());
        let asked = l.asking();
        l.tell(vec![told("1", "td1", true)], all(asked));
        let now = l.child("td1");
        assert_eq!((now.open, now.filled), (true, 0.0));
        // Asked about by its id: filled.
        let asked = l.asking();
        let mut filled = told("1", "td1", false);
        filled.past.order.size = 0.0;
        l.tell(vec![filled], Some(Whole { of: &|_| false, asked }));
        let now = l.child("td1");
        assert_eq!((open(&l).len(), now.open, now.filled), (0, false, 0.01));
        // A list that trails has it still.
        let asked = l.asking();
        l.tell(vec![told("1", "td1", true)], all(asked));
        assert!(open(&l).is_empty() && !l.child("td1").open);
    }

    #[test]
    fn an_order_that_filled_before_any_list_showed_it_is_not_brought_on_by_one() {
        let mut l = trailing();
        l.tell(vec![told("1", "td1", true)], None);
        let before = l.asking();
        l.now += 50.0;
        l.tell(vec![told("1", "td1", false)], None);
        let after = l.asking();
        for asked in [before, after] {
            l.tell(vec![told("1", "td1", true)], Some(Whole { of: &|_| false, asked }));
            assert!(open(&l).is_empty());
        }
    }

    #[test]
    fn two_lists_asked_together_that_say_an_order_differently_have_a_third() {
        let mut l = trailing();
        l.tell(vec![told("1", "td1", true)], None);
        l.now += 2_100.0;
        l.wants.clear();
        let (a, b) = (l.asking(), l.asking());
        for (asked, price) in [(a, 44_100.0), (b, 44_200.0)] {
            assert!(!l.once_more());
            let mut at = told("1", "td1", true);
            at.past.order.price = price;
            l.tell(vec![at], all(asked));
        }
        assert!(l.once_more());
        assert_eq!(l.open.get("1").map(|o| o.price), Some(44_100.0));
    }

    #[test]
    fn a_list_just_after_one_that_showed_a_fill_does_not_take_the_position_back() {
        let (mut l, ms) = (trailing(), Markets::default());
        let read = |l: &mut Ledger, size: f64| {
            let asked = l.asking();
            l.hold(&ms, vec![("p1".into(), Held { coin: "BTC".into(), size, ..Held::default() })], Some(asked));
            l.positions.get("p1").map(|p| p.size)
        };
        assert_eq!(read(&mut l, 0.01), Some(0.01));
        l.now += 2_100.0;
        assert_eq!((read(&mut l, 0.02), read(&mut l, 0.01)), (Some(0.02), Some(0.02)));
        // Still so once the lists have caught up: it was sold.
        l.now += 2_100.0;
        assert_eq!(read(&mut l, 0.01), Some(0.01));
    }

    #[test]
    fn an_order_in_anothers_place_is_known_by_the_first_ones_name() {
        let mut l = Ledger::new("Bybit");
        let cid: Name = "td1".into();
        l.kids.set(&cid, ());
        l.tell(vec![told("1", "td1", true)], None);
        l.goes_as(&cid, &"td2".into());
        assert_eq!((&*l.latest(&cid), l.names_of(&cid).len()), ("td2", 2));
        // Told of by its own name: it is the same order's.
        l.forget(&"1".into());
        l.tell(vec![told("2", "td2", true)], None);
        l.renamed(&cid, &"td2".into(), Some(&"1".into()), Some(0.004));
        assert_eq!((open(&l), l.names_of(&cid).len()), (vec!["td1"], 1));
        assert_eq!((l.child("td1").open, l.child("td1").filled), (true, 0.004));
        // The next never got there: it is as it was.
        l.goes_as(&cid, &"td3".into());
        l.not_as(&cid, &"td3".into());
        assert_eq!(&*l.latest(&cid), "td2");
        assert_eq!(l.known_as(Some("other".into())).as_deref(), Some("other"));
    }

    #[test]
    fn a_partly_filled_order_leaves_what_is_left() {
        assert_eq!(left(0.3, 0.1, 3), 0.2);
        assert_eq!(left(0.1, 0.3, 3), 0.0);
        assert_eq!([dir_of("BTC", true, Some(true)), dir_of("BTC", false, Some(false)), dir_of("BTC/USDT", true, Some(true)), dir_of("BTC", false, None)], ["Close Short", "Open Short", "Buy", "Sell"]);
    }

    #[test]
    fn a_guessed_leverage_says_so_till_the_exchange_tells_it() {
        let mut ms = Markets::default();
        let coin: Name = "BTC".into();
        let grid = crate::grid::Grid { step: 0.001, lot: 1.0, digits: 3, sz_decimals: 3, tick: 0.1, px_decimals: 1, figures: 0, min_qty: 0.0, min_usd: 5.0 };
        let m = Rc::new(Market { coin: coin.clone(), symbol: "BTCUSDT".into(), number: 0, grid, max_leverage: crate::cell::Cell::new(100.0), band: 0.0 });
        ms.by_coin.set(&coin, m.clone());
        ms.books.set(&coin, crate::price::Best { bid: 100.0, ask: 100.0 });
        for name in ["Bybit", "Bitget", "Gate"] {
            let mut l = Ledger::new(name);
            l.withdrawable = 50.0;
            let room = |l: &Ledger| l.rooms.get("BTC").map(|r| (r.leverage, r.guess, r.buy));
            l.set_up_unsaid = name == "Gate";
            l.room(&ms, false);
            assert_eq!(room(&l), Some(if name == "Gate" { (0.0, false, 0.0) } else { (10.0, true, 5.0) }), "{name}");
            assert_eq!(l.json(0).contains("\"guess\":true"), name != "Gate", "{name}");
            // Said another way than through set_to, and the same as the guess: a guess no more.
            l.set_up.set(&m.symbol, (10.0, true));
            l.room(&ms, false);
            assert_eq!(room(&l), Some((10.0, false, 5.0)), "{name}");
            l.set_to(&m, 5.0, true);
            l.room(&ms, false);
            assert_eq!(room(&l), Some((5.0, false, 2.5)), "{name}");
            assert!(!l.json(0).contains("guess"), "{name}");
        }
    }

    #[test]
    fn a_liquidation_the_exchange_does_not_say_is_worked_out() {
        // The same figures as the page's own test (web/src/trade/liq.test.ts).
        let mut ms = Markets::default();
        for (coin, most) in [("A", 50.0), ("B", 20.0)] {
            let coin: Name = coin.into();
            let grid = crate::grid::Grid { step: 1.0, lot: 1.0, digits: 0, sz_decimals: 0, tick: 1.0, px_decimals: 0, figures: 0, min_qty: 0.0, min_usd: 0.0 };
            ms.by_coin.set(&coin, Rc::new(Market { coin: coin.clone(), symbol: coin.clone(), number: 0, grid, max_leverage: crate::cell::Cell::new(most), band: 0.0 }));
        }
        let p = Held { coin: "A".into(), size: 2.0, entry: 100.0, value: 220.0, pnl: 20.0, roe: 0.0, liquidation: None, leverage: 10.0, cross: false, margin: 0.0, funding: 0.0, maint: None, ratio: None };
        let mut l = Ledger::new("Bybit");
        let at = |l: &Ledger, p: &Held| l.liquidation(&ms, p).map(|x| (x * 1e6).round() / 1e6);
        assert_eq!(at(&l, &Held { liquidation: Some(77.0), ..p.clone() }), Some(77.0));
        assert_eq!([at(&l, &p), at(&l, &Held { size: -2.0, ..p.clone() })], [Some(91.0), Some(109.0)]);
        assert_eq!([at(&l, &Held { coin: "C".into(), ..p.clone() }), at(&l, &Held { leverage: 0.0, ..p.clone() })], [None, None]);
        let cross = Held { cross: true, ..p.clone() };
        let other = Held { coin: "B".into(), size: -5.0, value: 500.0, pnl: 0.0, ..cross.clone() };
        l.positions.set(&cross.coin, cross.clone());
        l.positions.set(&other.coin, other.clone());
        l.value = 114.7;
        assert_eq!([at(&l, &cross), at(&l, &other)], [Some(60.0), Some(120.0)]);
        l.value = 1_000.0;
        assert_eq!(at(&l, &cross), None);
        l.value = 0.0;
        assert_eq!(at(&l, &cross), None);
    }
}
