// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Aggregated open interest: one coin's open interest on every venue that
//! lists it, summed, in coins.
//!
//! Only some exchanges publish an open interest history, and none of them for
//! long — Deribit, Hyperliquid and BloFin publish none at all. So the server records
//! it: three times a minute it reads each venue's current figure and keeps one row
//! a minute, and where a venue does keep a five-minute history it backfills the
//! last month from it. A chart then asks for the sum over the venues it wants,
//! as candles of any step from a minute to an hour, and folds those into its
//! own bars.
//!
//! Everything is in coins of the chart's base, so venues quoting contracts or
//! dollars are converted here, and a `1000PEPE` chart counts thousands of PEPE
//! on every venue.

use tradoor_limits::Limited;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{Query, State};
use axum::Json;
use futures_util::future::join_all;
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::api::{ApiError, ApiResult, AppState};
use crate::archive::{Archive, OPEN_INTEREST};
use crate::liquidations::now_ms;

const MINUTE: i64 = 60_000;
const FIVE_MINUTES: i64 = 5 * MINUTE;
/// How often every venue is read: three times a minute, so each has its row.
const POLL: Duration = Duration::from_secs(20);
/// Longer than this and a venue is left out of the round, its last figure carried on.
const READ: Duration = Duration::from_secs(5);
/// Coins read side by side. With an exchange that hangs on every one of `MAX_COINS`
/// a round still ends well inside its minute.
const AT_ONCE: usize = 8;
/// Coins whose history is being filled, this and funding's and the long/short ratio's
/// together: every coin at once queued so deep at an exchange that the live figures,
/// which wait five seconds at most, were held back behind them.
pub(crate) static FILLING: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;
/// Rows a minute apart are kept a week, then only those on five minutes for
/// the month, then only those on the hour until archive.rs files them (past
/// KEEP_MS): the table stays five weeks deep, the files hold the rest.
pub(crate) const KEEP_MINUTES_MS: i64 = 7 * DAY;
pub(crate) const KEEP_MS: i64 = 35 * DAY;
pub(crate) const KEEP_HOURLY_MS: i64 = 400 * DAY;
/// Binance keeps thirty days; asking for the very edge of that is refused.
const BACKFILL_MS: i64 = 29 * 86_400_000;
/// A venue that does not list a coin is asked again after this long.
const UNLISTED_RETRY_MS: i64 = 10 * MINUTE;
/// Past this long without a reading, a venue's last figure no longer counts.
pub(crate) const STALE_MS: i64 = 2 * 3_600_000;
/// Coins a chart can start recording, beyond the configured ones.
const MAX_COINS: usize = 40;
/// Steps a chart may ask for; each divides the next, and an hour divides every bar.
pub(crate) const STEPS: [i64; 6] = [MINUTE, FIVE_MINUTES, 15 * MINUTE, 30 * MINUTE, 60 * MINUTE, DAY];
/// The most candles one request answers with.
pub(crate) const MAX_BUCKETS: i64 = 20_000;

// ---------------------------------------------------------------- venues

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum OiVenue {
    BinanceUsdt,
    BybitUsdt,
    OkxUsdt,
    Deribit,
    Hyperliquid,
    BinanceUsd,
    BybitUsd,
    OkxUsd,
    BlofinUsdt,
    BinanceUsdc,
    BybitUsdc,
    BitfinexUsdt,
    KrakenUsd,
    HtxUsdt,
    HtxUsd,
    GateUsdt,
    BitgetUsdt,
    BitgetUsdc,
    HyperliquidGold,
}

impl OiVenue {
    /// Every venue recorded, in the order of the columns of the metric files: a new one
    /// goes at the end.
    pub const ALL: [OiVenue; 19] = [Self::BinanceUsdt, Self::BinanceUsdc, Self::BybitUsdt, Self::BybitUsdc, Self::OkxUsdt, Self::Deribit, Self::Hyperliquid, Self::BlofinUsdt, Self::BitfinexUsdt, Self::KrakenUsd, Self::HtxUsdt, Self::BinanceUsd, Self::BybitUsd, Self::OkxUsd, Self::HtxUsd, Self::GateUsdt, Self::BitgetUsdt, Self::BitgetUsdc, Self::HyperliquidGold];

    /// Those a total is made of when none are named: the six big exchanges. The rest are
    /// recorded and can be asked for by name. The chart ticks the same ones at first
    /// (`OI_ALL` in web/src/engine/open-interest.ts), or it would say one figure and what
    /// reads the total (Frost Script's `oi`, the Values panel) another.
    pub const TOTAL: [OiVenue; 13] = [Self::BinanceUsdt, Self::BinanceUsdc, Self::BybitUsdt, Self::BybitUsdc, Self::OkxUsdt, Self::Hyperliquid, Self::BinanceUsd, Self::BybitUsd, Self::OkxUsd, Self::GateUsdt, Self::BitgetUsdt, Self::BitgetUsdc, Self::HyperliquidGold];

    /// How many times a position is in the figure stored. Hyperliquid's counts both its
    /// sides, and was stored so from the first day on: halved as it is read out, its past
    /// is right too.
    pub fn sides(self) -> f64 {
        if self == Self::Hyperliquid { 2.0 } else { 1.0 }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::BinanceUsdt => "binance-usdt",
            Self::BybitUsdt => "bybit-usdt",
            Self::OkxUsdt => "okx-usdt",
            Self::Deribit => "deribit-usd",
            Self::Hyperliquid => "hyperliquid-usd",
            Self::BinanceUsd => "binance-usd",
            Self::BybitUsd => "bybit-usd",
            Self::OkxUsd => "okx-usd",
            Self::BlofinUsdt => "blofin-usdt",
            Self::BinanceUsdc => "binance-usdc",
            Self::BybitUsdc => "bybit-usdc",
            Self::BitfinexUsdt => "bitfinex-usdt",
            Self::KrakenUsd => "kraken-usd",
            Self::HtxUsdt => "htx-usdt",
            Self::HtxUsd => "htx-usd",
            Self::GateUsdt => "gate-usdt",
            Self::BitgetUsdt => "bitget-usdt",
            Self::BitgetUsdc => "bitget-usdc",
            Self::HyperliquidGold => "hyperliquid-xyz",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::BinanceUsdt => "Binance USDT Perp",
            Self::BybitUsdt => "Bybit USDT Perp",
            Self::OkxUsdt => "OKX USDT Swap",
            Self::Deribit => "Deribit USD Perp",
            Self::Hyperliquid => "Hyperliquid USD Perp",
            Self::BinanceUsd => "Binance USD Perp",
            Self::BybitUsd => "Bybit USD Perp",
            Self::OkxUsd => "OKX USD Perp",
            Self::BlofinUsdt => "BloFin USDT Perp",
            Self::BinanceUsdc => "Binance USDC Perp",
            Self::BybitUsdc => "Bybit USDC Perp",
            Self::BitfinexUsdt => "Bitfinex USDT Perp",
            Self::KrakenUsd => "Kraken USD Perp",
            Self::HtxUsdt => "HTX USDT Perp",
            Self::HtxUsd => "HTX USD Perp",
            Self::GateUsdt => "Gate USDT Perp",
            Self::BitgetUsdt => "Bitget USDT Perp",
            Self::BitgetUsdc => "Bitget USDC Perp",
            Self::HyperliquidGold => "Hyperliquid trade.xyz Perp",
        }
    }

    pub fn parse(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|v| v.id() == id)
    }

    /// Whether the exchange keeps a five-minute history to backfill from.
    /// Binance's coin-margined history disagrees with its live figure by more
    /// than double, so it is recorded from now on only.
    pub fn has_history(self) -> bool {
        matches!(self, Self::BinanceUsdt | Self::BinanceUsdc | Self::BybitUsdt | Self::BybitUsdc | Self::OkxUsdt | Self::BybitUsd | Self::OkxUsd | Self::GateUsdt)
    }

    /// How far back the exchange keeps an HOURLY history, beyond its
    /// five-minute one: Bybit a year and more, Gate half a year (a day more is
    /// refused), OKX about seven weeks, Binance nothing past its thirty days.
    pub fn hourly_reach(self) -> Option<i64> {
        match self {
            Self::BybitUsdt | Self::BybitUsdc | Self::BybitUsd => Some(365 * DAY),
            Self::OkxUsdt | Self::OkxUsd => Some(55 * DAY),
            Self::GateUsdt => Some(179 * DAY),
            _ => None,
        }
    }
}

/// A coin as a chart names it, and the bare coin behind a multiplier:
/// `1000PEPE` is PEPE counted in thousands.
#[derive(Clone, Debug, PartialEq)]
pub struct Coin {
    pub name: String,
    pub bare: String,
    pub mult: f64,
}

impl Coin {
    pub fn parse(name: &str) -> Option<Self> {
        if name.is_empty() || name.len() > 20 || !name.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()) {
            return None;
        }
        let digits = name.bytes().take_while(u8::is_ascii_digit).count();
        let (prefix, rest) = name.split_at(digits);
        // Only a power of ten of a hundred and up is a multiplier: 1INCH is a coin.
        let mult = (prefix.len() >= 3 && prefix.starts_with('1') && prefix[1..].bytes().all(|b| b == b'0') && !rest.is_empty()).then(|| 10f64.powi(prefix.len() as i32 - 1));
        Some(match mult {
            Some(m) => Self { name: name.to_string(), bare: rest.to_string(), mult: m },
            None => Self { name: name.to_string(), bare: name.to_string(), mult: 1.0 },
        })
    }

    /// Hyperliquid spells a thousand-coin `kPEPE`.
    pub(crate) fn hyperliquid(&self) -> Option<String> {
        match self.mult {
            m if m == 1.0 => Some(self.bare.clone()),
            m if m == 1000.0 => Some(format!("k{}", self.bare)),
            _ => None,
        }
    }
}

