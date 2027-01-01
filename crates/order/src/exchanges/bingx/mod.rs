// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! BingX: its perpetuals priced in USDT and in USDC, on the real exchange and
//! on its demo; and its spot, a wallet apart, with the same key. This is its
//! public side; an account's perpetuals are in `desk.rs`, its spot wallet in
//! `spot.rs`, how both ask in `api.rs`, an order moved in `moves.rs`.
//!
//! It takes orders over REST alone, and changes none: one moved is cancelled
//! and placed again in one request, under a new id, and stays the same order
//! here.

mod api;
mod desk;
mod moves;
mod spot;
mod words;

use crate::cell::{Cell, RefCell};
use std::rc::Rc;

use crate::account::Desk;
use crate::figures::{least, most, or, print};
use crate::grid::{decimals, Grid};
use crate::hub::{Exchange, Hub};
use crate::json::{at, num, Json, Query};
use crate::kinds::{spot_pair, usdc_perp, Candle, Market};
use crate::map::Map;
use crate::price::Best;
use crate::run::Soon;
use api::{data_of, yes};

/// Until an account is told a coin's own: BingX says it to nobody else.
const MOST_LEVERAGE: f64 = 150.0;
/// What spot coins are worth is asked once a minute at most.
const PRICED_MS: f64 = 60_000.0;

/// What one of each coin is worth on spot, and when that was asked: every account's.
#[derive(Default)]
struct Worths {
    asked: Cell<f64>,
    of: RefCell<Map<f64>>,
}

#[derive(Clone, Default)]
pub struct Bingx(Rc<Worths>);

/// Its demo trades made-up dollars, on the perpetuals alone.
fn demo(hub: &Hub) -> bool {
    hub.network == "testnet"
}

/// A public answer's data, or its refusal in words.
fn data<'a>(hub: &Hub, text: &'a str) -> Result<Json<'a>, String> {
    let Some(m) = Json::read(text) else { return Err("BingX answered what is no answer".into()) };
    match at(&m, "code").text() {
        "" | "0" => Ok(data_of(m)),
        _ => Err(words::refused(hub.run.now(), &m)),
    }
}

/// The perpetuals that take orders over the API. Its stocks, metals and currencies go by BingX's own long names
/// (`NCSKTSLA2USD`), never by a ticker that a coin may have too.
fn perp(c: &Json) -> Option<Market> {
    let (symbol, currency) = (at(c, "symbol").text(), at(c, "currency").text());
    if !matches!(currency, "USDT" | "USDC") || num(c, "status") != 1.0 || !yes(at(c, "apiStateOpen")) {
        return None;
    }
    let base = symbol.strip_suffix(currency)?.strip_suffix('-')?;
    let (sz_decimals, px_decimals) = (num(c, "quantityPrecision") as i32, num(c, "pricePrecision") as i32);
    let unit = |d: i32| 1.0 / 10f64.powi(d);
    let grid = Grid { tick: unit(px_decimals), step: unit(sz_decimals), px_decimals, figures: 0, sz_decimals, lot: 1.0, digits: sz_decimals, min_qty: num(c, "tradeMinQuantity"), min_usd: or(num(c, "tradeMinUSDT"), 2.0) };
    Some(Market { coin: if currency == "USDC" { usdc_perp(base) } else { base.into() }, symbol: symbol.into(), number: 0, grid, max_leverage: Cell::new(MOST_LEVERAGE), band: 0.0 })
}

fn pair(s: &Json) -> Option<Market> {
    let (symbol, tick, step) = (at(s, "symbol").text(), num(s, "tickSize"), num(s, "stepSize"));
    let base = symbol.strip_suffix("-USDT")?;
    if num(s, "status") != 1.0 || !yes(at(s, "apiStateBuy")) || !yes(at(s, "apiStateSell")) || !(tick > 0.0 && step > 0.0) {
        return None;
    }
    let sz_decimals = decimals(step);
    let grid = Grid { tick, step, px_decimals: decimals(tick), figures: 0, sz_decimals, lot: 1.0, digits: sz_decimals, min_qty: num(s, "minQty"), min_usd: or(num(s, "minNotional"), 1.0) };
    Some(Market { coin: spot_pair(base), symbol: symbol.into(), number: 0, grid, max_leverage: Cell::new(1.0), band: 0.0 })
}

fn markets(hub: &Hub, text: &str, spot: bool) -> Result<Vec<Market>, String> {
    let d = data(hub, text)?;
    Ok(if spot { at(&d, "symbols").list().iter().filter_map(pair).collect() } else { d.list().iter().filter_map(perp).collect() })
}

/// tradoor's server keeps an answer it carried for two seconds: a price is asked for by the moment, so never an old one.
fn of(hub: &Hub, m: &Market) -> Query {
    Query::default().with("symbol", &m.symbol).with("timestamp", &print(hub.run.now()))
}

