// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! An account on Hyperliquid, by its owner's address: anyone may read it, its
//! trading key signs what is done to it.
//!
//! Three streams tell of it, none of them all: what became of an order at once
//! (`orderUpdates`, without its kind), a fill at once (`userFills`), and the
//! whole of it every few seconds (the lists). So an order is known by what was
//! asked for until a list has it, a fill takes its size off its order here, and
//! has the positions read there and then.

use crate::cell::{Cell, RefCell};
use std::rc::Rc;

use super::wire;
use super::words::{self, dir, of_price, stays, Took, NO_ORDER, NO_WORD};
use super::{info, is_perp, read};
use crate::account::{Account, Desk};
use crate::figures::{least, round, round_to, some};
use crate::hub::Markets;
use crate::json::{at, num, Json, Query, Row};
use crate::kinds::{Ask, Fill, Held, Leg, Legs, Market, Name, No, Order, Paid, Past, Ref, Request, Room, StopAsk, Tif, Told};
use crate::ledger::{left, Ledger, Whole};
use crate::limits::Kind;
use crate::map::{Map, Set};
use crate::run::{all, Method, Soon, Turns};
use crate::words::{gone, has, not_now, unanswered, HALTED};

/// How far a list may be behind the news that came just before it: one on its way as the news was made.
const LAG_MS: f64 = 500.0;
/// What a line gives as it opens is waited for so long.
const LATE_MS: f64 = 10_000.0;
/// The open orders are read for one nobody here placed no more often than this: they are told every five seconds.
const LIST_MS: f64 = 5_000.0;
/// An order it does not know is taken as never there once it did not twice, so far apart.
const SURE_MS: f64 = 2_000.0;
/// Things remembered by an order's name or id, the oldest forgotten past so many.
const KEPT: usize = 500;
/// A window of funding gives its oldest five hundred; so many windows are asked for at most, and payments.
const PAGE: usize = 500;
const PAGES: usize = 12;
const PAYMENTS: usize = 3_000;
const MINUTE_MS: f64 = 60_000.0;
const HOUR_MS: f64 = 3_600_000.0;
const DAY_MS: f64 = 24.0 * HOUR_MS;

/// An order this near the price may fill in part while it is moved: this much of the price.
const NEAR: f64 = 0.003;

/// So often one is asked about before it is left open.
const LOOKS: usize = 4;

const LOST: &str = "The line to Hyperliquid failed and it never got there: nothing was placed";
const OVER: &str = "It was placed, and is off again";
const NOT_YET: &str = "Hyperliquid does not show this order yet: try again in a moment";
const NO_STOP_EXITS: &str = "A stop carries no TP / SL of its own here: set them on the position once it has filled";
/// Said of an entry that is gone with some of it filled: the exchange takes its TP / SL off with the rest.
const BARE: &str = "it had filled in part, and its TP / SL went with the rest of it: set them on the position";
const SMALL: &str = "What is left of it is too small for Hyperliquid to place again: it stays where it is";
const UNMOVED: &str = "The line to Hyperliquid failed and it never got there: the order was not moved";
const MORE: &str = "Before that it did move, for more than was left of it: cancel it, or place it again";
const OFF: &str = "What was left of it was too small for Hyperliquid to place again: it is off";
const WENT: &str = "The order was cancelled to move it, and is not at its old price any more";
const UNTOLD: &str = "Hyperliquid did not say how much of it had filled: it was cancelled to move it, and is not at its old price any more";
const TRAILS: &str = "tradoor does not move a trailing stop: move it on Hyperliquid";

/// The account's money as the perpetuals' side has it.
#[derive(Clone, Copy, Default)]
struct Figures {
    value: f64,
    used: f64,
    free: f64,
}

#[derive(Default)]
struct State {
    /// Its spot dollars are the perpetuals' margin (a unified account, or portfolio margin); none until it was asked.
    unified: Cell<Option<bool>>,
    /// Those dollars: all of them, and what is held of them.
    dollars: Cell<(f64, f64)>,
    figures: Cell<Option<Figures>>,
    /// Orders as they were asked for, by tradoor's name.
    asked: RefCell<Map<Order>>,
    /// Entries with a TP / SL of their own, by their names.
    guarded: RefCell<Set>,
    /// Those told to be over, by the exchange's ids: an answer that comes after does not bring one back.
    over: RefCell<Set>,
    /// How those ended that are on their way to another price.
    ends: RefCell<Map<Told>>,
    /// What the last order at the market left, by its coin and side.
    rests: RefCell<Map<f64>>,
    /// When one was first not known there, by its name.
    missed: RefCell<Map<f64>>,
    /// When a coin last filled, and when the positions shown were asked for.
    filled_at: RefCell<Map<f64>>,
    held_at: Cell<f64>,
    listed_at: Cell<f64>,
    /// When the exchange made the positions shown.
    made_at: Cell<f64>,
    /// Fills since then may be missing: the line gives the latest as it opens, and one made that moment may be on neither.
    fills_from: Cell<Option<f64>>,
    /// When the line gave those latest ones, or is taken not to.
    fills_at: Cell<f64>,
    /// The reads of the positions that a fill still asks for, and whether they are under way.
    due: Cell<u32>,
    reading: Cell<bool>,
    /// A coin's stops are put in one another's place one change at a time: it takes any number of them, so that two at
    /// once would leave two.
    turns: Turns,
}

#[derive(Clone, Default)]
pub struct HlDesk(Rc<State>);

fn text<'j>(j: &'j Json, key: &str) -> &'j str {
    at(j, key).text()
}

fn cid_of(o: &Json) -> Option<Name> {
    Some(text(o, "cloid")).filter(|c| !c.is_empty()).map(Into::into)
}

/// A coin's side, as what is kept of it is named.
fn beside(coin: &str, buy: bool) -> Name {
    format!("{coin} {buy}").into()
}

/// An order as a list has it. A market order is a limit there: tradoor's own is known by its name, the site's by its tif.
fn order(o: &Json) -> Option<Order> {
    let coin = Some(text(o, "coin")).filter(|c| is_perp(c))?;
    let cloid = cid_of(o);
    let tif = text(o, "tif");
    let market = cloid.as_deref().is_some_and(|c| c.get(..8).is_some_and(|c| c.eq_ignore_ascii_case("0x7d0a4d"))) || has(tif, "Market");
    let kind = match text(o, "orderType") {
        "Stop Market" => "Stop Market",
        "Stop Limit" => "Stop Limit",
        "Take Profit Market" => "Take Profit Market",
        "Take Profit Limit" => "Take Profit Limit",
        "Trailing Stop Market" => "Trailing Stop Market",
        "Trailing Stop Limit" => "Trailing Stop Limit",
        "Market" => "Market",
        _ if market => "Market",
        _ => "Limit",
    };
    let condition = Some(text(o, "triggerCondition")).filter(|c| *c != "N/A").unwrap_or("").to_string();
    Some(Order {
        coin: coin.into(),
        oid: 0,
        cloid,
        buy: text(o, "side") == "B",
        // At the market it is the worst it may fill at, which is no price of the order's.
        price: if at(o, "isTrigger").yes() && has(kind, "Market") { 0.0 } else { num(o, "limitPx") },
        size: num(o, "sz"),
        whole: num(o, "origSz"),
        kind,
        trigger: at(o, "isTrigger").yes().then(|| num(o, "triggerPx")),
        condition,
        reduce_only: at(o, "reduceOnly").yes(),
        of_position: at(o, "isPositionTpsl").yes(),
        tif: Tif::read(tif),
        time: num(o, "timestamp"),
    })
}

