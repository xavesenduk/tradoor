// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! An account on an exchange: its line kept up, its state read and read again,
//! and everything asked of it held to the same limits and sent the same way.
//! What it holds is its `Ledger`; how an exchange words things is its `Desk`.
//! Its orders are in `orders.rs`, the way out of them in `close.rs`.
//!
//! Every order is a limit. One at the market is a limit that fills at once or
//! not at all, no further from the best price than the slippage guard and
//! inside the exchange's own band: so the guard holds on every exchange, and
//! both sides of a spot order take coins.

use crate::cell::{Cell, RefCell, RefMut};
use std::future::Future;
use std::rc::{Rc, Weak};

use crate::figures::most;
use crate::hub::{Afresh, Hub, Markets};
use crate::json::{Json, Query, Row};
use crate::kinds::{no_json, Ask, Held, Legs, Market, Name, No, Paid, Past, Ref, Request, StopAsk, Told};
use crate::ledger::{Ledger, Want};
use crate::map::Map;
use crate::run::{Act, Method, Over, Reply, Soon};
use crate::words::{astray, has, locked, unanswered, LOCKED, WATCHING};

/// An exchange's own side of one account: how it is asked, and how what it says is read.
///
/// None of it holds an order to a limit: `Account` has done that before anything comes here.
pub trait Desk {
    /// What is so of every account there, before anything is read of it.
    fn begins(&self, _l: &mut Ledger) {}
    /// An account is there for anyone to see: one with no key is followed too.
    fn watches(&self) -> bool {
        false
    }
    /// How many fives of seconds between two whole reads until its stream first is up, or would not be.
    fn patience(&self) -> u32 {
        1
    }
    /// Where its lists trail, what was heard is held against them: they are read as soon as something changed all the same.
    /// Else they are read once they have surely caught up.
    fn at_once(&self) -> bool {
        false
    }
    /// A list said other than what was heard: such a desk has its own way to read it again.
    fn behind(&self, _a: &Account) {}
    /// Every five seconds for as long as the account is followed, for what of it goes by a stream of its own.
    fn beat(&self, _a: &Account) {}
    /// Whether the account's stream is up.
    fn streaming(&self, a: &Account) -> bool;
    /// A line opened, and is logged in; or would not, and why (`first`: of a row of tries).
    fn up(&self, a: &Account, line: usize);
    fn down(&self, a: &Account, line: usize, why: &str, first: bool);
    fn heard(&self, a: &Account, line: usize, m: &Json);

    /// Everything read over REST: figures, positions, open orders, TP / SL, the latest fills. True once positions and
    /// orders are known.
    fn read_all<'a>(&'a self, a: &'a Account) -> Soon<'a, bool>;
    /// The figures and the positions alone.
    fn read_account<'a>(&'a self, a: &'a Account) -> Soon<'a, bool>;
    /// A coin's leverage and margin mode, where the exchange lists them one coin at a time.
    fn read_set_up(&self, _a: &Account, _m: Rc<Market>) {}
    /// Spot read whole, on an exchange that keeps it apart.
    fn spot_whole<'a>(&'a self, _a: &'a Account) -> Soon<'a, bool> {
        Box::pin(async { true })
    }

