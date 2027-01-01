// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! An account on Lighter, by its number there: anyone may read what it holds
//! and trades, its key its orders too.
//!
//! Lighter answers that it took a transaction, not what became of it: that is
//! told a moment later, on the account's own stream. So nothing here is done
//! until it is told of, and what is told of by nobody is asked about. Each
//! transaction has a number, the key's next, counted here and never used twice:
//! one whose answer was lost may still be carried out under its own.

use crate::cell::{Cell, RefCell};
use std::rc::Rc;

use tradoor_core::sort::insertion_sort_by;

use super::words::{self, of_itself, stays, Not, NO_ORDER, NO_WORD};
use super::{number, read, wire, Own, Owns};
use crate::account::{Account, Desk};
use crate::figures::{least, most, round, some};
use crate::json::{at, num, Json, Query, Row};
use crate::kinds::{rows, waits, Ask, Fill, Held, Leg, Legs, Market, Name, No, Order, Paid, Past, Ref, Request, StopAsk, Tif, Told};
use crate::ledger::{dir_of, left, Ledger, Whole};
use crate::limits::Kind;
use crate::map::{Map, Set};
use crate::price::mid_of;
use crate::run::{all, Act, Method, Over, Soon, Turns};
use crate::words::{gone, has, not_now, unanswered, HALTED, PAST};

/// What became of a transaction is told of within this, as a rule in a tenth of it.
const WORD_MS: f64 = 3_000.0;
/// Asked about after that: so often, so far apart.
const LOOKS: usize = 4;
const SURE_MS: f64 = 2_000.0;
/// While the line is down the lists are read, which may be so far behind what was heard last.
const LAG_MS: f64 = 1_000.0;
/// Then every so many fives of seconds: a standard account has sixty requests a minute for everything.
const DOWN: u32 = 3;
/// So many reads on the line in so long at most: each is two messages, and one network has two hundred a minute for everything.
const READS: usize = 10;
const READS_MS: f64 = 15_000.0;
/// A pass is good for seven hours; what is followed with one is asked for again after this long.
const PASS_MS: f64 = 6.0 * 3_600_000.0;
/// So many transactions go as one.
const BATCH: usize = 15;
/// More orders than this go by the one request there is for all of them.
const MANY: usize = 10;
/// Things remembered by an order's name or number, the oldest forgotten past so many.
const KEPT: usize = 2_000;
const FILLS: f64 = 100.0;
const PAGE: usize = 100;
const PAGES: usize = 5;

const LOST: &str = "The line to Lighter failed and it never got there: nothing was done";
const UNNUMBERED: &str = "Lighter did not say which number the next order takes: nothing was sent, try again";
const NOT_YET: &str = "Lighter does not show this order yet: try again in a moment";
const NO_STOP_EXITS: &str = "Lighter takes a TP / SL with a market or limit entry only: place the stop, then its exits once it fills";
/// Said of an entry cancelled with some of it filled: Lighter takes its TP / SL off with the rest. One it ends by itself
/// leaves them on.
const BARE: &str = "it had filled in part, and its TP / SL went with the rest of it: set them on the position";
const MARGIN: &str = "tradoor does not add margin on Lighter yet: add it there";
const MOVED: &str = "The order is not there any more: it was cancelled as it was moved";
const NOTHING: &str = "there was no position for it to close";

/// What an order was last told to be.
#[derive(Clone, Default)]
struct Seen {
    open: bool,
    /// What it had left to fill.
    left: f64,
    /// Over as it came, with nothing filled: why.
    no: No,
}

/// What became of a transaction, and what it was.
struct Word {
    no: No,
    info: String,
}

/// What a transaction is to do, and so how it shows that it did. An order by its number there, or tradoor's for it;
/// `cid`, tradoor's where it has one: what it is asked about by.
enum Of {
    Order(Name),
    Off { by: Name, cid: Option<Name> },
    Moved { by: Name, cid: Option<Name>, m: Rc<Market>, price: Option<String>, trigger: Option<String> },
    All(Vec<Name>),
    Lever(Rc<Market>, f64, bool),
}

struct Do {
    row: Row,
    of: Of,
}

/// A transaction that was sent: its number, its hash where that was said, and whether there was an answer at all.
struct Sent {
    number: f64,
    hash: Option<Name>,
    lost: bool,
}

/// What asking after a transaction says of it.
enum Fate {
    Done,
    No(String),
    /// Its number is still the next one.
    Unused,
    Unknown,
}

#[derive(Default)]
struct State {
    owns: Owns,
    /// The number the key's next transaction takes; none until it is read, or where the last one's may have been used.
    next: Cell<Option<f64>>,
    /// One is sent at a time, by no name; a coin's TP / SL are changed one at a time, by the coin's.
    turns: Turns,
    words: RefCell<Map<Word>>,
    seen: RefCell<Map<Seen>>,
    /// Whoever waits for news.
    waits: RefCell<Vec<Over>>,
    /// Orders on their way there: how one ends that is over as it comes, its answer says.
    asking: RefCell<Set>,
    /// Entries with a TP / SL of their own, by their names.
    guarded: RefCell<Set>,
    /// What the last order at the market left, by its coin and side.
    rests: RefCell<Map<f64>>,
    /// When one was first not known there, by its name.
    missed: RefCell<Map<f64>>,
    /// Coins with something filled whose position has not been told since.
    moving: RefCell<Set>,
    figures: Cell<(f64, f64, f64)>,
    /// Which opening of the line this is; and whether all was read since it, its orders are told on it, and what became
    /// of its transactions.
    opening: Cell<u32>,
    told: Cell<bool>,
    watched: Cell<bool>,
    followed: Cell<f64>,
    /// The latest fills are to be read: the line may not have been there for some.
    fills_due: Cell<bool>,
    /// They are asked for; and the oldest trade the line began with, where it was news: older ones since are in neither.
    fills_asked: Cell<bool>,
    joins: RefCell<Option<Name>>,
    reads: RefCell<Vec<f64>>,
}

#[derive(Clone)]
pub struct LighterDesk(Rc<State>);

fn text<'j>(j: &'j Json, key: &str) -> &'j str {
    at(j, key).text()
}

/// The first of these that is there: a long number is given in words too.
fn first<'j>(j: &'j Json, keys: &[&str]) -> &'j str {
    keys.iter().map(|k| text(j, k)).find(|t| !matches!(*t, "" | "0")).unwrap_or("")
}

/// Rows as they come: one list, or a list to each market.
fn each<'j, 'a>(j: &'j Json<'a>) -> Vec<&'j Json<'a>> {
    match j {
        Json::Map(all) => all.iter().flat_map(|(_, v)| if matches!(v, Json::List(_)) { v.list().iter().collect() } else { vec![v] }).collect(),
        _ => j.list().iter().collect(),
    }
}