/// Whether an order that stands so is still there: a stop that fires goes on as an order under the same id.
fn is_open(status: &str) -> bool {
    matches!(status, "open" | "triggered")
}

fn told(id: Name, order: Order, status: &str, at: f64) -> Told {
    let open = is_open(status);
    let why = if open { None } else { words::ended(status, &order) };
    Told { id, open, past: Past { order, status: status.into(), at }, why, avg: 0.0 }
}

/// Open orders, as listed.
fn listed(list: &Json) -> Vec<Told> {
    list.list().iter().filter_map(|o| Some(told(text(o, "oid").into(), order(o)?, "open", num(o, "timestamp")))).collect()
}

/// Fills, the oldest first.
fn fills(list: &Json) -> Vec<Fill> {
    let one = |f: &Json| {
        let coin = Some(text(f, "coin")).filter(|c| is_perp(c))?;
        let (buy, pnl) = (text(f, "side") == "B", num(f, "closedPnl"));
        Some(Fill {
            coin: coin.into(),
            price: num(f, "px"),
            size: num(f, "sz"),
            buy,
            time: num(f, "time"),
            dir: dir(text(f, "dir"), buy, some(pnl)),
            pnl,
            fee: num(f, "fee"),
            oid: 0,
            tid: 0,
            xid: text(f, "tid").into(),
            crossed: at(f, "crossed").yes(),
            cloid: cid_of(f),
            order: text(f, "oid").into(),
        })
    };
    let mut out: Vec<Fill> = list.list().iter().filter_map(one).collect();
    if out.len() > 1 && out[0].time > out[out.len() - 1].time {
        out.reverse();
    }
    out
}

fn held(p: &Json) -> Option<(Name, Held)> {
    let coin: Name = Some(text(p, "coin")).filter(|c| is_perp(c))?.into();
    let (leverage, most) = (at(p, "leverage"), num(p, "maxLeverage"));
    let liquidation = at(p, "liquidationPx");
    let h = Held {
        coin: coin.clone(),
        size: num(p, "szi"),
        entry: num(p, "entryPx"),
        value: num(p, "positionValue"),
        pnl: num(p, "unrealizedPnl"),
        roe: num(p, "returnOnEquity"),
        liquidation: (liquidation != &Json::Null).then(|| liquidation.num()),
        leverage: num(leverage, "value"),
        cross: text(leverage, "type") != "isolated",
        margin: num(p, "marginUsed"),
        // It counts what the position paid: here, what it took.
        funding: 0.0 - num(at(p, "cumFunding"), "sinceOpen"),
        // Half the margin a position opens with at the coin's most leverage.
        maint: some(most).then(|| 0.5 / most),
        ratio: None,
    };
    Some((coin, h))
}

impl HlDesk {
    // ---- asked ----

    /// Something of the account's read.
    async fn info(&self, a: &Account, what: &str, more: Row) -> Result<String, String> {
        info(&a.hub, what, Row::default().text("user", &a.user).with(more)).await
    }

    /// Something done, signed: over the line where it is there, else over HTTP. How each part of it went.
    async fn act(&self, a: &Account, op: &str, action: Row) -> Result<Vec<Took>, String> {
        self.enter(a, op, action, None).await
    }

    /// The same of what may open a position: `halts` as it was asked for (`Account::opening`).
    async fn enter(&self, a: &Account, op: &str, action: Row, halts: Option<u32>) -> Result<Vec<Took>, String> {
        let body = Row::default().text("type", op).with(action).end();
        let up = a.ready(0).await;
        if a.halted(halts) {
            return Err(HALTED.into());
        }
        let r = if up { a.asked(0, op.into(), body).await } else { a.rest(Method::Post, "/exchange", Query::default(), body).await };
        if r.ok { words::took(&r.text) } else { Err(r.text) }
    }

    /// One thing done that has no parts.
    async fn done(&self, a: &Account, op: &str, action: Row) -> No {
        match self.act(a, op, action).await {
            Err(no) => Some(no),
            Ok(list) => list.into_iter().find_map(|t| if let Took::No(no) = t { Some(no) } else { None }),
        }
    }

    fn asks(&self, o: &Order) {
        if let Some(cid) = &o.cloid {
            let mut asked = self.0.asked.borrow_mut();
            asked.set(cid, o.clone());
            asked.keep(KEPT);
        }
    }

    fn guards(&self, entry: Option<Name>) {
        if let Some(cid) = entry {
            let mut guarded = self.0.guarded.borrow_mut();
            guarded.set(&cid, ());
            guarded.keep(KEPT);
        }
    }

    /// Orders sent as one action, each with the size it goes at; how each went, and what the ledger is to know of it.
    async fn send_orders(&self, a: &Account, list: &[(Rc<Market>, Order, f64)], grouping: &str) -> Vec<Took> {
        list.iter().for_each(|(_, o, _)| self.asks(o));
        let from = a.now();
        let named = |o: &Order| Order { cloid: o.cloid.as_ref().map(|c| a.ledger.borrow().latest(c)), ..o.clone() };
        let wires = list.iter().map(|(m, o, size)| wire::order(m, &named(o), *size)).collect();
        let halts = a.opening(list.iter().any(|(_, o, _)| !o.reduce_only));
        let took = match self.enter(a, "order", wire::orders(wires, grouping), halts).await {
            Ok(took) => (0..list.len()).map(|i| words::of(&took, i, list.len())).collect(),
            Err(no) => vec![Took::No(no); list.len()],
        };
        for ((_, o, _), took) in list.iter().zip(&took) {
            match took {
                Took::Resting(id) => self.rests(a, id, o.clone()),
                Took::Filled { id, size, avg } => self.filled(a, id, o, *size, *avg),
                _ => {}
            }
        }
        self.see(a, from);
        took
    }

    /// An order is there, says its answer: unless its end was told first.
    fn rests(&self, a: &Account, id: &Name, o: Order) {
        if self.0.over.borrow().has(id) {
            return;
        }
        a.keep(|l, _| {
            let at = o.time;
            l.tell(vec![told(id.clone(), o, "open", at)], None);
            l.eaten(&[id.clone()]);
        });
    }

    /// An order filled at once, says its answer: all of it, or what there was. The rest of one that may rest is asked after.
    fn filled(&self, a: &Account, id: &Name, o: &Order, size: f64, avg: f64) {
        let rest = left(o.whole, size, 10);
        self.0.filled_at.borrow_mut().set(&o.coin, a.now());
        self.moved(a);
        if some(rest) && o.tif != Some(Tif::Ioc) {
            let (me, id) = (self.clone(), id.clone());
            return a.go(|a| async move {
                if let Ok(Some(t)) = me.stands(&a, &id).await {
                    me.take(&a, t);
                }
            });
        }
        self.0.over.borrow_mut().set(id, ());
        if o.tif == Some(Tif::Ioc) {
            self.0.rests.borrow_mut().set(&beside(&o.coin, o.buy), rest);
        }
        a.keep(|l, _| {
            let status = if some(rest) { "canceled" } else { "filled" };
            l.tell(vec![told(id.clone(), Order { size: rest, ..o.clone() }, status, l.now)], None);
            if let Some(cid) = o.cloid.as_ref().filter(|c| l.kids.has(c)) {
                l.looked(cid, avg);
            }
        });
    }

