// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! An order and what is done to one, as Hyperliquid takes it. An action is
//! hashed as it stands, its fields in this order and its numbers with no
//! nought more than they need: written otherwise, it is signed by nobody.

use crate::json::Row;
use crate::kinds::{rows, Market, Order, Tif};
use crate::limits::trigger_limit;
use crate::words::has;

/// A number less the noughts after its last figure.
fn bare(s: &str) -> &str {
    if s.contains('.') { s.trim_end_matches('0').trim_end_matches('.') } else { s }
}

/// An order; `size` for one of the whole position, which has none of its own here. A trigger at the market goes with
/// the worst price it may fill at.
pub fn order(m: &Market, o: &Order, size: f64) -> Row {
    let price = o.trigger.filter(|_| at_market(o)).map_or(o.price, |at| trigger_limit(o.buy, at));
    let kind = match o.trigger {
        Some(at) => {
            let of = Row::default().yes("isMarket", at_market(o)).text("triggerPx", bare(&m.grid.px(at))).text("tpsl", if o.takes_profit() { "tp" } else { "sl" });
            Row::default().raw("trigger", &of.end())
        }
        None => Row::default().raw("limit", &Row::default().text("tif", o.tif.unwrap_or(Tif::Gtc).word()).end()),
    };
    let row = Row::default().num("a", m.number.into()).yes("b", o.buy).text("p", bare(&m.grid.px(price))).text("s", bare(&m.grid.qty(size))).yes("r", o.reduce_only).raw("t", &kind.end());
    match &o.cloid {
        Some(id) => row.text("c", id),
        None => row,
    }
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

/// A trigger's limit once it is moved, the gap kept; none at the market.
pub fn price_at(o: &Order, trigger: f64) -> f64 {
    if at_market(o) { 0.0 } else { o.price + trigger - o.trigger.unwrap_or(trigger) }
}

/// `na`: each by itself; `normalTpsl`: an entry, then its take profit and stop; `positionTpsl`: the position's own.
pub fn orders(list: Vec<Row>, grouping: &str) -> Row {
    Row::default().raw("orders", &rows(list.into_iter())).text("grouping", grouping)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::exchanges::hyperliquid::markets;
    use crate::json::Json;

    fn at(coin: usize, price: f64, size: f64, o: Order) -> String {
        let meta = r#"{"universe":[{"name":"BTC","szDecimals":5,"maxLeverage":40},{"name":"OLD","szDecimals":1,"maxLeverage":3,"isDelisted":true},{"name":"kPEPE","szDecimals":0,"maxLeverage":10}]}"#;
        order(&markets(&Json::read(meta).unwrap())[coin], &Order { price, ..o }, size).end()
    }

    fn limit() -> Order {
        Order { coin: "BTC".into(), oid: 0, cloid: None, buy: true, price: 0.0, size: 0.0, whole: 0.0, kind: "Limit", trigger: None, condition: String::new(), reduce_only: false, of_position: false, tif: Some(Tif::Alo), time: 0.0 }
    }

    #[test]
    fn an_order_as_it_is_hashed() {
        assert_eq!(at(0, 45_123.46, 0.010_009, limit()), r#"{"a":0,"b":true,"p":"45123","s":"0.01","r":false,"t":{"limit":{"tif":"Alo"}}}"#);
        // A delisted coin keeps its number.
        assert_eq!(at(1, 0.012_345_6, 1200.0, Order { cloid: Some("0x7d0a".into()), ..limit() }), r#"{"a":2,"b":true,"p":"0.012346","s":"1200","r":false,"t":{"limit":{"tif":"Alo"}},"c":"0x7d0a"}"#);
        let stop = Order { buy: false, kind: kind(false, false), trigger: Some(40_000.0), reduce_only: true, tif: None, ..limit() };
        assert_eq!(at(0, 0.0, 0.5, stop), r#"{"a":0,"b":false,"p":"36000","s":"0.5","r":true,"t":{"trigger":{"isMarket":true,"triggerPx":"40000","tpsl":"sl"}}}"#);
    }

    #[test]
    fn a_stop_limits_gap_is_kept() {
        let o = Order { price: 44_900.0, kind: kind(false, true), trigger: Some(45_000.0), ..limit() };
        assert_eq!(price_at(&o, 46_000.0), 45_900.0);
    }
}