pub(crate) const BINANCE: &str = "https://fapi.binance.com";
const BINANCE_COIN: &str = "https://dapi.binance.com";
pub(crate) const BYBIT: &str = "https://api.bybit.com";
pub(crate) const OKX: &str = "https://www.okx.com";
const BLOFIN: &str = "https://openapi.blofin.com";
const BITFINEX: &str = "https://api-pub.bitfinex.com";
const KRAKEN: &str = "https://futures.kraken.com";
const HTX: &str = "https://api.hbdm.com";
const GATE: &str = "https://api.gateio.ws/api/v4/futures/usdt";
/// Gate's contracts on something else of the same name: its CAT is Caterpillar's share,
/// its JD trades at twice Binance's price. Seen 2026-12-31, against every name both list.
const NOT_GATES: [&str; 2] = ["CAT", "JD"];
const BITGET: &str = "https://api.bitget.com/api/v2/mix/market";
/// Bitget's shares of a coin's name, by the same comparison on the same day: Caterpillar,
/// JD.com and ON Semiconductor. The coin CAT is its `1000CATUSDT`.
const NOT_BITGETS: [&str; 3] = ["CATUSDT", "JDUSDT", "ONUSDT"];
pub(crate) const DERIBIT: &str = "https://www.deribit.com";
pub(crate) const HYPERLIQUID: &str = "https://api.hyperliquid.xyz/info";

/// Numbers arrive as strings or numbers.
fn num(v: &Value) -> Option<f64> {
    v.as_str().and_then(|s| s.parse().ok()).or_else(|| v.as_f64()).filter(|n: &f64| n.is_finite())
}

fn int(v: &Value) -> Option<i64> {
    v.as_str().and_then(|s| s.parse().ok()).or_else(|| v.as_i64())
}

pub fn parse_binance_current(v: &Value) -> Option<f64> {
    num(&v["openInterest"])
}

/// Bybit's `openInterest` counts both sides now; `singleOpenInterest` is the
/// one-sided figure every other exchange reports.
pub fn parse_bybit_ticker(v: &Value) -> Option<(f64, f64)> {
    let t = &v["result"]["list"][0];
    let oi = num(&t["singleOpenInterest"]).or_else(|| num(&t["openInterest"]).map(|o| o / 2.0))?;
    Some((oi, num(&t["markPrice"]).unwrap_or(f64::NAN)))
}

/// Each market's open interest by the exchange's own name for it.
type Markets = HashMap<String, f64>;

/// A list of markets, `name` and `oi` where each row keeps them.
fn markets(rows: &Value, name: &str, oi: &str) -> Markets {
    rows.as_array().map(|rows| rows.iter().filter_map(|r| Some((r.pointer(name)?.as_str()?.to_string(), num(r.pointer(oi)?)?))).collect()).unwrap_or_default()
}

pub fn parse_okx(v: &Value) -> Markets {
    markets(&v["data"], "/instId", "/oiCcy")
}

/// BloFin's in coins, not its contracts.
pub fn parse_blofin(v: &Value) -> Markets {
    markets(&v["data"], "/instId", "/openInterestCurrency")
}

/// Bitfinex's `status/deriv`: the open interest, in coins, is the nineteenth field.
pub fn parse_bitfinex(v: &Value) -> Markets {
    markets(v, "/0", "/18")
}

/// Kraken's linear perpetuals (`PF_`), in coins.
pub fn parse_kraken(v: &Value) -> Markets {
    markets(&v["tickers"], "/symbol", "/openInterest")
}

/// HTX's `amount` is in coins on both its USDT and its coin-margined swaps.
pub fn parse_htx(v: &Value) -> Markets {
    markets(&v["data"], "/contract_code", "/amount")
}

/// Gate's `total_size` counts both sides of every contract, twice the `position_size` of
/// its contract list on all 997 markets (2026-12-31): half of it, in coins.
pub fn parse_gate(v: &Value) -> Markets {
    v.as_array().map(|rows| rows.iter().filter_map(|r| Some((r["contract"].as_str()?.to_string(), num(&r["total_size"])? * num(&r["quanto_multiplier"])? / 2.0))).collect()).unwrap_or_default()
}

/// Gate's `contract_stats` in coins, both sides again: `[{time, open_interest,
/// open_interest_usd, mark_price}]`, oldest first. A row is named by where its `step`
/// begins and holds the figure at its end.
pub fn parse_gate_history(v: &Value, step: i64) -> Vec<(i64, f64)> {
    let row = |r: &Value| {
        let (usd, mark) = (num(&r["open_interest_usd"])?, num(&r["mark_price"])?);
        (mark > 0.0).then_some((int(&r["time"])? * 1000 + step, usd / mark / 2.0))
    };
    v.as_array().map(|rows| rows.iter().filter_map(row).collect()).unwrap_or_default()
}

/// Deribit's perpetual is counted in dollars.
pub fn parse_deribit(v: &Value) -> Option<f64> {
    let r = &v["result"][0];
    let (usd, mark) = (num(&r["open_interest"])?, num(&r["mark_price"])?);
    (mark > 0.0).then(|| usd / mark)
}

/// Bitget's `holdingAmount` counts both sides, in coins: watched on 2026-12-31, 50 of 106
/// changes were twice one trade's size to the digit, and a single side can never be. Its
/// thousands (`1000BONKUSDT`, `1MBABYDOGEUSDT`) stand under the bare coin's name too.
pub fn parse_bitget(v: &Value) -> Markets {
    let mut all = Markets::new();
    for r in v["data"].as_array().into_iter().flatten() {
        let (Some(symbol), Some(both)) = (r["symbol"].as_str(), num(&r["holdingAmount"])) else { continue };
        if NOT_BITGETS.contains(&symbol) {
            continue;
        }
        let bare = [("1000000", 1e6), ("1M", 1e6), ("1000", 1e3)].into_iter().find_map(|(p, m)| Some((symbol.strip_prefix(p).filter(|s| s.starts_with(|c: char| c.is_ascii_uppercase()))?, m)));
        if let Some((bare, mult)) = bare {
            all.insert(bare.to_string(), both / 2.0 * mult);
        }
        all.insert(symbol.to_string(), both / 2.0);
    }
    all
}

/// trade.xyz's markets on Hyperliquid, both sides counted: 9 of 10 changes there were twice
/// what had traded, to the digit (2026-12-31).
pub fn parse_xyz(v: &Value) -> Markets {
    parse_hyperliquid(v).into_iter().map(|(name, both)| (name, both / 2.0)).collect()
}

/// Hyperliquid's `metaAndAssetCtxs`: the names, then the figures in the same order.
pub fn parse_hyperliquid(v: &Value) -> Markets {
    let (Some(universe), Some(figures)) = (v[0]["universe"].as_array(), v[1].as_array()) else { return Markets::new() };
    universe.iter().zip(figures).filter_map(|(u, f)| Some((u["name"].as_str()?.to_string(), num(&f["openInterest"])?))).collect()
}

/// Binance's coin-margined contracts are $100 for BTC and $10 for the rest.
pub fn parse_binance_coin(oi: &Value, premium: &Value, bare: &str) -> Option<f64> {
    let contracts = num(&oi["openInterest"])?;
    let mark = num(&premium[0]["markPrice"]).or_else(|| num(&premium["markPrice"]))?;
    let size = if bare == "BTC" { 100.0 } else { 10.0 };
    (mark > 0.0).then(|| contracts * size / mark)
}

/// `[{timestamp, sumOpenInterest}]`, oldest first.
pub fn parse_binance_history(v: &Value) -> Vec<(i64, f64)> {
    v.as_array().map(|rows| rows.iter().filter_map(|r| Some((int(&r["timestamp"])?, num(&r["sumOpenInterest"])?))).collect()).unwrap_or_default()
}

/// Bybit's history is newest first, one-sided in `singleOpenInterest`.
pub fn parse_bybit_history(v: &Value) -> Vec<(i64, f64)> {
    let mut out: Vec<(i64, f64)> = v["result"]["list"]
        .as_array()
        .map(|rows| rows.iter().filter_map(|r| Some((int(&r["timestamp"])?, num(&r["singleOpenInterest"]).or_else(|| num(&r["openInterest"]).map(|o| o / 2.0))?))).collect())
        .unwrap_or_default();
    out.sort_by_key(|p| p.0);
    out
}

/// `[[ts, oi, oiCcy, oiUsd]]`, newest first; the coins are the third.
pub fn parse_okx_history(v: &Value) -> Vec<(i64, f64)> {
    let mut out: Vec<(i64, f64)> = v["data"].as_array().map(|rows| rows.iter().filter_map(|r| Some((int(&r[0])?, num(&r[2])?))).collect()).unwrap_or_default();
    out.sort_by_key(|p| p.0);
    out
}