/// A time in ms, given in seconds or in ms.
fn time(v: f64) -> f64 {
    if v < 1e11 { v * 1000.0 } else { v }
}

/// The coin of an order or a trade, where it is a perpetual: its spot markets (`ETH/USDC`) are not traded here.
fn coin(j: &Json) -> Option<Name> {
    let coin = first(j, &["market_symbol", "symbol"]);
    (!coin.is_empty() && !coin.contains('/') && !matches!(text(j, "market_kind"), "spot" | "bo")).then(|| coin.into())
}

/// A coin's side, as what is kept of it is named.
fn beside(coin: &str, buy: bool) -> Name {
    format!("{coin} {buy}").into()
}

/// An order read: as the ledger has it, with what is not said there.
struct Is {
    told: Told,
    /// It has a TP or a stop of its own.
    guards: bool,
    /// It waits for the entry it is of: it is that one's still, and no order of its own.
    waits: bool,
}

fn order(o: &Json) -> Option<Is> {
    let coin = coin(o)?;
    let (status, buy) = (text(o, "status"), !at(o, "is_ask").yes());
    let open = matches!(status, "open" | "pending" | "in-progress");
    let kind = match text(o, "type") {
        "market" => "Market",
        "stop-loss" => "Stop Market",
        "stop-loss-limit" => "Stop Limit",
        "take-profit" => "Take Profit Market",
        "take-profit-limit" => "Take Profit Limit",
        "twap" => "TWAP",
        "twap-sub" => "TWAP slice",
        "liquidation" => "Liquidation",
        _ => "Limit",
    };
    let (asked, filled, rest) = (num(o, "initial_base_amount"), num(o, "filled_base_amount"), num(o, "remaining_base_amount"));
    let tp = kind.starts_with("Take Profit");
    // One that fired waits for its trigger no more: it is a limit, or gone in a moment.
    let trigger = Some(num(o, "trigger_price")).filter(|at| some(*at) && (tp || kind.starts_with("Stop")) && !(open && text(o, "trigger_status") == "na"));
    let whole = most(asked, if open { rest + filled } else { filled });
    let size = if open { rest } else if status == "filled" { 0.0 } else { left(whole, filled, 10) };
    let tif = match text(o, "time_in_force") {
        "good-till-time" => Some(Tif::Gtc),
        "post-only" => Some(Tif::Alo),
        "immediate-or-cancel" => Some(Tif::Ioc),
        _ => None,
    };
    let order = Order {
        coin,
        oid: 0,
        cloid: Some(first(o, &["client_order_id", "client_order_index"])).filter(|c| !c.is_empty()).map(Into::into),
        buy,
        // At the market it is the worst it may fill at, which is no price of the order's.
        price: if trigger.is_some() && has(kind, "Market") { 0.0 } else { num(o, "price") },
        size,
        whole,
        kind,
        trigger,
        condition: trigger.map_or(String::new(), |at| waits(tp != buy, at)),
        reduce_only: at(o, "reduce_only").yes(),
        of_position: trigger.is_some() && !some(asked),
        tif: tif.filter(|_| trigger.is_none()),
        time: time(num(o, "timestamp")),
    };
    let when = time(num(o, "updated_at"));
    let when = if some(when) { when } else { order.time };
    let why = if open { None } else { words::ended(status, &order) };
    let told = Told { id: first(o, &["order_id", "order_index"]).into(), open, past: Past { order, status: status.into(), at: when }, why, avg: if some(filled) { num(o, "filled_quote_amount") / filled } else { 0.0 } };
    Some(Is { told, guards: !first(o, &["to_trigger_order_id_0"]).is_empty(), waits: open && text(o, "trigger_status") == "parent-order" })
}

const TRADE: &[&str] = &["trade_id_str", "trade_id"];

/// A trade as the account `me` made it.
fn fill(t: &Json, me: &str) -> Option<Fill> {
    let coin = coin(t)?;
    let buy = text(t, "bid_account_id") == me;
    // It rested where the maker was on its side.
    let maker = at(t, "is_maker_ask").yes() != buy;
    let own = |what: &str| num(t, &format!("{}_{what}", if maker { "maker" } else { "taker" }));
    let side = |what: &str| format!("{}_{what}", if buy { "bid" } else { "ask" });
    let (price, size, had) = (num(t, "price"), num(t, "size"), own("position_size_before"));
    let closes = if (had > 0.0) != buy { least(size, had.abs()) } else { 0.0 };
    // The stream leaves out what a close made: what it had cost says it.
    let made = t.get(&side("account_pnl")).map_or_else(|| if some(closes) { closes * (price - own("entry_quote_before") / had.abs()) * had.signum() } else { 0.0 }, Json::num);
    let dir = match text(t, "type") {
        "deleverage" if some(closes) => "Auto-Deleveraging",
        "market-settlement" => "Settlement",
        _ if some(closes) && size > closes => if buy { "Short > Long" } else { "Long > Short" },
        _ => dir_of(&coin, buy, Some(some(closes))),
    };
    let named = |what: &str| Name::from(first(t, &[&format!("{}_str", side(what)), &side(what)]));
    Some(Fill {
        coin,
        price,
        size,
        buy,
        time: time(num(t, "timestamp")),
        dir,
        pnl: made,
        // In millionths of what it was worth; a standard account pays none.
        fee: num(t, "usd_amount") * own("fee") / 1e6,
        oid: 0,
        tid: 0,
        xid: first(t, TRADE).into(),
        crossed: !maker,
        cloid: Some(named("client_id")).filter(|c| !c.is_empty()),
        order: named("id"),
    })
}

/// Trades, the oldest first.
fn fills(list: &Json, me: &str) -> Vec<Fill> {
    let mut out: Vec<Fill> = each(list).into_iter().filter_map(|t| fill(t, me)).collect();
    insertion_sort_by(&mut out, |a, b| (a.time, a.xid.len(), &a.xid) < (b.time, b.xid.len(), &b.xid));
    out
}

impl Of {
    /// Whether an order is as this was to make it.
    fn made(&self, o: &Order) -> bool {
        let Of::Moved { m, price, trigger, .. } = self else { return false };
        price.as_ref().is_none_or(|to| *to == m.grid.px(o.price)) && *trigger == o.trigger.map(|at| m.grid.px(at))
    }

    /// What a transaction of this has in it: another may have gone under its number.
    fn is(&self, info: &str) -> bool {
        match self {
            Of::Order(by) | Of::Off { by, .. } | Of::Moved { by, .. } => info.contains(&**by),
            Of::All(_) => true,
            Of::Lever(..) => has(info, "InitialMarginFraction"),
        }
    }
}

