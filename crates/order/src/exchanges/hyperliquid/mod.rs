// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Hyperliquid: perpetuals priced in USDC. One line carries all of it: prices,
//! each account's news, which anyone may read, and what is asked. This is its
//! public side; an account's is in `desk.rs`, how an order is written in
//! `wire.rs`.

mod desk;
mod wire;
mod words;

use crate::cell::Cell;
use std::rc::Rc;

use crate::account::Desk;
use crate::figures::most;
use crate::grid::Grid;
use crate::hub::{Exchange, Hub};
use crate::json::{at, num, Json, Row};
use crate::kinds::{Candle, Market, Name};
use crate::price::Best;
use crate::run::{Run, Soon};

pub struct Hyperliquid;

/// Something read: everything there is by its `type`, in a body.
async fn info(hub: &Hub, what: &str, more: Row) -> Result<String, String> {
    hub.posted("/info".into(), Row::default().text("type", what).with(more).end()).await
}

/// What was read, out of the wrapping it has over the line; bare, as HTTP gives it.
fn read<'j, 'a>(j: &'j Json<'a>) -> Result<&'j Json<'a>, String> {
    let r = at(at(j, "data"), "response");
    match at(r, "type").text() {
        "info" => Ok(at(at(r, "payload"), "data")),
        "error" => Err(words::refused(at(r, "payload").text())),
        _ => Ok(j),
    }
}

/// Whether a name in an account's lists is a perpetual tradoor trades there: beside them are its spot's (`@107`,
/// `PURR/USDC`) and the other dexes' (`xyz:TSLA`).
fn is_perp(coin: &str) -> bool {
    !coin.is_empty() && !coin.starts_with('@') && !coin.contains(['/', ':'])
}

/// The perpetuals, each with its place in the list: its number, a delisted one's place kept.
fn markets(meta: &Json) -> Vec<Market> {
    let of = |(number, u): (usize, &Json)| {
        if at(u, "isDelisted").yes() {
            return None;
        }
        let sz_decimals = num(u, "szDecimals") as i32;
        let px_decimals = (6 - sz_decimals).max(0);
        let unit = |d: i32| 1.0 / 10f64.powi(d);
        let grid = Grid { tick: unit(px_decimals), step: unit(sz_decimals), px_decimals, figures: 5, sz_decimals, lot: 1.0, digits: sz_decimals, min_qty: unit(sz_decimals), min_usd: 10.0 };
        let name: Name = at(u, "name").text().into();
        Some(Market { coin: name.clone(), symbol: name, number: number as u32, grid, max_leverage: Cell::new(most(1.0, num(u, "maxLeverage"))), band: 0.0 })
    };
    at(meta, "universe").list().iter().enumerate().filter_map(of).collect()
}

/// The best of a side of its book; none where it is empty.
fn top(side: &Json) -> f64 {
    side.list().first().map_or(0.0, |l| num(l, "px"))
}

