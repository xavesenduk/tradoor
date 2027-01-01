// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Bitget, over its v3 API: a unified account's perpetuals, priced in USDT and
//! in USDC, and its spot. This is its public side; an account's is in `desk.rs`.

mod desk;
mod words;

use crate::cell::Cell;
use std::rc::Rc;

use crate::account::Desk;
use crate::grid::Grid;
use crate::hub::{Exchange, Hub};
use crate::json::{at, num, Json, Query, Row};
use crate::kinds::{kind_of, spot_pair, usdc_perp, Candle, Market, MarketKind};
use crate::price::Best;
use crate::run::Soon;
use words::answer;

pub struct Bitget;

const KINDS: [MarketKind; 3] = [MarketKind::Perp, MarketKind::Usdc, MarketKind::Spot];

/// A kind of market as REST names it, and as the sockets do.
fn category(kind: MarketKind) -> (&'static str, &'static str) {
    match kind {
        MarketKind::Perp => ("USDT-FUTURES", "usdt-futures"),
        MarketKind::Usdc => ("USDC-FUTURES", "usdc-futures"),
        MarketKind::Spot => ("SPOT", "spot"),
    }
}

/// What an answer lists, or its refusal in words.
fn listed<'a>(text: &'a str) -> Result<Vec<Json<'a>>, String> {
    let Some(m) = Json::read(text) else { return Err("Bitget answered what is no answer".into()) };
    match answer(&m) {
        Some(no) => Err(no),
        None => Ok(at(&m, "data").list().to_vec()),
    }
}

/// None for one that is not traded, or not here: its tokenised stocks go by the US market's hours, and their orders cannot be changed.
fn market(i: &Json, spot: bool) -> Option<Market> {
    let text = |k: &str| at(i, k).text();
    let (quote, base, symbol) = (text("quoteCoin"), text("baseCoin"), text("symbol"));
    let usdc = !spot && quote == "USDC";
    if text("status") != "online" || (quote != "USDT" && !usdc) || (if spot { text("isReality") == "yes" } else { text("type") != "perpetual" }) {
        return None;
    }
    let or = |v: f64, other: f64| if v > 0.0 { v } else { other };
    let (px_decimals, sz_decimals) = (num(i, "pricePrecision") as i32, num(i, "quantityPrecision") as i32);
    let unit = |d: i32| 1.0 / 10f64.powi(d);
    Some(Market {
        coin: if spot { spot_pair(base) } else if usdc { usdc_perp(base) } else { symbol.strip_suffix("USDT").unwrap_or(symbol).into() },
        symbol: symbol.into(),
        number: 0,
        grid: Grid {
            tick: or(if spot { 0.0 } else { num(i, "priceMultiplier") }, unit(px_decimals)),
            step: or(if spot { 0.0 } else { num(i, "quantityMultiplier") }, unit(sz_decimals)),
            px_decimals,
            figures: 0,
            sz_decimals,
            lot: 1.0,
            digits: sz_decimals,
            min_qty: num(i, "minOrderQty"),
            min_usd: or(num(i, "minOrderAmount"), if spot { 1.0 } else { 5.0 }),
        },
        max_leverage: Cell::new(if spot { 1.0 } else { or(num(i, "maxLeverage"), 1.0) }),
        band: 0.0,
    })
}

async fn markets(hub: &Hub, kind: MarketKind) -> Result<Vec<Market>, String> {
    let text = hub.read(format!("/api/v3/market/instruments?category={}", category(kind).0)).await?;
    Ok(listed(&text)?.iter().filter_map(|i| market(i, kind == MarketKind::Spot)).collect())
}

fn of(m: &Market) -> Query {
    Query::default().with("category", category(kind_of(&m.coin)).0).with("symbol", &m.symbol)
}

impl Exchange for Bitget {
    fn id(&self) -> &'static str {
        "bitget"
    }

    fn name(&self) -> &'static str {
        "Bitget"
    }

    /// One socket for them all.
    fn feeds(&self) -> usize {
        1
    }

    fn perps<'a>(&'a self, hub: &'a Hub) -> Soon<'a, Result<Vec<Market>, String>> {
        Box::pin(markets(hub, MarketKind::Perp))
    }

    fn usdc_perps<'a>(&'a self, hub: &'a Hub) -> Option<Soon<'a, Result<Vec<Market>, String>>> {
        Some(Box::pin(markets(hub, MarketKind::Usdc)))
    }

    fn spots<'a>(&'a self, hub: &'a Hub) -> Soon<'a, Result<Vec<Market>, String>> {
        Box::pin(markets(hub, MarketKind::Spot))
    }

    /// A topic is three fields, sent as they are here.
    fn topics(&self, m: &Market, ladder: bool) -> Vec<(usize, String)> {
        let of = |topic: &str| (0, Row::default().text("instType", category(kind_of(&m.coin)).1).text("topic", topic).text("symbol", &m.symbol).end());
        if ladder { vec![of("ticker"), of("books50")] } else { vec![of("ticker")] }
    }

    fn heard(&self, hub: &Hub, _feed: usize, m: &Json) {
        let arg = at(m, "arg");
        let Some(on) = hub.markets.borrow().symbol(at(arg, "symbol").text(), at(arg, "instType").text() == "spot").cloned() else { return };
        let Some(d) = at(m, "data").list().first() else { return };
        match at(arg, "topic").text() {
            "ticker" => {
                hub.quote(&on, num(d, "bid1Price"), num(d, "ask1Price"));
                hub.mark(&on, num(d, "markPrice"));
            }
            "books50" => hub.book(&on, at(d, "b").list(), at(d, "a").list(), at(m, "action").text() == "snapshot"),
            _ => {}
        }
    }

    fn gone(&self, hub: &Hub, _feed: usize) {
        hub.forget(false);
        hub.forget(true);
    }

    fn best<'a>(&'a self, hub: &'a Hub, m: Rc<Market>) -> Soon<'a, Result<Best, String>> {
        Box::pin(async move {
            let text = hub.read(format!("/api/v3/market/tickers?{}", of(&m).end())).await?;
            let list = listed(&text)?;
            let t = list.first().unwrap_or(&Json::Null);
            Ok(Best { bid: num(t, "bid1Price"), ask: num(t, "ask1Price") })
        })
    }

    fn candles<'a>(&'a self, hub: &'a Hub, m: Rc<Market>, tf: String, count: usize) -> Soon<'a, Result<Vec<Candle>, String>> {
        Box::pin(async move {
            if !matches!(tf.as_str(), "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d") {
                return Ok(Vec::new());
            }
            let every = tf.replace('h', "H").replace('d', "D");
            let q = of(&m).with("interval", &every).with("limit", &count.min(1000).to_string()).end();
            let text = hub.read(format!("/api/v3/market/candles?{q}")).await?;
            Ok(listed(&text)?
                .iter()
                .map(|r| {
                    let v = |i: usize| r.list().get(i).map_or(0.0, Json::num);
                    Candle { t: v(0), o: v(1), h: v(2), l: v(3), c: v(4), usd: v(6) }
                })
                .collect())
        })
    }

    fn login_refusal(&self, code: f64, said: &str, _spot: bool) -> String {
        words::login(&crate::figures::print(code), said)
    }

    fn desk(&self) -> Box<dyn Desk> {
        Box::new(desk::BitgetDesk::default())
    }

    #[cfg(feature = "checks")]
    fn listing(&self, text: &str, spot: bool) -> Vec<Market> {
        listed(text).unwrap_or_default().iter().filter_map(|i| market(i, spot)).collect()
    }
}