impl LighterDesk {
    pub fn new(owns: Owns) -> LighterDesk {
        LighterDesk(Rc::new(State { owns, ..State::default() }))
    }

    fn own(&self, symbol: &str) -> Option<Own> {
        self.0.owns.borrow().get(symbol).copied()
    }

    // ---- asked ----

    /// Something of the account's that its key alone may read.
    async fn get(&self, a: &Account, path: &str, more: Query) -> Result<String, String> {
        let r = a.get(path, more.with("account_index", number(&a.user))).await;
        if r.ok { Ok(r.text) } else { Err(r.text) }
    }

    async fn next_number(&self, a: &Account) -> Result<f64, String> {
        let (who, key) = a.user.split_once('/').unwrap_or((&a.user, ""));
        let said = a.hub.read(format!("/api/v1/nextNonce?account_index={who}&api_key_index={key}")).await?;
        read(&said)?.get("nonce").map(Json::num).filter(|n| n.is_finite()).ok_or_else(|| UNNUMBERED.into())
    }

    /// Transactions sent as one, all of them taken or none; refused with `true`, one of them would not do, and the
    /// others may go without it. `halts`: how often the kill switch was pressed as an entry was asked for.
    async fn sends(&self, a: &Account, list: &[Do], halts: Option<u32>) -> Result<Vec<Sent>, (String, bool)> {
        let _turn = self.0.turns.turn(&"".into()).await;
        let mut no = String::new();
        // Its number was not the next one: nothing was taken, and it goes again under the one that is.
        for _ in 0..3 {
            let number = match self.0.next.get() {
                Some(n) => n,
                None => self.next_number(a).await.map_err(|_| (UNNUMBERED.to_string(), false))?,
            };
            let up = a.ready(0).await;
            if a.halted(halts) {
                self.0.next.set(Some(number));
                return Err((HALTED.into(), false));
            }
            let text = rows(list.iter().enumerate().map(|(i, d)| d.row.clone().num("nonce", number + i as f64)));
            let sent = |lost: bool, hash: &[Name]| list.iter().enumerate().map(|(i, _)| Sent { number: number + i as f64, hash: hash.get(i).cloned(), lost }).collect();
            self.0.next.set(None);
            let r = if up {
                a.asked(0, "send".into(), text).await
            } else {
                a.rest(Method::Post, if list.len() == 1 { "/api/v1/sendTx" } else { "/api/v1/sendTxBatch" }, Query::default(), text).await
            };
            if !r.ok {
                return if unanswered(&r.text) { Ok(sent(true, &[])) } else { Err((r.text, false)) };
            }
            match words::took(&r.text) {
                Ok(hash) => {
                    self.0.next.set(Some(number + list.len() as f64));
                    return Ok(sent(false, &hash));
                }
                Err(Not::Numbered(said)) => no = said,
                Err(Not::No(said)) if unanswered(&said) => return Ok(sent(true, &[])),
                Err(Not::No(said)) => {
                    self.0.next.set(Some(number));
                    let again = !not_now(&said);
                    return Err((said, again));
                }
            }
        }
        Err((format!("Lighter would not take the number it goes under: nothing was sent, try again ({no})"), false))
    }

    /// Things done, each once it is told of: why it was not, or none. `opens`: something of it is an entry.
    async fn act(&self, a: &Account, list: &[Do], opens: bool) -> Vec<No> {
        let halts = a.opening(opens);
        let named = || list.iter().filter_map(|d| if let Of::Order(cid) = &d.of { Some(cid) } else { None });
        named().for_each(|cid| self.0.asking.borrow_mut().set(cid, ()));
        let no = all(list.chunks(BATCH).map(|part| self.part(a, part, halts)).collect()).await.concat();
        for cid in named() {
            self.0.asking.borrow_mut().take(cid);
        }
        no
    }