/// Bybit mark-price klines, `[[start, o, h, l, c]]`: the close of each five minutes.
pub fn parse_bybit_marks(v: &Value) -> HashMap<i64, f64> {
    v["result"]["list"].as_array().map(|rows| rows.iter().filter_map(|r| Some((int(&r[0])?, num(&r[4])?))).collect()).unwrap_or_default()
}

// ---------------------------------------------------------------- fetching

pub struct Http {
    client: reqwest::Client,
}

impl Http {
    pub fn new(doh: &Arc<crate::dns::Doh>) -> anyhow::Result<Self> {
        let client = reqwest::Client::builder().dns_resolver(doh.resolver()).user_agent(concat!("tradoor/", env!("CARGO_PKG_VERSION"))).timeout(Duration::from_secs(15)).build()?;
        Ok(Self { client })
    }

    async fn json(&self, req: reqwest::RequestBuilder) -> Result<Value, String> {
        let resp = req.send_limited().await.map_err(|e| e.to_string())?;
        let status = resp.status();
        let body = resp.text().await.map_err(|e| e.to_string())?;
        if !status.is_success() {
            return Err(format!("{status}: {}", body.chars().take(160).collect::<String>()));
        }
        serde_json::from_str(&body).map_err(|e| e.to_string())
    }

    pub(crate) async fn get(&self, url: &str) -> Result<Value, String> {
        self.json(self.client.get(url)).await
    }

    pub(crate) async fn post(&self, url: &str, body: &Value) -> Result<Value, String> {
        self.json(self.client.post(url).header("content-type", "application/json").body(body.to_string())).await
    }
}

/// What a read came back with: the figure, or why there is none — `Unlisted`
/// when the venue has no such contract, so it is not asked every few seconds.
#[derive(Debug, PartialEq)]
pub enum Reading {
    Coins(f64),
    Unlisted,
    Failed(String),
}

fn reading(result: Result<Option<f64>, String>) -> Reading {
    match result {
        Ok(Some(v)) if v.is_finite() && v >= 0.0 => Reading::Coins(v),
        Ok(_) => Reading::Unlisted,
        // Exchanges answer an unknown symbol with a 400 and their own message.
        Err(e) if e.starts_with("400") => Reading::Unlisted,
        Err(e) => Reading::Failed(e),
    }
}

/// The exchanges that answer for all their markets at once, each asked one time a
/// round whatever the number of coins. Asked coin by coin, a round went at the
/// pace of the tightest allowance: Bitfinex's lets the server ask 22 times a
/// minute, so some thirty coins took over a minute and that minute had no row.
struct Whole {
    bitfinex: Result<Markets, String>,
    bitget_usdt: Result<Markets, String>,
    bitget_usdc: Result<Markets, String>,
    // Not in its documentation, but public: it answers without a key.
    blofin: Result<Markets, String>,
    gate: Result<Markets, String>,
    htx_usdt: Result<Markets, String>,
    htx_usd: Result<Markets, String>,
    hyperliquid: Result<Markets, String>,
    kraken: Result<Markets, String>,
    okx: Result<Markets, String>,
    xyz: Result<Markets, String>,
}

/// An exchange's whole list. One that names no market is a fault of the answer,
/// not every coin unlisted.
fn whole(answer: Result<Value, String>, parse: fn(&Value) -> Markets) -> Result<Markets, String> {
    let all = parse(&answer.map_err(|e| format!("all markets: {e}"))?);
    if all.is_empty() { Err("all markets: none in the answer".into()) } else { Ok(all) }
}

impl Whole {
    async fn read(http: &Http) -> Self {
        let get = |url: String, parse: fn(&Value) -> Markets| async move { whole(in_time(http.get(&url)).await, parse) };
        let (hyperliquid, xyz) = (json!({ "type": "metaAndAssetCtxs" }), json!({ "type": "metaAndAssetCtxs", "dex": "xyz" }));
        let (bitfinex, bitget_usdt, bitget_usdc, blofin, gate, htx_usdt, htx_usd, hyperliquid, kraken, okx, xyz) = tokio::join!(
            get(format!("{BITFINEX}/v2/status/deriv?keys=ALL"), parse_bitfinex),
            get(format!("{BITGET}/tickers?productType=USDT-FUTURES"), parse_bitget),
            get(format!("{BITGET}/tickers?productType=USDC-FUTURES"), parse_bitget),
            get(format!("{BLOFIN}/api/v1/market/open-interest"), parse_blofin),
            get(format!("{GATE}/tickers"), parse_gate),
            get(format!("{HTX}/linear-swap-api/v1/swap_open_interest"), parse_htx),
            get(format!("{HTX}/swap-api/v1/swap_open_interest"), parse_htx),
            async { whole(in_time(http.post(HYPERLIQUID, &hyperliquid)).await, parse_hyperliquid) },
            get(format!("{KRAKEN}/derivatives/api/v3/tickers"), parse_kraken),
            get(format!("{OKX}/api/v5/public/open-interest?instType=SWAP"), parse_okx),
            async { whole(in_time(http.post(HYPERLIQUID, &xyz)).await, parse_xyz) },
        );
        Self { bitfinex, bitget_usdt, bitget_usdc, blofin, gate, htx_usdt, htx_usd, hyperliquid, kraken, okx, xyz }
    }

    /// A coin on one of these exchanges, in the chart's coins: Ok(None) where it is
    /// not listed, and None for a venue that is asked coin by coin.
    fn coins(&self, venue: OiVenue, coin: &Coin) -> Option<Result<Option<f64>, String>> {
        let bare = &coin.bare;
        // Coin-margined contracts are never in thousands.
        let single = coin.mult == 1.0;
        let (all, market, mult) = match venue {
            OiVenue::BitfinexUsdt => (&self.bitfinex, Some(format!("t{bare}F0:USTF0")), coin.mult),
            OiVenue::BitgetUsdt => (&self.bitget_usdt, Some(format!("{bare}USDT")), coin.mult),
            OiVenue::BitgetUsdc => (&self.bitget_usdc, Some(format!("{bare}PERP")), coin.mult),
            OiVenue::BlofinUsdt => (&self.blofin, Some(format!("{bare}-USDT")), coin.mult),
            OiVenue::GateUsdt => (&self.gate, (!NOT_GATES.contains(&bare.as_str())).then(|| format!("{bare}_USDT")), coin.mult),
            OiVenue::HtxUsdt => (&self.htx_usdt, Some(format!("{bare}-USDT")), coin.mult),
            OiVenue::HtxUsd => (&self.htx_usd, single.then(|| format!("{bare}-USD")), 1.0),
            // Its thousands are counted in thousands already.
            OiVenue::Hyperliquid => (&self.hyperliquid, coin.hyperliquid(), 1.0),
            OiVenue::HyperliquidGold => (&self.xyz, (bare == "XAU").then(|| "xyz:GOLD".to_string()), 1.0),
            OiVenue::KrakenUsd => (&self.kraken, Some(format!("PF_{}USD", if bare == "BTC" { "XBT" } else { bare })), coin.mult),
            OiVenue::OkxUsdt => (&self.okx, Some(format!("{bare}-USDT-SWAP")), coin.mult),
            OiVenue::OkxUsd => (&self.okx, single.then(|| format!("{bare}-USD-SWAP")), 1.0),
            _ => return None,
        };
        let Some(market) = market else { return Some(Ok(None)) };
        Some(all.as_ref().map(|all| all.get(&market).map(|c| c / mult)).map_err(Clone::clone))
    }
}

/// A request's answer, or a failure once it has taken `READ`.
async fn in_time<T>(request: impl Future<Output = Result<T, String>>) -> Result<T, String> {
    tokio::time::timeout(READ, request).await.unwrap_or_else(|_| Err(format!("no answer in {} s", READ.as_secs())))
}

async fn current(http: &Http, venue: OiVenue, coin: &Coin, all: &Whole) -> Reading {
    if let Some(found) = all.coins(venue, coin) {
        return reading(found);
    }
    let (name, bare) = (&coin.name, &coin.bare);
    let result: Result<Option<f64>, String> = in_time(async {
        Ok(match venue {
            OiVenue::BinanceUsdt => parse_binance_current(&http.get(&format!("{BINANCE}/fapi/v1/openInterest?symbol={name}USDT")).await?),
            OiVenue::BinanceUsdc => parse_binance_current(&http.get(&format!("{BINANCE}/fapi/v1/openInterest?symbol={name}USDC")).await?),
            OiVenue::BybitUsdt | OiVenue::BybitUsdc => {
                let symbol = if venue == OiVenue::BybitUsdt { format!("{name}USDT") } else { format!("{name}PERP") };
                let v = http.get(&format!("{BYBIT}/v5/market/tickers?category=linear&symbol={symbol}")).await?;
                if v["retCode"] != 0 {
                    return Ok(None);
                }
                parse_bybit_ticker(&v).map(|(oi, _)| oi)
            }
            OiVenue::Deribit => {
                if coin.mult != 1.0 || !matches!(bare.as_str(), "BTC" | "ETH") {
                    return Ok(None);
                }
                parse_deribit(&http.get(&format!("{DERIBIT}/api/v2/public/get_book_summary_by_instrument?instrument_name={bare}-PERPETUAL")).await?)
            }
            OiVenue::BinanceUsd => {
                if coin.mult != 1.0 {
                    return Ok(None);
                }
                let (oi_url, premium_url) = (format!("{BINANCE_COIN}/dapi/v1/openInterest?symbol={bare}USD_PERP"), format!("{BINANCE_COIN}/dapi/v1/premiumIndex?symbol={bare}USD_PERP"));
                let (oi, premium) = tokio::join!(http.get(&oi_url), http.get(&premium_url));
                parse_binance_coin(&oi?, &premium?, bare)
            }
            OiVenue::BybitUsd => {
                if coin.mult != 1.0 {
                    return Ok(None);
                }
                let v = http.get(&format!("{BYBIT}/v5/market/tickers?category=inverse&symbol={bare}USD")).await?;
                if v["retCode"] != 0 {
                    return Ok(None);
                }
                parse_bybit_ticker(&v).and_then(|(usd, mark)| (mark > 0.0).then(|| usd / mark))
            }
            // The rest are read whole.
            _ => None,
        })
    })
    .await;
    reading(result)
}