    /// What was asked about, taken in as if it had been told.
    fn take(&self, a: &Account, t: Told) {
        if t.open && self.0.over.borrow().has(&t.id) {
            return;
        }
        if !t.open {
            self.0.over.borrow_mut().set(&t.id, ());
        }
        a.keep(|l, _| l.tell(vec![t], None));
    }

    /// Something was done: where the line was not there for all of it since `from`, the lists say what became of it.
    fn see(&self, a: &Account, from: f64) {
        if !a.line(0) || a.up_at.get() >= from {
            a.catch_up();
        }
    }

    /// How an order stands, by its id or by its name (`0x…`); none where it knows no such order.
    async fn stands(&self, a: &Account, by: &str) -> Result<Option<Told>, String> {
        let mut oid = String::new();
        if by.starts_with("0x") { crate::json::quote(&mut oid, by) } else { oid.push_str(by) }
        let said = self.info(a, "orderStatus", Row::default().raw("oid", &oid)).await?;
        let j = Json::read(&said).unwrap_or(Json::Null);
        let r = read(&j)?;
        match text(r, "status") {
            "unknownOid" => Ok(None),
            "order" => {
                let (s, o) = (at(r, "order"), at(at(r, "order"), "order"));
                let status = text(s, "status");
                match order(o) {
                    Some(is) if !status.is_empty() => Ok(Some(told(text(o, "oid").into(), is, status, num(s, "statusTimestamp")))),
                    _ => Err(NO_WORD.into()),
                }
            }
            _ => Err(NO_WORD.into()),
        }
    }

    // ---- told ----

    /// What became of orders, the moment it does. An order moved is a new one there under the same name, and the old one
    /// cancelled: that is no end of it.
    fn updates(&self, a: &Account, list: &[Json]) {
        let mut strange = false;
        let (mut over, mut ends) = (self.0.over.borrow_mut(), self.0.ends.borrow_mut());
        let asked = self.0.asked.borrow();
        // An order moved: another by its name is told of with it.
        let moved = |cid: &str, id: &str| list.iter().any(|u| is_open(text(u, "status")) && text(at(u, "order"), "cloid") == cid && text(at(u, "order"), "oid") != id);
        a.keep(|l, _| {
            let (mut now, mut before): (Vec<Told>, Vec<Name>) = Default::default();
            for u in list {
                let (o, status) = (at(u, "order"), text(u, "status"));
                let (id, cid): (Name, _) = (text(o, "oid").into(), l.known_as(cid_of(o)));
                let named = cid.as_ref().and_then(|c| l.by_cid(c)).map(|(id, o)| (id.clone(), o.clone()));
                let open = is_open(status);
                let was = l.open.get(&id).cloned().or_else(|| named.as_ref().map(|n| n.1.clone())).or_else(|| asked.get(cid.as_ref()?).cloned());
                let Some(was) = was else {
                    // Placed elsewhere, or another account's.
                    strange |= open && is_perp(text(o, "coin")) && !l.cids.has(&id);
                    continue;
                };
                if open && (over.has(&id) || before.contains(&id)) {
                    continue;
                }
                // One that fills at once or not at all is never there, whatever is said of it on its way.
                if open && was.tif == Some(Tif::Ioc) {
                    continue;
                }
                if open {
                    // One that fires at the market is gone the next moment, and says so; one with a limit rests from here on.
                    let fired = status == "triggered";
                    if fired && wire::at_market(&was) {
                        continue;
                    }
                    let was = if fired { Order { trigger: None, condition: String::new(), ..was } } else { was };
                    before.extend(named.map(|n| n.0).filter(|old| *old != id));
                    let price = if was.trigger.is_some() && wire::at_market(&was) { 0.0 } else { num(o, "limitPx") };
                    let is = Order { price, size: num(o, "sz"), whole: num(o, "origSz"), time: num(o, "timestamp"), cloid: cid.or(was.cloid.clone()), ..was };
                    now.push(told(id, is, "open", num(u, "statusTimestamp")));
                    continue;
                }
                over.set(&id, ());
                // On its way to another price: what comes of that says what becomes of it. A stop's new one is there first.
                if status == "canceled" && was.trigger.is_none() && a.shifting.borrow().has(cid.as_ref().unwrap_or(&id)) {
                    let is = Order { size: num(o, "sz"), whole: num(o, "origSz"), ..was };
                    ends.set(&id, told(id.clone(), is, status, num(u, "statusTimestamp")));
                    continue;
                }
                // Another by its name is there.
                let gone = |c: &Name| named.as_ref().is_some_and(|n| n.0 != id) || moved(c, &id);
                if (status == "canceled" && cid.as_ref().is_some_and(gone)) || before.contains(&id) {
                    before.push(id);
                    continue;
                }
                let is = Order { size: if status == "filled" { 0.0 } else { num(o, "sz") }, whole: num(o, "origSz"), ..was };
                let bare = is.tif != Some(Tif::Ioc) && some(is.size) && is.size < is.whole && cid.as_ref().is_some_and(|c| self.0.guarded.borrow().has(c));
                let mut t = told(id, is, status, num(u, "statusTimestamp"));
                if bare {
                    t.why = Some(t.why.map_or(BARE.into(), |why| format!("{why}; {BARE}")));
                }
                now.push(t);
            }
            before.iter().for_each(|id| l.forget(id));
            let new: Vec<Name> = now.iter().filter(|t| t.open).map(|t| t.id.clone()).collect();
            l.tell(now, None);
            l.eaten(&new);
        });
        over.keep(KEPT);
        ends.keep(KEPT);
        drop((over, ends, asked));
        if strange {
            self.orders_soon(a);
        }
    }

    /// Fills told of. `first`: all the latest ones, as the line opens.
    fn fell(&self, a: &Account, list: &Json, first: bool) {
        let list = fills(list);
        let mut coins: Vec<Name> = list.iter().map(|f| f.coin.clone()).collect();
        coins.dedup();
        let orders: Vec<Name> = list.iter().map(|f| f.order.clone()).collect();
        let news = a.keep(|l, _| {
            let was = l.fills_at;
            l.filled(list);
            l.eaten(&orders).iter().for_each(|id| self.0.over.borrow_mut().set(id, ()));
            l.fills_at != was
        });
        if news && !first {
            coins.iter().for_each(|c| self.0.filled_at.borrow_mut().set(c, a.now()));
            self.moved(a);
        }
    }

    /// A fill moved the positions: they are read now, and once more for a list that was still of before it; one read at
    /// a time, however many fills.
    fn moved(&self, a: &Account) {
        self.0.due.set(2);
        if self.0.reading.replace(true) {
            return;
        }
        let me = self.clone();
        a.go(|a| async move {
            while me.0.due.get() > 0 && !a.stopped() {
                me.0.due.set(me.0.due.get() - 1);
                me.read_account(&a).await;
                a.hub.run.sleep(LAG_MS).await;
            }
            me.0.reading.set(false);
        });
    }

