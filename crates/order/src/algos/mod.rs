// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! tradoor's own ways to work an order, on any account and any exchange:
//!
//! - `chase`: a post-only order that follows the best price.
//! - `twap`: slices over a time.
//! - `shot`: a scale, orders across a range; a swarm, one size as many slices at once.
//! - `when`: an order or one of those held until its conditions are met.
//!
//! Each places, moves and cancels orders of its own by tradoor's id for them, and counts what they filled (`kids`). It is
//! held to the limits as one order, its whole size at most what one may be. On spot it trades what is owned, asked before
//! anything is sent; there is no position there to reduce or close.
//!
//! One is started with a single request at the door, and looked at each fifth of a second for as long as it runs. The kill
//! switch stops an account's before anything else, whoever pressed it: stopped, one sends nothing more, whatever it was
//! waiting for. It ends with the core; what it left resting stays on the exchange.

mod chase;
mod kids;
mod shot;
mod spec;
#[cfg(test)]
mod tests;
mod twap;
mod when;

use crate::cell::{Cell, RefCell};
use std::rc::Rc;

use crate::account::Account;
use crate::figures::{full, or, print, round_to, six_text, to_figures};
use crate::hub::Hub;
use crate::json::Row;
use crate::kinds::{base_of, is_spot, Child, Market, Name, No, Tif, SPOT_QUOTE};
use crate::limits::{guard, Floor, Guards, SPOT_REDUCE};
use crate::price::Best;
use crate::run::Soon;
use crate::words::{unanswered, HALTED, WATCHING};

use kids::Kid;
pub use spec::Spec;
use spec::Way;

/// How often each is looked at.
const STEP_MS: f64 = 200.0;
/// The page is told of them at most this often.
const SAY_MS: f64 = 150.0;
/// How often what one left behind is cancelled again, and for how long.
const AGAIN_MS: f64 = 2_000.0;
const SETTLE_MS: f64 = 600_000.0;
/// So many that are over are remembered, the oldest forgotten first.
const PAST: usize = 200;

const GONE: &str = "The account is gone";
const KILLED: &str = "Stopped by the kill switch";
const NO_PRICE: &str = "Waiting for a price";

#[derive(Clone, Copy, Debug, PartialEq)]
enum Status {
    Running,
    Paused,
    Done,
    Stopped,
    Failed,
}

/// Where one stands, as the page shows it.
struct State {
    status: Status,
    ended: f64,
    filled: f64,
    avg: f64,
    lots_done: f64,
    lots_total: f64,
    detail: String,
    /// A TWAP's last slice, and its next while one is to come; or 0.
    slice_at: f64,
    next_at: f64,
}

pub struct Algo {
    id: Name,
    hub: Rc<Hub>,
    s: Spec,
    guards: Guards,
    started: f64,
    is: RefCell<State>,
    /// It is being looked at: once at a time.
    busy: Cell<bool>,
    kids: RefCell<Vec<Kid>>,
    /// What its orders that are over filled: their size, and size times price.
    done: Cell<(f64, f64)>,
    last_off: Cell<f64>,
    /// A TWAP's slice while it is chased: one of these itself, told of by its TWAP.
    slice: RefCell<Option<Rc<Algo>>>,
    /// Its coins are followed for it: the ticket may move on to another, and its last prices would stand still.
    follows: Cell<bool>,
    /// As it was last told of.
    row: RefCell<String>,
}

/// An exchange's algos, those that are over with them.
#[derive(Default)]
pub struct Algos {
    list: RefCell<Vec<Rc<Algo>>>,
    going: Cell<bool>,
    saying: Cell<bool>,
}

/// A size summed from fills, in words: 0.018, not 0.018000000000000002.
fn amt(n: f64) -> String {
    print(round_to(n, 8))
}

/// The best price on an order's side, and on the other.
type Sides = (f64, f64);

