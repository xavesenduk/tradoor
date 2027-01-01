// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Binance: its USDⓈ-M perpetuals, and its spot, an exchange apart there with
//! the same key. This is its public side; an account's perpetuals are in
//! `desk.rs`, its spot wallet in `spot.rs`, how both ask in `api.rs`.
//!
//! Its order ids are longer than a number holds, so an order is always named
//! by its client id: tradoor's own, or the one Binance gave it.

mod api;
mod desk;
mod spot;
mod words;

use crate::cell::Cell;
use std::rc::Rc;

use crate::account::Desk;
use crate::figures::{least, most, or, print, round};
use crate::grid::{decimals, Grid};
use crate::hub::{Exchange, Hub};
use crate::json::{at, num, Json, Query};
use crate::kinds::{spot_pair, usdc_perp, Candle, Market};
use crate::price::Best;
use crate::run::Soon;

pub struct Binance;

/// Its feeds: the perpetuals' books come on one, their marks on another; spot's books on a third.
const BOOKS: usize = 0;
const MARKS: usize = 1;
const PAIRS: usize = 2;

fn read(text: &str) -> Result<Json<'_>, String> {
    Json::read(text).ok_or_else(|| "Binance answered what is no answer".into())
}

fn market(s: &Json, spot: bool) -> Option<Market> {
    let text = |k: &str| at(s, k).text();
    let (base, quote) = (text("baseAsset"), text("quoteAsset"));
    let traded = if spot { quote == "USDT" && at(s, "isSpotTradingAllowed").yes() } else { matches!(quote, "USDT" | "USDC") && matches!(text("contractType"), "PERPETUAL" | "TRADIFI_PERPETUAL") };
    if !traded || text("status") != "TRADING" {
        return None;
    }
    let filter = |kind: &str| at(s, "filters").list().iter().find(|f| at(f, "filterType").text() == kind).unwrap_or(&Json::Null);
    let (tick, lot) = (num(filter("PRICE_FILTER"), "tickSize"), filter("LOT_SIZE"));
    let step = num(lot, "stepSize");
    if !(tick > 0.0 && step > 0.0) {
        return None;
    }
    let (min_usd, band) = if spot {
        let by = filter("PERCENT_PRICE_BY_SIDE");
        let least_usd = if *filter("NOTIONAL") == Json::Null { filter("MIN_NOTIONAL") } else { filter("NOTIONAL") };
        (num(least_usd, "minNotional"), if *by == Json::Null { 0.0 } else { least(num(by, "bidMultiplierUp") - 1.0, 1.0 - num(by, "askMultiplierDown")) })
    } else {
        (num(filter("MIN_NOTIONAL"), "notional"), num(filter("PERCENT_PRICE"), "multiplierUp") - 1.0)
    };
    // An account is told each coin's highest leverage; until then, what its margin comes to.
    let leverage = if spot { 1.0 } else { most(1.0, round(100.0 / or(num(s, "requiredMarginPercent"), 5.0))) };
    let sz_decimals = decimals(step);
    Some(Market {
        coin: if spot { spot_pair(base) } else if quote == "USDC" { usdc_perp(base) } else { base.into() },
        symbol: text("symbol").into(),
        number: 0,
        grid: Grid { tick, step, px_decimals: decimals(tick), figures: 0, sz_decimals, lot: 1.0, digits: sz_decimals, min_qty: num(lot, "minQty"), min_usd: or(min_usd, 5.0) },
        max_leverage: Cell::new(leverage),
        band: most(0.0, band),
    })
}

/// Stocks and metals are perpetuals with the coins; dated futures and other quotes are none of them.
fn markets(text: &str, spot: bool) -> Result<Vec<Market>, String> {
    Ok(at(&read(text)?, "symbols").list().iter().filter_map(|s| market(s, spot)).collect())
}

/// A public address: the host has spot's under `/api/`, on another machine.
fn of(m: &Market, what: &str, q: Query) -> String {
    format!("{}/{what}?{}", if m.spot() { "/api/v3" } else { "/fapi/v1" }, Query::default().with("symbol", &m.symbol).with_all(q).end())
}