    fn orders_soon(&self, a: &Account) {
        if a.now() - self.0.listed_at.get() < LIST_MS {
            return;
        }
        self.0.listed_at.set(a.now());
        let me = self.clone();
        a.go(|a| async move { drop(me.read_orders(&a).await) });
    }

    /// Positions and the money by them. False for what is no such answer.
    fn state(&self, a: &Account, s: &Json, asked: u64, since: f64) -> bool {
        let (Some(Json::List(list)), sums) = (s.get("assetPositions"), at(s, "marginSummary")) else { return false };
        // The line and the answers over HTTP pass one another on the way: one made before the last says nothing new.
        if num(s, "time") < self.0.made_at.get() {
            return true;
        }
        self.0.made_at.set(num(s, "time"));
        a.keep(|l, ms| {
            l.hold(ms, list.iter().filter_map(|p| held(at(p, "position"))).collect(), Some(asked));
            self.0.figures.set(Some(Figures { value: num(sums, "accountValue"), used: num(sums, "totalMarginUsed"), free: num(s, "withdrawable") }));
            self.money(l, ms);
        });
        self.0.held_at.set(since);
        true
    }

    /// A unified account's worth is its spot dollars and what its positions are up or down: the perpetuals' side counts
    /// only the margin, which those dollars have in them.
    fn money(&self, l: &mut Ledger, ms: &Markets) {
        let Some(f) = self.0.figures.get() else { return };
        if self.0.unified.get() != Some(true) {
            return l.balance(ms, f.value, f.used, f.free, None);
        }
        let (all, held) = self.0.dollars.get();
        l.balance(ms, all + l.positions.values().fold(0.0, |s, p| s + p.pnl), f.used, all - held, None);
    }

    fn dollars(&self, a: &Account, s: &Json) {
        let Some(Json::List(list)) = s.get("balances") else { return };
        let usdc = list.iter().find(|b| text(b, "coin") == "USDC").unwrap_or(&Json::Null);
        self.0.dollars.set((num(usdc, "total"), num(usdc, "hold")));
        a.keep(|l, ms| self.money(l, ms));
    }

    /// A ticket's coin: its leverage, and the most it can buy and sell.
    fn room(&self, a: &Account, d: &Json) {
        let (leverage, most) = (at(d, "leverage"), at(d, "maxTradeSzs").list());
        let size = |i: usize| most.get(i).map_or(0.0, Json::num);
        if some(num(leverage, "value")) {
            a.keep(|l, _| l.room_is(&text(d, "coin").into(), Room { leverage: num(leverage, "value"), guess: false, cross: text(leverage, "type") != "isolated", buy: size(0), sell: size(1) }));
        }
    }

    // ---- read ----

    /// Asked for, and read by `take` where it came; else why not.
    async fn read_as(&self, a: &Account, what: &str, more: Row, take: impl FnOnce(&Json) -> bool) -> No {
        let said = match self.info(a, what, more).await {
            Ok(said) => said,
            Err(no) => return Some(no),
        };
        let j = Json::read(&said).unwrap_or(Json::Null);
        match read(&j) {
            Ok(j) if take(j) => None,
            Ok(_) => Some("Hyperliquid's answer could not be read".into()),
            Err(no) => Some(no),
        }
    }

    async fn read_state(&self, a: &Account) -> No {
        let (asked, since) = (a.keep(|l, _| l.asking()), a.now());
        self.read_as(a, "clearinghouseState", Row::default(), |s| self.state(a, s, asked, since)).await
    }

    async fn read_orders(&self, a: &Account) -> No {
        let asked = a.keep(|l, _| l.asking());
        self.read_as(a, "frontendOpenOrders", Row::default(), |list| self.orders(a, list, asked)).await
    }

    fn orders(&self, a: &Account, list: &Json, asked: u64) -> bool {
        let Json::List(all) = list else { return false };
        for o in all.iter().filter(|o| !at(o, "children").list().is_empty()) {
            self.guards(cid_of(o));
        }
        // One told to be over stays so, whatever a list made before that still has.
        let mut there = listed(list);
        there.retain(|t| !self.0.over.borrow().has(&t.id));
        a.keep(|l, _| l.tell(there, Some(Whole { of: &|_| true, asked })));
        true
    }

    /// Whether its spot dollars are its margin, and how many there are.
    async fn read_dollars(&self, a: &Account) -> No {
        if self.0.unified.get().is_none() {
            let no = self.read_as(a, "userAbstraction", Row::default(), |mode| {
                self.0.unified.set(Some(matches!(mode.text(), "unifiedAccount" | "portfolioMargin")));
                true
            });
            no.await?;
        }
        if self.0.unified.get() != Some(true) {
            return None;
        }
        let take = |s: &Json| {
            self.dollars(a, s);
            true
        };
        self.read_as(a, "spotClearinghouseState", Row::default(), take).await
    }

    /// When the last fill known was; with none, when the line last opened, or so long ago where it never did.
    fn last_fill(&self, a: &Account, ago: f64) -> f64 {
        let up = a.up_at.get();
        a.ledger.borrow().fills.first().map_or(if up > 0.0 { up } else { a.now() - ago }, |f| f.time)
    }

    /// The fills since the last one known, for while the line does not tell of them.
    async fn read_fills(&self, a: &Account, since: f64) -> No {
        let take = |list: &Json| {
            self.fell(a, list, true);
            true
        };
        self.read_as(a, "userFillsByTime", Row::default().num("startTime", since).yes("aggregateByTime", true), take).await
    }

    /// The line has the latest fills on it as it opens, and tells of each: they are read while it is down, and once after
    /// it has opened.
    async fn missed_fills(&self, a: &Account) -> No {
        if !a.line(0) {
            return self.read_fills(a, self.last_fill(a, DAY_MS)).await;
        }
        let from = self.0.fills_from.get().filter(|_| a.now() > self.0.fills_at.get() + LAG_MS);
        let no = self.read_fills(a, from?).await;
        if no.is_none() && self.0.fills_from.get() == from {
            self.0.fills_from.set(None);
        }
        no
    }

    // ---- TP / SL and stops ----

    /// A trigger put on: the position's own, or one of a size.
    async fn put(&self, a: &Account, m: &Rc<Market>, o: &Order) -> No {
        let no = self.puts(a, m, o).await?;
        if !unanswered(&no) {
            return Some(no);
        }
        // No answer came: what became of it is asked by its name.
        match self.found(a, o.cloid.as_deref()?).await {
            Some(what) => what,
            None => Some(no),
        }
    }

    /// An order whose answer was lost, by its name: how it stands, or that it never got there; none where neither can be told.
    async fn after(&self, a: &Account, name: &str) -> Option<Option<Told>> {
        let mut unknown = false;
        for _ in 0..LOOKS {
            a.hub.run.sleep(SURE_MS).await;
            match self.stands(a, name).await {
                Ok(Some(t)) => return Some(Some(t)),
                Ok(None) if unknown => return Some(None),
                said => unknown = said.is_ok(),
            }
        }
        None
    }

    /// The same in words: that it is not there, said.
    async fn found(&self, a: &Account, name: &str) -> Option<No> {
        let Some(t) = self.after(a, name).await? else { return Some(Some(LOST.into())) };
        let there = t.open || *t.past.status == *"filled";
        let why = t.why.as_ref().map_or(String::new(), |why| format!(": {why}"));
        self.take(a, t);
        Some((!there).then(|| format!("{OVER}{why}")))
    }