impl Algo {
    fn new(hub: &Rc<Hub>, id: Name, s: Spec, guards: Guards) -> Rc<Algo> {
        let (lots, detail) = s.way.begins();
        let is = State { status: Status::Running, ended: 0.0, filled: 0.0, avg: 0.0, lots_done: 0.0, lots_total: lots, detail, slice_at: 0.0, next_at: 0.0 };
        Rc::new(Algo {
            id,
            hub: hub.clone(),
            s,
            guards,
            started: hub.run.now(),
            is: RefCell::new(is),
            busy: Cell::new(false),
            kids: RefCell::default(),
            done: Cell::default(),
            last_off: Cell::new(f64::NEG_INFINITY),
            slice: RefCell::default(),
            follows: Cell::new(false),
            row: RefCell::default(),
        })
    }

    // ---- what it is made of ----

    fn now(&self) -> f64 {
        self.hub.run.now()
    }

    fn account(&self) -> Option<Rc<Account>> {
        self.hub.account(&self.s.account)
    }

    fn market(&self) -> Option<Rc<Market>> {
        self.hub.markets.borrow().by_coin.get(&self.s.coin).cloned()
    }

    fn sides(&self) -> Option<Sides> {
        let b = self.hub.markets.borrow().best(&self.s.coin).filter(Best::whole)?;
        Some(if self.s.buy { (b.bid, b.ask) } else { (b.ask, b.bid) })
    }

    fn tick(&self, price: f64) -> f64 {
        self.market().map_or(0.0, |m| m.grid.tick_at(price))
    }

    /// A price on the market's grid: down for a buy, up for a sell, so it never pays more than meant.
    fn on_grid(&self, price: f64) -> f64 {
        let t = self.tick(price);
        if !(t > 0.0) {
            return price;
        }
        let n = price / t;
        let at = if self.s.buy { (n + 1e-9).floor() } else { (n - 1e-9).ceil() } * t;
        if at > 0.0 { to_figures(at, 12) } else { at }
    }

    /// The worst price one at the market may fill at: the slippage guard past the other side's best.
    fn at_worst(&self, far: f64) -> f64 {
        self.on_grid(far * if self.s.buy { 1.0 + self.guards.slippage } else { 1.0 - self.guards.slippage })
    }

    /// An order of its own, with an id nobody else has. One at the market fills at once or not at all.
    fn child(&self, a: &Account, size: f64, price: f64, tif: Tif) -> Child {
        let s = &self.s;
        Child { id: a.id_for(is_spot(&s.coin), tif == Tif::Ioc), coin: s.coin.clone(), buy: s.buy, size, price, tif, reduce_only: s.reduce_only }
    }

    /// From -1 to 1, by chance.
    fn stray(&self) -> f64 {
        f64::from(self.hub.run.chance()) / 2_147_483_648.0 - 1.0
    }

    fn remaining(&self) -> f64 {
        (self.s.size - self.is.borrow().filled).max(0.0)
    }

    /// Too little for an order there.
    fn small(&self, size: f64, price: f64) -> bool {
        self.market().is_none_or(|m| size * price < m.grid.min_usd * 0.999 || size < lot(&m))
    }

    // ---- where it stands ----

    pub fn live(&self) -> bool {
        matches!(self.is.borrow().status, Status::Running | Status::Paused)
    }

    /// Said of one that still runs: how it ended stays as it was said.
    fn says(&self, detail: impl Into<String>) {
        if self.live() {
            self.is.borrow_mut().detail = detail.into();
        }
    }

    fn finish(&self, status: Status, detail: impl Into<String>) {
        if self.live() {
            {
                let is = &mut *self.is.borrow_mut();
                (is.status, is.detail, is.ended) = (status, detail.into(), self.now());
            }
            self.changed();
        }
    }

    /// `Filled 0.5 at 45000.0`
    fn filled(&self) -> String {
        let is = self.is.borrow();
        format!("Filled {} at {}", amt(is.filled), six_text(is.avg))
    }