impl Exchange for Binance {
    fn id(&self) -> &'static str {
        "binance"
    }

    fn name(&self) -> &'static str {
        words::NAME
    }

    fn feeds(&self) -> usize {
        3
    }

    fn perps<'a>(&'a self, hub: &'a Hub) -> Soon<'a, Result<Vec<Market>, String>> {
        Box::pin(async { markets(&hub.read("/fapi/v1/exchangeInfo".into()).await?, false) })
    }

    /// Whole, the list is 18 MB: every pair ever listed, and hundreds of permission names under each.
    fn spots<'a>(&'a self, hub: &'a Hub) -> Soon<'a, Result<Vec<Market>, String>> {
        Box::pin(async { markets(&hub.read("/api/v3/exchangeInfo?symbolStatus=TRADING&showPermissionSets=false".into()).await?, true) })
    }

    fn topics(&self, m: &Market, ladder: bool) -> Vec<(usize, String)> {
        let s = m.symbol.to_ascii_lowercase();
        let book = format!("{s}@depth{}@100ms", if ladder { 20 } else { 5 });
        if m.spot() { vec![(PAIRS, book)] } else { vec![(BOOKS, book), (MARKS, format!("{s}@markPrice@1s"))] }
    }

    fn heard(&self, hub: &Hub, feed: usize, m: &Json) {
        // Spot's partial books do not name their pair: asked for combined, each comes under its stream's name.
        let (name, d, bids, asks) = if feed == PAIRS {
            (at(m, "stream").text().split('@').next().unwrap_or("").to_ascii_uppercase(), at(m, "data"), "bids", "asks")
        } else {
            (at(m, "s").text().into(), m, "b", "a")
        };
        let Some(on) = hub.markets.borrow().symbol(&name, feed == PAIRS).cloned() else { return };
        if at(d, "e").text() == "markPriceUpdate" {
            return hub.mark(&on, num(d, "p"));
        }
        let (Json::List(bids), asks) = (at(d, bids), at(d, asks).list()) else { return };
        let top = |side: &[Json]| side.first().and_then(|l| l.list().first()).map_or(0.0, Json::num);
        hub.quote(&on, top(bids), top(asks));
        hub.book(&on, bids, asks, true);
    }

    fn gone(&self, hub: &Hub, feed: usize) {
        if feed != MARKS {
            hub.forget(feed == PAIRS);
        }
    }

    fn best<'a>(&'a self, hub: &'a Hub, m: Rc<Market>) -> Soon<'a, Result<Best, String>> {
        Box::pin(async move {
            let text = hub.read(of(&m, "ticker/bookTicker", Query::default())).await?;
            let t = read(&text)?;
            Ok(Best { bid: num(&t, "bidPrice"), ask: num(&t, "askPrice") })
        })
    }

    fn candles<'a>(&'a self, hub: &'a Hub, m: Rc<Market>, tf: String, count: usize) -> Soon<'a, Result<Vec<Candle>, String>> {
        Box::pin(async move {
            if !matches!(tf.as_str(), "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d") {
                return Ok(Vec::new());
            }
            let text = hub.read(of(&m, "klines", Query::default().with("interval", &tf).with("limit", &count.min(1000).to_string()))).await?;
            let rows = read(&text)?;
            Ok(rows
                .list()
                .iter()
                .map(|r| {
                    let v = |i: usize| r.list().get(i).map_or(0.0, Json::num);
                    Candle { t: v(0), o: v(1), h: v(2), l: v(3), c: v(4), usd: v(7) }
                })
                .collect())
        })
    }

    fn login_refusal(&self, code: f64, said: &str, spot: bool) -> String {
        words::refusal(&print(code), said, spot)
    }

    fn desk(&self) -> Box<dyn Desk> {
        Box::new(desk::BinanceDesk::default())
    }

    #[cfg(feature = "checks")]
    fn listing(&self, text: &str, spot: bool) -> Vec<Market> {
        markets(text, spot).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stocks_and_metals_are_listed_with_the_coins_and_dated_futures_are_not() {
        let s = |o: &str| {
            let of = |k: &str, v: &str| if o.contains(&format!("\"{k}\"")) { String::new() } else { format!("\"{k}\":\"{v}\",") };
            format!(r#"{{{}{}{}{}{}"filters":[{{"filterType":"PRICE_FILTER","tickSize":"0.01"}},{{"filterType":"LOT_SIZE","minQty":"0.1","stepSize":"0.1"}}]{o}}}"#, of("symbol", "X"), of("status", "TRADING"), of("baseAsset", "X"), of("quoteAsset", "USDT"), of("contractType", "PERPETUAL"))
        };
        let list = ["", r#","baseAsset":"TSLA","contractType":"TRADIFI_PERPETUAL""#, r#","baseAsset":"D","contractType":"CURRENT_QUARTER""#, r#","baseAsset":"C","quoteAsset":"USDC""#, r#","baseAsset":"B","quoteAsset":"BTC""#, r#","baseAsset":"S","status":"SETTLING""#].map(s).join(",");
        let coins: Vec<String> = markets(&format!(r#"{{"symbols":[{list}]}}"#), false).unwrap().iter().map(|m| m.coin.to_string()).collect();
        assert_eq!(coins, ["X", "TSLA", "C-USDC"]);
    }
}
