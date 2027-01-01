// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Gate, over its v4 API: the perpetuals priced in USDT, and spot. The two are
//! apart there, each with its own sockets, routes and money. This is its public
//! side; an account's is in `desk.rs`, its TP / SL and stops in `waits.rs`.
//!
//! A perpetual's sizes are whole contracts on Gate (BTC's is 0.0001 BTC):
//! tradoor speaks in coins, and `Grid::lot` turns them.

mod desk;
mod waits;
mod words;

use crate::cell::{Cell, RefCell};
use std::rc::Rc;

use crate::account::Desk;
use crate::figures::{most, or};
use crate::grid::{decimals, Grid};
use crate::hub::{Exchange, Hub};
use crate::json::{at, num, Json, Query};
use crate::kinds::{spot_pair, Candle, Market};
use crate::map::Map;
use crate::price::Best;
use crate::run::Soon;

const PERPS: &str = "/api/v4/futures/usdt";
const SPOT: &str = "/api/v4/spot";
/// The most slippage a market takes that names none: the lowest there is (2026-12-27).
const SLIP: f64 = 0.01;

/// The most slippage Gate takes on a market order, by market: 0.01 on BTC, up to 0.05 on others.
type Slips = Rc<RefCell<Map<f64>>>;

#[derive(Default)]
pub struct Gate {
    slips: Slips,
}

fn perp(c: &Json) -> Option<(Market, f64)> {
    let (name, q) = (at(c, "name").text(), num(c, "quanto_multiplier"));
    if at(c, "status").text() != "trading" || at(c, "in_delisting").yes() || !(q > 0.0) {
        return None;
    }
    let (tick, least) = (or(num(c, "order_price_round"), 0.01), most(1.0, num(c, "order_size_min")));
    let grid = Grid { tick, step: q, px_decimals: decimals(tick), figures: 0, sz_decimals: decimals(q), lot: q, digits: 0, min_qty: least * q, min_usd: least * q * num(c, "mark_price") };
    let m = Market { coin: name.strip_suffix("_USDT")?.into(), symbol: name.into(), number: 0, grid, max_leverage: Cell::new(or(num(c, "leverage_max"), 1.0)), band: 0.0 };
    Some((m, or(num(c, "market_order_slip_ratio"), SLIP)))
}

fn pair(c: &Json) -> Option<Market> {
    if at(c, "quote").text() != "USDT" || at(c, "trade_status").text() != "tradable" {
        return None;
    }
    let (px_decimals, sz_decimals) = (num(c, "precision") as i32, num(c, "amount_precision") as i32);
    let unit = |d: i32| 1.0 / 10f64.powi(d);
    let grid = Grid { tick: unit(px_decimals), step: unit(sz_decimals), px_decimals, figures: 0, sz_decimals, lot: 1.0, digits: sz_decimals, min_qty: num(c, "min_base_amount"), min_usd: or(num(c, "min_quote_amount"), 1.0) };
    Some(Market { coin: spot_pair(at(c, "base").text()), symbol: at(c, "id").text().into(), number: 0, grid, max_leverage: Cell::new(1.0), band: 0.0 })
}

impl Gate {
    fn listed(&self, text: &str, spot: bool) -> Vec<Market> {
        let Some(list) = Json::read(text) else { return Vec::new() };
        if spot {
            return list.list().iter().filter_map(pair).collect();
        }
        let of = |(m, slip): (Market, f64)| {
            self.slips.borrow_mut().set(&m.symbol, slip);
            m
        };
        list.list().iter().filter_map(perp).map(of).collect()
    }
}

/// A market's name among the parameters, as the perpetuals and spot each want it.
fn of(m: &Market) -> Query {
    Query::default().with(if m.spot() { "currency_pair" } else { "contract" }, &m.symbol)
}

fn base(m: &Market) -> &'static str {
    if m.spot() { SPOT } else { PERPS }
}

