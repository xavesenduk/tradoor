// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! What BingX's two halves share: every request it is asked and how often, and
//! how an order is worded.
//!
//! BingX counts an account's requests by the second, each kind by itself, and
//! shuts a kind asked too often for five minutes. They are held to a little
//! under that, so a cancel never finds its door shut by tradoor's own doing.

use super::desk::BingxDesk;
use super::words::{refusal, refused, shut_until};
use crate::account::Account;
use crate::json::{at, Json, Query, Row};
use crate::kinds::{Name, No, Tif};
use crate::pace::asked_less;
use crate::run::{Method, Reply};
use crate::words::{own_fault, HALTED};

#[derive(Clone, Copy)]
pub enum Op {
    Order,
    Orders,
    Cancel,
    Cancels,
    Move,
    Open,
    One,
    Past,
    Fills,
    Balance,
    Positions,
    Income,
    Mode,
    Leverage,
    SetLeverage,
    MarginType,
    SetMarginType,
    AddMargin,
    SpotOrder,
    SpotCancel,
    SpotMove,
    SpotOpen,
    SpotOne,
    SpotPast,
    SpotFills,
    SpotBalance,
}

impl Op {
    /// How it is asked, and how many of its kind go in a second.
    fn at(self) -> (Method, &'static str, usize) {
        use Method::{Delete, Get, Post};
        match self {
            Op::Order => (Post, "swap/v2/trade/order", 8),
            Op::Orders => (Post, "swap/v2/trade/batchOrders", 4),
            Op::Cancel => (Delete, "swap/v2/trade/order", 8),
            Op::Cancels => (Delete, "swap/v2/trade/batchOrders", 4),
            Op::Move => (Post, "swap/v1/trade/cancelReplace", 4),
            Op::Open => (Get, "swap/v2/trade/openOrders", 4),
            Op::One => (Get, "swap/v2/trade/order", 8),
            Op::Past => (Get, "swap/v2/trade/allOrders", 4),
            Op::Fills => (Get, "swap/v2/trade/fillHistory", 4),
            Op::Balance => (Get, "swap/v3/user/balance", 4),
            Op::Positions => (Get, "swap/v2/user/positions", 8),
            Op::Income => (Get, "swap/v2/user/income", 4),
            Op::Mode => (Get, "swap/v1/positionSide/dual", 1),
            Op::Leverage => (Get, "swap/v2/trade/leverage", 4),
            Op::SetLeverage => (Post, "swap/v2/trade/leverage", 4),
            Op::MarginType => (Get, "swap/v2/trade/marginType", 1),
            Op::SetMarginType => (Post, "swap/v2/trade/marginType", 1),
            Op::AddMargin => (Post, "swap/v2/trade/positionMargin", 1),
            Op::SpotOrder => (Post, "spot/v1/trade/order", 8),
            Op::SpotCancel => (Post, "spot/v1/trade/cancel", 4),
            Op::SpotMove => (Post, "spot/v1/trade/order/cancelReplace", 1),
            Op::SpotOpen => (Get, "spot/v1/trade/openOrders", 8),
            Op::SpotOne => (Get, "spot/v1/trade/query", 8),
            Op::SpotPast => (Get, "spot/v1/trade/historyOrders", 8),
            Op::SpotFills => (Get, "spot/v1/trade/myTrades", 4),
            Op::SpotBalance => (Get, "spot/v1/account/balance", 4),
        }
    }
}

/// An answer: its refusal, or none; and its text, to be read by whoever asked.
#[derive(Default)]
pub struct Got {
    pub no: No,
    text: String,
}

impl Got {
    /// What it holds, refused or not: a move refused as a whole still says there how far it came.
    pub fn data(&self) -> Json<'_> {
        data_of(Json::read(&self.text).unwrap_or(Json::Null))
    }
}

/// An answer's `data`, or itself where it has none.
pub fn data_of(m: Json) -> Json {
    let Json::Map(mut fields) = m else { return m };
    match fields.iter().position(|(k, v)| k == "data" && *v != Json::Null) {
        Some(i) => fields.swap_remove(i).1,
        None => Json::Map(fields),
    }
}

impl BingxDesk {
    pub async fn ask(&self, a: &Account, op: Op, q: Query) -> Got {
        self.enter(a, op, q, None).await
    }