/// History from `from` up to `to`, oldest first, paged backwards: five-minute
/// points, or hourly ones where `hourly`.
async fn history(http: &Http, venue: OiVenue, coin: &Coin, from: i64, to: i64, hourly: bool) -> Result<Vec<(i64, f64)>, String> {
    let (name, bare) = (&coin.name, &coin.bare);
    let step = if hourly { HOUR } else { FIVE_MINUTES };
    let (bybit_interval, mark_interval, okx_period) = if hourly { ("1h", "60", "1H") } else { ("5min", "5", "5m") };
    let mut out: Vec<(i64, f64)> = Vec::new();
    let mut end = to;
    for _ in 0..80 {
        if end <= from {
            break;
        }
        let page = match venue {
            OiVenue::BinanceUsdt | OiVenue::BinanceUsdc => {
                let start = (end - 500 * step).max(from);
                let period = if hourly { "1h" } else { "5m" };
                let quote = if venue == OiVenue::BinanceUsdt { "USDT" } else { "USDC" };
                parse_binance_history(&http.get(&format!("{BINANCE}/futures/data/openInterestHist?symbol={name}{quote}&period={period}&limit=500&startTime={start}&endTime={end}")).await?)
            }
            OiVenue::BybitUsdt | OiVenue::BybitUsdc | OiVenue::BybitUsd => {
                let (category, symbol) = match venue {
                    OiVenue::BybitUsdt => ("linear", format!("{name}USDT")),
                    OiVenue::BybitUsdc => ("linear", format!("{name}PERP")),
                    _ => ("inverse", format!("{bare}USD")),
                };
                let start = (end - 199 * step).max(from);
                let oi = parse_bybit_history(&http.get(&format!("{BYBIT}/v5/market/open-interest?category={category}&symbol={symbol}&intervalTime={bybit_interval}&limit=200&startTime={start}&endTime={end}")).await?);
                if venue == OiVenue::BybitUsd {
                    // Inverse open interest is in dollars: the mark price of the same moment makes it coins.
                    let marks = parse_bybit_marks(&http.get(&format!("{BYBIT}/v5/market/mark-price-kline?category=inverse&symbol={symbol}&interval={mark_interval}&limit=1000&start={start}&end={end}")).await?);
                    oi.into_iter().filter_map(|(t, usd)| marks.get(&t).filter(|m| **m > 0.0).map(|m| (t, usd / m))).collect()
                } else {
                    oi
                }
            }
            OiVenue::OkxUsdt | OiVenue::OkxUsd => {
                let inst = if venue == OiVenue::OkxUsdt { format!("{bare}-USDT-SWAP") } else { format!("{bare}-USD-SWAP") };
                parse_okx_history(&http.get(&format!("{OKX}/api/v5/rubik/stat/contracts/open-interest-history?instId={inst}&period={okx_period}&limit=100&end={end}")).await?).into_iter().map(|(t, c)| (t, c / coin.mult)).collect()
            }
            OiVenue::GateUsdt => {
                if NOT_GATES.contains(&bare.as_str()) {
                    return Ok(Vec::new());
                }
                let start = (end - 1000 * step).max(from);
                let interval = if hourly { "1h" } else { "5m" };
                // From a step before: a row is named by where it begins.
                let since = (start - step).div_euclid(1000);
                parse_gate_history(&http.get(&format!("{GATE}/contract_stats?contract={bare}_USDT&interval={interval}&from={since}&limit=1000")).await?, step).into_iter().map(|(t, c)| (t, c / coin.mult)).collect()
            }
            _ => return Ok(Vec::new()),
        };
        let Some(&(oldest, _)) = page.first() else { break };
        out.extend(page.into_iter().filter(|(t, _)| *t >= from && *t < to));
        if oldest >= end {
            break;
        }
        end = oldest - 1;
        // Gentle on the exchanges' weights: a backfill is not urgent.
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    out.sort_by_key(|p| p.0);
    out.dedup_by_key(|p| p.0);
    Ok(out)
}

// ---------------------------------------------------------------- recorder

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VenueHealth {
    pub venue: &'static str,
    /// `ok`, `unlisted` or `failing`.
    pub state: &'static str,
    pub error: Option<String>,
    #[serde(skip)]
    unlisted_at: i64,
}

pub struct Recorder {
    pool: deadpool_postgres::Pool,
    http: Http,
    archive: Arc<Archive>,
    coins: Mutex<Vec<String>>,
    /// Per coin, each venue's last outcome.
    health: Mutex<HashMap<String, Vec<VenueHealth>>>,
}

impl Recorder {
    /// Starts recording `configured` and every coin a chart asked for before.
    pub async fn start(pool: deadpool_postgres::Pool, configured: Vec<String>, archive: Arc<Archive>, doh: &Arc<crate::dns::Doh>) -> anyhow::Result<Arc<Self>> {
        let client = pool.get().await?;
        for coin in &configured {
            client.execute("INSERT INTO open_interest_coin (coin) VALUES ($1) ON CONFLICT DO NOTHING", &[coin]).await?;
        }
        let coins: Vec<String> = client.query("SELECT coin FROM open_interest_coin ORDER BY added_at", &[]).await?.iter().map(|r| r.get(0)).collect();
        drop(client);
        let recorder = Arc::new(Self { pool, http: Http::new(doh)?, archive, coins: Mutex::new(coins.clone()), health: Mutex::new(HashMap::new()) });
        for coin in coins {
            tokio::spawn(recorder.clone().backfill(coin));
        }
        tokio::spawn(recorder.clone().poll());
        tokio::spawn(recorder.clone().trim());
        tracing::info!(coins = ?recorder.coins(), "recording open interest");
        Ok(recorder)
    }

    pub fn coins(&self) -> Vec<String> {
        self.coins.lock().map(|c| c.clone()).unwrap_or_default()
    }

    /// Starts recording a coin a chart asked for. False when the list is full.
    pub async fn track(self: &Arc<Self>, coin: &str) -> bool {
        {
            let Ok(mut coins) = self.coins.lock() else { return false };
            if coins.iter().any(|c| c == coin) {
                return true;
            }
            if coins.len() >= MAX_COINS {
                return false;
            }
            coins.push(coin.to_string());
        }
        if let Ok(client) = self.pool.get().await {
            let _ = client.execute("INSERT INTO open_interest_coin (coin) VALUES ($1) ON CONFLICT DO NOTHING", &[&coin]).await;
        }
        tokio::spawn(self.clone().backfill(coin.to_string()));
        true
    }

    pub fn health(&self, coin: &str) -> Vec<VenueHealth> {
        self.health.lock().ok().and_then(|h| h.get(coin).cloned()).unwrap_or_default()
    }

    async fn poll(self: Arc<Self>) {
        let mut every = tokio::time::interval(POLL);
        every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            every.tick().await;
            let now = now_ms();
            let all = Arc::new(Whole::read(&self.http).await);
            let coins = futures_util::stream::iter(self.coins()).map(|name| self.clone().read(name, all.clone(), now));
            let rows: Vec<(String, &'static str, f64)> = coins.buffer_unordered(AT_ONCE).collect::<Vec<_>>().await.concat();
            if let Err(e) = self.write(&rows, now - now.rem_euclid(MINUTE), true).await {
                tracing::error!(error = %e, "writing open interest");
            }
        }
    }

    /// One coin on every venue that may list it, all at once: its rows, each
    /// venue's outcome kept for the chart's list.
    async fn read(self: Arc<Self>, name: String, all: Arc<Whole>, now: i64) -> Vec<(String, &'static str, f64)> {
        let Some(coin) = Coin::parse(&name) else { return Vec::new() };
        let mut health: Vec<VenueHealth> = self.health(&name).into_iter().filter(|h| h.state == "unlisted" && now - h.unlisted_at < UNLISTED_RETRY_MS).collect();
        let venues = OiVenue::ALL.into_iter().filter(|v| !health.iter().any(|h| h.venue == v.id()));
        let (http, coin, all) = (&self.http, &coin, &*all);
        let reads = join_all(venues.map(|venue| async move { (venue.id(), current(http, venue, coin, all).await) })).await;
        let mut rows = Vec::new();
        for (venue, read) in reads {
            let (state, error, unlisted_at) = match read {
                Reading::Coins(v) => {
                    rows.push((name.clone(), venue, v));
                    ("ok", None, 0)
                }
                Reading::Unlisted => ("unlisted", None, now),
                Reading::Failed(e) => ("failing", Some(e), 0),
            };
            health.push(VenueHealth { venue, state, error, unlisted_at });
        }
        health.sort_by_key(|h| OiVenue::ALL.iter().position(|v| v.id() == h.venue));
        if let Ok(mut kept) = self.health.lock() {
            kept.insert(name, health);
        }
        rows
    }

    /// Rows at one time; the current minute's row is overwritten by each read.
    async fn write(&self, rows: &[(String, &'static str, f64)], time: i64, overwrite: bool) -> Result<(), String> {
        if rows.is_empty() {
            return Ok(());
        }
        let client = self.pool.get().await.map_err(|e| e.to_string())?;
        let coins: Vec<&str> = rows.iter().map(|r| r.0.as_str()).collect();
        let venues: Vec<&str> = rows.iter().map(|r| r.1).collect();
        let values: Vec<f64> = rows.iter().map(|r| r.2).collect();
        let times = vec![time; rows.len()];
        let conflict = if overwrite { "DO UPDATE SET oi = EXCLUDED.oi" } else { "DO NOTHING" };
        client
            .execute(
                &format!("INSERT INTO open_interest (coin, venue, time, oi) SELECT * FROM UNNEST($1::text[], $2::text[], $3::int8[], $4::float8[]) ON CONFLICT (coin, venue, time) {conflict}"),
                &[&coins, &venues, &times, &values],
            )
            .await
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Fill what the exchanges still hold and this table does not: the month
    /// before recording began, and any gap since it last ran.
    async fn backfill(self: Arc<Self>, name: String) {
        let Some(coin) = Coin::parse(&name) else { return };
        let _turn = FILLING.acquire().await;
        let now = now_ms();
        for venue in OiVenue::ALL.into_iter().filter(|v| v.has_history()) {
            let span: Option<(Option<i64>, Option<i64>)> = async {
                let client = self.pool.get().await.ok()?;
                let row = client.query_one("SELECT MIN(time), MAX(time) FROM open_interest WHERE coin = $1 AND venue = $2", &[&name, &venue.id()]).await.ok()?;
                Some((row.get(0), row.get(1)))
            }
            .await;
            let Some((first, last)) = span else { continue };
            let from = now - BACKFILL_MS;
            let mut ranges = Vec::new();
            match (first, last) {
                (Some(first), Some(last)) => {
                    if first > from + FIVE_MINUTES {
                        ranges.push((from, first));
                    }
                    if now - last > 10 * MINUTE {
                        ranges.push((last + 1, now));
                    }
                }
                _ => ranges.push((from, now)),
            }
            for (a, b) in ranges {
                self.fill(&coin, venue, a, b, false).await;
            }
            // Past the five-minute history, the hourly one, back as far as the exchange keeps it.
            if let Some(reach) = venue.hourly_reach() {
                let first = async {
                    let client = self.pool.get().await.ok()?;
                    client.query_one("SELECT MIN(time) FROM open_interest WHERE coin = $1 AND venue = $2", &[&name, &venue.id()]).await.ok()?.get::<_, Option<i64>>(0)
                }
                .await;
                let deep = now - reach;
                let Some(first) = first.filter(|f| *f > deep + HOUR) else { continue };
                // Past five weeks the hours are in the files: what those hold is not asked for
                // again, or every start would read each coin's half year or year once more.
                let first = self.filed(&name, venue, deep, first).await.unwrap_or(first);
                if first > deep + HOUR {
                    self.fill(&coin, venue, deep, first - first.rem_euclid(HOUR), true).await;
                }
            }
        }
    }

    /// A venue's first hour in the metric files, from `from` up to `to`.
    async fn filed(&self, coin: &str, venue: OiVenue, from: i64, to: i64) -> Option<i64> {
        let col = OiVenue::ALL.iter().position(|v| *v == venue)?;
        let rows = self.archive.read_aside(&OPEN_INTEREST, coin, from, to, HOUR).await.ok()?;
        rows.iter().find(|(_, step, row)| *step == HOUR && row[col].is_finite()).map(|r| r.0)
    }

    /// Fetch one stretch of history and store it under what is already there.
    async fn fill(&self, coin: &Coin, venue: OiVenue, from: i64, to: i64, hourly: bool) {
        let name = &coin.name;
        match history(&self.http, venue, coin, from, to, hourly).await {
            Ok(points) if !points.is_empty() => {
                let n = points.len();
                for chunk in points.chunks(2_000) {
                    let rows: Vec<(String, &'static str, f64)> = chunk.iter().map(|(_, v)| (name.clone(), venue.id(), *v)).collect();
                    let times: Vec<i64> = chunk.iter().map(|(t, _)| *t).collect();
                    if let Err(e) = self.write_at(&rows, &times).await {
                        tracing::warn!(coin = %name, venue = venue.id(), error = %e, "backfill write failed");
                    }
                }
                tracing::info!(coin = %name, venue = venue.id(), points = n, hourly, "open interest backfilled");
            }
            Ok(_) => {}
            Err(e) => tracing::warn!(coin = %name, venue = venue.id(), error = %e, hourly, "open interest backfill failed"),
        }
    }

    /// Backfilled rows, each at its own time, never over a recorded one.
    async fn write_at(&self, rows: &[(String, &'static str, f64)], times: &[i64]) -> Result<(), String> {
        let client = self.pool.get().await.map_err(|e| e.to_string())?;
        let coins: Vec<&str> = rows.iter().map(|r| r.0.as_str()).collect();
        let venues: Vec<&str> = rows.iter().map(|r| r.1).collect();
        let values: Vec<f64> = rows.iter().map(|r| r.2).collect();
        client
            .execute(
                "INSERT INTO open_interest (coin, venue, time, oi) SELECT * FROM UNNEST($1::text[], $2::text[], $3::int8[], $4::float8[]) ON CONFLICT (coin, venue, time) DO NOTHING",
                &[&coins, &venues, &times, &values],
            )
            .await
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    async fn trim(self: Arc<Self>) {
        let mut every = tokio::time::interval(Duration::from_secs(3_600));
        let mut hours: u64 = 0;
        loop {
            every.tick().await;
            if let Ok(client) = self.pool.get().await {
                let now = now_ms();
                let sql = "DELETE FROM open_interest WHERE (time < $1 AND time % 300000 <> 0) OR (time < $2 AND time % 3600000 <> 0) OR time < $3";
                if let Err(e) = client.execute(sql, &[&(now - KEEP_MINUTES_MS), &(now - KEEP_MS), &(now - KEEP_HOURLY_MS)]).await {
                    tracing::error!(error = %e, "trimming open interest");
                }
                // Thinning leaves the indexes' pages a fifth, then a twelfth full, and Postgres never
                // joins them: on 2026-11-27 the key was 1.7 GB for 3.8 million rows, 45 bytes a row
                // rebuilt. Built afresh an hour after starting and weekly after, beside the old one,
                // so writes go on meanwhile; the work pool has no statement limit to cut it short.
                if hours % (7 * 24) == 1 {
                    // A rebuild cut short (a restart midway) leaves its half-built copy, invalid, to be written to for nothing.
                    let left = "SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indrelid = 'open_interest'::regclass AND NOT i.indisvalid";
                    for row in client.query(left, &[]).await.unwrap_or_default() {
                        let name: String = row.get(0);
                        if name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
                            if let Err(e) = client.batch_execute(&format!("DROP INDEX CONCURRENTLY IF EXISTS {name}")).await {
                                tracing::error!(error = %e, index = name, "dropping a half-built open interest index");
                            }
                        }
                    }
                    let started = std::time::Instant::now();
                    match client.batch_execute("REINDEX TABLE CONCURRENTLY open_interest").await {
                        Ok(()) => tracing::info!(seconds = started.elapsed().as_secs(), "open interest indexes rebuilt"),
                        Err(e) => tracing::error!(error = %e, "rebuilding open interest indexes"),
                    }
                }
            }
            hours += 1;
        }
    }
}

// ---------------------------------------------------------------- sums

/// One venue's candle in one bucket.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Ohlc {
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
}

/// Readings `(venue, time, oi)` in any order folded into each venue's candle per
/// `step`, by bucket then venue. Done here, not in SQL: Postgres sorted a month
/// of a coin's minutes to find each hour's first and last, three times the read.
pub fn buckets(readings: impl IntoIterator<Item = (String, i64, f64)>, step: i64) -> Vec<(String, i64, Ohlc)> {
    // Per (venue, bucket): the candle and the times of its open and close.
    let mut at: HashMap<(String, i64), (Ohlc, i64, i64)> = HashMap::new();
    for (venue, time, oi) in readings {
        let b = time - time.rem_euclid(step);
        at.entry((venue, b))
            .and_modify(|(c, first, last)| {
                c.high = c.high.max(oi);
                c.low = c.low.min(oi);
                if time < *first {
                    *first = time;
                    c.open = oi;
                }
                if time > *last {
                    *last = time;
                    c.close = oi;
                }
            })
            .or_insert((Ohlc { open: oi, high: oi, low: oi, close: oi }, time, time));
    }
    let mut rows: Vec<(String, i64, Ohlc)> = at.into_iter().map(|((venue, b), (c, _, _))| (venue, b, c)).collect();
    rows.sort_unstable_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
    rows
}

/// The venues' candles summed bucket by bucket. A venue with no reading in a
/// bucket carries its last close forward, for as long as that is recent.
///
/// Venues did not all start at once — Deribit and Hyperliquid only from when
/// this server began recording them — and simply adding one where it starts
/// would draw a cliff that is not in the market. So the venues present at the
/// first bucket are the base, and a venue that joins later is estimated before
/// its first reading at the share of the base it held when it joined.
/// `seed` is each venue's last reading before the first bucket.
pub fn aggregate(rows: &[(String, i64, Ohlc)], seed: &HashMap<String, (i64, f64)>) -> Vec<(i64, Ohlc)> {
    let mut times: Vec<i64> = rows.iter().map(|r| r.1).collect();
    times.sort_unstable();
    times.dedup();
    if times.is_empty() {
        return Vec::new();
    }
    let mut names: Vec<&str> = rows.iter().map(|r| r.0.as_str()).chain(seed.keys().map(String::as_str)).collect();
    names.sort_unstable();
    names.dedup();
    let at: HashMap<i64, usize> = times.iter().enumerate().map(|(i, t)| (*t, i)).collect();

    // Each venue's candle in each bucket, its last close carried while recent.
    let mut grid: Vec<Vec<Option<Ohlc>>> = vec![vec![None; times.len()]; names.len()];
    for (venue, bucket, ohlc) in rows {
        let v = names.iter().position(|n| n == venue).expect("every row's venue is named");
        grid[v][at[bucket]] = Some(*ohlc);
    }
    for (v, name) in names.iter().enumerate() {
        let mut last = seed.get(*name).copied();
        for (b, &t) in times.iter().enumerate() {
            match grid[v][b] {
                Some(o) => last = Some((t, o.close)),
                None => {
                    if let Some((_, close)) = last.filter(|(when, _)| t - when <= STALE_MS) {
                        grid[v][b] = Some(Ohlc { open: close, high: close, low: close, close });
                    }
                }
            }
        }
    }

    let add = |a: Ohlc, b: Ohlc| Ohlc { open: a.open + b.open, high: a.high + b.high, low: a.low + b.low, close: a.close + b.close };
    let zero = Ohlc { open: 0.0, high: 0.0, low: 0.0, close: 0.0 };
    // The base: whoever is there first. Buckets before anyone is there have no sum.
    let Some(first) = (0..times.len()).find(|&b| grid.iter().any(|g| g[b].is_some())) else { return Vec::new() };
    let base: Vec<usize> = (0..names.len()).filter(|&v| grid[v][first].is_some()).collect();
    let base_sum: Vec<Ohlc> = (0..times.len()).map(|b| base.iter().filter_map(|&v| grid[v][b]).fold(zero, add)).collect();
    // Each later venue's share of the base where it joined.
    let shares: Vec<(usize, usize, f64)> = (0..names.len())
        .filter(|v| !base.contains(v))
        .filter_map(|v| {
            let joined = (0..times.len()).find(|&b| grid[v][b].is_some())?;
            let base_close = base_sum[joined].close;
            (base_close > 0.0).then(|| (v, joined, grid[v][joined].map_or(0.0, |o| o.close) / base_close))
        })
        .collect();

    (first..times.len())
        .map(|b| {
            let mut sum = base_sum[b];
            for &(v, joined, share) in &shares {
                let part = match grid[v][b] {
                    Some(o) => o,
                    None if b < joined => Ohlc { open: base_sum[b].open * share, high: base_sum[b].high * share, low: base_sum[b].low * share, close: base_sum[b].close * share },
                    None => zero,
                };
                sum = add(sum, part);
            }
            (times[b], sum)
        })
        .collect()
}

/// A stored figure of the venue `id` with each position counted once: how every row is to be read.
pub fn once(id: &str, oi: f64) -> f64 {
    oi / OiVenue::parse(id).map_or(1.0, OiVenue::sides)
}

#[derive(Deserialize)]
pub struct Params {
    coin: String,
    step: i64,
    from: i64,
    to: Option<i64>,
    /// Venue ids, comma separated; every venue when absent.
    venues: Option<String>,
}

/// `GET /api/open-interest?coin=BTC&step=3600000&from=…&venues=binance-usdt,…`:
/// the summed open interest as candles of `step`, oldest first, in coins.
pub async fn candles(State(state): State<AppState>, Query(p): Query<Params>) -> ApiResult<Json<Value>> {
    let recorder = state.open_interest.as_ref().ok_or_else(|| ApiError::not_found("open interest is not being recorded on this server"))?;
    let coin = Coin::parse(&p.coin).ok_or_else(|| ApiError::bad_request("a coin is capital letters and digits, like BTC or 1000PEPE"))?;
    if !STEPS.contains(&p.step) {
        return Err(ApiError::bad_request("step is one of 60000, 300000, 900000, 1800000, 3600000 or 86400000 ms"));
    }
    let to = p.to.unwrap_or_else(now_ms);
    let Some((from, to)) = crate::span::span(p.from, to, p.step, MAX_BUCKETS).filter(|(from, to)| to > from) else {
        return Err(ApiError::bad_request(format!("from..to must span 1 to {MAX_BUCKETS} steps")));
    };
    let venues: Vec<OiVenue> = match &p.venues {
        Some(list) => list.split(',').filter(|s| !s.is_empty()).map(|s| OiVenue::parse(s).ok_or_else(|| ApiError::bad_request(format!("unknown venue: {s}")))).collect::<Result<_, _>>()?,
        None => OiVenue::TOTAL.to_vec(),
    };
    let ids: Vec<&str> = venues.iter().map(|v| v.id()).collect();
    // Recording starts only for a coin some exchange lists a perpetual on: the
    // list is capped, and made-up names would fill it for good.
    let tracked = if recorder.coins().contains(&coin.name) {
        true
    } else if state.catalog.lists_perp(&coin.name).await {
        recorder.track(&coin.name).await
    } else {
        return Err(ApiError::not_found(format!("no exchange lists a {} perpetual", coin.name)));
    };

    // Charts opening a coin at once ask the same question (from is floored to the
    // hour, and to is now): one answer serves them all for a few seconds.
    let key = (coin.name.clone(), p.step, from, ids.join(","));
    if p.to.is_none() {
        if let Some(answer) = recent(&key) {
            return Ok(Json(answer));
        }
    }

    let client = state.pool.get().await?;
    let readings = client
        .query("SELECT venue, time, oi FROM open_interest WHERE coin = $1 AND venue = ANY($2) AND time >= $3 AND time < $4", &[&coin.name, &ids, &from, &to])
        .await?;
    let mut rows = buckets(readings.iter().map(|r| (r.get(0), r.get(1), once(r.get(0), r.get(2)))), p.step);
    let seed: HashMap<String, (i64, f64)> = client
        .query(
            "SELECT DISTINCT ON (venue) venue, time, oi FROM open_interest
             WHERE coin = $1 AND venue = ANY($2) AND time < $3 AND time >= $4
             ORDER BY venue, time DESC",
            &[&coin.name, &ids, &from, &(from - STALE_MS)],
        )
        .await?
        .iter()
        .map(|r| (r.get(0), (r.get::<_, i64>(1) - r.get::<_, i64>(1).rem_euclid(p.step), once(r.get(0), r.get(2)))))
        .collect();
    // Each venue's first row from the key's own order, one index probe a venue: a
    // GROUP BY read every row of the coin, ~0.2 s for BTC on every 30 s poll.
    let all: Vec<&str> = OiVenue::ALL.iter().map(|v| v.id()).collect();
    let since: HashMap<String, i64> = client
        .query(
            "SELECT v, (SELECT time FROM open_interest WHERE coin = $1 AND venue = v ORDER BY time LIMIT 1) FROM UNNEST($2::text[]) AS v",
            &[&coin.name, &all],
        )
        .await?
        .iter()
        .filter_map(|r| Some((r.get(0), r.get::<_, Option<i64>>(1)?)))
        .collect();
    // Before each venue's first row in the database, the files' (kept past its 400 days, and backfilled).
    let begins = |v: &OiVenue| since.get(v.id()).map_or(i64::MAX, |t| t - t.rem_euclid(p.step));
    let earliest = venues.iter().map(begins).max().unwrap_or(i64::MAX);
    if from < earliest {
        let read = state.archive.read_aside(&OPEN_INTEREST, &coin.name, from, to.min(earliest), p.step).await?;
        for venue in &venues {
            let Some(col) = OiVenue::ALL.iter().position(|v| v == venue) else { continue };
            let (until, sides) = (begins(venue), venue.sides());
            for (b, c) in crate::archive::candles(&read, col, p.step) {
                if b < until {
                    rows.push((venue.id().to_string(), b, Ohlc { open: c[0] / sides, high: c[1] / sides, low: c[2] / sides, close: c[3] / sides }));
                }
            }
        }
        rows.sort_by_key(|r| r.1);
    }
    let sums = aggregate(&rows, &seed);

    let health = recorder.health(&coin.name);
    let answer = json!({
        "coin": coin.name,
        "step": p.step,
        "tracked": tracked,
        // Those a total has, and any asked for by name.
        "venues": OiVenue::ALL.iter().filter(|v| OiVenue::TOTAL.contains(v) || venues.contains(v)).map(|v| {
            let h = health.iter().find(|h| h.venue == v.id());
            json!({
                "id": v.id(),
                "label": v.label(),
                "since": since.get(v.id()),
                "state": h.map(|h| h.state),
                "error": h.and_then(|h| h.error.clone()),
            })
        }).collect::<Vec<_>>(),
        "time": sums.iter().map(|s| s.0).collect::<Vec<_>>(),
        "open": sums.iter().map(|s| s.1.open).collect::<Vec<_>>(),
        "high": sums.iter().map(|s| s.1.high).collect::<Vec<_>>(),
        "low": sums.iter().map(|s| s.1.low).collect::<Vec<_>>(),
        "close": sums.iter().map(|s| s.1.close).collect::<Vec<_>>(),
    });
    if p.to.is_none() {
        keep(key, answer.clone());
    }
    Ok(Json(answer))
}

/// How long an answer to "from … until now" is handed out again: the readings
/// come every few seconds, and a chart asks again every thirty.
const ANSWER_FOR: Duration = Duration::from_secs(10);

type AnswerKey = (String, i64, i64, String);
static ANSWERS: Mutex<Option<HashMap<AnswerKey, (std::time::Instant, Value)>>> = Mutex::new(None);

fn recent(key: &AnswerKey) -> Option<Value> {
    let answers = ANSWERS.lock().ok()?;
    let (at, answer) = answers.as_ref()?.get(key)?;
    (at.elapsed() < ANSWER_FOR).then(|| answer.clone())
}

fn keep(key: AnswerKey, answer: Value) {
    let Ok(mut answers) = ANSWERS.lock() else { return };
    let answers = answers.get_or_insert_with(HashMap::new);
    answers.retain(|_, (at, _)| at.elapsed() < ANSWER_FOR);
    if answers.len() < 1_000 {
        answers.insert(key, (std::time::Instant::now(), answer));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn buckets_take_first_and_last_by_time_not_order() {
        let h = 3_600_000;
        let got = buckets(
            vec![
                ("okx-usdt".to_string(), h + 120_000, 5.0),
                ("binance-usdt".to_string(), h + 60_000, 7.0),
                ("okx-usdt".to_string(), h, 3.0),
                ("okx-usdt".to_string(), h + 60_000, 9.0),
                ("okx-usdt".to_string(), 2 * h, 4.0),
                ("binance-usdt".to_string(), h + 59_999, 6.0),
            ],
            h,
        );
        let o = |open, high, low, close| Ohlc { open, high, low, close };
        assert_eq!(
            got,
            vec![
                ("binance-usdt".to_string(), h, o(6.0, 7.0, 6.0, 7.0)),
                ("okx-usdt".to_string(), h, o(3.0, 9.0, 3.0, 5.0)),
                ("okx-usdt".to_string(), 2 * h, o(4.0, 4.0, 4.0, 4.0)),
            ]
        );
    }

    #[test]
    fn coins_and_multipliers() {
        assert_eq!(Coin::parse("BTC").unwrap(), Coin { name: "BTC".into(), bare: "BTC".into(), mult: 1.0 });
        assert_eq!(Coin::parse("1000PEPE").unwrap().mult, 1000.0);
        assert_eq!(Coin::parse("1000PEPE").unwrap().hyperliquid().as_deref(), Some("kPEPE"));
        assert_eq!(Coin::parse("1INCH").unwrap().bare, "1INCH");
        assert_eq!(Coin::parse("1000000MOG").unwrap().mult, 1_000_000.0);
        assert!(Coin::parse("btc").is_none());
        assert!(Coin::parse("BTC-USD").is_none());
    }

    // Captured 2026-09-23.
    #[test]
    fn current_readings_are_one_sided_coins() {
        let v: Value = serde_json::from_str(r#"{"symbol":"BTCUSDT","openInterest":"106186.376","time":1790140941065}"#).unwrap();
        assert_eq!(parse_binance_current(&v), Some(106_186.376));
        let v: Value = serde_json::from_str(r#"{"retCode":0,"result":{"list":[{"symbol":"BTCUSDT","openInterest":"61800.723","singleOpenInterest":"30900.362","markPrice":"86800.00"}]}}"#).unwrap();
        assert_eq!(parse_bybit_ticker(&v), Some((30_900.362, 86_800.0)));
        let of = |all: Markets, market: &str| all.get(market).copied();
        let v: Value = serde_json::from_str(r#"{"code":"0","data":[{"instId":"BTC-USDT-SWAP","oi":"3001119.97","oiCcy":"30011.1997","oiUsd":"2603498584.05"}]}"#).unwrap();
        assert_eq!((of(parse_okx(&v), "BTC-USDT-SWAP"), of(parse_okx(&v), "ETH-USDT-SWAP")), (Some(30_011.1997), None));
        // BloFin's, captured 2026-11-27: coins, not its contracts.
        let v: Value = serde_json::from_str(r#"{"code":"0","msg":"success","data":[{"instId":"PEPE-USDT","openInterest":"66101","openInterestCurrency":"661010000000","ts":"1795716240000"}]}"#).unwrap();
        assert_eq!(of(parse_blofin(&v), "PEPE-USDT"), Some(661_010_000_000.0));
        // Bitfinex's, captured 2026-12-08: coins in the nineteenth field.
        let v: Value = serde_json::from_str(r#"[["tBTCF0:USTF0",1796725860000,null,47557.57,47542,null,58185428.58,null,1796745600000,0.00018435,2891,null,0.00049571,null,null,47542.7069,null,null,10070.28257781,null,null,null,0.0005,0.0025]]"#).unwrap();
        assert_eq!(of(parse_bitfinex(&v), "tBTCF0:USTF0"), Some(10_070.282_577_81));
        // Kraken's and HTX's, captured 2026-12-08.
        let v = serde_json::json!({"result": "success", "tickers": [{"symbol": "PF_XBTUSD", "markPrice": 47505.9, "openInterest": 2302.0969}]});
        assert_eq!(of(parse_kraken(&v), "PF_XBTUSD"), Some(2302.0969));
        let v = serde_json::json!({"status": "ok", "data": [{"volume": 1099158, "amount": "1099.158", "symbol": "BTC", "contract_code": "BTC-USDT"}]});
        assert_eq!(of(parse_htx(&v), "BTC-USDT"), Some(1099.158));
        // Gate's, captured 2026-12-31: its total is both sides, its contract list's position_size 403336947.
        let v = serde_json::json!([{"contract": "BTC_USDT", "total_size": "806673894", "quanto_multiplier": "0.0001", "mark_price": "51408.82"}]);
        assert!((of(parse_gate(&v), "BTC_USDT").unwrap() - 40_333.69).abs() < 0.01);
        let v: Value = serde_json::from_str(r#"{"result":[{"instrument_name":"BTC-PERPETUAL","open_interest":851127620,"mark_price":86829.05}]}"#).unwrap();
        assert!((parse_deribit(&v).unwrap() - 9802.337).abs() < 0.01);
        let v: Value = serde_json::from_str(r#"[{"universe":[{"name":"BTC"},{"name":"kPEPE"}]},[{"openInterest":"46244.4424"},{"openInterest":"9"}]]"#).unwrap();
        assert_eq!((of(parse_hyperliquid(&v), "BTC"), of(parse_hyperliquid(&v), "kPEPE"), of(parse_hyperliquid(&v), "ETH")), (Some(46_244.4424), Some(9.0), None));
        let oi: Value = serde_json::from_str(r#"{"symbol":"BTCUSD_PERP","openInterest":"12102006"}"#).unwrap();
        let premium: Value = serde_json::from_str(r#"[{"symbol":"BTCUSD_PERP","markPrice":"86744.89"}]"#).unwrap();
        assert!((parse_binance_coin(&oi, &premium, "BTC").unwrap() - 13_951.26).abs() < 0.01);
    }

    #[test]
    fn exchanges_read_whole_give_each_coin_its_own_market() {
        let one = |rows: &[(&str, f64)]| Ok(rows.iter().map(|(m, v)| (m.to_string(), *v)).collect::<Markets>());
        let all = Whole {
            bitfinex: one(&[("tBTCF0:USTF0", 1.0), ("tPEPEF0:USTF0", 7_000.0)]),
            blofin: one(&[("BTC-USDT", 2.0), ("PEPE-USDT", 8_000.0)]),
            bitget_usdt: Ok(parse_bitget(&json!({ "data": [
                { "symbol": "BTCUSDT", "holdingAmount": "30" }, { "symbol": "PEPEUSDT", "holdingAmount": "32000" }, { "symbol": "XAUUSDT", "holdingAmount": "34" },
                { "symbol": "CATUSDT", "holdingAmount": "99" }, { "symbol": "1000CATUSDT", "holdingAmount": "36" }, { "symbol": "1MBABYDOGEUSDT", "holdingAmount": "38" }] }))),
            bitget_usdc: Ok(parse_bitget(&json!({ "data": [{ "symbol": "BTCPERP", "holdingAmount": "40" }] }))),
            gate: one(&[("BTC_USDT", 12.0), ("PEPE_USDT", 13_000.0), ("CAT_USDT", 14.0)]),
            htx_usdt: one(&[("BTC-USDT", 3.0)]),
            htx_usd: one(&[("BTC-USD", 4.0)]),
            hyperliquid: one(&[("BTC", 5.0), ("kPEPE", 9.0)]),
            kraken: one(&[("PF_XBTUSD", 6.0)]),
            okx: one(&[("BTC-USDT-SWAP", 10.0), ("BTC-USD-SWAP", 11.0), ("PEPE-USDT-SWAP", 12_000.0)]),
            xyz: Ok(parse_xyz(&json!([{ "universe": [{ "name": "xyz:GOLD" }, { "name": "xyz:BTC" }] }, [{ "openInterest": "42" }, { "openInterest": "44" }]]))),
        };
        let read = |coin: &str| OiVenue::ALL.into_iter().filter_map(|v| Some((v.id(), all.coins(v, &Coin::parse(coin).unwrap())?.unwrap()?))).collect::<Vec<_>>();
        assert_eq!(read("BTC"), [("okx-usdt", 10.0), ("hyperliquid-usd", 5.0), ("blofin-usdt", 2.0), ("bitfinex-usdt", 1.0), ("kraken-usd", 6.0), ("htx-usdt", 3.0), ("okx-usd", 11.0), ("htx-usd", 4.0), ("gate-usdt", 12.0), ("bitget-usdt", 15.0), ("bitget-usdc", 20.0)]);
        // Thousands of PEPE on every venue, Hyperliquid's as it counts them.
        assert_eq!(read("1000PEPE"), [("okx-usdt", 12.0), ("hyperliquid-usd", 9.0), ("blofin-usdt", 8.0), ("bitfinex-usdt", 7.0), ("gate-usdt", 13.0), ("bitget-usdt", 16.0)]);
        // Gate's CAT is a share, not the coin; so is Bitget's, whose coin is in thousands.
        assert_eq!((read("1000CAT"), read("CAT")), (vec![("bitget-usdt", 18.0)], vec![("bitget-usdt", 18_000.0)]));
        assert_eq!((read("1MBABYDOGE"), read("1000000BABYDOGE")), (vec![("bitget-usdt", 19.0)], vec![("bitget-usdt", 19.0)]));
        // Hyperliquid's gold is trade.xyz's, under a name of its own.
        assert_eq!(read("XAU"), [("bitget-usdt", 17.0), ("hyperliquid-xyz", 21.0)]);
        // The rest are asked coin by coin.
        let asked: Vec<&str> = OiVenue::ALL.into_iter().filter(|v| all.coins(*v, &Coin::parse("BTC").unwrap()).is_none()).map(OiVenue::id).collect();
        assert_eq!(asked, ["binance-usdt", "binance-usdc", "bybit-usdt", "bybit-usdc", "deribit-usd", "binance-usd", "bybit-usd"]);
    }

    #[test]
    fn a_list_that_fails_or_is_empty_unlists_nobody() {
        for answer in [Err("400 Bad Request: down".to_string()), Ok(json!({ "code": "50001", "data": [] })), Ok(json!([]))] {
            let failed = whole(answer, parse_okx).map(|_| None);
            assert!(matches!(reading(failed), Reading::Failed(_)));
        }
    }

    /// Every minute has its row as long as rounds start less than a minute apart,
    /// even with an exchange that never answers for any of the coins.
    #[test]
    fn a_round_ends_inside_its_minute_at_its_slowest() {
        let slowest = READ * (1 + MAX_COINS.div_ceil(AT_ONCE)) as u32;
        assert!(slowest.max(POLL) + Duration::from_secs(20) < Duration::from_secs(60), "{slowest:?}");
    }

    #[test]
    fn histories_come_back_oldest_first() {
        let v: Value = serde_json::from_str(r#"[{"sumOpenInterest":"106275.503","timestamp":1790140500000},{"sumOpenInterest":"106310.407","timestamp":1790140800000}]"#).unwrap();
        assert_eq!(parse_binance_history(&v), vec![(1_790_140_500_000, 106_275.503), (1_790_140_800_000, 106_310.407)]);
        let v: Value = serde_json::from_str(r#"{"retCode":0,"result":{"list":[{"openInterest":"61846.748","singleOpenInterest":"30923.374","timestamp":"1790140800000"},{"openInterest":"61781.966","singleOpenInterest":"30890.983","timestamp":"1790140500000"}]}}"#).unwrap();
        assert_eq!(parse_bybit_history(&v), vec![(1_790_140_500_000, 30_890.983), (1_790_140_800_000, 30_923.374)]);
        let v: Value = serde_json::from_str(r#"{"code":"0","data":[["1790140500000","3004981.26","30049.8126","2611331719.92"],["1790140200000","3005435.61","30054.3561","2611849773.38"]]}"#).unwrap();
        assert_eq!(parse_okx_history(&v), vec![(1_790_140_200_000, 30_054.3561), (1_790_140_500_000, 30_049.8126)]);
        let v: Value = serde_json::from_str(r#"{"retCode":0,"result":{"list":[["1790140800000","86836.7","86879.48","86727","86783.06"]]}}"#).unwrap();
        assert_eq!(parse_bybit_marks(&v).get(&1_790_140_800_000), Some(&86_783.06));
        // Gate's, captured 2026-12-31: one side of the two, at the end of the five minutes the row is named by.
        let v = serde_json::json!([{"time": 1_798_692_600, "open_interest": 807_205_316, "open_interest_usd": 4_149_747_279.328712, "mark_price": 51_408.82}, {"time": 1_798_692_900, "open_interest": 0, "open_interest_usd": 0, "mark_price": 0}]);
        let got = parse_gate_history(&v, FIVE_MINUTES);
        assert_eq!((got.len(), got[0].0), (1, 1_798_692_900_000));
        assert!((got[0].1 - 40_360.27).abs() < 0.01, "{got:?}");
    }

    /// Files keep a column a venue in this order: a new one goes at the end.
    #[test]
    fn the_columns_keep_their_order_and_a_total_is_the_six_big_exchanges() {
        let all: Vec<&str> = OiVenue::ALL.iter().map(|v| v.id()).collect();
        assert_eq!(all, ["binance-usdt", "binance-usdc", "bybit-usdt", "bybit-usdc", "okx-usdt", "deribit-usd", "hyperliquid-usd", "blofin-usdt", "bitfinex-usdt", "kraken-usd", "htx-usdt", "binance-usd", "bybit-usd", "okx-usd", "htx-usd", "gate-usdt", "bitget-usdt", "bitget-usdc", "hyperliquid-xyz"]);
        // Every market recorded of the six, and none of another exchange.
        let six = ["binance", "bybit", "okx", "hyperliquid", "gate", "bitget"];
        for venue in OiVenue::ALL {
            let big = six.contains(&venue.id().split('-').next().unwrap());
            assert_eq!(OiVenue::TOTAL.contains(&venue), big, "{}", venue.id());
        }
        // trade.xyz's gold is halved as it is recorded, Hyperliquid's own as it is read.
        assert!(OiVenue::ALL.iter().all(|v| (v.sides() == 2.0) == (*v == OiVenue::Hyperliquid)));
        assert_eq!([once("hyperliquid-usd", 6.0), once("hyperliquid-xyz", 6.0), once("binance-usdt", 6.0)], [3.0, 6.0, 6.0]);
        assert_eq!(OiVenue::parse("gate-usdt"), Some(OiVenue::GateUsdt));
    }

    #[test]
    fn an_unknown_symbol_is_unlisted_not_failing() {
        assert_eq!(reading(Ok(Some(5.0))), Reading::Coins(5.0));
        assert_eq!(reading(Ok(None)), Reading::Unlisted);
        assert_eq!(reading(Err("400 Bad Request: {\"code\":-1121}".into())), Reading::Unlisted);
        assert!(matches!(reading(Err("error sending request".into())), Reading::Failed(_)));
    }

    #[test]
    fn venues_are_summed_and_a_quiet_one_carries_forward() {
        let c = |v: f64| Ohlc { open: v, high: v + 1.0, low: v - 1.0, close: v };
        let rows = vec![
            ("a".to_string(), 0, c(10.0)),
            ("b".to_string(), 0, c(20.0)),
            ("a".to_string(), 60_000, c(11.0)),
            // b says nothing at 60 000: its 20 carries.
        ];
        let out = aggregate(&rows, &HashMap::new());
        assert_eq!(out[0], (0, Ohlc { open: 30.0, high: 32.0, low: 28.0, close: 30.0 }));
        assert_eq!(out[1], (60_000, Ohlc { open: 31.0, high: 32.0, low: 30.0, close: 31.0 }));
        // A seed counts from the first bucket; one older than STALE_MS does not.
        let seed = HashMap::from([("c".to_string(), (-60_000, 5.0)), ("d".to_string(), (-STALE_MS - 60_000, 7.0))]);
        assert_eq!(aggregate(&rows, &seed)[0].1.close, 35.0);
    }

    #[test]
    fn a_venue_that_joins_later_is_estimated_before_it_did() {
        let flat = |v: f64| Ohlc { open: v, high: v, low: v, close: v };
        // `a` from the start at 100 then 200; `b` joins in the second bucket at 50 — a quarter of `a` there.
        let rows = vec![("a".to_string(), 0, flat(100.0)), ("a".to_string(), 60_000, flat(200.0)), ("b".to_string(), 60_000, flat(50.0))];
        let out = aggregate(&rows, &HashMap::new());
        assert_eq!(out[0].1.close, 125.0, "no cliff where b starts: it is a quarter of a before");
        assert_eq!(out[1].1.close, 250.0);
    }
}