    async fn puts(&self, a: &Account, m: &Rc<Market>, o: &Order) -> No {
        let size = if o.of_position { a.ledger.borrow().positions.get(&o.coin).map_or(0.0, |p| p.size.abs()) } else { o.whole };
        if !some(size) {
            return Some(format!("There is no {} position left for this", o.coin));
        }
        let took = self.send_orders(a, &[(m.clone(), o.clone(), size)], if o.of_position { "positionTpsl" } else { "na" }).await;
        match took.into_iter().next() {
            Some(Took::No(no)) => Some(no),
            // It says no id: the list does.
            Some(Took::Done) => self.read_orders(a).await.filter(|no| !not_now(no)),
            _ => None,
        }
    }

    /// One put on in another's place: the new first, then the old off, so there is never a moment without. Should no
    /// second of its kind be taken beside the position's own, the old goes first, and comes back if the new is refused.
    async fn instead(&self, a: &Account, m: &Rc<Market>, new: Order, there: Vec<Leg>) -> No {
        let Some(no) = self.put(a, m, &new).await else {
            return a.stand_in(m, there).await;
        };
        // It may keep one of a kind for a whole position: the place to take is that one's.
        let Some(old) = there.iter().find(|l| l.order.of_position).or(there.first()).cloned() else { return Some(no) };
        let at = old.order.trigger.unwrap_or(0.0);
        if unanswered(&no) {
            return Some(no);
        }
        if !old.order.of_position || not_now(&no) || of_price(&no) || no == LOST || no.starts_with(OVER) {
            return Some(stays(&no, at));
        }
        let (whole, rest): (Vec<Leg>, Vec<Leg>) = there.into_iter().partition(|l| l.order.of_position);
        let refs: Vec<Ref> = whole.into_iter().map(|l| Ref { m: m.clone(), id: Some(l.id), cid: None, order: Some(l.order) }).collect();
        // Its place is taken by one with a name of its own: a name goes to one order alone.
        let back = Order { cloid: Some(a.client_id(false)), time: a.now(), ..old.order };
        let off = Box::pin(async { self.take_off(a, &refs).await.into_iter().flatten().find(|no| !gone(no)) });
        match a.swap(off, Box::pin(self.put(a, m, &new)), Box::pin(self.put(a, m, &back))).await {
            None => a.stand_in(m, rest).await,
            no => no,
        }
    }

    async fn takes_off<'r>(&self, a: &Account, refs: &'r [Ref]) -> Vec<No> {
        let from = a.now();
        let name = |r: &'r Ref| r.order.as_ref().map_or(r.cid.as_deref(), |o| o.cloid.as_deref().filter(|_| o.trigger.is_none())).filter(|c| c.starts_with("0x"));
        let latest = |cid: &str| a.ledger.borrow().latest(&cid.into());
        let mut no: Vec<No> = refs.iter().map(|_| Some(NO_WORD.into())).collect();
        let (mut by_name, mut by_id): (Vec<(usize, Row)>, Vec<(usize, Row)>) = Default::default();
        for (i, r) in refs.iter().enumerate() {
            let m = f64::from(r.m.number);
            match (name(r), &r.id) {
                (Some(cid), _) => by_name.push((i, Row::default().num("asset", m).text("cloid", &latest(cid)))),
                (None, Some(id)) => by_id.push((i, Row::default().num("a", m).raw("o", id))),
                (None, None) => no[i] = Some(NOT_YET.into()),
            }
        }
        let works: Vec<Soon<Vec<(usize, No)>>> = [("cancelByCloid", by_name), ("cancel", by_id)]
            .into_iter()
            .filter(|(_, list)| !list.is_empty())
            .map(|(op, list)| -> Soon<Vec<(usize, No)>> {
                Box::pin(async move {
                    let (at, rows): (Vec<usize>, Vec<Row>) = list.into_iter().unzip();
                    let said = self.act(a, op, Row::default().raw("cancels", &crate::kinds::rows(rows.into_iter()))).await;
                    let one = |n: usize| match &said {
                        Err(no) => Some(no.clone()),
                        Ok(took) => if let Took::No(no) = words::of(took, n, at.len()) { Some(no) } else { None },
                    };
                    at.iter().enumerate().map(|(n, i)| (*i, one(n))).collect()
                })
            })
            .collect();
        for (i, one) in all(works).await.into_iter().flatten() {
            no[i] = one;
        }
        refs.iter().zip(&no).filter(|(_, no)| no.is_none()).for_each(|(r, _)| self.off(a, r));
        self.see(a, from);
        no
    }

    /// An order is cancelled, says its answer. How much of an algo's had filled is told by its stream alone, and one on
    /// its way to another price is not over.
    fn off(&self, a: &Account, r: &Ref) {
        if a.moving(r) && r.order.as_ref().is_none_or(|o| o.trigger.is_none()) {
            return;
        }
        a.keep(|l, _| {
            let there = r.id.as_ref().and_then(|id| Some((id.clone(), l.open.get(id)?.clone()))).or_else(|| l.by_cid(r.cid.as_deref()?).map(|(id, o)| (id.clone(), o.clone())));
            let Some((id, o)) = there.filter(|(_, o)| !o.cloid.as_ref().is_some_and(|c| l.kids.has(c))) else { return };
            self.0.over.borrow_mut().set(&id, ());
            l.tell(vec![told(id, o, "canceled", l.now)], None);
        });
    }

    // ---- an order moved ----

    /// Whether some of it may fill while it is moved; so may one of a coin whose price is not known.
    fn near(&self, a: &Account, o: &Order) -> bool {
        let best = a.hub.markets.borrow().best(&o.coin);
        best.is_none_or(|b| if o.buy { o.price > b.bid * (1.0 - NEAR) } else { o.price < b.ask * (1.0 + NEAR) })
    }

    /// How an order ended that was just taken off: what of it had filled, and what is left.
    async fn end_of(&self, a: &Account, r: &Ref) -> Option<Told> {
        let by = r.id.clone().or_else(|| Some(a.ledger.borrow().latest(r.cid.as_ref()?)))?;
        for _ in 0..LOOKS {
            if let Some(t) = self.0.ends.borrow_mut().take(&by) {
                return Some(t);
            }
            match self.stands(a, &by).await {
                Ok(Some(t)) if !t.open => return Some(t),
                Ok(_) => a.hub.run.sleep(LAG_MS).await,
                Err(_) => a.hub.run.sleep(SURE_MS).await,
            }
        }
        None
    }

    /// Off first, and what its end says is left of it goes on, as `new`, under a name of its own. Moved in one step it
    /// goes on at the size last heard of, and what fills on the way there is had twice.
    async fn off_and_on(&self, a: &Account, r: &Ref, new: Order) -> No {
        let no = self.take_off(a, std::slice::from_ref(r)).await.pop().flatten();
        if no.as_ref().is_some_and(|no| !gone(no)) {
            return no;
        }
        let Some(old) = self.end_of(a, r).await else {
            a.snapshot();
            return Some(no.unwrap_or(UNTOLD.into()));
        };
        let (id, left) = (old.id.clone(), rest_of(&new, &old));
        if no.is_some() || !some(left) || *old.past.status == *"filled" {
            self.take(a, old);
            return Some(no.unwrap_or(NO_ORDER.into()));
        }
        let name = a.client_id(false);
        let cid = new.cloid.clone().unwrap_or(name.clone());
        if cid != name {
            a.keep(|l, _| l.goes_as(&cid, &name));
        }
        let new = Order { size: left, whole: left, cloid: Some(cid.clone()), time: a.now(), ..new };
        let mut no = match self.send_orders(a, &[(r.m.clone(), new, left)], "na").await.pop() {
            Some(Took::No(no)) => Some(no),
            _ => None,
        };
        let mut sure = true;
        if no.as_deref().is_some_and(unanswered) {
            match self.found(a, &name).await {
                Some(what) => no = what,
                None => sure = false,
            }
        }
        let Some(no) = no else {
            self.0.over.borrow_mut().set(&id, ());
            a.keep(|l, _| {
                l.forget(&id);
                l.renamed(&cid, &name, Some(&id), Some(old.past.order.whole - old.past.order.size));
            });
            return None;
        };
        self.take(a, old);
        if !sure {
            return Some(no);
        }
        a.keep(|l, _| l.not_as(&cid, &name));
        Some(format!("{no}. {WENT}"))
    }

    /// Moved in one step, from `was` to `now`: what had filled on the way there and was not known of comes off its size.
    async fn trim(&self, a: &Account, was: &Ref, whole: f64, now: Ref) -> No {
        let (end, o) = (self.end_of(a, was).await?, now.order.clone()?);
        let rest = rest_of(&Order { whole, ..o.clone() }, &end);
        if rest >= o.size {
            return None;
        }
        if some(rest) && (o.reduce_only || rest * o.price >= now.m.grid.min_usd) {
            let to = Ref { order: Some(Order { size: rest, whole: rest, ..o.clone() }), ..now };
            let mut no = self.amend(a, to.clone(), o.price, rest, o.buy).await;
            for _ in 1..LOOKS {
                if no.as_deref() != Some(UNMOVED) {
                    break;
                }
                no = self.amend(a, to.clone(), o.price, rest, o.buy).await;
            }
            let there = to.id.is_some_and(|id| a.ledger.borrow().open.has(&id));
            return no.map(|no| if there { format!("{no}. {MORE}") } else { no });
        }
        let now = [now];
        let no = self.take_off(a, &now).await.pop().flatten().filter(|no| !gone(no));
        if let (None, Some(end)) = (&no, self.end_of(a, &now[0]).await) {
            self.take(a, end);
        }
        no.or_else(|| some(rest).then(|| OFF.into()))
    }

    /// An entry's own TP or SL, for the `size` of it that filled, where it is not there.
    async fn again(&self, a: &Account, m: &Rc<Market>, o: &Order, size: f64) -> No {
        match self.stands(a, o.cloid.as_deref()?).await {
            Ok(Some(t)) if t.open => None,
            Ok(_) => self.put(a, m, &Order { cloid: Some(a.client_id(false)), size, whole: size, time: a.now(), ..o.clone() }).await,
            Err(no) => Some(no),
        }
    }

    /// A take profit or a stop that closes by a `buy`, or a sell: all of the position, or `size` of it.
    fn exit(&self, a: &Account, coin: &Name, buy: bool, tp: bool, at: f64, size: Option<f64>) -> Order {
        let whole = size.unwrap_or(0.0);
        Order {
            coin: coin.clone(),
            oid: 0,
            cloid: Some(a.client_id(false)),
            buy,
            price: 0.0,
            size: whole,
            whole,
            kind: wire::kind(tp, false),
            trigger: Some(at),
            condition: crate::kinds::waits(tp != buy, at),
            reduce_only: true,
            of_position: size.is_none(),
            tif: None,
            time: a.now(),
        }
    }
}

