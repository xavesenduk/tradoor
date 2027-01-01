// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Bitunix: its perpetuals priced in USDT and in USDC. This is its public
//! side; an account is in `desk.rs`, its TP / SL in `exits.rs`, how it is
//! asked in `api.rs`.
//!
//! What it does not take, over its API: a stop that opens a position (a stop
//! here always closes one), and spot orders that fill at once or not at all,
//! without which a market order has no guard. Neither is offered.

mod api;
mod desk;
mod exits;
mod words;

use crate::cell::{Cell, RefCell};
use std::rc::Rc;

use crate::account::Desk;
use crate::figures::{or, print};
use crate::grid::Grid;
use crate::hub::{Exchange, Hub};
use crate::json::{at, num, Json, Query};
use crate::kinds::{usdc_perp, Candle, Market, Name};
use crate::map::Map;
use crate::price::Best;
use crate::run::{all, Soon};

const FUTURES: &str = "/api/v1/futures";

/// Each market's maintenance margin rates, by the most a position of each step is worth.
type Tiers = Rc<RefCell<Map<Vec<(f64, f64)>>>>;

#[derive(Clone, Default)]
pub struct Bitunix {
    tiers: Tiers,
}

/// A public answer's data, or its refusal in words: that comes with a status of 200.
fn data(text: &str) -> Result<Json<'_>, String> {
    let Some(Json::Map(fields)) = Json::read(text) else { return Err("Bitunix answered what is no answer".into()) };
    let m = Json::Map(fields);
    if !matches!(at(&m, "code").text(), "" | "0") {
        return Err(words::refused(&m));
    }
    Ok(api::data_of(m))
}

async fn read(hub: &Hub, path: &str) -> Result<String, String> {
    hub.read(format!("{FUTURES}/market/{path}")).await
}

/// The perpetuals that take orders over the API, by their symbol: Bitunix calls 1000PEPEUSDT's coin PEPE.
fn pair(s: &Json, tickers: &[Json]) -> Option<Market> {
    let (symbol, quote) = (at(s, "symbol").text(), at(s, "quote").text());
    if !matches!(quote, "USDT" | "USDC") || at(s, "symbolStatus").text() != "OPEN" || !at(s, "isApiSupported").yes() {
        return None;
    }
    let base = symbol.get(..symbol.len().checked_sub(4)?)?;
    let (sz_decimals, px_decimals, min_qty) = (num(s, "basePrecision") as i32, num(s, "quotePrecision") as i32, num(s, "minTradeVolume"));
    // Its smallest order is so many coins: what that is worth now, a little over, for what is planned in dollars.
    let last = tickers.iter().find(|t| at(t, "symbol").text() == symbol).map_or(0.0, |t| num(t, "lastPrice"));
    let unit = |d: i32| 1.0 / 10f64.powi(d);
    let grid = Grid { tick: unit(px_decimals), step: unit(sz_decimals), px_decimals, figures: 0, sz_decimals, lot: 1.0, digits: sz_decimals, min_qty, min_usd: (min_qty * last * 102.0).ceil() / 100.0 };
    Some(Market { coin: if quote == "USDC" { usdc_perp(base) } else { base.into() }, symbol: symbol.into(), number: 0, grid, max_leverage: Cell::new(or(num(s, "maxLeverage"), 1.0)), band: num(s, "priceProtectScope") })
}

/// `level1`'s best price.
fn first(side: &[Json]) -> f64 {
    side.first().and_then(|l| l.list().first()).map_or(0.0, Json::num)
}

impl Bitunix {
    /// What Bitunix holds a position worth `value` to, a share of it: read once a market, not known until then.
    fn maint_of(&self, hub: &Rc<Hub>, symbol: &Name, value: f64) -> Option<f64> {
        if let Some(steps) = self.tiers.borrow().get(symbol) {
            return steps.iter().find(|s| value <= s.0).map(|s| s.1);
        }
        self.tiers.borrow_mut().set(symbol, Vec::new());
        let (tiers, hub_of, symbol) = (self.tiers.clone(), hub.clone(), symbol.clone());
        hub.run.spawn(async move {
            let text = hub_of.read(format!("{FUTURES}/position/get_position_tiers?symbol={symbol}")).await;
            let m = text.as_deref().ok().and_then(Json::read);
            match m.as_ref().map(|m| at(m, "data")) {
                Some(Json::List(steps)) => tiers.borrow_mut().set(&symbol, steps.iter().map(|t| (num(t, "endValue"), num(t, "maintenanceMarginRate"))).collect()),
                // Asked for again with the next position read.
                _ => drop(tiers.borrow_mut().take(&symbol)),
            }
        });
        None
    }
}