    fn part<'a>(&'a self, a: &'a Account, list: &'a [Do], halts: Option<u32>) -> Soon<'a, Vec<No>> {
        Box::pin(async move {
            match self.sends(a, list, halts).await {
                Err((_, true)) if list.len() > 1 => all(list.chunks(1).map(|one| self.part(a, one, halts)).collect()).await.concat(),
                Err((no, _)) => vec![Some(no); list.len()],
                Ok(sent) => all(sent.iter().zip(list).map(|(s, d)| -> Soon<No> { Box::pin(self.word(a, s, &d.of)) }).collect()).await,
            }
        })
    }

    async fn one(&self, a: &Account, row: Row, of: Of, opens: bool) -> No {
        self.act(a, &[Do { row, of }], opens).await.pop().flatten()
    }

    // ---- what became of it ----

    /// Something was told: whoever waits looks whether it was for them.
    fn news(&self) {
        let waits = std::mem::take(&mut *self.0.waits.borrow_mut());
        waits.iter().for_each(Over::set);
    }

    /// What was done, by how things stand: none where that does not say.
    fn shown(&self, a: &Account, of: &Of) -> Option<No> {
        let (l, seen) = (a.ledger.borrow(), self.0.seen.borrow());
        let there = |by: &Name| l.open.get(by).or_else(|| l.by_cid(by).map(|(_, o)| o));
        match of {
            Of::Order(cid) => seen.get(cid).map(|s| s.no.clone()),
            Of::Off { by, .. } if there(by).is_some() => None,
            // Open when it was last told of, and in no list since: off.
            Of::Off { by, .. } => seen.get(by).map(|s| (!s.open && !some(s.left)).then(|| NO_ORDER.into())),
            Of::Moved { by, .. } => match there(by) {
                Some(o) => of.made(o).then_some(None),
                None => seen.get(by).filter(|s| !s.open).map(|s| some(s.left).then(|| s.no.clone().unwrap_or(MOVED.into()))),
            },
            Of::All(list) => (!list.iter().any(|id| l.open.has(id))).then_some(None),
            Of::Lever(m, leverage, cross) => (l.set_up.get(&m.symbol) == Some(&(*leverage, *cross))).then_some(None),
        }
    }

    /// The same with what was said of the transaction itself. One that went through is waited for until it shows.
    fn told_of(&self, a: &Account, s: &Sent, of: &Of) -> Option<No> {
        let word = self.0.words.borrow().get(&crate::figures::print(s.number)).filter(|w| of.is(&w.info)).map(|w| w.no.clone());
        match word {
            Some(Some(no)) => Some(Some(no)),
            Some(None) if matches!(of, Of::Lever(..)) => Some(None),
            _ => self.shown(a, of),
        }
    }

    /// The same, waited for so long.
    async fn told_within(&self, a: &Account, s: &Sent, of: &Of, ms: f64) -> Option<No> {
        let (me, until) = (self.clone(), a.now() + ms);
        a.hub.run.after(ms, move || me.news());
        loop {
            let said = self.told_of(a, s, of);
            if said.is_some() || a.now() >= until {
                return said;
            }
            let over = Over::default();
            self.0.waits.borrow_mut().push(over.clone());
            over.came().await;
        }
    }

    async fn word(&self, a: &Account, s: &Sent, of: &Of) -> No {
        if self.streaming(a) && !s.lost
            && let Some(no) = self.told_within(a, s, of, WORD_MS).await
        {
            return no;
        }
        // Not told of: asked about.
        let mut unused = 0;
        for n in 0..LOOKS {
            if (n > 0 || s.lost)
                && let Some(no) = self.told_within(a, s, of, SURE_MS).await
            {
                return no;
            }
            let fate = self.fate(a, s).await;
            if let Fate::No(no) = fate {
                return Some(no);
            }
            self.look(a, of).await;
            if let Some(no) = self.told_of(a, s, of) {
                return no;
            }
            // An order that was carried out may be over already: that is for it to say.
            if matches!(fate, Fate::Done) && !matches!(of, Of::Order(_)) {
                return None;
            }
            // Another has its number from now on, or it still comes: then its own news says so.
            unused += u32::from(matches!(fate, Fate::Unused));
            if s.lost && unused > 1 {
                return Some(LOST.into());
            }
        }
        Some(NO_WORD.into())
    }

    async fn fate(&self, a: &Account, s: &Sent) -> Fate {
        if let Some(hash) = s.hash.as_ref().filter(|h| !h.is_empty())
            && let Ok(said) = a.hub.read(format!("/api/v1/tx?by=hash&value={hash}")).await
            && let Ok(tx) = read(&said)
        {
            if let Some(no) = words::fault(text(&tx, "event_info")) {
                return Fate::No(no);
            }
            if num(&tx, "status") >= 2.0 {
                return Fate::Done;
            }
        }
        match self.next_number(a).await {
            Ok(n) if n <= s.number => Fate::Unused,
            _ => Fate::Unknown,
        }
    }

    /// How that stands is asked, and taken in as if it had been told.
    async fn look(&self, a: &Account, of: &Of) {
        match of {
            Of::Order(cid) | Of::Off { cid: Some(cid), .. } | Of::Moved { cid: Some(cid), .. } => {
                if let Ok(Some(is)) = self.stands(a, cid).await {
                    // It may be behind what was told since: of an order that is known it says only that it is over, or
                    // that it was moved.
                    let (known, over) = {
                        let l = a.ledger.borrow();
                        (l.open.has(&is.told.id), l.is_over(&is.told.id))
                    };
                    if is.told.open && over {
                        // Gone from a list since.
                        a.third();
                    } else if !known || !is.told.open || of.made(&is.told.past.order) {
                        self.takes(a, vec![is], None);
                    }
                }
            }
            Of::Off { .. } | Of::Moved { .. } | Of::All(_) => drop(self.read_orders(a).await),
            Of::Lever(..) => drop(self.read_positions(a).await),
        }
    }

    /// An order by tradoor's name for it; none where it knows no such order.
    async fn stands(&self, a: &Account, cid: &str) -> Result<Option<Is>, String> {
        let said = self.get(a, "/api/v1/accountOrders", Query::default().with("client_order_indexes", cid)).await?;
        let j = read(&said)?;
        let Some(Json::List(list)) = j.get("orders") else { return Err(NO_WORD.into()) };
        Ok(list.iter().filter_map(order).find(|is| is.told.past.order.cloid.as_deref() == Some(cid)))
    }

    // ---- told ----

    /// Orders told of: those that changed, or (`asked`) all that are open.
    fn takes(&self, a: &Account, list: Vec<Is>, asked: Option<u64>) {
        let mut now: Vec<Told> = Vec::new();
        for Is { mut told, guards, waits } in list {
            // An entry's TP / SL are its own until they are on; and one on its way into the book is told of again.
            if waits || &*told.past.status == "in-progress" {
                continue;
            }
            // One that is over stays so, whatever a list made before that still has.
            if told.open && self.0.seen.borrow().get(&told.id).is_some_and(|s| !s.open) {
                continue;
            }
            let (o, status) = (&told.past.order, told.past.status.clone());
            let filled = left(o.whole, o.size, 10);
            let names: Vec<Name> = o.cloid.iter().chain([&told.id]).cloned().collect();
            if guards {
                names.iter().for_each(|n| self.0.guarded.borrow_mut().set(n, ()));
            }
            let mut no = None;
            if !told.open {
                let at_once = o.tif == Some(Tif::Ioc);
                if at_once {
                    self.0.rests.borrow_mut().set(&beside(&o.coin, o.buy), o.size);
                }
                if names.iter().any(|n| self.0.asking.borrow().has(n)) && status.starts_with("canceled-") && !some(filled) {
                    no = Some(words::undone(&status, told.why.as_deref().unwrap_or(NOTHING)));
                    told.why = None;
                } else if at_once && o.reduce_only && some(filled) {
                    // Whoever closes says what is left.
                    told.why = None;
                } else if matches!(&*status, "canceled" | "canceled-expired") && some(filled) && some(o.size) && names.iter().any(|n| self.0.guarded.borrow().has(n)) {
                    told.why = Some(told.why.map_or(BARE.into(), |why| format!("{why}; {BARE}")));
                }
            }
            let is = Seen { open: told.open, left: told.past.order.size, no };
            names.iter().for_each(|n| self.0.seen.borrow_mut().set(n, is.clone()));
            now.push(told);
        }
        self.0.seen.borrow_mut().keep(KEPT);
        self.0.guarded.borrow_mut().keep(KEPT);
        a.keep(|l, _| {
            for t in now.iter().filter(|t| !t.open) {
                if let Some(cid) = t.past.order.cloid.as_ref().filter(|c| l.kids.has(c)) {
                    l.looked(cid, t.avg);
                }
            }
            l.tell(now, asked.map(|asked| Whole { of: &|_| true, asked }));
        });
    }

    /// Positions told of: those of markets that changed, or (`asked`) every one.
    fn holds(&self, a: &Account, list: &Json, asked: Option<u64>) {
        a.keep(|l, ms| {
            let mut held: Vec<(Name, Held)> = Vec::new();
            for p in each(list) {
                let m = ms.symbol(text(p, "market_id"), false);
                let Some(coin) = m.map(|m| m.coin.clone()).or_else(|| coin(p)) else { continue };
                // The margin a position opens with, in percent of its worth: 5.00 is twenty times.
                let share = num(p, "initial_margin_fraction") / 100.0;
                let (leverage, cross) = (if share > 0.0 { round(1.0 / share) } else { 0.0 }, num(p, "margin_mode") != 1.0);
                if let Some(m) = m.filter(|_| some(leverage)) {
                    l.set_to(m, leverage, cross);
                }
                self.0.moving.borrow_mut().take(&coin);
                let (size, value, pnl) = (num(p, "position"), num(p, "position_value"), num(p, "unrealized_pnl"));
                if asked.is_some() && !some(size) {
                    continue;
                }
                let (own, falls) = (num(p, "allocated_margin"), num(p, "liquidation_price"));
                let margin = if some(own) { own } else { value * share };
                held.push((
                    coin.clone(),
                    Held {
                        coin,
                        size: if num(p, "sign") < 0.0 { -size } else { size },
                        entry: num(p, "avg_entry_price"),
                        value,
                        pnl,
                        roe: if margin > 0.0 { pnl / margin } else { 0.0 },
                        liquidation: (falls > 0.0).then_some(falls),
                        leverage,
                        cross,
                        margin,
                        // It counts what the position paid: here, what it took.
                        funding: 0.0 - num(p, "total_funding_paid_out"),
                        maint: m.and_then(|m| self.own(&m.symbol)).map(|own| own.maint).filter(|v| some(*v)),
                        ratio: None,
                    },
                ));
            }
            l.hold(ms, held, asked);
        });
    }

    /// Trades told of. `first`: the latest ones, as the line opens.
    fn fell(&self, a: &Account, list: &Json, first: bool) {
        let list = fills(list, number(&a.user));
        if list.is_empty() {
            return;
        }
        if !first {
            list.iter().for_each(|f| self.0.moving.borrow_mut().set(&f.coin, ()));
        }
        a.keep(|l, _| l.filled(list));
    }

    /// The line begins with the last few trades. Where the oldest of them is news, more may have come before it, and a
    /// list of the latest has to have it too.
    fn begun(&self, a: &Account, list: &Json) {
        let list = fills(list, number(&a.user));
        let Some(oldest) = list.first().filter(|f| !a.ledger.borrow().has_fill(f)) else { return };
        *self.0.joins.borrow_mut() = Some(oldest.xid.clone());
        self.0.fills_due.set(true);
        if !self.0.fills_asked.get() {
            self.fills_again(a, 0.0);
        }
    }

    fn fills_again(&self, a: &Account, ms: f64) {
        let me = self.clone();
        a.go(|a| async move {
            a.hub.run.sleep(ms).await;
            me.read_fills(&a).await;
        });
    }

    /// What it is worth with its positions at the mark, what is free of that, and so what is held.
    fn worth(&self, a: &Account, value: f64, free: f64, used: f64) {
        let is = (value, most(used, most(0.0, value - free)), free);
        if self.0.figures.replace(is) != is || !a.loaded() {
            a.keep(|l, ms| l.balance(ms, is.0, is.1, is.2, None));
        }
    }

    /// What became of transactions, by the numbers they went under.
    fn went(&self, a: &Account, list: &Json) {
        let key = a.user.split_once('/').map_or("", |u| u.1);
        let mut words = self.0.words.borrow_mut();
        for tx in each(list).into_iter().filter(|tx| text(tx, "api_key_index") == key) {
            let no = words::fault(text(tx, "event_info"));
            if no.is_some() {
                // Whether it used its number depends on how far it got.
                self.0.next.set(None);
            }
            words.set(&text(tx, "nonce").into(), Word { no, info: text(tx, "info").into() });
        }
        words.keep(KEPT);
    }

    // ---- read ----

    /// A place among the reads on the line, waited for where there were many just now.
    async fn paced(&self, a: &Account) {
        loop {
            let wait = {
                let mut reads = self.0.reads.borrow_mut();
                reads.retain(|at| a.now() - at < READS_MS);
                if reads.len() < READS {
                    reads.push(a.now());
                    return;
                }
                reads[0] + READS_MS - a.now()
            };
            a.hub.run.sleep(wait).await;
        }
    }

    /// One of the account's channels asked for on the line: it begins with all there is, in its place among the news.
    async fn watch(&self, a: &Account, what: &str) -> Result<String, String> {
        let r = a.asked(0, "watch".into(), format!("{what}/{}", number(&a.user))).await;
        if !r.ok {
            return Err(r.text);
        }
        let no = Json::read(&r.text).as_ref().and_then(words::error);
        no.map_or(Ok(r.text), |(code, said)| Err(words::refused(code, &said)))
    }

    /// What becomes of its transactions, told as it happens; asked for again before the pass it was asked with is over.
    fn follow(&self, a: &Account) {
        const OF: &str = "account_tx";
        if self.0.followed.replace(a.now()) > 0.0 {
            self.leave(a, OF);
        }
        let me = self.clone();
        a.go(|a| async move {
            if me.watch(&a, OF).await.is_err() {
                me.0.followed.set(0.0);
            }
        });
    }

    fn leave(&self, a: &Account, what: &str) {
        let text = Row::default().text("type", "unsubscribe").text("channel", &format!("{what}/{}", number(&a.user))).end();
        a.hub.run.act(Act::Tell { account: a.id.clone(), line: 0, text });
    }

    async fn read_positions(&self, a: &Account) -> No {
        const ALL: &str = "account_all_positions";
        if a.line(0) {
            self.paced(a).await;
            let asked = a.keep(|l, _| l.asking());
            // Beside the news, which goes on as it is.
            let said = self.watch(a, ALL).await;
            self.leave(a, ALL);
            let said = match said {
                Ok(said) => said,
                Err(no) => return Some(no),
            };
            let j = Json::read(&said).unwrap_or(Json::Null);
            let Some(list @ Json::Map(_)) = j.get("positions") else { return Some(UNREAD.into()) };
            self.holds(a, list, Some(asked));
            return None;
        }
        let asked = a.keep(|l, _| l.asking());
        let said = match a.hub.read(format!("/api/v1/account?by=index&value={}", number(&a.user))).await {
            Ok(said) => said,
            Err(no) => return Some(no),
        };
        let j = match read(&said) {
            Ok(j) => j,
            Err(no) => return Some(no),
        };
        let Some(is) = at(&j, "accounts").list().first() else { return Some(UNREAD.into()) };
        self.holds(a, at(is, "positions"), Some(asked));
        self.worth(a, num(is, "total_asset_value"), num(is, "available_balance"), 0.0);
        None
    }

    async fn read_orders(&self, a: &Account) -> No {
        const ALL: &str = "account_all_orders";
        if !a.trades() {
            return None;
        }
        let line = a.line(0);
        if line {
            self.paced(a).await;
            // Its news ends for a moment and begins again with every one there is.
            if self.0.watched.replace(false) {
                self.leave(a, ALL);
            }
        }
        let (asked, opening) = (a.keep(|l, _| l.asking()), self.0.opening.get());
        let said = if line { self.watch(a, ALL).await } else { self.get(a, "/api/v1/accountActiveOrders", Query::default()).await };
        // In its place among the news of them, it is of now; and what was told as they were not followed is in it alone.
        let asked = if line { a.keep(|l, _| l.asking()) } else { asked };
        let said = match said {
            Ok(said) => said,
            Err(no) => return Some(no),
        };
        self.0.watched.set(line && opening == self.0.opening.get());
        let j = match read(&said) {
            Ok(j) => j,
            Err(no) => return Some(no),
        };
        let Some(list) = j.get("orders") else { return Some(UNREAD.into()) };
        self.takes(a, each(list).into_iter().filter_map(order).collect(), Some(asked));
        self.news();
        None
    }

    /// The latest trades: read once each time the line opens, which has but a few of them, and while it is down.
    async fn read_fills(&self, a: &Account) -> No {
        if a.line(0) && !self.0.fills_due.get() {
            return None;
        }
        let opening = self.0.opening.get();
        self.0.fills_asked.set(true);
        let latest = Query::default().with("sort_by", "timestamp").with("limit", &crate::figures::print(FILLS));
        let said = if a.trades() { self.get(a, "/api/v1/trades", latest).await } else { a.hub.read(format!("/api/v1/trades?{}", latest.with("account_index", number(&a.user)).end())).await };
        self.0.fills_asked.set(false);
        let said = match said {
            Ok(said) => said,
            Err(no) => return Some(no),
        };
        let j = match read(&said) {
            Ok(j) => j,
            Err(no) => return Some(no),
        };
        let list = at(&j, "trades");
        self.fell(a, list, true);
        // Made before the trade the line began with.
        let short = self.0.joins.take().is_some_and(|id| !each(list).into_iter().any(|t| first(t, TRADE) == &*id));
        self.0.fills_due.set(short || opening != self.0.opening.get());
        if short {
            self.fills_again(a, SURE_MS);
        }
        None
    }

    // ---- TP / SL and stops ----

    /// Refused as it is asked for: a trigger the price is past already fires the moment it is there.
    async fn fires(&self, a: &Account, m: &Market, o: &Order) -> No {
        let trigger = o.trigger?;
        let mark = a.hub.markets.borrow().price(&m.coin);
        let now = if mark > 0.0 { mark } else { mid_of(a.hub.best(&m.coin).await.ok()) };
        let rise = o.takes_profit() != o.buy;
        (now > 0.0 && if rise { now >= trigger } else { now <= trigger }).then(|| PAST.into())
    }

    async fn put(&self, a: &Account, m: &Rc<Market>, o: &Order) -> No {
        if let Some(no) = self.fires(a, m, o).await {
            return Some(no);
        }
        self.one(a, wire::order(m, o), Of::Order(o.cloid.clone()?), !o.reduce_only).await
    }

    /// An order as it is to be from now on, in its place: it keeps its number and its name.
    async fn moves(&self, a: &Account, m: &Rc<Market>, by: Name, cid: Option<Name>, new: &Order) -> No {
        if let Some(no) = self.fires(a, m, new).await {
            return Some(no);
        }
        let of = Of::Moved {
            by: by.clone(),
            cid,
            m: m.clone(),
            price: (new.trigger.is_none() || !wire::at_market(new)).then(|| m.grid.px(new.price)),
            trigger: new.trigger.map(|at| m.grid.px(at)),
        };
        self.one(a, wire::modify(m, &by, new), of, !new.reduce_only).await
    }

    /// One of the position's put in the place of those there. The one there is moved; else the new is on before the old
    /// is off, so there is never a moment without.
    async fn instead(&self, a: &Account, m: &Rc<Market>, new: Order, there: Vec<Leg>) -> No {
        let old = there.first().and_then(|l| l.order.trigger);
        if let [Leg { id, order: o }] = &there[..]
            && o.of_position
            && wire::at_market(o)
        {
            let to = Order { trigger: new.trigger, condition: new.condition.clone(), ..o.clone() };
            let no = self.moves(a, m, id.clone(), o.cloid.clone(), &to).await?;
            // Gone as it was to be moved: the new one goes on by itself.
            if !gone(&no) {
                return Some(self.beside(no, old));
            }
        }
        match self.put(a, m, &new).await {
            None => a.stand_in(m, there).await,
            Some(no) => Some(self.beside(no, old)),
        }
    }

    /// Why the new one is not on, with the old one that still is.
    fn beside(&self, no: String, old: Option<f64>) -> String {
        match old {
            Some(at) if of_itself(&no) || no == LOST => stays(&no, at),
            _ => no,
        }
    }

    /// A take profit or a stop that closes by a `buy`, or a sell: all of the position, or `size` of it.
    fn exit(&self, a: &Account, coin: &Name, buy: bool, tp: bool, at: f64, size: Option<f64>) -> Order {
        let whole = size.unwrap_or(0.0);
        Order { trigger: Some(at), condition: waits(tp != buy, at), kind: wire::kind(tp, false), reduce_only: true, of_position: size.is_none(), ..blank(coin, a.client_id(false), buy, whole, a.now()) }
    }

    async fn takes_off(&self, a: &Account, refs: &[Ref]) -> Vec<No> {
        let mut no: Vec<No> = vec![None; refs.len()];
        let (mut at, mut list): (Vec<usize>, Vec<Do>) = Default::default();
        for (i, r) in refs.iter().enumerate() {
            let cid = r.order.as_ref().and_then(|o| o.cloid.clone()).or(r.cid.clone());
            let Some(by) = r.id.clone().or(cid.clone()) else {
                no[i] = Some(NOT_YET.into());
                continue;
            };
            if self.0.seen.borrow().get(&by).is_some_and(|s| !s.open) {
                no[i] = Some(NO_ORDER.into());
                continue;
            }
            at.push(i);
            list.push(Do { row: wire::cancel(&r.m, &by), of: Of::Off { by, cid } });
        }
        if !list.is_empty() {
            at.into_iter().zip(self.act(a, &list, false).await).for_each(|(i, said)| no[i] = said);
        }
        no
    }
}