impl Exchange for Hyperliquid {
    fn id(&self) -> &'static str {
        "hyperliquid"
    }

    fn name(&self) -> &'static str {
        "Hyperliquid"
    }

    fn feeds(&self) -> usize {
        1
    }

    fn perps<'a>(&'a self, hub: &'a Hub) -> Soon<'a, Result<Vec<Market>, String>> {
        Box::pin(async {
            let text = info(hub, "meta", Row::default()).await?;
            Ok(markets(read(&Json::read(&text).unwrap_or(Json::Null))?))
        })
    }

    /// Its spot is not traded here.
    fn spots<'a>(&'a self, _hub: &'a Hub) -> Soon<'a, Result<Vec<Market>, String>> {
        Box::pin(async { Ok(Vec::new()) })
    }

    /// A topic is the subscription itself.
    fn topics(&self, m: &Market, ladder: bool) -> Vec<(usize, String)> {
        let of = |what: &str| (0, Row::default().text("type", what).text("coin", &m.coin).end());
        let mut out = vec![of("bbo"), of("activeAssetCtx")];
        if ladder {
            out.push(of("l2Book"));
        }
        out
    }

    fn account_topics(&self, user: &str, tickets: &[Name]) -> Vec<(usize, String)> {
        if user.is_empty() {
            return Vec::new();
        }
        let of = |what: &str| Row::default().text("type", what).text("user", user);
        let mut out = vec![of("clearinghouseState"), of("spotState"), of("openOrders"), of("orderUpdates"), of("userFills").yes("aggregateByTime", true)];
        out.extend(tickets.iter().map(|c| of("activeAssetData").text("coin", c)));
        out.into_iter().map(|row| (0, row.end())).collect()
    }

    fn tells_late(&self) -> bool {
        true
    }

    /// Sixteen bytes, the first two tradoor's; the third says whether the order is at the market.
    fn own_id(&self, run: &Run, market: bool) -> Option<Name> {
        let mut b: Vec<u8> = (0..4).flat_map(|_| run.chance().to_be_bytes()).collect();
        (b[0], b[1]) = (0x7d, 0x0a);
        b[2] = if market { 0x4d } else if b[2] == 0x4d { 0 } else { b[2] };
        Some(b.iter().fold(String::from("0x"), |s, b| s + &format!("{b:02x}")).into())
    }

    fn heard(&self, hub: &Hub, _feed: usize, m: &Json) {
        let d = at(m, "data");
        let on = || hub.markets.borrow().symbol(at(d, "coin").text(), false).cloned();
        match at(m, "channel").text() {
            "bbo" => {
                let Some(on) = on() else { return };
                match at(d, "bbo").list() {
                    [bid, ask] if num(bid, "px") > 0.0 && num(ask, "px") > 0.0 => hub.quote(&on, num(bid, "px"), num(ask, "px")),
                    _ => hub.unpriced(&on),
                }
            }
            "activeAssetCtx" => {
                if let Some(on) = on() {
                    hub.mark(&on, num(at(d, "ctx"), "markPx"));
                }
            }
            "l2Book" => {
                if let (Some(on), [bids, asks]) = (on(), at(d, "levels").list()) {
                    hub.book(&on, bids.list(), asks.list(), true);
                }
            }
            // Whose they are is not said: each account knows its own.
            "orderUpdates" => hub.each(|a| a.desk.heard(a, 0, m)),
            "clearinghouseState" | "spotState" | "openOrders" | "userFills" | "activeAssetData" => {
                let user = at(d, "user").text();
                hub.each(|a| {
                    if a.user.eq_ignore_ascii_case(user) {
                        a.desk.heard(a, 0, m);
                    }
                });
            }
            _ => {}
        }
    }

    fn best<'a>(&'a self, hub: &'a Hub, m: Rc<Market>) -> Soon<'a, Result<Best, String>> {
        Box::pin(async move {
            let text = info(hub, "l2Book", Row::default().text("coin", &m.coin)).await?;
            let j = Json::read(&text).unwrap_or(Json::Null);
            let [bids, asks] = at(read(&j)?, "levels").list() else { return Err(format!("No price for {}", m.coin)) };
            Ok(Best { bid: top(bids), ask: top(asks) })
        })
    }

    fn candles<'a>(&'a self, hub: &'a Hub, m: Rc<Market>, tf: String, count: usize) -> Soon<'a, Result<Vec<Candle>, String>> {
        Box::pin(async move {
            let every = match tf.as_str() {
                "1m" => 1.0,
                "5m" => 5.0,
                "15m" => 15.0,
                "30m" => 30.0,
                "1h" => 60.0,
                "4h" => 240.0,
                "1d" => 1440.0,
                _ => return Ok(Vec::new()),
            } * 60_000.0;
            let now = hub.run.now().floor();
            let req = Row::default().text("coin", &m.coin).text("interval", &tf).num("startTime", now - every * (count as f64 + 1.0)).num("endTime", now);
            let text = info(hub, "candleSnapshot", Row::default().raw("req", &req.end())).await?;
            let j = Json::read(&text).unwrap_or(Json::Null);
            let one = |k: &Json| Candle { t: num(k, "t"), o: num(k, "o"), h: num(k, "h"), l: num(k, "l"), c: num(k, "c"), usd: num(k, "v") * num(k, "c") };
            Ok(read(&j)?.list().iter().map(one).collect())
        })
    }

    /// Nothing logs in there.
    fn login_refusal(&self, _code: f64, said: &str, _spot: bool) -> String {
        said.into()
    }

    fn desk(&self) -> Box<dyn Desk> {
        Box::new(desk::HlDesk::default())
    }

    #[cfg(feature = "checks")]
    fn listing(&self, text: &str, _spot: bool) -> Vec<Market> {
        markets(&Json::read(text).unwrap_or(Json::Null))
    }
}