impl Exchange for Bitunix {
    fn id(&self) -> &'static str {
        "bitunix"
    }

    fn name(&self) -> &'static str {
        "Bitunix"
    }

    fn feeds(&self) -> usize {
        1
    }

    fn perps<'a>(&'a self, hub: &'a Hub) -> Soon<'a, Result<Vec<Market>, String>> {
        Box::pin(async move {
            let said = all(vec![Box::pin(read(hub, "trading_pairs")) as Soon<_>, Box::pin(read(hub, "tickers"))]).await;
            let list = data(said[0].as_ref().map_err(String::clone)?)?;
            // Without its prices the smallest order in dollars is not known, and that is all.
            let tickers = said[1].as_deref().ok().and_then(|t| data(t).ok()).unwrap_or(Json::Null);
            Ok(list.list().iter().filter_map(|s| pair(s, tickers.list())).collect())
        })
    }

    fn spots<'a>(&'a self, _hub: &'a Hub) -> Soon<'a, Result<Vec<Market>, String>> {
        Box::pin(async { Ok(Vec::new()) })
    }

    /// As its feed is asked: a channel and a symbol.
    fn topics(&self, m: &Market, ladder: bool) -> Vec<(usize, String)> {
        vec![(0, format!("depth_book{}|{}", if ladder { 15 } else { 1 }, m.symbol)), (0, format!("price|{}", m.symbol))]
    }

    fn heard(&self, hub: &Hub, _feed: usize, m: &Json) {
        let (what, d) = (at(m, "ch").text(), at(m, "data"));
        let Some(on) = hub.markets.borrow().symbol(at(m, "symbol").text(), false).cloned() else { return };
        if *d == Json::Null {
            return;
        }
        if what == "price" {
            return hub.mark(&on, num(d, "mp"));
        }
        if !what.starts_with("depth_book") {
            return;
        }
        let (bids, asks) = (at(d, "b").list(), at(d, "a").list());
        hub.quote(&on, first(bids), first(asks));
        if what == "depth_book15" {
            hub.book(&on, bids, asks, true);
        }
    }

    fn best<'a>(&'a self, hub: &'a Hub, m: Rc<Market>) -> Soon<'a, Result<Best, String>> {
        Box::pin(async move {
            // tradoor's server keeps an answer for two seconds: a price is asked for by the moment, so never an old one.
            let text = read(hub, &format!("depth?symbol={}&limit=1&t={}", m.symbol, print(hub.run.now()))).await?;
            let d = data(&text)?;
            Ok(Best { bid: first(at(&d, "bids").list()), ask: first(at(&d, "asks").list()) })
        })
    }

    fn candles<'a>(&'a self, hub: &'a Hub, m: Rc<Market>, tf: String, count: usize) -> Soon<'a, Result<Vec<Candle>, String>> {
        Box::pin(async move {
            if !matches!(tf.as_str(), "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d") {
                return Ok(Vec::new());
            }
            let q = Query::default().with("symbol", &m.symbol).with("interval", &tf).with("limit", &count.min(200).to_string());
            let text = read(hub, &format!("kline?{}", q.end())).await?;
            Ok(data(&text)?.list().iter().map(|k| Candle { t: num(k, "time"), o: num(k, "open"), h: num(k, "high"), l: num(k, "low"), c: num(k, "close"), usd: num(k, "quoteVol") }).collect())
        })
    }

    fn login_refusal(&self, code: f64, said: &str, _spot: bool) -> String {
        words::login(&print(code), said)
    }

    fn desk(&self) -> Box<dyn Desk> {
        Box::new(desk::BitunixDesk::new(self.clone()))
    }

    #[cfg(feature = "checks")]
    fn listing(&self, text: &str, _spot: bool) -> Vec<Market> {
        let Some(m) = Json::read(text) else { return Vec::new() };
        at(&m, "data").list().iter().filter_map(|s| pair(s, at(&m, "tickers").list())).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn its_markets_are_those_open_to_the_api_with_what_the_smallest_order_is_worth_now() {
        let row = |symbol: &str, quote: &str, api: bool| format!(r#"{{"symbol":"{symbol}","base":"PEPE","quote":"{quote}","minTradeVolume":"790","basePrecision":0,"quotePrecision":7,"maxLeverage":75,"priceProtectScope":"0.05","symbolStatus":"OPEN","isApiSupported":{api}}}"#);
        let list = [row("1000PEPEUSDT", "USDT", true), row("TSLAUSDT", "USDT", false), row("BTCUSD", "USD", true), row("1000PEPEUSDC", "USDC", true)];
        let (list, tickers) = (format!("[{}]", list.join(",")), Json::read(r#"[{"symbol":"1000PEPEUSDT","lastPrice":"0.0040000"}]"#).unwrap());
        let found: Vec<Market> = Json::read(&list).unwrap().list().iter().filter_map(|s| pair(s, tickers.list())).collect();
        let of = |m: &Market| (m.coin.to_string(), m.grid.tick, m.grid.step, m.grid.min_qty, m.grid.min_usd, m.band);
        assert_eq!(found.iter().map(of).collect::<Vec<_>>(), [("1000PEPE".into(), 1e-7, 1.0, 790.0, 3.23, 0.05), ("1000PEPE-USDC".into(), 1e-7, 1.0, 790.0, 0.0, 0.05)]);
    }
}