const UNREAD: &str = "Lighter's answer could not be read";

/// An order with no more to it than this.
fn blank(coin: &Name, cid: Name, buy: bool, size: f64, now: f64) -> Order {
    Order { coin: coin.clone(), oid: 0, cloid: Some(cid), buy, price: 0.0, size, whole: size, kind: "Limit", trigger: None, condition: String::new(), reduce_only: false, of_position: false, tif: None, time: now }
}

impl Desk for LighterDesk {
    fn begins(&self, l: &mut Ledger) {
        l.lag = LAG_MS;
        self.0.fills_due.set(true);
    }

    fn watches(&self) -> bool {
        true
    }

    // ---- its line ----

    fn streaming(&self, a: &Account) -> bool {
        a.line(0) && self.0.told.get()
    }

    /// What it holds and trades is told on the line from here on; its orders once they are asked for with its key.
    fn up(&self, a: &Account, _line: usize) {
        self.0.opening.set(self.0.opening.get() + 1);
        self.0.told.set(false);
        self.0.watched.set(false);
        self.0.followed.set(0.0);
        self.0.fills_due.set(true);
        a.up_at.set(a.now());
        a.down_every.set(DOWN);
        a.snapshot();
    }

    fn down(&self, a: &Account, _line: usize, why: &str, first: bool) {
        a.down_every.set(DOWN);
        if first {
            a.complain(why, f64::INFINITY);
        }
        a.snapshot();
    }

