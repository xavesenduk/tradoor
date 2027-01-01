// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! What is asked of Lighter, as the host's signer takes it: one thing done
//! each (`op`), a price and a size in whole steps of its market. The signer
//! makes the transaction of it; the number it goes under is put to it as it
//! is sent.

use crate::grid::Grid;
use crate::json::Row;
use crate::kinds::{Market, Order, Tif};
use crate::limits::trigger_limit;
use crate::words::has;

/// One of a position's own TP and SL, or an entry's, is of no size: it closes what there is as it fires.
const ALL: &str = "0";

/// A number on the grid in steps of it: its digits less the point.
fn steps(text: &str) -> String {
    let digits: String = text.chars().filter(char::is_ascii_digit).collect();
    let bare = digits.trim_start_matches('0');
    if bare.is_empty() { "0".into() } else { bare.into() }
}

pub fn price(g: &Grid, v: f64) -> String {
    steps(&g.px(v))
}

pub fn size(g: &Grid, v: f64) -> String {
    steps(&g.qty(v))
}

/// Whether a trigger fills at the market once it is reached.
pub fn at_market(o: &Order) -> bool {
    has(o.kind, "Market")
}

/// The kind a trigger is, in words.
pub fn kind(tp: bool, limit: bool) -> &'static str {
    match (tp, limit) {
        (true, false) => "Take Profit Market",
        (true, true) => "Take Profit Limit",
        (false, false) => "Stop Market",
        (false, true) => "Stop Limit",
    }
}

/// The limit an order goes with: a trigger's at the market is the worst it may fill at.
fn limit(o: &Order) -> f64 {
    o.trigger.filter(|_| at_market(o)).map_or(o.price, |at| trigger_limit(o.buy, at))
}

/// An order's kinds and times in force, as they are numbered there.
fn numbers(o: &Order) -> (f64, f64) {
    let post = if o.tif == Some(Tif::Alo) { 2.0 } else { 1.0 };
    match (o.trigger.is_some(), o.takes_profit(), at_market(o)) {
        (true, false, true) => (2.0, 0.0),
        (true, false, false) => (3.0, 1.0),
        (true, true, true) => (4.0, 0.0),
        (true, true, false) => (5.0, 1.0),
        (false, _, true) => (1.0, 0.0),
        (false, ..) => (0.0, if o.tif == Some(Tif::Ioc) { 0.0 } else { post }),
    }
}

/// An order, as it stands in what places it.
fn leg(m: &Market, o: &Order) -> Row {
    let (kind, tif) = numbers(o);
    // One that rests, or waits, does so for as long as Lighter keeps one: four weeks. One that fills at once has no such time.
    let until = if o.trigger.is_none() && tif == 0.0 { 0.0 } else { -1.0 };
    Row::default()
        .num("market", m.number.into())
        .raw("clientOrder", o.cloid.as_deref().unwrap_or("0"))
        .raw("base", &if o.of_position { ALL.into() } else { size(&m.grid, o.whole) })
        .raw("price", &price(&m.grid, limit(o)))
        .num("ask", f64::from(u8::from(!o.buy)))
        .num("type", kind)
        .num("tif", tif)
        .num("reduce", f64::from(u8::from(o.reduce_only)))
        .raw("trigger", &o.trigger.map_or("0".into(), |at| price(&m.grid, at)))
        .num("expiry", until)
}

fn op(name: &str) -> Row {
    Row::default().text("op", name)
}

pub fn order(m: &Market, o: &Order) -> Row {
    op("order").raw("order", &leg(m, o).end())
}

/// An entry, and its take profit and stop, which go on as it fills: with both, one cancels the other.
pub fn entry(m: &Market, orders: &[Order]) -> Row {
    let grouping = if orders.len() == 3 { 3.0 } else { 1.0 };
    op("grouped").num("grouping", grouping).raw("orders", &crate::kinds::rows(orders.iter().map(|o| leg(m, o))))
}

/// An order cancelled, by its number there or by tradoor's for it.
pub fn cancel(m: &Market, index: &str) -> Row {
    op("cancel").num("market", m.number.into()).text("index", index)
}