impl Bingx {
    /// What one of each coin is worth, where that is not known from a moment ago.
    async fn price(&self, hub: &Hub) {
        let now = hub.run.now();
        if now - self.0.asked.get() <= PRICED_MS {
            return;
        }
        self.0.asked.set(now);
        let text = hub.read("/openApi/spot/v2/ticker/price".into()).await;
        let Ok(list) = text.as_deref().map_err(|e| e.clone()).and_then(|t| data(hub, t)) else { return self.0.asked.set(0.0) };
        let mut of = self.0.of.borrow_mut();
        for t in list.list() {
            let symbol = at(t, "symbol").text();
            let price = at(t, "price");
            let last = if *price == Json::Null { at(t, "trades").list().first().map_or(0.0, |t| num(t, "price")) } else { price.num() };
            of.set(&symbol.strip_suffix("-USDT").unwrap_or(symbol).into(), last);
        }
    }
}

impl Exchange for Bingx {
    fn id(&self) -> &'static str {
        "bingx"
    }

    fn name(&self) -> &'static str {
        "BingX"
    }

    fn feeds(&self) -> usize {
        2
    }

    fn perps<'a>(&'a self, hub: &'a Hub) -> Soon<'a, Result<Vec<Market>, String>> {
        Box::pin(async { markets(hub, &hub.read("/openApi/swap/v2/quote/contracts".into()).await?, false) })
    }

    fn spots<'a>(&'a self, hub: &'a Hub) -> Soon<'a, Result<Vec<Market>, String>> {
        Box::pin(async {
            if demo(hub) {
                return Ok(Vec::new());
            }
            markets(hub, &hub.read("/openApi/spot/v1/common/symbols".into()).await?, true)
        })
    }

    /// The book gives the best prices too: five times a second, where BingX's own ticker of them comes twice (2026-12-24),
    /// and the demo has none.
    fn topics(&self, m: &Market, ladder: bool) -> Vec<(usize, String)> {
        let depth = format!("{}@depth{}", m.symbol, if ladder { 50 } else { 5 });
        if m.spot() { vec![(1, depth)] } else { vec![(0, depth + "@200ms"), (0, format!("{}@markPrice", m.symbol))] }
    }

    fn heard(&self, hub: &Hub, feed: usize, m: &Json) {
        let mut topic = at(m, "dataType").text().split('@');
        let (symbol, what) = (topic.next().unwrap_or(""), topic.next().unwrap_or(""));
        let d = at(m, "data");
        if *d == Json::Null {
            return;
        }
        let Some(on) = hub.markets.borrow().symbol(symbol, feed == 1).cloned() else { return };
        if what == "markPrice" {
            return hub.mark(&on, num(d, "p"));
        }
        if !what.starts_with("depth") {
            return;
        }
        let (bids, asks) = (at(d, "bids").list(), at(d, "asks").list());
        let price = |l: &Json| l.list().first().map_or(0.0, Json::num);
        // Spot lists its asks from the highest down.
        hub.quote(&on, bids.iter().map(price).fold(0.0, most), asks.iter().map(price).reduce(least).unwrap_or(0.0));
        if what == "depth50" {
            hub.book(&on, bids, asks, true);
        }
    }

    fn best<'a>(&'a self, hub: &'a Hub, m: Rc<Market>) -> Soon<'a, Result<Best, String>> {
        Box::pin(async move {
            let path = if m.spot() { "spot/v1/ticker" } else { "swap/v2/quote" };
            let text = hub.read(format!("/openApi/{path}/bookTicker?{}", of(hub, &m).end())).await?;
            let d = data(hub, &text)?;
            if m.spot() {
                let t = d.list().first().unwrap_or(&Json::Null);
                return Ok(Best { bid: num(t, "bidPrice"), ask: num(t, "askPrice") });
            }
            let t = at(&d, "book_ticker");
            Ok(Best { bid: num(t, "bid_price"), ask: num(t, "ask_price") })
        })
    }

    fn candles<'a>(&'a self, hub: &'a Hub, m: Rc<Market>, tf: String, count: usize) -> Soon<'a, Result<Vec<Candle>, String>> {
        Box::pin(async move {
            if !matches!(tf.as_str(), "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d") {
                return Ok(Vec::new());
            }
            let path = if m.spot() { "spot/v2/market/kline" } else { "swap/v3/quote/klines" };
            let q = Query::default().with("symbol", &m.symbol).with("interval", &tf).with("limit", &count.min(1000).to_string());
            let text = hub.read(format!("/openApi/{path}?{}", q.end())).await?;
            Ok(data(hub, &text)?
                .list()
                .iter()
                .map(|r| {
                    if m.spot() {
                        let v = |i: usize| r.list().get(i).map_or(0.0, Json::num);
                        return Candle { t: v(0), o: v(1), h: v(2), l: v(3), c: v(4), usd: v(7) };
                    }
                    let c = num(r, "close");
                    Candle { t: num(r, "time"), o: num(r, "open"), h: num(r, "high"), l: num(r, "low"), c, usd: num(r, "volume") * c }
                })
                .collect())
        })
    }

    fn login_refusal(&self, code: f64, said: &str, _spot: bool) -> String {
        words::login(&print(code), said)
    }

    fn desk(&self) -> Box<dyn Desk> {
        Box::new(desk::BingxDesk::new(self.clone()))
    }

    #[cfg(feature = "checks")]
    fn listing(&self, text: &str, spot: bool) -> Vec<Market> {
        let Some(m) = Json::read(text) else { return Vec::new() };
        let d = data_of(m);
        if spot { at(&d, "symbols").list().iter().filter_map(pair).collect() } else { d.list().iter().filter_map(perp).collect() }
    }
}