    /// Orders placed: each one's refusal, or none.
    fn send<'a>(&'a self, a: &'a Account, asks: &'a [Ask]) -> Soon<'a, Vec<No>>;
    fn send_stop<'a>(&'a self, a: &'a Account, ask: StopAsk) -> Soon<'a, No>;
    /// An order's price changed; `size` its whole size in coins, what has filled with it.
    fn amend<'a>(&'a self, a: &'a Account, r: Ref, price: f64, size: f64, buy: bool) -> Soon<'a, No>;
    /// Orders, TP / SL and stops cancelled, all of one kind of market: each one's refusal, or none.
    fn take_off<'a>(&'a self, a: &'a Account, refs: &'a [Ref]) -> Soon<'a, Vec<No>>;
    /// The kill switch's: every one there is of a kind, for which an exchange may have one request.
    fn sweep<'a>(&'a self, a: &'a Account, refs: Vec<Ref>) -> Soon<'a, Vec<No>> {
        Box::pin(a.drop_all(refs))
    }
    /// A stop's trigger moved; a stop-limit's limit with it, the gap kept. The order is there, with its id.
    fn move_trigger<'a>(&'a self, a: &'a Account, r: Ref, trigger: f64) -> Soon<'a, No>;
    /// The whole position's TP or SL (or both), taking the place of `there`.
    fn set_exits<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, tp: Option<f64>, sl: Option<f64>, there: Legs) -> Soon<'a, No>;
    /// A part of the position's, beside the others.
    fn add_exit<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, tp: bool, at: f64, size: f64) -> Soon<'a, No>;
    fn set_leverage<'a>(&'a self, a: &'a Account, m: Rc<Market>, leverage: f64, cross: bool) -> Soon<'a, No>;
    fn add_margin<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, usd: f64) -> Soon<'a, No>;

    fn past<'a>(&'a self, a: &'a Account) -> Soon<'a, Vec<Past>>;
    fn funding<'a>(&'a self, a: &'a Account, since: f64) -> Soon<'a, Result<Vec<Paid>, String>>;
    /// An order by the client id it has there: none, or the refusal.
    fn look_up<'a>(&'a self, a: &'a Account, m: Rc<Market>, cid: Name) -> Soon<'a, Result<Option<Told>, String>>;

    /// Its refusal of an order in the wrong position mode, where the two do not agree on it: the other is the account's.
    fn wrong_mode(&self, _no: &str) -> bool {
        false
    }
    /// Those it refused, before they go once more.
    fn other_mode(&self, a: &Account, _asks: &mut [Ask]) {
        a.keep(|l, _| l.set_hedge(!l.hedge));
    }
    /// Why it takes no such order of a perpetual, in words: a stop, or a TP / SL that an entry of its kind cannot carry.
    fn cannot(&self, _req: &Request) -> No {
        None
    }
    /// A TP / SL is an order on the position alone there: an entry's goes on once the entry has filled.
    fn exits_after(&self) -> bool {
        false
    }
    /// What the last order at the market left unfilled, in coins, where its answer said: told once.
    fn rest(&self, _coin: &str, _buy: bool) -> Option<f64> {
        None
    }
    /// The kill switch was pressed: orders waiting for their turn are not to go.
    fn halt(&self, _a: &Account) {}
    /// A move there could add to an order what filled on the way: an algo takes it off and places another instead.
    fn anew(&self) -> bool {
        false
    }
    /// It takes a reduce-only order of any size: under its smallest, and for more than is held.
    fn reduces_any(&self) -> bool {
        false
    }
    /// It closes a position that is off its grid by a word for all of it: what is left of a step there can be taken too.
    fn closes_all(&self) -> bool {
        false
    }
    /// Something of a coin's filled a moment ago whose position may not be shown yet.
    fn late(&self, _a: &Account, _coin: &str) -> bool {
        false
    }
    #[cfg(feature = "checks")]
    fn poke(&self, _a: &Account, _what: &str, _v: &Json) {}
    /// Whether something of the account that is read by itself is being read.
    #[cfg(feature = "checks")]
    fn reads(&self) -> bool {
        false
    }
}

/// After so long with no word, a read asked for as something changed is asked for again; each longer than the last.
const AGAIN_MS: f64 = 2_000.0;
const POLL_MS: f64 = 5_000.0;
const CHANGED_MS: f64 = 50.0;
const REFRESH_MS: f64 = 500.0;
const THIRD_MS: f64 = 1_000.0;
/// For so long after the account's stream is up, an order's answer has the lists read again: longer than any answer takes.
pub(crate) const JUST_UP_MS: f64 = 12_000.0;