/// What is still to fill of the size an order was asked for, as its end says.
fn rest_of(o: &Order, end: &Told) -> f64 {
    let is = &end.past.order;
    left(o.whole, is.whole - is.size, 10)
}

/// An order as it is asked for.
fn of_ask(k: &Ask, now: f64) -> Order {
    Order {
        coin: k.m.coin.clone(),
        oid: 0,
        cloid: Some(k.id.clone()),
        buy: k.buy,
        price: k.price,
        size: k.size,
        whole: k.size,
        kind: if k.market { "Market" } else { "Limit" },
        trigger: None,
        condition: String::new(),
        reduce_only: k.reduce_only,
        of_position: false,
        tif: Some(k.tif),
        time: now,
    }
}

impl Desk for HlDesk {
    fn begins(&self, l: &mut Ledger) {
        l.lag = LAG_MS;
        l.rooms_told = true;
        self.0.listed_at.set(f64::NEG_INFINITY);
    }

    fn watches(&self) -> bool {
        true
    }

    // ---- its line ----

    fn streaming(&self, a: &Account) -> bool {
        a.line(0)
    }

    fn up(&self, a: &Account, _line: usize) {
        self.0.fills_from.set(self.0.fills_from.get().or(Some(self.last_fill(a, MINUTE_MS))));
        a.up_at.set(a.now());
        self.0.fills_at.set(a.now() + LATE_MS);
        a.catch_up();
        a.hub.first_prices();
    }

    fn down(&self, a: &Account, _line: usize, why: &str, first: bool) {
        a.down_every.set(2);
        if first {
            a.complain(why, f64::INFINITY);
        }
        a.snapshot();
    }

    fn heard(&self, a: &Account, _line: usize, m: &Json) {
        let d = at(m, "data");
        let channel = text(m, "channel");
        if channel == "orderUpdates" {
            return self.updates(a, d.list());
        }
        // The other dexes' are told apart.
        if !text(d, "dex").is_empty() {
            return;
        }
        let asked = a.keep(|l, _| l.asking());
        match channel {
            "clearinghouseState" => drop(self.state(a, at(d, "clearinghouseState"), asked, a.now())),
            "openOrders" => drop(self.orders(a, at(d, "orders"), asked)),
            "userFills" => {
                let first = at(d, "isSnapshot").yes();
                self.fell(a, at(d, "fills"), first);
                if first {
                    self.0.fills_at.set(a.now());
                    let me = self.clone();
                    a.go(|a| async move {
                        a.hub.run.sleep(LAG_MS + 1.0).await;
                        if me.missed_fills(&a).await.is_some_and(|no| not_now(&no)) {
                            a.unread();
                        }
                    });
                }
            }
            "spotState" => self.dollars(a, at(d, "spotState")),
            "activeAssetData" => self.room(a, d),
            _ => {}
        }
    }

    // ---- read ----

    fn read_all<'a>(&'a self, a: &'a Account) -> Soon<'a, bool> {
        Box::pin(async move {
            let works: Vec<Soon<No>> = vec![
                Box::pin(self.read_state(a)),
                Box::pin(self.read_orders(a)),
                Box::pin(self.read_dollars(a)),
                Box::pin(self.missed_fills(a)),
            ];
            let no = all(works).await;
            if let Some(why) = no[0].as_ref().or(no[1].as_ref()) {
                a.complain(why, f64::INFINITY);
            }
            if no.iter().flatten().any(|no| not_now(no)) {
                a.unread();
            }
            no[0].is_none() && no[1].is_none()
        })
    }