impl Exchange for Gate {
    fn id(&self) -> &'static str {
        "gate"
    }

    fn name(&self) -> &'static str {
        "Gate"
    }

    /// It takes a name of one's own only with this before it.
    fn prefix(&self) -> &'static str {
        "t-"
    }

    /// The perpetuals', and spot's.
    fn feeds(&self) -> usize {
        2
    }

    fn perps<'a>(&'a self, hub: &'a Hub) -> Soon<'a, Result<Vec<Market>, String>> {
        Box::pin(async { Ok(self.listed(&hub.read(format!("{PERPS}/contracts")).await?, false)) })
    }

    fn spots<'a>(&'a self, hub: &'a Hub) -> Soon<'a, Result<Vec<Market>, String>> {
        Box::pin(async { Ok(self.listed(&hub.read(format!("{SPOT}/currency_pairs")).await?, true)) })
    }

    /// A topic is its channel and its market: the host words the rest.
    fn topics(&self, m: &Market, ladder: bool) -> Vec<(usize, String)> {
        let (feed, kind) = if m.spot() { (1, "spot") } else { (0, "futures") };
        let of = |channel: &str| (feed, format!("{kind}.{channel} {}", m.symbol));
        if ladder { vec![of("book_ticker"), of("order_book")] } else { vec![of("book_ticker")] }
    }

    fn heard(&self, hub: &Hub, feed: usize, m: &Json) {
        let r = at(m, "result");
        // The perpetuals' book names its market in full.
        let name = r.get("s").or(r.get("contract")).map_or("", Json::text);
        let Some(on) = hub.markets.borrow().symbol(name, feed == 1).cloned() else { return };
        match (at(m, "channel").text(), at(m, "event").text()) {
            ("futures.book_ticker" | "spot.book_ticker", "update") => hub.quote(&on, num(r, "b"), num(r, "a")),
            // Whole each time.
            ("futures.order_book", "all") | ("spot.order_book", "update") => hub.book(&on, at(r, "bids").list(), at(r, "asks").list(), true),
            _ => {}
        }
    }

    fn best<'a>(&'a self, hub: &'a Hub, m: Rc<Market>) -> Soon<'a, Result<Best, String>> {
        Box::pin(async move {
            let text = hub.read(format!("{}/tickers?{}", base(&m), of(&m).end())).await?;
            let list = Json::read(&text).unwrap_or(Json::Null);
            let t = list.list().first().unwrap_or(&Json::Null);
            Ok(Best { bid: num(t, "highest_bid"), ask: num(t, "lowest_ask") })
        })
    }

    fn candles<'a>(&'a self, hub: &'a Hub, m: Rc<Market>, tf: String, count: usize) -> Soon<'a, Result<Vec<Candle>, String>> {
        Box::pin(async move {
            if !matches!(tf.as_str(), "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d") {
                return Ok(Vec::new());
            }
            let q = of(&m).with("interval", &tf).with("limit", &count.min(1000).to_string()).end();
            let text = hub.read(format!("{}/candlesticks?{q}", base(&m))).await?;
            let spot = m.spot();
            let one = |r: &Json| {
                let v = |i: usize| r.list().get(i).map_or(0.0, Json::num);
                if spot {
                    // Its start, the volume in USDT, then close, high, low and open.
                    return Candle { t: v(0) * 1000.0, o: v(5), h: v(3), l: v(4), c: v(2), usd: v(1) };
                }
                Candle { t: num(r, "t") * 1000.0, o: num(r, "o"), h: num(r, "h"), l: num(r, "l"), c: num(r, "c"), usd: num(r, "sum") }
            };
            Ok(Json::read(&text).unwrap_or(Json::Null).list().iter().map(one).collect())
        })
    }

    fn login_refusal(&self, _code: f64, said: &str, _spot: bool) -> String {
        words::login(said)
    }

    fn desk(&self) -> Box<dyn Desk> {
        Box::new(desk::GateDesk::new(self.slips.clone()))
    }

    #[cfg(feature = "checks")]
    fn listing(&self, text: &str, spot: bool) -> Vec<Market> {
        self.listed(text, spot)
    }
}
