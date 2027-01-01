// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Gate's price-triggered orders: a position's TP / SL, whole or in part, and
//! stops. Each is kept as Gate has it, for it is moved by being placed again.

use std::rc::Rc;

use crate::digits::read;
use crate::figures::{print, round_to};
use crate::json::{at, num, Json, Row};
use crate::kinds::{Held, Market, Name, Order, Past, StopAsk, Told};
use crate::map::Map;
use crate::words::find;

/// By the last price, and by the mark: a stop goes by the first, a position's TP / SL by the second.
const LAST: f64 = 0.0;
const MARK: f64 = 1.0;

#[derive(Clone)]
pub struct Wait {
    pub m: Rc<Market>,
    /// Signed contracts; 0 where it closes a whole position.
    size: f64,
    /// Its limit once it is set off, or 0: at the market.
    limit: f64,
    tif: String,
    /// It closes the whole position: the one there is, or that of a side by its name (hedge mode).
    close: bool,
    side: String,
    reduce: bool,
    /// Gate's word for what it is, `close-long-position` or `plan-close-…`, where it has one.
    kind: String,
    strategy: f64,
    by: f64,
    pub trigger: f64,
    /// Set off as the price rises to its trigger; else as it falls.
    rise: bool,
    expires: f64,
}

fn row() -> Row {
    Row::default()
}

/// Contracts as coins, fractions of one too: some are held in tenths.
pub fn coins(m: &Market, contracts: f64) -> f64 {
    round_to(contracts * m.grid.lot, m.grid.sz_decimals + 4)
}

/// Coins as signed whole contracts.
pub fn contracts(m: &Market, size: f64, buy: bool) -> f64 {
    let n: f64 = read(&m.grid.qty(size)).unwrap_or(0.0);
    if buy { n } else { -n }
}

/// Which side a word names: the first there is.
fn long(word: &str) -> Option<bool> {
    match (find(word, "long"), find(word, "short")) {
        (None, None) => None,
        (Some(l), Some(s)) => Some(l < s),
        (l, _) => Some(l.is_some()),
    }
}

impl Wait {
    pub fn read(m: &Rc<Market>, t: &Json) -> Wait {
        let (i, when) = (at(t, "initial"), at(t, "trigger"));
        let text = |j: &Json, k: &str| String::from(at(j, k).text());
        let mut w = Wait {
            m: m.clone(),
            size: num(i, "size"),
            limit: num(i, "price"),
            tif: text(i, "tif"),
            close: at(i, "close").yes(),
            side: text(i, "auto_size"),
            reduce: at(i, "reduce_only").yes() || at(i, "is_reduce_only").yes(),
            kind: text(t, "order_type"),
            strategy: num(when, "strategy_type"),
            by: num(when, "price_type"),
            trigger: num(when, "price"),
            rise: num(when, "rule") == 1.0,
            expires: num(when, "expiration"),
        };
        w.reduce |= w.whole() || w.kind.starts_with("plan-close-");
        w
    }

    pub fn stop(k: &StopAsk) -> Wait {
        Wait {
            m: k.m.clone(),
            size: contracts(&k.m, k.size, k.buy),
            limit: if k.limit { k.price } else { 0.0 },
            tif: if k.limit { "gtc" } else { "ioc" }.into(),
            close: false,
            side: String::new(),
            reduce: k.reduce_only,
            kind: String::new(),
            strategy: 0.0,
            by: LAST,
            trigger: k.trigger,
            rise: k.rise,
            expires: 0.0,
        }
    }

    /// A TP or SL of a position held `long`: of `part` of it, in coins, or of all of it.
    pub fn exit(m: &Rc<Market>, long: bool, hedge: bool, tp: bool, trigger: f64, part: Option<f64>) -> Wait {
        let whole = part.is_none();
        Wait {
            m: m.clone(),
            size: part.map_or(0.0, |size| contracts(m, size, !long)),
            limit: 0.0,
            tif: "ioc".into(),
            close: whole && !hedge,
            side: if whole && hedge { by_name(long).into() } else { String::new() },
            reduce: true,
            kind: format!("{}close-{}-position", if whole { "" } else { "plan-" }, if long { "long" } else { "short" }),
            strategy: 0.0,
            by: MARK,
            trigger,
            // Take profit: through the price the way the position gains; stop: the way it loses.
            rise: tp == long,
            expires: 0.0,
        }
    }

    pub fn whole(&self) -> bool {
        self.close || !self.side.is_empty() || self.kind.starts_with("close-")
    }

    /// This one is there in the other's place: Gate keeps one TP and one SL of a whole position, a side.
    pub fn stands_for(&self, o: &Wait) -> bool {
        let of = |w: &Wait| (w.whole() && !w.of_order(), long(&w.side).or(long(&w.kind)), w.rise);
        self.m.coin == o.m.coin && of(self).0 && of(self) == of(o)
    }

