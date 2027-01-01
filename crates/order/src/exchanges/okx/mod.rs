// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! OKX, over its v5 API: an account's USDT perpetual swaps and its spot, one
//! wallet under both. Swaps are counted in contracts there: a size is coins
//! everywhere in tradoor, and contracts only on its way out and in. This is
//! its public side; an account's is in `desk.rs`.

mod algos;
mod desk;
mod words;

use crate::cell::Cell;
use std::rc::Rc;

use crate::account::Desk;
use crate::figures::{or, print, round_to};
use crate::grid::{decimals, Grid};
use crate::hub::{Exchange, Hub};
use crate::json::{at, num, Json, Query};
use crate::kinds::{spot_pair, Candle, Market};
use crate::price::Best;
use crate::run::Soon;
use words::refusal;

pub struct Okx;

/// OKX lists three hundred candles at a time, and no more than so many are asked for.
const PAGE: usize = 300;
const CANDLES: usize = 1000;

/// What an answer lists, or its refusal in words.
fn listed(text: &str) -> Result<Vec<Json<'_>>, String> {
    let Some(m) = Json::read(text) else { return Err("OKX answered what is no answer".into()) };
    let code = at(&m, "code").text();
    if code != "0" {
        return Err(refusal(code, at(&m, "msg").text()));
    }
    Ok(at(&m, "data").list().to_vec())
}

fn market(s: &Json, spot: bool) -> Option<Market> {
    let text = |k: &str| at(s, k).text();
    let ours = if spot { text("quoteCcy") == "USDT" } else { text("settleCcy") == "USDT" && text("ctType") == "linear" };
    if text("state") != "live" || !ours {
        return None;
    }
    let lot = if spot { 1.0 } else { num(s, "ctVal") * or(num(s, "ctMult"), 1.0) };
    let (tick, step) = (num(s, "tickSz"), round_to(num(s, "lotSz") * lot, 12));
    // Orders on its socket name a market by its number.
    let number = num(s, "instIdCode");
    if !(tick > 0.0 && step > 0.0 && number > 0.0) {
        return None;
    }
    let symbol = text("instId");
    let base = symbol.split('-').next().unwrap_or(symbol);
    Some(Market {
        coin: if spot { spot_pair(base) } else { base.into() },
        symbol: symbol.into(),
        number: number as u32,
        grid: Grid {
            tick,
            step,
            px_decimals: decimals(tick),
            figures: 0,
            sz_decimals: decimals(step),
            lot,
            digits: decimals(num(s, "lotSz")),
            min_qty: round_to(num(s, "minSz") * lot, 12),
            // It has no smallest worth, only a smallest size.
            min_usd: 0.0,
        },
        max_leverage: Cell::new(if spot { 1.0 } else { or(num(s, "lever"), 1.0) }),
        // A limit at the market is brought inside OKX's band by OKX (`pxAmendType`).
        band: 0.0,
    })
}

fn markets(text: &str, spot: bool) -> Result<Vec<Market>, String> {
    Ok(listed(text)?.iter().filter_map(|s| market(s, spot)).collect())
}

fn of(m: &Market) -> Query {
    Query::default().with("instId", &m.symbol)
}

impl Exchange for Okx {
    fn id(&self) -> &'static str {
        "okx"
    }

    fn name(&self) -> &'static str {
        "OKX"
    }

    /// One, for the perpetuals and for spot.
    fn feeds(&self) -> usize {
        1
    }

    fn perps<'a>(&'a self, hub: &'a Hub) -> Soon<'a, Result<Vec<Market>, String>> {
        Box::pin(async { markets(&hub.read("/api/v5/public/instruments?instType=SWAP".into()).await?, false) })
    }

    fn spots<'a>(&'a self, hub: &'a Hub) -> Soon<'a, Result<Vec<Market>, String>> {
        Box::pin(async { markets(&hub.read("/api/v5/public/instruments?instType=SPOT".into()).await?, true) })
    }

    fn topics(&self, m: &Market, ladder: bool) -> Vec<(usize, String)> {
        let mut out = vec!["tickers"];
        if !m.spot() {
            out.push("mark-price");
        }
        if ladder {
            out.push("books");
        }
        out.into_iter().map(|c| (0, format!("{c} {}", m.symbol))).collect()
    }

    fn heard(&self, hub: &Hub, _feed: usize, m: &Json) {
        let arg = at(m, "arg");
        let on = {
            let ms = hub.markets.borrow();
            let symbol = at(arg, "instId").text();
            ms.symbol(symbol, false).or_else(|| ms.symbol(symbol, true)).cloned()
        };
        let (Some(on), Some(d)) = (on, at(m, "data").list().first()) else { return };
        match at(arg, "channel").text() {
            "tickers" => hub.quote(&on, num(d, "bidPx"), num(d, "askPx")),
            "mark-price" => hub.mark(&on, num(d, "markPx")),
            "books" => hub.book(&on, at(d, "bids").list(), at(d, "asks").list(), at(m, "action").text() == "snapshot"),
            _ => {}
        }
    }

    fn gone(&self, hub: &Hub, _feed: usize) {
        hub.forget(false);
        hub.forget(true);
    }

    fn best<'a>(&'a self, hub: &'a Hub, m: Rc<Market>) -> Soon<'a, Result<Best, String>> {
        Box::pin(async move {
            let text = hub.read(format!("/api/v5/market/ticker?{}", of(&m).end())).await?;
            let list = listed(&text)?;
            let t = list.first().unwrap_or(&Json::Null);
            Ok(Best { bid: num(t, "bidPx"), ask: num(t, "askPx") })
        })
    }

    fn candles<'a>(&'a self, hub: &'a Hub, m: Rc<Market>, tf: String, count: usize) -> Soon<'a, Result<Vec<Candle>, String>> {
        Box::pin(async move {
            let every = match tf.as_str() {
                "1m" | "5m" | "15m" | "30m" => tf.as_str(),
                "1h" => "1H",
                "4h" => "4H",
                "1d" => "1Dutc",
                _ => return Ok(Vec::new()),
            };
            let mut out: Vec<Candle> = Vec::new();
            // Back from the newest.
            while out.len() < count.min(CANDLES) {
                let from = out.last().map_or(String::new(), |c| print(c.t));
                let q = of(&m).with("bar", every).with("limit", &PAGE.to_string()).with("after", &from).end();
                let text = hub.read(format!("/api/v5/market/candles?{q}")).await?;
                let rows = listed(&text)?;
                out.extend(rows.iter().map(|r| {
                    let v = |i: usize| r.list().get(i).map_or(0.0, Json::num);
                    Candle { t: v(0), o: v(1), h: v(2), l: v(3), c: v(4), usd: v(7) }
                }));
                if rows.len() < PAGE {
                    break;
                }
            }
            out.truncate(count);
            Ok(out)
        })
    }

    fn login_refusal(&self, code: f64, said: &str, _spot: bool) -> String {
        refusal(&print(code), said)
    }

    fn desk(&self) -> Box<dyn Desk> {
        Box::new(desk::OkxDesk::default())
    }

    #[cfg(feature = "checks")]
    fn listing(&self, text: &str, spot: bool) -> Vec<Market> {
        markets(text, spot).unwrap_or_default()
    }
}