    fn heard(&self, a: &Account, _line: usize, m: &Json) {
        let whole = text(m, "type").starts_with("subscribed");
        let asked = || whole.then(|| a.keep(|l, _| l.asking()));
        match text(m, "channel").split(':').next().unwrap_or("") {
            "account_all" => {
                if whole {
                    self.begun(a, at(m, "trades"));
                }
                self.fell(a, at(m, "trades"), whole);
                if let Some(list) = m.get("positions") {
                    self.holds(a, list, asked());
                }
            }
            "account_all_orders" => {
                if let Some(list) = m.get("orders") {
                    self.takes(a, each(list).into_iter().filter_map(order).collect(), asked());
                }
            }
            "account_tx" => self.went(a, at(m, "txs")),
            "user_stats" => {
                let s = at(m, "stats");
                let value = num(s, "portfolio_value");
                // It rounds what is used to hundredths of a percent: of a small position's, nothing is left.
                self.worth(a, value, num(s, "available_balance"), value * num(s, "margin_usage") / 100.0);
            }
            _ => return,
        }
        self.news();
    }

    // ---- read ----

    fn read_all<'a>(&'a self, a: &'a Account) -> Soon<'a, bool> {
        Box::pin(async move {
            let (line, opening) = (a.line(0), self.0.opening.get());
            // On the line a list comes in its place among the news.
            a.ledger.borrow_mut().lag = if line { 0.0 } else { LAG_MS };
            if line && a.trades() && a.now() - self.0.followed.get() > PASS_MS {
                self.follow(a);
            }
            let works: Vec<Soon<No>> = vec![Box::pin(self.read_positions(a)), Box::pin(self.read_orders(a)), Box::pin(self.read_fills(a))];
            let no = all(works).await;
            if let Some(why) = no[0].as_ref().or(no[1].as_ref()) {
                a.complain(why, f64::INFINITY);
            }
            if no.iter().flatten().any(|no| not_now(no)) {
                a.unread();
            }
            let came = no[0].is_none() && no[1].is_none();
            if line && opening == self.0.opening.get() {
                self.0.told.set(came);
            }
            came
        })
    }