    /// It came with an order, and can only be moved: not placed again on its own.
    pub fn of_order(&self) -> bool {
        self.kind.ends_with("-order")
    }

    /// The same at another price; a limit goes with it, the gap kept. The trigger alone would leave a buy's limit under
    /// where it now sets off, resting off the book once it fired.
    pub fn moved(&self, to: f64, hedge: bool) -> Wait {
        let mut w = Wait { trigger: to, limit: if self.limit > 0.0 { self.limit + (to - self.trigger) } else { 0.0 }, ..self.clone() };
        if w.tif.is_empty() {
            w.tif = if w.limit > 0.0 { "gtc" } else { "ioc" }.into();
        }
        if w.whole() {
            w.size = 0.0;
            match long(&w.kind).filter(|_| hedge && w.side.is_empty()) {
                Some(long) => (w.side, w.close) = (by_name(long).into(), false),
                None => w.close = w.side.is_empty(),
            }
        }
        w
    }

    fn limit(&self) -> String {
        if self.limit > 0.0 { self.m.grid.px(self.limit) } else { "0".into() }
    }

    /// Its size: a fraction of a contract goes in a field of its own, which Gate puts before the other.
    fn sized(&self, r: Row) -> Row {
        let r = r.num("size", self.size.trunc());
        if self.size == self.size.trunc() { r } else { r.text("amount", &print(self.size)) }
    }

    /// What closes a whole position, in its words.
    fn closing(&self, r: Row) -> Row {
        let r = if self.close { r.yes("close", true) } else { r };
        if self.side.is_empty() { r } else { r.text("auto_size", &self.side) }
    }

    /// As it is asked for, `id` tradoor's name for it.
    pub fn body(&self, id: &str) -> Row {
        let initial = self.closing(self.sized(row().text("contract", &self.m.symbol)).text("price", &self.limit()).text("tif", &self.tif));
        let initial = if self.reduce { initial.yes("reduce_only", true) } else { initial }.text("text", id);
        let when = row().num("strategy_type", self.strategy).num("price_type", self.by).text("price", &self.m.grid.px(self.trigger)).num("rule", if self.rise { 1.0 } else { 2.0 });
        let when = if self.expires > 0.0 { when.num("expiration", self.expires) } else { when };
        let r = row().raw("initial", &initial.end()).raw("trigger", &when.end());
        if self.kind.is_empty() { r } else { r.text("order_type", &self.kind) }
    }

    /// The one there as Gate's `number`, changed to this. Gate wants the number as a number, and it is past what a page
    /// holds in one: it goes digit for digit.
    pub fn change(&self, number: &str) -> Row {
        self.closing(self.sized(row().raw("order_id", number)).text("price", &self.limit()).text("trigger_price", &self.m.grid.px(self.trigger)).num("price_type", self.by))
    }

    /// As an open order. One of a whole position has no size of its own: it is that of the one `held` that it closes.
    pub fn told(&self, id: &Name, cloid: &str, time: f64, held: &Map<Held>) -> Told {
        let mut held = held.values().filter(|p| p.coin == self.m.coin);
        let any = held.next();
        let buy = if self.size != 0.0 {
            self.size > 0.0
        } else {
            match long(&self.side).or(long(&self.kind)) {
                Some(long) => !long,
                None => any.is_some_and(|p| p.size < 0.0),
            }
        };
        let size = if self.size != 0.0 { coins(&self.m, self.size.abs()) } else { any.into_iter().chain(held).find(|p| (p.size < 0.0) == buy).map_or(0.0, |p| p.size.abs()) };
        let tp = self.reduce && self.rise != buy;
        let order = Order {
            coin: self.m.coin.clone(),
            oid: 0,
            cloid: Some(cloid).filter(|c| !c.is_empty()).map(Into::into),
            buy,
            price: self.limit,
            size,
            whole: size,
            kind: match (tp, self.limit > 0.0) {
                (true, true) => "Take Profit Limit",
                (true, false) => "Take Profit Market",
                (false, true) => "Stop Limit",
                (false, false) => "Stop Market",
            },
            trigger: Some(self.trigger).filter(|t| *t > 0.0),
            condition: if self.trigger > 0.0 { format!("{} {}", if self.rise { "≥" } else { "≤" }, print(self.trigger)) } else { String::new() },
            reduce_only: self.reduce,
            of_position: self.whole(),
            tif: None,
            time,
        };
        Told { id: id.clone(), open: true, past: Past { order, status: "open".into(), at: time }, why: None, avg: 0.0 }
    }
}

/// A side of a coin held both ways, as what closes all of it names it.
fn by_name(long: bool) -> &'static str {
    if long { "close_long" } else { "close_short" }
}