    fn read_account<'a>(&'a self, a: &'a Account) -> Soon<'a, bool> {
        Box::pin(async move {
            let works: Vec<Soon<No>> = vec![Box::pin(self.read_state(a)), Box::pin(self.read_dollars(a))];
            all(works).await.iter().all(Option::is_none)
        })
    }

    // ---- orders ----

    fn send<'a>(&'a self, a: &'a Account, asks: &'a [Ask]) -> Soon<'a, Vec<No>> {
        Box::pin(async move {
            let mut list: Vec<(Rc<Market>, Order, f64)> = asks.iter().map(|k| (k.m.clone(), of_ask(k, a.now()), k.size)).collect();
            // An entry's own TP / SL follow it in the same action, and are on once it has filled.
            let mut named: Vec<&str> = Vec::new();
            for k in asks {
                for (tp, at) in [(true, k.tp), (false, k.sl)] {
                    if some(at) {
                        list.push((k.m.clone(), self.exit(a, &k.m.coin, !k.buy, tp, at, Some(k.size)), k.size));
                        named.push(if tp { "TP" } else { "SL" });
                    }
                }
            }
            if !named.is_empty() {
                self.guards(Some(asks[0].id.clone()));
            }
            let took = self.send_orders(a, &list, if named.is_empty() { "na" } else { "normalTpsl" }).await;
            let said = |t: &Took| if let Took::No(no) = t { Some(no.clone()) } else { None };
            let mut no: Vec<No> = took[..asks.len()].iter().map(said).collect();
            // The entry is in and one of them is not: that is said, or the position is taken for guarded.
            if let Some(first) = no.first_mut().filter(|no| no.is_none()) {
                let mut off: Vec<String> = took[asks.len()..].iter().zip(&named).filter_map(|(t, name)| Some(format!("The order is in, its {name} is not: {}", said(t)?))).collect();
                // At the market, and not all of it filled: they went with the rest, and go on again for what did.
                if let (Took::Filled { size, .. }, true) = (&took[0], asks[0].market && off.is_empty())
                    && some(left(asks[0].size, *size, 10))
                {
                    let works = list[asks.len()..].iter().zip(&named).map(|((m, o, _), name)| -> Soon<No> { Box::pin(async move { Some(format!("The entry filled in part, its {name} did not go on: {}", self.again(a, m, o, *size).await?)) }) });
                    off = all(works.collect()).await.into_iter().flatten().collect();
                }
                *first = (!off.is_empty()).then(|| off.join("; "));
            }
            no
        })
    }

    fn send_stop<'a>(&'a self, a: &'a Account, k: StopAsk) -> Soon<'a, No> {
        Box::pin(async move {
            let o = Order {
                coin: k.m.coin.clone(),
                oid: 0,
                cloid: Some(k.id.clone()),
                buy: k.buy,
                price: if k.limit { k.price } else { 0.0 },
                size: k.size,
                whole: k.size,
                kind: wire::kind(k.tp, k.limit),
                trigger: Some(k.trigger),
                condition: crate::kinds::waits(k.rise, k.trigger),
                reduce_only: k.reduce_only,
                of_position: false,
                tif: None,
                time: a.now(),
            };
            self.put(a, &k.m, &o).await
        })
    }

    /// Another price: a new order there under the same name, for what is left of this one. It takes none that would fill
    /// at once, and has the old one cancelled or filled by then for the new to be refused: never two.
    fn amend<'a>(&'a self, a: &'a Account, r: Ref, price: f64, size: f64, buy: bool) -> Soon<'a, No> {
        Box::pin(async move {
            let known = r.order.clone().or_else(|| self.0.asked.borrow().get(r.cid.as_deref()?).cloned());
            let Some(o) = known else { return Some(NOT_YET.into()) };
            let left = r.order.as_ref().map_or(least(size, o.whole), |o| o.size);
            if !some(left) {
                return Some(NO_ORDER.into());
            }
            if !o.reduce_only && left * price < r.m.grid.min_usd {
                return Some(SMALL.into());
            }
            let by = o.cloid.clone().or(r.cid.clone());
            let tif = if o.tif == Some(Tif::Alo) { Tif::Alo } else { Tif::Gtc };
            // One with a TP / SL of its own would lose them with its cancel: it is moved in one step wherever it is.
            if self.near(a, &o) && !by.as_ref().is_some_and(|c| self.0.guarded.borrow().has(c)) {
                return self.off_and_on(a, &r, Order { price, cloid: by, tif: Some(tif), ..o }).await;
            }
            // By its name, which it keeps as it moves; one placed elsewhere without gets one.
            let wired = by.as_ref().map(|c| a.ledger.borrow().latest(c));
            let mut oid = String::new();
            match (&wired, &r.id) {
                (Some(cid), _) => crate::json::quote(&mut oid, cid),
                (None, Some(id)) => oid.push_str(id),
                (None, None) => return Some(NOT_YET.into()),
            }
            let whole = o.whole;
            let new = Order { buy, price, size: left, whole: left, cloid: by.clone().or_else(|| Some(a.client_id(false))), tif: Some(tif), time: a.now(), ..o };
            self.asks(&new);
            let (from, name) = (a.now(), wired.or(new.cloid.clone())?);
            let said = self.act(a, "modify", Row::default().raw("oid", &oid).raw("order", &wire::order(&r.m, &Order { cloid: Some(name.clone()), ..new.clone() }, left).end())).await;
            let took = said.map(|took| took.into_iter().next());
            let (mut no, mut id, mut now) = match took {
                Err(no) | Ok(Some(Took::No(no))) => (Some(no), None, None),
                Ok(Some(Took::Resting(id))) => (None, Some(id), None),
                Ok(_) => (None, None, None),
            };
            self.see(a, from);
            // No answer came: what has its name now says whether it went through.
            if no.as_deref().is_some_and(unanswered) {
                let Some(Some(t)) = self.after(a, &name).await else { return no };
                if r.id.as_ref().map_or(t.past.order.price != price, |old| *old == t.id) {
                    let open = t.open;
                    self.take(a, t);
                    return if open { Some(UNMOVED.into()) } else { Some(NO_ORDER.into()) };
                }
                (no, id, now) = (None, Some(t.id.clone()), Some(t));
            }
            if let Some(to) = &id {
                if let Some(old) = r.id.as_ref().filter(|old| *old != to) {
                    self.0.over.borrow_mut().set(old, ());
                    a.keep(|l, _| l.forget(old));
                }
                match now {
                    Some(t) => {
                        let open = t.open;
                        self.take(a, t);
                        if !open {
                            return None;
                        }
                    }
                    None => self.rests(a, to, new.clone()),
                }
            }
            let Some(old) = &r.id else { return no };
            let Some(no) = &no else {
                return if id.as_ref() == Some(old) { None } else { self.trim(a, &r, whole, Ref { m: r.m.clone(), id, cid: by, order: Some(new) }).await };
            };
            // Refused, it does not say whether the old one is still there.
            if unanswered(no) {
                return Some(no.clone());
            }
            match self.stands(a, old).await {
                Ok(Some(t)) => {
                    let gone = !t.open && *t.past.status != *"filled";
                    self.take(a, t);
                    Some(if gone { format!("{no}. The order there before went with it: place it again") } else { no.clone() })
                }
                _ => Some(no.clone()),
            }
        })
    }

    /// By their names, which outlive a move, where they have one; a trigger by its id. One action for each kind.
    /// One whose answer was lost is sent again: it does nothing to an order that is off already.
    fn take_off<'a>(&'a self, a: &'a Account, refs: &'a [Ref]) -> Soon<'a, Vec<No>> {
        Box::pin(async move {
            let mut no = self.takes_off(a, refs).await;
            for _ in 1..LOOKS {
                let lost: Vec<usize> = no.iter().enumerate().filter(|(_, no)| no.as_deref().is_some_and(unanswered)).map(|(i, _)| i).collect();
                if lost.is_empty() {
                    break;
                }
                a.hub.run.sleep(SURE_MS).await;
                let again: Vec<Ref> = lost.iter().map(|i| refs[*i].clone()).collect();
                for (i, said) in lost.into_iter().zip(self.takes_off(a, &again).await) {
                    // Off by the one before, as like as not.
                    no[i] = said.filter(|no| !gone(no));
                }
            }
            no
        })
    }

    fn move_trigger<'a>(&'a self, a: &'a Account, r: Ref, trigger: f64) -> Soon<'a, No> {
        Box::pin(async move {
            let (id, o) = (r.id?, r.order?);
            if o.kind.starts_with("Trailing") {
                return Some(TRAILS.into());
            }
            let rise = o.takes_profit() != o.buy;
            let new = Order { price: wire::price_at(&o, trigger), trigger: Some(trigger), condition: crate::kinds::waits(rise, trigger), cloid: Some(a.client_id(false)), time: a.now(), whole: o.size, ..o.clone() };
            let _turn = self.0.turns.turn(&o.coin).await;
            if !a.ledger.borrow().open.has(&id) {
                return Some(NO_ORDER.into());
            }
            self.instead(a, &r.m, new, vec![Leg { id, order: o }]).await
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
        Box::pin(async move {
            let no = self.done(a, "updateLeverage", Row::default().num("asset", m.number.into()).yes("isCross", cross).num("leverage", leverage)).await;
            if no.is_none() {
                let (me, coin) = (self.clone(), m.coin.clone());
                a.go(|a| async move {
                    let take = |d: &Json| {
                        me.room(&a, d);
                        true
                    };
                    drop(me.read_as(&a, "activeAssetData", Row::default().text("coin", &coin), take).await);
                });
            }
            no
        })
    }

    /// In millionths of a dollar.
    fn add_margin<'a>(&'a self, a: &'a Account, m: Rc<Market>, _p: Held, usd: f64) -> Soon<'a, No> {
        Box::pin(async move { self.done(a, "updateIsolatedMargin", Row::default().num("asset", m.number.into()).yes("isBuy", true).num("ntli", round(usd * 1e6))).await })
    }

    fn cannot(&self, req: &Request) -> No {
        (matches!(req.kind, Kind::Stop | Kind::StopLimit) && (some(req.tp) || some(req.sl))).then(|| NO_STOP_EXITS.into())
    }

    fn rest(&self, coin: &str, buy: bool) -> Option<f64> {
        self.0.rests.borrow_mut().take(&beside(coin, buy))
    }

    fn late(&self, _a: &Account, coin: &str) -> bool {
        self.0.filled_at.borrow().get(coin).is_some_and(|at| *at >= self.0.held_at.get() - LAG_MS)
    }

    // ---- what is over ----

    fn look_up<'a>(&'a self, a: &'a Account, _m: Rc<Market>, cid: Name) -> Soon<'a, Result<Option<Told>, String>> {
        Box::pin(async move {
            let Some(mut t) = self.stands(a, &cid).await? else {
                let mut missed = self.0.missed.borrow_mut();
                let since = missed.get(&cid).copied().unwrap_or(a.now());
                missed.set(&cid, since);
                missed.keep(KEPT);
                return if a.now() - since >= SURE_MS { Ok(None) } else { Err(NOT_YET.into()) };
            };
            let had = || a.ledger.borrow().fills.iter().filter(|f| f.order == t.id).fold((0.0, 0.0), |(n, cost), f| (n + f.size, cost + f.size * f.price));
            // It says how much of it filled, not at what price: its fills do.
            if had().0 < round_to(t.past.order.whole - t.past.order.size, 10) - 1e-9
                && let Some(no) = self.read_fills(a, t.past.order.time).await
            {
                return Err(no);
            }
            let (size, cost) = had();
            t.avg = if size > 0.0 { cost / size } else { 0.0 };
            Ok(Some(t))
        })
    }

    /// Each order's last state; the newest comes first.
    fn past<'a>(&'a self, a: &'a Account) -> Soon<'a, Vec<Past>> {
        Box::pin(async move {
            let Ok(said) = self.info(a, "historicalOrders", Row::default()).await else { return Vec::new() };
            let j = Json::read(&said).unwrap_or(Json::Null);
            let Ok(list) = read(&j) else { return Vec::new() };
            let mut seen = Set::default();
            a.keep(|l, _| {
                let one = |h: &Json| {
                    let (o, status) = (at(h, "order"), text(h, "status"));
                    let id: Name = text(o, "oid").into();
                    if seen.has(&id) {
                        return None;
                    }
                    seen.set(&id, ());
                    let is = order(o).filter(|_| !is_open(status))?;
                    Some(Past { order: Order { oid: l.id_of(&id), ..is }, status: status.into(), at: num(h, "statusTimestamp") })
                };
                list.list().iter().filter_map(one).collect()
            })
        })
    }

    /// A window gives its oldest five hundred: read back from now in windows small enough to come whole, narrower after a
    /// full one and wider after a thin one. An account of many coins is paid thousands a week, and the newest are looked for.
    fn funding<'a>(&'a self, a: &'a Account, since: f64) -> Soon<'a, Result<Vec<Paid>, String>> {
        Box::pin(async move {
            let (mut out, mut end, mut span): (Vec<Paid>, _, _) = (Vec::new(), a.now().floor(), 168.0 * HOUR_MS);
            for _ in 0..PAGES {
                if end <= since || out.len() >= PAYMENTS {
                    break;
                }
                let from = if end - span > since { end - span } else { since };
                let said = self.info(a, "userFunding", Row::default().num("startTime", from.floor()).num("endTime", end)).await?;
                let j = Json::read(&said).unwrap_or(Json::Null);
                let list = read(&j)?.list();
                if list.len() >= PAGE && span > HOUR_MS {
                    span = if span / 4.0 > HOUR_MS { span / 4.0 } else { HOUR_MS };
                    continue;
                }
                let one = |h: &Json| {
                    let d = at(h, "delta");
                    let coin = Some(text(d, "coin")).filter(|c| is_perp(c) && text(d, "type") == "funding")?;
                    // What the account got: below zero, paid.
                    Some(Paid { coin: coin.into(), time: num(h, "time"), amount: num(d, "usdc"), rate: num(d, "fundingRate"), size: num(d, "szi") })
                };
                out.extend(list.iter().filter_map(one));
                end = from - 1.0;
                if list.len() < PAGE * 3 / 10 {
                    span *= 2.0;
                }
            }
            tradoor_core::sort::insertion_sort_by(&mut out, |x, y| x.time > y.time);
            Ok(out)
        })
    }
}