    fn json(&self) -> String {
        let is = self.is.borrow();
        let status = match is.status {
            Status::Running => "running",
            Status::Paused => "paused",
            Status::Done => "done",
            Status::Stopped => "stopped",
            Status::Failed => "failed",
        };
        let row = Row::default().text("id", &self.id).raw("spec", &self.s.text).text("status", status).num("started", self.started).num("ended", is.ended);
        let mut row = row.num("filled", is.filled).num("avg", is.avg).num("lotsDone", is.lots_done).num("lotsTotal", is.lots_total).text("detail", &is.detail);
        for (key, at) in [("sliceAt", is.slice_at), ("nextAt", is.next_at)] {
            if at > 0.0 {
                row = row.num(key, at);
            }
        }
        row.end()
    }

    /// The page is told soon, where it looks other than it did.
    fn changed(&self) {
        if self.s.text.is_empty() {
            return;
        }
        let row = self.json();
        if *self.row.borrow() != row {
            self.row.replace(row);
            self.hub.say_algos();
        }
    }

    // ---- one step, and its end ----

    async fn step(self: &Rc<Self>) {
        if self.busy.get() || !self.live() {
            return;
        }
        self.busy.set(true);
        if self.lost() {
            self.finish(Status::Failed, "The exchange does not say what became of an order of it: check it there");
        } else if let Some(a) = self.account() {
            match &self.s.way {
                Way::Chase(c) => self.chase(&a, c).await,
                Way::Twap(t) => self.twap(&a, t).await,
                Way::Scale(_) | Way::Swarm(_) => self.shot(&a).await,
                Way::When(w) => self.when(&a, w).await,
            }
        } else {
            self.finish(Status::Failed, GONE);
        }
        self.busy.set(false);
        self.changed();
    }

    /// Its own open orders cancelled. What is not known of them yet is settled after.
    fn stop(self: &Rc<Self>, detail: &'static str) -> Soon<'_, ()> {
        self.finish(Status::Stopped, detail);
        Box::pin(async move {
            let slice = self.slice.borrow().clone();
            if let Some(c) = slice {
                c.stop(detail).await;
            }
            self.absorb();
            self.off().await;
            self.count();
            self.changed();
        })
    }

    /// Stopped by the kill switch, which takes off every order it is shown: those that it is not are cancelled here, and
    /// nothing waits for that.
    fn quit(self: &Rc<Self>) {
        self.finish(Status::Stopped, KILLED);
        self.last_off.set(self.now());
        if let Some(c) = &*self.slice.borrow() {
            c.quit();
        }
        let Some(a) = self.account() else { return };
        let hidden: Vec<Child> = self.kids.borrow().iter().map(|k| &k.c).filter(|c| c.tif != Tif::Ioc && !a.child_state(&c.id).open).cloned().collect();
        if !hidden.is_empty() {
            self.hub.run.spawn(async move { drop(a.child_cancel(&hidden, None).await) });
        }
    }

    /// Over, with an order of its own that is not: its cancel was lost, what it filled is not known, or it is only now on
    /// its way.
    fn settling(&self) -> bool {
        !self.live() && (self.busy.get() || self.slice.borrow().is_some() || (!self.kids.borrow().is_empty() && self.now() - self.is.borrow().ended < SETTLE_MS))
    }

    /// Cancelled until it is off, and what it filled counted.
    async fn settle(self: &Rc<Self>) {
        // Given up on while a slice was chased: that ends as well, and what it filled counts.
        let slice = self.slice.borrow().clone();
        if let Some(c) = slice {
            if c.live() {
                c.stop("").await;
            }
            c.settle_soon().await;
            self.absorb();
        }
        if self.busy.replace(true) {
            return;
        }
        self.count();
        if !self.kids.borrow().is_empty() && self.now() - self.last_off.get() >= AGAIN_MS {
            self.off().await;
        }
        self.count();
        if self.kids.borrow().is_empty() {
            self.settled();
        }
        self.busy.set(false);
        self.changed();
    }

    /// The same, for one inside another.
    fn settle_soon(self: &Rc<Self>) -> Soon<'_, ()> {
        Box::pin(self.settle())
    }
}