/// Every order on every market.
pub fn cancel_all() -> Row {
    op("cancelAll").num("cancelTif", 0.0).num("cancelTime", 0.0).num("cancelMarket", 255.0)
}

/// An order as it is to be from now on: its size is all of it, what has filled too.
pub fn modify(m: &Market, index: &str, o: &Order) -> Row {
    op("modify")
        .num("market", m.number.into())
        .text("index", index)
        .raw("base", &if o.of_position { ALL.into() } else { size(&m.grid, o.whole) })
        .raw("price", &price(&m.grid, limit(o)))
        .raw("trigger", &o.trigger.map_or("0".into(), |at| price(&m.grid, at)))
}

/// The margin a position opens with, in hundredths of a percent of its worth.
pub fn leverage(m: &Market, leverage: f64, cross: bool) -> Row {
    op("leverage").num("market", m.number.into()).num("fraction", crate::figures::round(10_000.0 / leverage)).num("marginMode", f64::from(u8::from(!cross)))
}

/// A trigger's limit once it is moved, the gap kept; none at the market.
pub fn price_at(o: &Order, trigger: f64) -> f64 {
    if at_market(o) { 0.0 } else { o.price + trigger - o.trigger.unwrap_or(trigger) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::exchanges::lighter::{markets, tests::DETAILS};
    use crate::json::Json;

    fn btc() -> Market {
        markets(&Json::read(DETAILS).unwrap(), &Default::default()).remove(0)
    }

    fn limit() -> Order {
        Order { coin: "BTC".into(), oid: 0, cloid: Some("102254567890123".into()), buy: true, price: 45_123.46, size: 0.0, whole: 0.010_009, kind: "Limit", trigger: None, condition: String::new(), reduce_only: false, of_position: false, tif: Some(Tif::Alo), time: 0.0 }
    }

    #[test]
    fn an_order_in_whole_steps() {
        assert_eq!(order(&btc(), &limit()).end(), r#"{"op":"order","order":{"market":1,"clientOrder":102254567890123,"base":1000,"price":451235,"ask":0,"type":0,"tif":2,"reduce":0,"trigger":0,"expiry":-1}}"#);
        let market = Order { kind: "Market", tif: Some(Tif::Ioc), buy: false, ..limit() };
        assert!(order(&btc(), &market).end().contains(r#""ask":1,"type":1,"tif":0,"reduce":0,"trigger":0,"expiry":0"#));
        assert_eq!((steps("0.00"), steps("0.050"), steps("120")), ("0".into(), "50".into(), "120".into()));
    }

    #[test]
    fn a_positions_stop_is_of_no_size() {
        let stop = Order { buy: false, price: 0.0, kind: kind(false, false), trigger: Some(40_000.0), reduce_only: true, of_position: true, tif: None, ..limit() };
        assert!(order(&btc(), &stop).end().contains(r#""base":0,"price":360000,"ask":1,"type":2,"tif":0,"reduce":1,"trigger":400000,"expiry":-1"#));
        let all = entry(&btc(), &[limit(), stop.clone(), Order { kind: kind(true, false), trigger: Some(50_000.0), ..stop.clone() }]).end();
        assert!(all.starts_with(r#"{"op":"grouped","grouping":3,"orders":[{"market":1,"#) && all.contains(r#""type":4,"tif":0"#));
        // Moved, it stays one of no size.
        let to = Order { trigger: Some(41_000.0), ..stop };
        assert_eq!(modify(&btc(), "31243722692189773", &to).end(), r#"{"op":"modify","market":1,"index":"31243722692189773","base":0,"price":369000,"trigger":410000}"#);
    }

    #[test]
    fn a_stop_limits_gap_is_kept() {
        let o = Order { price: 44_900.0, kind: kind(false, true), trigger: Some(45_000.0), ..limit() };
        assert_eq!(price_at(&o, 46_000.0), 45_900.0);
        assert!(order(&btc(), &o).end().contains(r#""price":449000,"ask":0,"type":3,"tif":1,"reduce":0,"trigger":450000"#));
        assert_eq!(leverage(&btc(), 3.0, false).end(), r#"{"op":"leverage","market":1,"fraction":3333,"marginMode":1}"#);
    }
}