    fn read_account<'a>(&'a self, a: &'a Account) -> Soon<'a, bool> {
        Box::pin(async move { self.read_positions(a).await.is_none() })
    }

    /// Until it is told otherwise, a coin is as its market begins.
    fn read_set_up(&self, a: &Account, m: Rc<Market>) {
        let Some(own) = self.own(&m.symbol) else { return };
        a.go(|a| async move {
            a.keep(|l, _| {
                if !l.set_up.has(&m.symbol) {
                    l.set_to(&m, own.leverage, own.cross);
                }
            });
        });
    }

    // ---- orders ----

    fn cannot(&self, req: &Request) -> No {
        (matches!(req.kind, Kind::Stop | Kind::StopLimit) && (some(req.tp) || some(req.sl))).then(|| NO_STOP_EXITS.into())
    }

    fn send<'a>(&'a self, a: &'a Account, asks: &'a [Ask]) -> Soon<'a, Vec<No>> {
        Box::pin(async move {
            let mut no: Vec<No> = vec![None; asks.len()];
            let (mut on, mut list): (Vec<usize>, Vec<Do>) = Default::default();
            for (i, k) in asks.iter().enumerate() {
                let o = Order { price: k.price, kind: if k.market { "Market" } else { "Limit" }, reduce_only: k.reduce_only, tif: Some(k.tif), ..blank(&k.m.coin, k.id.clone(), k.buy, k.size, a.now()) };
                // An entry's own TP and SL go with it, and are on once it has filled.
                let exits: Vec<Order> = [(true, k.tp), (false, k.sl)].into_iter().filter(|(_, at)| some(*at)).map(|(tp, at)| self.exit(a, &k.m.coin, !k.buy, tp, at, None)).collect();
                // On the wrong side of where it fills, one would close it there and then.
                let mark = a.hub.markets.borrow().price(&k.m.coin);
                let from = if k.market && mark > 0.0 { mark } else { k.price };
                if (some(k.tp) && (k.tp > from) != k.buy) || (some(k.sl) && (k.sl < from) != k.buy) {
                    no[i] = Some(PAST.into());
                    continue;
                }
                let row = if exits.is_empty() {
                    wire::order(&k.m, &o)
                } else {
                    self.0.guarded.borrow_mut().set(&k.id, ());
                    wire::entry(&k.m, &[vec![o], exits].concat())
                };
                on.push(i);
                list.push(Do { row, of: Of::Order(k.id.clone()) });
            }
            if !list.is_empty() {
                on.into_iter().zip(self.act(a, &list, asks.iter().any(|k| !k.reduce_only)).await).for_each(|(i, said)| no[i] = said);
            }
            no
        })
    }

    fn send_stop<'a>(&'a self, a: &'a Account, k: StopAsk) -> Soon<'a, No> {
        Box::pin(async move {
            let o = Order {
                price: if k.limit { k.price } else { 0.0 },
                kind: wire::kind(k.tp, k.limit),
                trigger: Some(k.trigger),
                condition: waits(k.rise, k.trigger),
                reduce_only: k.reduce_only,
                ..blank(&k.m.coin, k.id.clone(), k.buy, k.size, a.now())
            };
            self.put(a, &k.m, &o).await
        })
    }

    fn amend<'a>(&'a self, a: &'a Account, r: Ref, price: f64, size: f64, buy: bool) -> Soon<'a, No> {
        Box::pin(async move {
            let cid = r.order.as_ref().and_then(|o| o.cloid.clone()).or(r.cid.clone());
            let Some(by) = r.id.clone().or(cid.clone()) else { return Some(NOT_YET.into()) };
            if self.0.seen.borrow().get(&by).is_some_and(|s| !s.open) {
                return Some(NO_ORDER.into());
            }
            let reduce_only = r.order.as_ref().is_some_and(|o| o.reduce_only);
            let new = Order { price, reduce_only, ..blank(&r.m.coin, by.clone(), buy, size, a.now()) };
            self.moves(a, &r.m, by, cid, &new).await
        })
    }

    /// One whose answer was lost is sent again: it does nothing to an order that is off already.
    fn take_off<'a>(&'a self, a: &'a Account, refs: &'a [Ref]) -> Soon<'a, Vec<No>> {
        Box::pin(async move {
            let mut no = self.takes_off(a, refs).await;
            for _ in 1..LOOKS {
                let lost: Vec<usize> = no.iter().enumerate().filter(|(_, no)| no.as_deref().is_some_and(|no| no == LOST || unanswered(no))).map(|(i, _)| i).collect();
                if lost.is_empty() {
                    break;
                }
                let again: Vec<Ref> = lost.iter().map(|i| refs[*i].clone()).collect();
                for (i, said) in lost.into_iter().zip(self.takes_off(a, &again).await) {
                    // Off by the one before, as like as not.
                    no[i] = said.filter(|no| !gone(no));
                }
            }
            no
        })
    }

    fn sweep<'a>(&'a self, a: &'a Account, refs: Vec<Ref>) -> Soon<'a, Vec<No>> {
        Box::pin(async move {
            let list: Vec<Name> = refs.iter().filter_map(|r| r.id.clone()).collect();
            let every = list.len() == refs.len() && a.ledger.borrow().open.iter().all(|(id, _)| list.contains(id));
            if list.len() > MANY && every && self.one(a, wire::cancel_all(), Of::All(list), false).await.is_none() {
                return vec![None; refs.len()];
            }
            a.drop_all(refs).await
        })
    }

    fn move_trigger<'a>(&'a self, a: &'a Account, r: Ref, trigger: f64) -> Soon<'a, No> {
        Box::pin(async move {
            let (id, o) = (r.id?, r.order?);
            let rise = o.takes_profit() != o.buy;
            let new = Order { price: wire::price_at(&o, trigger), trigger: Some(trigger), condition: waits(rise, trigger), ..o.clone() };
            let _turn = self.0.turns.turn(&o.coin).await;
            self.moves(a, &r.m, id, o.cloid.clone(), &new).await
        })
    }

    fn set_exits<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, tp: Option<f64>, sl: Option<f64>, _there: Legs) -> Soon<'a, No> {
        Box::pin(async move {
            let (m, p) = (&m, &p);
            let _turn = self.0.turns.turn(&p.coin).await;
            // As they are now, and every one of them.
            let (tps, sls): (Vec<Leg>, Vec<Leg>) = a.whole_exits(p).into_iter().partition(|l| l.order.takes_profit());
            let set = |is_tp: bool, to: Option<f64>, old: Vec<Leg>| -> Soon<'_, No> {
                Box::pin(async move {
                    let no = self.instead(a, m, self.exit(a, &p.coin, p.size < 0.0, is_tp, to?, None), old).await?;
                    Some(format!("{}: {no}", if is_tp { "TP" } else { "SL" }))
                })
            };
            let no: Vec<String> = all(vec![set(true, tp, tps), set(false, sl, sls)]).await.into_iter().flatten().collect();
            (!no.is_empty()).then(|| no.join("; "))
        })
    }

    fn add_exit<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, tp: bool, at: f64, size: f64) -> Soon<'a, No> {
        Box::pin(async move { self.put(a, &m, &self.exit(a, &p.coin, p.size < 0.0, tp, at, Some(size))).await })
    }

    fn set_leverage<'a>(&'a self, a: &'a Account, m: Rc<Market>, leverage: f64, cross: bool) -> Soon<'a, No> {
        Box::pin(async move { self.one(a, wire::leverage(&m, leverage, cross), Of::Lever(m.clone(), leverage, cross), false).await })
    }

    fn add_margin<'a>(&'a self, _a: &'a Account, _m: Rc<Market>, _p: Held, _usd: f64) -> Soon<'a, No> {
        Box::pin(async { Some(MARGIN.into()) })
    }

    fn rest(&self, coin: &str, buy: bool) -> Option<f64> {
        self.0.rests.borrow_mut().take(&beside(coin, buy))
    }

    fn late(&self, _a: &Account, coin: &str) -> bool {
        self.0.moving.borrow().has(coin)
    }

    // ---- what is over ----

    fn look_up<'a>(&'a self, a: &'a Account, _m: Rc<Market>, cid: Name) -> Soon<'a, Result<Option<Told>, String>> {
        Box::pin(async move {
            if let Some(is) = self.stands(a, &cid).await? {
                return Ok(Some(is.told));
            }
            let mut missed = self.0.missed.borrow_mut();
            let since = missed.get(&cid).copied().unwrap_or(a.now());
            missed.set(&cid, since);
            missed.keep(KEPT);
            if a.now() - since >= SURE_MS { Ok(None) } else { Err(NOT_YET.into()) }
        })
    }

    fn past<'a>(&'a self, a: &'a Account) -> Soon<'a, Vec<Past>> {
        Box::pin(async move {
            if !a.trades() {
                return Vec::new();
            }
            let Ok(said) = self.get(a, "/api/v1/accountInactiveOrders", Query::default().with("limit", &PAGE.to_string())).await else { return Vec::new() };
            let j = read(&said).unwrap_or(Json::Null);
            a.keep(|l, _| {
                let one = |is: Is| {
                    let oid = l.id_of(&is.told.id);
                    Past { order: Order { oid, ..is.told.past.order }, ..is.told.past }
                };
                each(at(&j, "orders")).into_iter().filter_map(order).filter(|is| !is.told.open).map(one).collect()
            })
        })
    }

    /// Anyone may read it: a hundred a page, the newest first.
    fn funding<'a>(&'a self, a: &'a Account, since: f64) -> Soon<'a, Result<Vec<Paid>, String>> {
        Box::pin(async move {
            let (mut out, mut next): (Vec<Paid>, String) = Default::default();
            for _ in 0..PAGES {
                let of = Query::default().with("account_index", number(&a.user)).with("limit", &PAGE.to_string()).with("start_timestamp", &crate::figures::print(since.floor())).with("cursor", &next);
                let said = a.hub.read(format!("/api/v1/positionFunding?{}", of.end())).await?;
                let j = read(&said)?;
                let list = at(&j, "position_fundings").list();
                let ms = a.hub.markets.borrow();
                out.extend(list.iter().filter_map(|f| {
                    let (m, size) = (ms.symbol(text(f, "market_id"), false)?, num(f, "position_size"));
                    Some(Paid { coin: m.coin.clone(), time: time(num(f, "timestamp")), amount: num(f, "change"), rate: num(f, "rate"), size: if text(f, "position_side") == "short" { -size } else { size } })
                }));
                next = text(&j, "next_cursor").into();
                if next.is_empty() || list.len() < PAGE {
                    break;
                }
            }
            insertion_sort_by(&mut out, |x, y| x.time > y.time);
            Ok(out)
        })
    }
}