/// Whether an account's reads come through, told to the page each time that changes: figures never read are zeros
/// there, which is not what the account holds. One read before may miss two in a row unsaid.
#[derive(Default)]
struct Reading {
    ever: bool,
    misses: u32,
    told: No,
}

pub struct Account {
    me: Weak<Account>,
    pub id: Name,
    pub hub: Rc<Hub>,
    pub desk: Box<dyn Desk>,
    pub label: RefCell<String>,
    /// Its name on the exchange, where it is asked for by that: an address, a number.
    pub user: Name,
    /// It has a key; else it is only watched.
    trades: Cell<bool>,
    /// The day its key stops, or 0.
    pub until: Cell<f64>,
    pub ledger: RefCell<Ledger>,
    lines: RefCell<Vec<bool>>,

    stopped: Cell<bool>,
    /// The positions and the open orders were read once: nothing is said of the account before, so none is taken for none.
    loaded: Cell<bool>,
    /// Goes up each time it is followed or let go, so an old poller knows it is old.
    turn: Cell<u32>,
    /// How many fives of seconds between two whole reads while the stream is down: more where they cost much, or the key
    /// is refused.
    pub down_every: Cell<u32>,
    /// When the account's stream was last up, where it is asked for once its line is open.
    pub up_at: Cell<f64>,
    page: RefCell<Reading>,
    /// What was last complained of: why the read under way did not come, where it does not.
    why: RefCell<String>,
    said: RefCell<Map<f64>>,

    changing: Cell<bool>,
    refreshing: Cell<bool>,
    /// When that was last asked for.
    refresh_at: Cell<f64>,
    third: Cell<bool>,
    figures_missed: Cell<u32>,
    /// When all of it is read again, a part of the last read not come (or 0); and how many reads in a row missed one.
    unread_until: Cell<f64>,
    /// How often the kill switch was pressed.
    pub(crate) halts: Cell<u32>,
    misses: Cell<u32>,
    reading: Cell<bool>,
    read_again: Cell<bool>,
    paid_hour: Cell<f64>,

    /// Orders on their way to the exchange, by client id; and those on their way to another price, by the name they have here.
    pub(crate) sending: RefCell<Map<(Rc<Market>, Over)>>,
    pub(crate) shifting: RefCell<Map<Over>>,
    /// A position's TP / SL on their way: nothing waits for them but the kill switch.
    pub(crate) guarding: RefCell<Vec<Over>>,
}

impl Account {
    pub fn new(hub: Rc<Hub>, id: Name, user: Name, label: String, trades: bool, until: f64) -> Rc<Account> {
        let desk = hub.own.desk();
        let (mut ledger, patience) = (Ledger::new(hub.name()), desk.patience());
        desk.begins(&mut ledger);
        Rc::new_cyclic(|me| Account {
            me: me.clone(),
            id,
            hub,
            desk,
            label: RefCell::new(label),
            user,
            trades: Cell::new(trades),
            until: Cell::new(until),
            ledger: RefCell::new(ledger),
            lines: RefCell::default(),
            stopped: Cell::new(true),
            loaded: Cell::new(false),
            turn: Cell::new(0),
            down_every: Cell::new(patience),
            up_at: Cell::new(f64::NEG_INFINITY),
            page: RefCell::default(),
            why: RefCell::default(),
            said: RefCell::default(),
            changing: Cell::new(false),
            refreshing: Cell::new(false),
            refresh_at: Cell::new(0.0),
            third: Cell::new(false),
            figures_missed: Cell::new(0),
            unread_until: Cell::new(0.0),
            halts: Cell::new(0),
            misses: Cell::new(0),
            reading: Cell::new(false),
            read_again: Cell::new(false),
            paid_hour: Cell::new(0.0),
            sending: RefCell::default(),
            shifting: RefCell::default(),
            guarding: RefCell::default(),
        })
    }

    // ---- what it is made of ----

    pub fn now(&self) -> f64 {
        self.hub.run.now()
    }

