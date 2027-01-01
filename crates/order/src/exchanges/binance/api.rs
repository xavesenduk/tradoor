// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! How Binance is asked: signed REST for what is read of the perpetuals; for
//! their orders a socket, or REST when that is not there within a moment,
//! never both; and for all of spot a socket of its own.

use super::words::{refused, NAME, NO_SPOT_LINE};
use crate::account::Account;
use crate::json::{at, num, Json, Query, Row};
use crate::kinds::{Name, No, Tif};
use crate::run::{Method, Reply};
use crate::words::{own_fault, HALTED};

/// Its lines: the perpetuals' orders go on the first, their account is heard on the second; the third is spot's, for both.
pub const ORDERS: usize = 0;
pub const USER: usize = 1;
pub const SPOT: usize = 2;

/// How it was asked: for something to be read, or done, over REST; or on a line.
#[derive(Clone, Copy)]
enum Way {
    Read,
    Done,
    Line(usize),
}

/// An answer as it came; what it says is read from it.
pub struct Got {
    reply: Reply,
    way: Way,
}

pub struct Said<'a> {
    pub no: No,
    m: Json<'a>,
    way: Way,
}

impl Got {
    /// Nothing was asked, and why.
    fn none(no: &str) -> Got {
        Got { reply: Reply { ok: false, status: 0, text: no.into() }, way: Way::Read }
    }

    pub fn read(&self) -> Said<'_> {
        let (Reply { ok, status, text }, way) = (&self.reply, self.way);
        let none = |no: String| Said { no: Some(no), m: Json::Null, way };
        if !ok {
            return none(text.clone());
        }
        // It says neither that it did nor that it would not.
        let odd = || if let Way::Read = way { format!("Binance answered {status}") } else { own_fault(NAME) };
        let Some(m) = Json::read(text) else { return none(odd()) };
        let no = match way {
            Way::Line(_) if num(&m, "status") == 200.0 => None,
            Way::Line(line) => Some(if *at(&m, "error") == Json::Null { odd() } else { refused(at(&m, "error"), line == SPOT) }),
            _ if num(&m, "code") < 0.0 => Some(refused(&m, false)),
            _ => (*status >= 400).then(odd),
        };
        Said { no, m, way }
    }

    pub fn no(&self) -> No {
        self.read().no
    }
}

impl<'a> Said<'a> {
    pub fn result(&self) -> &Json<'a> {
        if let Way::Line(_) = self.way { at(&self.m, "result") } else { &self.m }
    }

    /// Its rows; none where it was refused, or is no list: that is not to be read as an empty one.
    pub fn rows(&self) -> Option<&[Json<'a>]> {
        match self.result() {
            Json::List(rows) if self.no.is_none() => Some(rows),
            _ => None,
        }
    }

    pub fn list(&self) -> &[Json<'a>] {
        self.rows().unwrap_or(&[])
    }

    /// What a refusal says beside its words: how far a move came.
    pub fn beside(&self) -> &Json<'a> {
        at(at(&self.m, "error"), "data")
    }
}

/// A request's parameters, in the order they are given.
pub type Params = Vec<(&'static str, String)>;

/// Every order request, by the socket's name for it and REST's.
#[derive(Clone, Copy)]
pub enum Op {
    Place,
    Modify,
    Cancel,
    PlaceStop,
    CancelStop,
}

impl Op {
    fn at(self) -> (&'static str, Method, &'static str) {
        match self {
            Op::Place => ("order.place", Method::Post, "/fapi/v1/order"),
            Op::Modify => ("order.modify", Method::Put, "/fapi/v1/order"),
            Op::Cancel => ("order.cancel", Method::Delete, "/fapi/v1/order"),
            Op::PlaceStop => ("algoOrder.place", Method::Post, "/fapi/v1/algoOrder"),
            Op::CancelStop => ("algoOrder.cancel", Method::Delete, "/fapi/v1/algoOrder"),
        }
    }
}

/// Something of the perpetuals read.
pub async fn get(a: &Account, path: &str, q: Query) -> Got {
    Got { reply: a.get(path, q).await, way: Way::Read }
}

/// Something done to them over REST.
pub async fn done(a: &Account, method: Method, path: &str, p: &Params) -> Got {
    let q = p.iter().fold(Query::default(), |q, (k, v)| q.with(k, v));
    Got { reply: a.rest(method, path, q, String::new()).await, way: Way::Done }
}

/// One order request of the perpetuals. `halts`: it opens something, and was asked for then.
pub async fn order(a: &Account, op: Op, p: Params, halts: Option<u32>) -> Got {
    let (name, method, path) = op.at();
    let up = a.ready(ORDERS).await;
    if a.halted(halts) {
        return Got::none(HALTED);
    }
    if !up {
        return done(a, method, path, &p).await;
    }
    let row = p.iter().fold(Row::default(), |row, (k, v)| row.text(k, v));
    Got { reply: a.asked(ORDERS, name.into(), row.end()).await, way: Way::Line(ORDERS) }
}

/// One request of spot's.
pub async fn spot(a: &Account, op: &str, p: Row, halts: Option<u32>) -> Got {
    if !a.ready(SPOT).await {
        return Got::none(NO_SPOT_LINE);
    }
    if a.halted(halts) {
        return Got::none(HALTED);
    }
    Got { reply: a.asked(SPOT, op.into(), p.end()).await, way: Way::Line(SPOT) }
}

pub fn side(buy: bool) -> &'static str {
    if buy { "BUY" } else { "SELL" }
}

pub fn tif_in(tif: Tif) -> &'static str {
    match tif {
        Tif::Gtc => "GTC",
        Tif::Alo => "GTX",
        Tif::Ioc => "IOC",
    }
}

pub fn tif_out(tif: &str) -> Option<Tif> {
    match tif {
        "GTC" => Some(Tif::Gtc),
        "GTX" => Some(Tif::Alo),
        "IOC" | "FOK" => Some(Tif::Ioc),
        _ => None,
    }
}

/// How an order stands, in the ledger's words.
pub fn status_of(s: &str) -> Name {
    if s == "EXPIRED_IN_MATCH" { "expired".into() } else { s.to_ascii_lowercase().into() }
}

pub fn is_open(s: &str) -> bool {
    matches!(s, "NEW" | "PARTIALLY_FILLED")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::words::unanswered;

    fn no(way: Way, status: u16, text: &str) -> No {
        Got { reply: Reply { ok: true, status: status.into(), text: text.into() }, way }.no()
    }

    /// An order is taken for refused only where Binance says so, and for done only where it says that.
    #[test]
    fn an_answer_that_says_neither_is_no_answer() {
        assert_eq!(no(Way::Done, 200, r#"{"orderId":1}"#), None);
        assert_eq!(no(Way::Done, 200, r#"{"code":200,"msg":"success"}"#), None);
        assert_eq!(no(Way::Done, 400, r#"{"code":-2013,"msg":"Order does not exist."}"#).as_deref(), Some(super::super::words::NO_ORDER));
        assert_eq!(no(Way::Line(ORDERS), 0, r#"{"id":"1","status":200,"result":{}}"#), None);
        assert!(no(Way::Line(SPOT), 0, r#"{"id":"1","status":400,"error":{"code":-2015,"msg":""}}"#).unwrap().contains("for spot"));
        for odd in [no(Way::Done, 502, "<html>"), no(Way::Done, 500, "{}"), no(Way::Line(ORDERS), 0, r#"{"id":"1","status":500}"#), no(Way::Read, 502, "<html>")] {
            assert!(odd.is_some_and(|no| unanswered(&no)));
        }
    }
}