    /// One that opens a position does not go once the kill switch was pressed, however long it waited for its turn:
    /// `halts`, how often it had been when that was asked for.
    pub async fn enter(&self, a: &Account, op: Op, q: Query, halts: Option<u32>) -> Got {
        let none = |no: String| Got { no: Some(no), text: String::new() };
        let (method, path, each) = op.at();
        if let Err(until) = self.0.pace.turn(&a.hub.run, op as usize, each).await {
            return none(asked_less("BingX", a.now(), until));
        }
        if a.halted(halts) {
            return none(HALTED.into());
        }
        let Reply { ok, status, text } = a.rest(method, &format!("/openApi/{path}"), q, String::new()).await;
        if !ok {
            return none(text);
        }
        // A long list is read once, by whoever asked.
        if text.starts_with(r#"{"code":0,"#) {
            return Got { no: None, text };
        }
        let Some(m) = Json::read(&text) else { return none(format!("BingX answered {status}")) };
        let no = match at(&m, "code").text() {
            "" | "0" => None,
            code => {
                let (now, msg) = (a.now(), at(&m, "msg").text());
                if let Some(until) = shut_until(now, code, msg) {
                    self.0.pace.close(op as usize, until);
                }
                Some(refusal(now, code, msg))
            }
        };
        Got { no, text }
    }

    pub fn shut(&self, a: &Account, op: Op) -> bool {
        self.0.pace.shut(op as usize, a.now())
    }
}

/// A request's parameters, in the order they are given.
pub type Params = Vec<(&'static str, String)>;

pub fn query(p: &Params) -> Query {
    p.iter().fold(Query::default(), |q, (k, v)| q.with(k, v))
}

/// An order as JSON, for a request that carries several or a TP / SL with one: its numbers bare, digit for digit as
/// written.
pub fn json(p: &Params) -> String {
    p.iter().fold(Row::default(), |row, (k, v)| if matches!(*k, "quantity" | "price" | "stopPrice") { row.raw(k, v) } else { row.text(k, v) }).end()
}

pub fn side(buy: bool) -> &'static str {
    if buy { "BUY" } else { "SELL" }
}

pub fn tif_in(tif: Tif) -> &'static str {
    match tif {
        Tif::Gtc => "GTC",
        Tif::Alo => "PostOnly",
        Tif::Ioc => "IOC",
    }
}

/// How an order ended, in the ledger's words.
pub fn status_of(s: &str) -> Name {
    match s {
        "FILLED" => "filled".into(),
        "CANCELED" | "CANCELLED" => "canceled".into(),
        "EXPIRED" => "expired".into(),
        "FAILED" | "REJECTED" => "rejected".into(),
        other => other.to_ascii_lowercase().into(),
    }
}

pub fn is_open(s: &str) -> bool {
    matches!(s, "NEW" | "PENDING" | "PARTIALLY_FILLED" | "PARTIALLYFILLED")
}

/// A flag, which BingX sends as itself or as a word.
pub fn yes(v: &Json) -> bool {
    v.yes() || v.text() == "true"
}

/// The first of these names it goes by that says something.
fn first<'j>(o: &'j Json, names: &[&str]) -> &'j str {
    names.iter().map(|k| at(o, k).text()).find(|t| !t.is_empty()).unwrap_or("")
}

/// An order's id, under either name; empty for none.
pub fn id_in<'j>(o: &'j Json) -> &'j str {
    let id = first(o, &["orderID", "orderId"]);
    if id == "0" { "" } else { id }
}

pub fn cid_in<'j>(o: &'j Json) -> &'j str {
    first(o, &["clientOrderId", "clientOrderID", "clientOid"])
}

/// Of an order in a batch that BingX's answer passes over: it may stand.
pub fn unsaid() -> String {
    own_fault("BingX")
}

/// What BingX says of one order in a list of those that failed.
pub fn why_not(a: &Account, row: &Json) -> No {
    Some(refused(a.now(), row))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_orders_numbers_go_digit_for_digit() {
        let p: Params = vec![("symbol", "BTC-USDT".into()), ("quantity", "0.0100".into()), ("price", "44000.0".into()), ("clientOrderId", "td1".into()), ("reduceOnly", "true".into())];
        assert_eq!(json(&p), r#"{"symbol":"BTC-USDT","quantity":0.0100,"price":44000.0,"clientOrderId":"td1","reduceOnly":"true"}"#);
        assert_eq!(query(&p).end(), "symbol=BTC-USDT&quantity=0.0100&price=44000.0&clientOrderId=td1&reduceOnly=true");
    }
}