    pub fn trades(&self) -> bool {
        self.trades.get()
    }

    /// It can be read: with its key, or by anyone.
    pub fn reads(&self) -> bool {
        self.trades() || self.desk.watches()
    }

    /// Its positions and open orders were read once.
    pub fn loaded(&self) -> bool {
        self.loaded.get()
    }

    pub fn stopped(&self) -> bool {
        self.stopped.get()
    }

    pub fn market(&self, coin: &str) -> Option<Rc<Market>> {
        self.hub.markets.borrow().by_coin.get(coin).cloned()
    }

    /// Something done to what it holds, and what follows from it done after. Never inside another.
    pub fn keep<T>(&self, run: impl FnOnce(&mut Ledger, &Markets) -> T) -> T {
        let out = run(&mut self.begin(), &self.hub.markets.borrow());
        self.follow();
        out
    }

    /// The ledger, as of now. Apart from `keep`, which is there once for each use of it.
    fn begin(&self) -> RefMut<'_, Ledger> {
        let mut l = self.ledger.borrow_mut();
        l.now = self.now();
        l.asks_set_up = self.trades() && !self.stopped();
        l
    }

    fn follow(&self) {
        let (wants, trails) = {
            let l = &mut *self.ledger.borrow_mut();
            (std::mem::take(&mut l.wants), l.lag > 0.0 && !self.desk.at_once())
        };
        for w in wants {
            match w {
                Want::Changed => self.changed(),
                Want::Refresh if !trails => self.refresh(),
                Want::Behind if !trails => self.desk.behind(self),
                Want::Third | Want::Refresh | Want::Behind => self.third(),
                Want::SetUp(m) => self.desk.read_set_up(self, m),
                Want::Undone(what, why) => self.note(Some(what)).tell(self, "refused", why, true),
            }
        }
    }

    /// Something that goes on by itself.
    pub fn go<F: Future<Output = ()> + 'static>(&self, work: impl FnOnce(Rc<Account>) -> F) {
        if let Some(a) = self.me.upgrade() {
            self.hub.run.spawn(work(a));
        }
    }

    pub fn later(&self, ms: f64, then: impl FnOnce(&Account) + 'static) {
        let me = self.me.clone();
        self.hub.run.after(ms, move || {
            if let Some(a) = me.upgrade() {
                then(&a);
            }
        });
    }

    // ---- the exchange asked with its key, which the host signs with ----

    /// One request; a read's key is asked for quietly.
    pub async fn rest(&self, method: Method, path: &str, query: Query, body: String) -> Reply {
        self.hub.run.ask(|id| Act::Rest { id, account: self.id.clone(), method, path: path.into(), query: query.end(), body, quiet: method == Method::Get }).await
    }

    /// Something read.
    pub async fn get(&self, path: &str, query: Query) -> Reply {
        self.rest(Method::Get, path, query, String::new()).await
    }

    /// Something done.
    pub async fn post(&self, path: &str, body: Row) -> Reply {
        self.rest(Method::Post, path, Query::default(), body.end()).await
    }

    /// Whether a line is there to be asked on, now or in a moment.
    pub async fn ready(&self, line: usize) -> bool {
        self.hub.run.ask(|id| Act::Ready { id, account: self.id.clone(), line }).await.ok
    }

    /// How often the kill switch has been pressed, for what opens a position: read as that is asked for, and held against
    /// `halted` as it is about to go. None for what does not open one.
    pub fn opening(&self, opens: bool) -> Option<u32> {
        opens.then(|| self.halts.get())
    }

    /// Whether what was asked for then is not to go after all: the kill switch was pressed since, while it waited for its
    /// line or its turn.
    pub fn halted(&self, halts: Option<u32>) -> bool {
        halts.is_some_and(|h| h != self.halts.get())
    }

    /// One request on a line, and its answer.
    pub async fn asked(&self, line: usize, op: String, text: String) -> Reply {
        self.hub.run.ask(|id| Act::Ask { id, account: self.id.clone(), line, op, text }).await
    }

    // ---- told to the page ----

    /// How it looks now is told soon, once however much changes by then.
    pub fn changed(&self) {
        if !self.changing.replace(true) {
            self.later(CHANGED_MS, |a| {
                a.changing.set(false);
                if a.loaded.get() {
                    a.hub.run.act(Act::Fresh { account: a.id.clone() });
                }
            });
        }
    }

    /// Something the person should know, said once; again only after `every` ms, for what may come back.
    pub fn complain(&self, why: &str, every: f64) {
        self.why.replace(why.into());
        let last = self.said.borrow().get(why).copied().unwrap_or(f64::NEG_INFINITY);
        // Locked keys have the ticket's own word.
        if locked(why) || self.now() - last < every {
            return;
        }
        self.said.borrow_mut().set(&why.into(), self.now());
        self.hub.say(Row::default().text("t", "error").text("message", &format!("{}: {why}", self.label.borrow())));
    }

    /// `none`: an algo's own, not noted.
    fn note(&self, what: Option<String>) -> Note {
        let n = if what.is_some() { self.hub.run.number() } else { 0 };
        Note { n, what: Cell::new(what) }
    }

    fn read_went(&self, why: No) {
        let mut p = self.page.borrow_mut();
        let told = match why {
            None => {
                (p.ever, p.misses) = (true, 0);
                None
            }
            Some(why) => {
                if locked(&why) {
                    return;
                }
                p.misses += 1;
                if p.misses < 3 && p.ever {
                    return;
                }
                Some(if why.is_empty() { "no answer came".into() } else { why })
            }
        };
        if p.told != told {
            self.hub.say(Row::default().text("t", "unread").text("account", &self.id).raw("why", &no_json(&told)));
            p.told = told;
        }
    }

    // ---- its line ----

    pub fn line(&self, line: usize) -> bool {
        self.lines.borrow().get(line).copied().unwrap_or(false)
    }

    /// The host says a line is open, or no more.
    pub fn line_is(&self, line: usize, open: bool) {
        let mut lines = self.lines.borrow_mut();
        if lines.len() <= line {
            lines.resize(line + 1, false);
        }
        lines[line] = open;
    }

    pub fn subscribe(&self) {
        if !self.stopped.replace(false) || !self.reads() {
            return;
        }
        self.hub.run.act(Act::Lines { account: self.id.clone(), on: true });
        let turn = self.turn.get() + 1;
        self.turn.set(turn);
        // The stream carries changes; what it does not say (a liquidation price, margin) is read every 30 s, or every
        // minute with nothing held or open. While the stream is down, everything is read.
        self.go(|a| async move {
            let mut n = 0;
            loop {
                a.hub.run.sleep(POLL_MS).await;
                if a.turn.get() != turn {
                    return;
                }
                n += 1;
                a.desk.beat(&a);
                let busy = || {
                    let l = a.ledger.borrow();
                    !l.positions.is_empty() || !l.open.is_empty()
                };
                let until = a.unread_until.get();
                if until > 0.0 && a.now() >= until {
                    a.snapshot();
                } else if a.desk.streaming(&a) {
                    if n % if busy() { 6 } else { 12 } == 0 {
                        a.refresh();
                    }
                } else if n % a.down_every.get() == 0 {
                    a.snapshot();
                }
            }
        });
    }

    pub fn unsubscribe(&self) {
        self.stopped.set(true);
        self.turn.set(self.turn.get() + 1);
        self.hub.run.act(Act::Lines { account: self.id.clone(), on: false });
    }

    /// The person calls it something else, or it has a key now.
    pub fn is(&self, label: String, trades: bool, until: f64) {
        self.label.replace(label);
        self.trades.set(trades);
        self.until.set(until);
    }

    // ---- read ----

    /// The figures and positions read again soon: what an order or a fill moved.
    pub fn refresh(&self) {
        self.refresh_at.set(self.now());
        self.refresh_soon();
    }

    fn refresh_soon(&self) {
        if self.refreshing.replace(true) {
            return;
        }
        let trails = if self.desk.at_once() { 0.0 } else { self.ledger.borrow().lag };
        self.later(most(REFRESH_MS, trails), move |a| {
            a.refreshing.set(false);
            // Asked for again meanwhile: what that moved may not be in a list that trails.
            if a.now() - a.refresh_at.get() < trails {
                a.refresh_soon();
            }
            a.go(|a| async move {
                if a.desk.read_account(&a).await {
                    return a.figures_missed.set(0);
                }
                // Not read, it is asked again in 2 s, 4 s, 8 s, and then as often as it is anyway.
                let missed = a.figures_missed.get();
                if missed < 3 {
                    a.figures_missed.set(missed + 1);
                    a.later(AGAIN_MS * f64::from(1 << missed), |a| {
                        if !a.stopped() {
                            a.refresh();
                        }
                    });
                }
            });
        });
    }

    /// What the stream was not there to tell of: the lists say it. Read now, and where they are behind it once more past that.
    pub fn catch_up(&self) {
        self.snapshot();
        if self.ledger.borrow().lag > 0.0 {
            self.third();
        }
    }

    /// Two lists say other things of one: a third, in a moment, says which was late.
    pub fn third(&self) {
        if !self.third.replace(true) {
            self.later(THIRD_MS, |a| {
                a.third.set(false);
                if !a.stopped() {
                    a.snapshot();
                }
            });
        }
    }

    /// A part of the account could not be read. The stream tells of changes alone: what it missed while it was down
    /// would stay so for as long as it is up. Asked for again in 5 s, then ever later, half a minute at most.
    pub fn unread(&self) {
        if self.unread_until.get() == 0.0 {
            let misses = self.misses.replace(self.misses.get() + 1);
            self.unread_until.set(self.now() + (5_000.0 * 2f64.powi(misses as i32)).min(30_000.0));
        }
    }

    /// Of an account never read the page has nothing to show. Where no answer came at all (tradoor's server starting
    /// again), it is read again in 2 s, then 3, 4 and every 5, for the first half a minute.
    fn sooner(&self) {
        let misses = self.misses.get();
        if self.loaded.get() || misses > 8 || !unanswered(&self.why.borrow()) {
            return;
        }
        let wait = 1_000.0 * f64::from((misses + 1).min(5));
        let until = self.now() + wait;
        self.unread_until.set(until);
        self.later(wait, move |a| {
            if a.unread_until.get() == until && !a.stopped() {
                a.snapshot();
            }
        });
    }

    /// The account read whole, one read at a time: asked for during one, it is read once more after.
    pub fn snapshot(&self) {
        self.go(|a| async move { a.read_whole().await });
    }

    pub(crate) async fn read_whole(&self) {
        if !self.reads() {
            return;
        }
        if self.reading.get() {
            return self.read_again.set(true);
        }
        self.reading.set(true);
        loop {
            self.read_again.set(false);
            self.read_once().await;
            if !self.read_again.get() || self.stopped() {
                break;
            }
        }
        self.reading.set(false);
    }

    async fn read_once(&self) {
        if self.unread_until.replace(0.0) == 0.0 {
            self.misses.set(0);
        }
        self.why.take();
        let came = self.desk.read_all(self).await;
        let lost = !came && !self.stopped() && astray(&self.why.borrow());
        if lost {
            match self.hub.afresh().await {
                Afresh::Read => return self.read_again.set(true),
                Afresh::Not(no) if has(&no, "does not serve") => drop(self.why.replace(no)),
                _ => {}
            }
        }
        if came {
            self.loaded.set(true);
        } else {
            self.unread();
            self.sooner();
        }
        if !self.stopped() {
            self.read_went(if came { None } else { Some(self.why.borrow().clone()) });
        }
        self.changed();
    }

    /// More markets came after the account: what it owns and its orders there, read against them.
    pub fn listed(&self) {
        self.keep(|l, ms| l.list_holdings(ms));
        if !self.stopped() {
            self.snapshot();
        }
    }

    pub fn priced(&self) {
        self.keep(|l, ms| l.priced(ms));
    }

    /// The funding of the last week, read again once an hour while a position is held: it is settled on the hour.
    pub fn read_paid(&self) {
        let hour = ((self.now() - 60_000.0) / 3_600_000.0).floor();
        let held = {
            let l = self.ledger.borrow();
            l.funding_apart && !l.positions.is_empty()
        };
        if !held || self.paid_hour.replace(hour) == hour {
            return;
        }
        self.go(|a| async move {
            match a.desk.funding(&a, a.now() - 7.0 * 86_400_000.0).await {
                Ok(paid) => a.keep(|l, _| l.paid(paid)),
                Err(_) => a.paid_hour.set(0.0),
            }
        });
    }

    // ---- done to it ----

    /// Something done to the account, noted in the activity list: sent, then how it went. The key is asked for each
    /// time, though a socket logged in needs it no more: locked keys trade nothing, and one used stays open.
    pub async fn noted(&self, what: Option<String>, work: Soon<'_, No>) -> No {
        if !self.trades() {
            return Some(WATCHING.into());
        }
        let note = self.note(what);
        note.tell(self, "sent", String::new(), false);
        let key = self.hub.run.ask(|id| Act::Unlock { id, account: self.id.clone() }).await;
        let no = if key.ok { work.await } else { Some(if key.text.is_empty() { LOCKED.into() } else { key.text }) };
        match &no {
            None => note.tell(self, "ok", "accepted".into(), false),
            Some(why) => {
                note.tell(self, "refused", why.clone(), false);
                // The next one finds it put right.
                if astray(why) {
                    self.go(|a| async move { drop(a.hub.afresh().await) });
                }
            }
        }
        no
    }

    #[cfg(feature = "checks")]
    pub fn inner(&self) -> String {
        let ours = self.ledger.borrow().ours.iter().fold(Row::default(), |row, (name, cid)| row.text(name, cid)).end();
        Row::default().raw("ours", &ours).yes("hedge", self.ledger.borrow().hedge).yes("loaded", self.loaded.get()).num("unreadUntil", self.unread_until.get()).yes("reading", self.reading.get() || self.desk.reads()).yes("stopped", self.stopped()).end()
    }

    #[cfg(feature = "checks")]
    pub fn poke(&self, what: &str, v: &Json) {
        let at = |i: usize| v.list().get(i).map_or(0.0, Json::num);
        match what {
            "hedge" => self.keep(|l, _| l.set_hedge(v.yes())),
            "balance" => self.keep(|l, ms| l.balance(ms, at(0), at(1), at(2), None)),
            "complain" => self.complain(v.list()[0].text(), if v.list().len() > 1 { at(1) } else { f64::INFINITY }),
            "loaded" => self.loaded.set(v.yes()),
            "stopped" => self.stopped.set(v.yes()),
            "usdcUnread" => self.ledger.borrow_mut().usdc_unread = v.yes(),
            "spotKnown" => self.ledger.borrow_mut().spot_known = v.yes(),
            "lag" => self.ledger.borrow_mut().lag = v.num(),
            "live" => v.list().iter().enumerate().for_each(|(i, on)| self.line_is(i, on.yes())),
            _ => self.desk.poke(self, what, v),
        }
    }
}

/// One row of the activity list.
struct Note {
    /// 0: nothing is noted.
    n: u32,
    /// What it is, until it was said.
    what: Cell<Option<String>>,
}

impl Note {
    fn tell(&self, a: &Account, state: &'static str, detail: String, late: bool) {
        if self.n > 0 {
            a.hub.run.act(Act::Note { n: self.n, account: a.id.clone(), what: self.what.take(), state, detail, late });
        }
    }
}