/// The smallest size there, in coins.
fn lot(m: &Market) -> f64 {
    10f64.powi(-m.grid.sz_decimals)
}

/// Why a spot account cannot pay for this: too little free to buy with, or of the coin to sell. Not read yet, the exchange
/// says.
fn spot_short(a: &Account, coin: &str, buy: bool, size: f64, worth: f64) -> No {
    let asset = if buy { SPOT_QUOTE } else { base_of(coin) };
    let free = a.ledger.borrow().spot_free(asset)?;
    if !buy {
        return (size > free * (1.0 + 1e-9)).then(|| format!("Takes {} {asset}: {} is free on spot", amt(size), amt(free)));
    }
    let cents = |v: f64| amt(v / 100.0);
    (worth > free * (1.0 + 1e-9)).then(|| format!("Takes {} {asset}, its slippage counted: {} is free on spot", cents((worth * 100.0).ceil()), cents((free * 100.0).floor())))
}

// ---- an exchange's ----

impl Hub {
    /// One started, its coins followed and their prices asked for where there are none: a coin on no chart or ticket has
    /// none, and there is nothing to start from. The reason it may not, or none.
    /// `by`: the one that held it until now.
    pub async fn algo(self: &Rc<Self>, s: Spec, g: Guards, by: Option<&Algo>) -> No {
        let a = self.account(&s.account);
        let halts = a.as_ref().and_then(|a| a.opening(true));
        let id: Name = format!("al{}x{}", self.run.chance(), self.run.chance()).into();
        let mut coins = vec![s.coin.clone()];
        s.way.watches(&mut coins);
        let priced = |c: &Name| self.markets.borrow().best(c).is_some_and(|b| b.whole());
        let bare: Vec<Name> = coins.iter().filter(|c| !priced(c)).cloned().collect();
        if !bare.is_empty() {
            self.want(&id, coins.clone());
            crate::run::all(bare.iter().map(|c| -> Soon<'_, ()> { Box::pin(self.first_price(c)) }).collect()).await;
        }
        // Called off as it asked for a price, by the kill switch or with the one that held it: it does not start.
        let off = a.is_some_and(|a| a.halted(halts)) || by.is_some_and(|by| !by.live());
        let no = if off { Some(HALTED.into()) } else { self.algo_now(id.clone(), s, g, coins) };
        if no.is_some() {
            self.want(&id, Vec::new());
        }
        no
    }

    async fn first_price(&self, coin: &Name) {
        let Ok(b) = self.best(coin).await else { return };
        let ms = self.markets.borrow();
        if let Some(m) = ms.by_coin.get(coin).cloned().filter(|_| ms.best(coin).is_none()) {
            drop(ms);
            self.quote(&m, b.bid, b.ask);
        }
    }

    fn algo_now(self: &Rc<Self>, id: Name, s: Spec, g: Guards, coins: Vec<Name>) -> No {
        let m = self.markets.borrow().by_coin.get(&s.coin).cloned();
        let (Some(m), Some(a)) = (m, self.account(&s.account)) else { return Some(format!("{} is not traded on this account's exchange", s.coin)) };
        if !a.trades() {
            return Some(WATCHING.into());
        }
        let b = self.markets.borrow().best(&s.coin);
        let (bid, ask) = b.map_or((0.0, 0.0), |b| (b.bid, b.ask));
        let spot = m.spot();
        if spot && s.reduce_only {
            return Some(SPOT_REDUCE.into());
        }
        if let Some(no) = s.way.cannot(spot) {
            return Some(no.into());
        }
        // One held on a condition is held to the limits as it is met: the price may well be another by then.
        if !matches!(s.way, Way::When(_)) {
            let at = or(ask, bid);
            // The price band is only for what is placed near the book; a scale's orders are each counted before they go.
            let (near, scale) = (matches!(s.way, Way::Chase(_)), matches!(s.way, Way::Scale(_)));
            let (book, at) = if let Way::Scale(r) = &s.way { (None, r.top()) } else { (b, at) };
            let floor = Floor { coin: &m.coin, sz_decimals: m.grid.sz_decimals, min_usd: m.grid.min_usd };
            let no = guard(&floor, book, s.buy, s.size, at, &Guards { band: if near { g.band } else { 0.0 }, ..g }, s.reduce_only || scale);
            // A chase rests at its price; a TWAP's last slice needs room for its slippage. The others count order by order.
            let worth = match &s.way {
                Way::Chase(_) => Some(s.size * or(bid, at)),
                Way::Twap(t) => Some(s.size * at * (1.0 + g.slippage / t.lots)),
                _ => None,
            };
            let no = no.or_else(|| spot_short(&a, &s.coin, s.buy, s.size, worth.filter(|_| spot)?));
            if no.is_some() {
                return no;
            }
        }
        let algo = Algo::new(self, id.clone(), s, g);
        algo.follows.set(true);
        {
            let list = &mut *self.algos.list.borrow_mut();
            let over = |a: &Rc<Algo>| !a.live() && !a.settling();
            let mut past = (list.iter().filter(|a| over(a)).count() + 1).saturating_sub(PAST);
            list.retain(|a| past == 0 || !over(a) || { past -= 1; false });
            list.push(algo.clone());
        }
        algo.changed();
        self.want(&id, coins);
        self.run_algos();
        None
    }

    fn run_algos(self: &Rc<Self>) {
        if self.algos.going.replace(true) {
            return;
        }
        let hub = self.clone();
        self.run.spawn(async move {
            loop {
                hub.run.sleep(STEP_MS).await;
                let list = hub.algos.list.borrow().clone();
                let mut any = false;
                for a in list {
                    if !a.live() && a.follows.replace(false) {
                        hub.want(&a.id, Vec::new());
                    }
                    if !a.live() && !a.settling() {
                        continue;
                    }
                    any = true;
                    if !a.busy.get() {
                        hub.run.spawn(async move { if a.live() { a.step().await } else { a.settle().await } });
                    }
                }
                if !any {
                    return hub.algos.going.set(false);
                }
            }
        });
    }

    pub async fn algo_stop(&self, id: &str) {
        let one = self.algos.list.borrow().iter().find(|a| *a.id == *id && a.live()).cloned();
        if let Some(a) = one {
            a.stop("Stopped").await;
        }
    }

    fn algos_of(&self, account: Option<&str>) -> Vec<Rc<Algo>> {
        self.algos.list.borrow().iter().filter(|a| a.live() && account.is_none_or(|id| *a.s.account == *id)).cloned().collect()
    }

    /// All of an account's stopped, or everyone's, and their orders cancelled.
    pub async fn algos_off(&self, account: Option<&str>) {
        for a in self.accounts.borrow().values().filter(|a| account.is_none_or(|id| *a.id == *id)) {
            a.halts.set(a.halts.get() + 1);
        }
        let list = self.algos_of(account);
        crate::run::all(list.iter().map(|a| a.stop(KILLED)).collect()).await;
    }

    /// The kill switch was pressed on an account: its algos stop this moment, and it goes on.
    pub fn algos_quit(&self, account: &str) {
        self.algos_of(Some(account)).iter().for_each(Algo::quit);
    }

    pub fn algos_json(&self) -> String {
        let mut out = String::from("[");
        for (i, a) in self.algos.list.borrow().iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str(&a.row.borrow());
        }
        out.push(']');
        out
    }

    fn say_algos(&self) {
        if !self.algos.saying.replace(true) {
            self.later(SAY_MS, |hub| {
                hub.algos.saying.set(false);
                hub.say(hub.of("algos").raw("algos", &hub.algos_json()));
            });
        }
    }
}
