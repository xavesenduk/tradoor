// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! The busiest coins' closes, for the Spaghetti Chart: two hundred of Binance's
//! perpetuals at one bar length in one small file (`tradoor_codec::closes`).
//!
//! Read from the exchange once for everyone. A browser that fetched them itself
//! would ask Binance 150 times for one chart, and those that reach it only
//! through this server would spend its whole allowance on four charts a minute.
//! Here a length is read when someone first asks for it, then a bar at a time,
//! when a bar has closed and someone asks again; older bars follow slowly in
//! the background once a chart scrolls to them. Nothing is read for no one, and
//! a length nobody has asked for in an hour is let go.
//!
//! Every request goes through the server's one budget for the exchange
//! (`tradoor_limits`): at worst, all seven lengths watched, some 260 of
//! Binance's 2,400 a minute.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::json;
use tokio::sync::watch;
use tradoor_codec::closes::{pack, Closes};
use tradoor_codec::decimal::{parse_decimal, rescale};
use tradoor_core::timeframe::Interval;
use tradoor_limits::Limited;
use tradoor_store::now_ms;
use tradoor_venues::{binance, MarketRef, Venue};

use crate::api::AppState;
use crate::screener::Screener;

/// The lengths kept: a chart's own are these, or folded from one of them.
const LENGTHS: [Interval; 7] = [Interval::M1, Interval::M5, Interval::M15, Interval::M30, Interval::H1, Interval::H4, Interval::D1];
const COINS: usize = 200;
/// Bars held a coin.
const BARS: usize = 1_500;
/// Bars a request: Binance counts two for up to 499, five for up to 1,000, ten beyond.
const PAGE: usize = 499;
const AT_ONCE: usize = 6;
/// The first read of a length is handed out this many coins at a time, busiest first: all of them take some twenty seconds.
const PART: usize = 40;
/// Between two requests for older bars: two hundred coins' take two minutes.
const OLDER_EVERY: Duration = Duration::from_millis(300);
/// How long a first request waits for the file.
const WAIT: Duration = Duration::from_secs(15);
/// Not tried again sooner than this after a read that failed.
const RETRY_MS: i64 = 10_000;
/// How long the server's own drawing of a length waits for it to be read whole.
const WHOLE: Duration = Duration::from_secs(60);
const IDLE_MS: i64 = 3_600_000;

/// A coin's closes, and whether the exchange has none older.
#[derive(Clone, Default)]
struct Coin {
    closes: Closes,
    whole: bool,
    /// The bar that was running when it was last read: a read tried again asks only for those that failed.
    read: i64,
}

struct Kept {
    ms: i64,
    interval: Interval,
    /// Busiest first.
    coins: RwLock<Vec<Coin>>,
    /// Counted up at each read, for those waiting for the first.
    read: watch::Sender<u64>,
    reading: AtomicBool,
    digging: AtomicBool,
    /// The bar now running when it was last read whole, and when a read last began.
    read_bar: AtomicI64,
    tried: AtomicI64,
    asked: AtomicI64,
    /// The file at each length asked for, and the read it was made after.
    files: Mutex<HashMap<usize, (u64, Bytes)>>,
}

pub struct Keeper {
    http: reqwest::Client,
    screener: Arc<Screener>,
    kept: Mutex<HashMap<Interval, Arc<Kept>>>,
}

/// Closes read, `(open time, close)` oldest first, over those held: the same bars replaced, newer ones added, one
/// missing between two the price before it.
fn lay(c: &mut Closes, ms: i64, rows: &[(i64, &str)]) {
    for (time, close) in rows {
        let Some((ticks, scale)) = parse_decimal(close).filter(|(t, _)| *t > 0) else { continue };
        if scale > c.scale {
            let finer: Option<Vec<i64>> = c.ticks.iter().map(|t| rescale(*t, c.scale, scale)).collect();
            let Some(finer) = finer else { continue };
            (c.ticks, c.scale) = (finer, scale);
        }
        let Some(ticks) = rescale(ticks, scale, c.scale) else { continue };
        let bar = time.div_euclid(ms);
        // The first, or so far on that what is held would only be a flat line up to it.
        if c.ticks.is_empty() || bar - c.first >= (c.ticks.len() + BARS) as i64 {
            (c.first, c.ticks) = (bar, vec![ticks]);
            continue;
        }
        if bar < c.first {
            continue;
        }
        let at = (bar - c.first) as usize;
        let last = *c.ticks.last().expect("not empty");
        while c.ticks.len() < at {
            c.ticks.push(last);
        }
        if at == c.ticks.len() { c.ticks.push(ticks) } else { c.ticks[at] = ticks }
    }
    if c.ticks.len() > BARS {
        let over = c.ticks.len() - BARS;
        c.ticks.drain(..over);
        c.first += over as i64;
    }
}

/// A page of older bars put before those held.
fn dig(c: &mut Closes, ms: i64, rows: &[(i64, &str)]) {
    let mut older = Closes { symbol: c.symbol.clone(), ..Closes::default() };
    let first = c.first;
    let before: Vec<(i64, &str)> = rows.iter().filter(|(t, _)| t.div_euclid(ms) < first).copied().collect();
    lay(&mut older, ms, &before);
    if older.ticks.is_empty() {
        return;
    }
    let scale = older.scale.max(c.scale);
    let at = |list: &[i64], from: u8| -> Option<Vec<i64>> { list.iter().map(|t| rescale(*t, from, scale)).collect() };
    let (Some(mut ticks), Some(held)) = (at(&older.ticks, older.scale), at(&c.ticks, c.scale)) else { return };
    let last = *ticks.last().expect("not empty");
    ticks.resize((first - older.first) as usize, last);
    ticks.extend(held);
    let over = ticks.len().saturating_sub(BARS);
    ticks.drain(..over);
    *c = Closes { symbol: std::mem::take(&mut c.symbol), scale, first: older.first + over as i64, ticks };
}

/// The newest `bars` of a coin, with no more decimals than it needs.
fn newest(c: &Closes, bars: usize) -> Closes {
    let from = c.ticks.len().saturating_sub(bars);
    let mut out = Closes { symbol: c.symbol.clone(), scale: c.scale, first: c.first + from as i64, ticks: c.ticks[from..].to_vec() };
    while out.scale > 0 && out.ticks.iter().all(|t| t % 10 == 0) {
        out.ticks.iter_mut().for_each(|t| *t /= 10);
        out.scale -= 1;
    }
    out
}

impl Keeper {
    pub fn start(doh: &Arc<crate::dns::Doh>, screener: Arc<Screener>) -> anyhow::Result<Arc<Self>> {
        let http = reqwest::Client::builder().dns_resolver(doh.resolver()).user_agent(concat!("tradoor/", env!("CARGO_PKG_VERSION"))).timeout(Duration::from_secs(20)).build()?;
        let s = Arc::new(Self { http, screener, kept: Mutex::new(HashMap::new()) });
        let keeper = s.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(600)).await;
                keeper.kept.lock().expect("kept").retain(|_, k| now_ms() - k.asked.load(Ordering::Relaxed) < IDLE_MS);
            }
        });
        Ok(s)
    }

    fn kept(&self, interval: Interval) -> Option<Arc<Kept>> {
        let ms = interval.ms().filter(|_| LENGTHS.contains(&interval))?;
        let mut kept = self.kept.lock().expect("kept");
        let k = kept.entry(interval).or_insert_with(|| {
            Arc::new(Kept { ms, interval, coins: RwLock::default(), read: watch::channel(0).0, reading: AtomicBool::new(false), digging: AtomicBool::new(false), read_bar: AtomicI64::new(0), tried: AtomicI64::new(0), asked: AtomicI64::new(0), files: Mutex::default() })
        });
        k.asked.store(now_ms(), Ordering::Relaxed);
        Some(k.clone())
    }

    /// One page of a coin's bars: the newest `limit`, or those before `end`.
    async fn page(&self, k: &Kept, symbol: &str, limit: usize, end: Option<i64>) -> Result<Vec<(i64, String)>, String> {
        let market = MarketRef::new(Venue::BinancePerp, symbol).ok_or("no such market")?;
        let url = binance::klines_url(binance::default_rest(Venue::BinancePerp), &market, k.interval, None, end, limit as u32);
        let resp = self.http.get(url).send_limited().await.map_err(|e| e.to_string())?;
        let status = resp.status();
        let body = resp.text().await.map_err(|e| e.to_string())?;
        if !status.is_success() {
            return Err(format!("{status}: {}", body.chars().take(200).collect::<String>()));
        }
        Ok(binance::parse_klines(&body).map_err(|e| e.to_string())?.into_iter().map(|b| (b.open_time, b.close)).collect())
    }

    /// Every coin brought up to now: a page for one not held, a bar or two for the rest.
    async fn refresh(self: Arc<Self>, k: Arc<Kept>) {
        let bar = now_ms().div_euclid(k.ms);
        let held: HashMap<String, Coin> = k.coins.read().expect("coins").iter().map(|c| (c.closes.symbol.clone(), c.clone())).collect();
        let symbols = self.screener.busiest(COINS);
        let mut pages = futures_util::stream::iter(symbols.into_iter().map(|symbol| {
            let mut coin = held.get(&symbol).cloned().unwrap_or_default();
            let (s, k) = (self.clone(), k.clone());
            async move {
                if coin.read == bar {
                    return (coin, 0, Ok(Vec::new()));
                }
                let last = coin.closes.first + coin.closes.ticks.len() as i64 - 1;
                let limit = if coin.closes.ticks.is_empty() { PAGE } else { ((bar - last + 2).max(2) as usize).min(PAGE) };
                let got = s.page(&k, &symbol, limit, None).await;
                coin.closes.symbol = symbol;
                (coin, limit, got)
            }
        }))
        .buffered(AT_ONCE);
        let (mut coins, mut failed) = (Vec::with_capacity(COINS), None);
        while let Some((mut coin, limit, got)) = pages.next().await {
            match got {
                Ok(rows) => {
                    coin.read = bar;
                    coin.whole |= limit == PAGE && coin.closes.ticks.is_empty() && rows.len() < PAGE;
                    lay(&mut coin.closes, k.ms, &rows.iter().map(|(t, c)| (*t, c.as_str())).collect::<Vec<_>>());
                }
                Err(e) => failed = Some(e),
            }
            if !coin.closes.ticks.is_empty() {
                coins.push(coin);
                if held.is_empty() && coins.len() % PART == 0 {
                    k.coins.write().expect("coins").clone_from(&coins);
                    k.read.send_modify(|n| *n += 1);
                }
            }
        }
        drop(pages);
        if let Some(e) = &failed {
            tracing::warn!(interval = k.interval.as_str(), error = %e, "closes not all read");
        }
        if !coins.is_empty() {
            // Older bars dug up while this read ran are kept: only the newest ones are laid over them.
            let mut now = k.coins.write().expect("coins");
            let mut dug: HashMap<String, Coin> = now.drain(..).map(|c| (c.closes.symbol.clone(), c)).collect();
            for c in &mut coins {
                if let Some(d) = dug.remove(&c.closes.symbol).filter(|d| d.closes.first < c.closes.first && d.closes.scale == c.closes.scale) {
                    let gap = (c.closes.first - d.closes.first) as usize;
                    if gap <= d.closes.ticks.len() {
                        let mut ticks = d.closes.ticks[..gap].to_vec();
                        ticks.append(&mut c.closes.ticks);
                        let over = ticks.len().saturating_sub(BARS);
                        ticks.drain(..over);
                        (c.closes.first, c.closes.ticks, c.whole) = (d.closes.first + over as i64, ticks, d.whole);
                    }
                }
            }
            *now = coins;
            drop(now);
            if failed.is_none() {
                k.read_bar.store(bar, Ordering::Relaxed);
            }
            k.read.send_modify(|n| *n += 1);
        }
        k.reading.store(false, Ordering::Release);
    }

    /// Older bars, a page of one coin at a time, the busiest first, until each has all that is kept.
    async fn older(self: Arc<Self>, k: Arc<Kept>) {
        loop {
            let next = k.coins.read().expect("coins").iter().find(|c| !c.whole && c.closes.ticks.len() < BARS).map(|c| (c.closes.symbol.clone(), c.closes.first));
            let Some((symbol, first)) = next else { break };
            // Stopped where nobody looks any more.
            if now_ms() - k.asked.load(Ordering::Relaxed) > IDLE_MS {
                break;
            }
            let Ok(rows) = self.page(&k, &symbol, PAGE, Some(first * k.ms - 1)).await else { break };
            {
                let mut coins = k.coins.write().expect("coins");
                if let Some(c) = coins.iter_mut().find(|c| c.closes.symbol == symbol) {
                    let before = c.closes.first;
                    dig(&mut c.closes, k.ms, &rows.iter().map(|(t, c)| (*t, c.as_str())).collect::<Vec<_>>());
                    c.whole |= rows.len() < PAGE || c.closes.first >= before;
                }
            }
            k.read.send_modify(|n| *n += 1);
            tokio::time::sleep(OLDER_EVERY).await;
        }
        k.digging.store(false, Ordering::Release);
    }

    /// A length asked for: read on where a bar has closed since.
    fn asked(self: &Arc<Self>, interval: Interval) -> Option<Arc<Kept>> {
        let k = self.kept(interval)?;
        let now = now_ms();
        let stale = k.read_bar.load(Ordering::Relaxed) < now.div_euclid(k.ms);
        if stale && now - k.tried.load(Ordering::Relaxed) > RETRY_MS && !k.reading.swap(true, Ordering::AcqRel) {
            k.tried.store(now, Ordering::Relaxed);
            tokio::spawn(self.clone().refresh(k.clone()));
        }
        Some(k)
    }

    /// Whether older bars of it are still to come, now dug for: only where all that is kept is asked for.
    fn short(self: &Arc<Self>, k: &Arc<Kept>, bars: usize) -> bool {
        let short = bars == BARS && k.coins.read().expect("coins").iter().any(|c| !c.whole && c.closes.ticks.len() < bars);
        if short && !k.digging.swap(true, Ordering::AcqRel) {
            tokio::spawn(self.clone().older(k.clone()));
        }
        short
    }

    /// Every coin's closes, for the lines the server draws itself (`crate::spaghetti`): once all are read up to the bar
    /// now running, and back `bars` of them at least. None where they are not yet; whoever asks again finds more of them read.
    pub async fn whole(self: &Arc<Self>, interval: Interval, bars: usize) -> Option<Vec<Closes>> {
        let until = tokio::time::Instant::now() + WHOLE;
        loop {
            let k = self.asked(interval)?;
            let mut read = k.read.subscribe();
            let late = tokio::time::Instant::now() >= until;
            // One coin the exchange does not answer for keeps none of the others back for good.
            if k.read_bar.load(Ordering::Relaxed) >= now_ms().div_euclid(k.ms) || (late && !k.reading.load(Ordering::Acquire)) {
                let short = self.short(&k, if bars > PAGE - 9 { BARS } else { PAGE });
                let coins = k.coins.read().expect("coins");
                return (!short && !coins.is_empty()).then(|| coins.iter().map(|c| c.closes.clone()).collect());
            }
            if late {
                return None;
            }
            let _ = tokio::time::timeout(Duration::from_secs(2), read.changed()).await;
        }
    }

    /// The file for `bars` bars, and what is still to come: 2, the rest of the coins; 1, older bars.
    async fn file(self: &Arc<Self>, interval: Interval, bars: usize) -> Option<(Bytes, u8)> {
        let k = self.asked(interval)?;
        if k.coins.read().expect("coins").is_empty() {
            let mut read = k.read.subscribe();
            // Read since it was looked at: no waiting for the next.
            if k.coins.read().expect("coins").is_empty() {
                let _ = tokio::time::timeout(WAIT, read.changed()).await;
            }
        }
        let short = self.short(&k, bars);
        let part = k.read_bar.load(Ordering::Relaxed) == 0 && k.reading.load(Ordering::Acquire);
        let more = if part { 2 } else { u8::from(short) };
        let version = *k.read.borrow();
        if let Some((_, file)) = k.files.lock().expect("files").get(&bars).filter(|(v, _)| *v == version) {
            return Some((file.clone(), more));
        }
        let list: Vec<Closes> = k.coins.read().expect("coins").iter().map(|c| newest(&c.closes, bars)).collect();
        if list.is_empty() {
            return None;
        }
        let file = Bytes::from(pack(list.iter()));
        k.files.lock().expect("files").insert(bars, (version, file.clone()));
        Some((file, more))
    }
}

#[derive(Deserialize)]
pub struct Params {
    interval: String,
    bars: Option<usize>,
}

/// `GET /api/closes?interval=1m&bars=500`: 500 bars, or all kept with any more. `x-more` says what is still being read: 2, the rest of the coins; 1, older bars.
pub async fn file(State(state): State<AppState>, Query(p): Query<Params>) -> Response {
    let bars = if p.bars.unwrap_or(0) > 500 { BARS } else { 500 };
    let Some(interval) = Interval::parse(&p.interval).filter(|i| LENGTHS.contains(i)) else { return StatusCode::BAD_REQUEST.into_response() };
    match state.closes.file(interval, bars).await {
        Some((file, more)) => ([(header::CONTENT_TYPE, "application/octet-stream"), (header::CACHE_CONTROL, "no-store"), (header::HeaderName::from_static("x-more"), ["0", "1", "2"][usize::from(more)])], file).into_response(),
        None => (StatusCode::SERVICE_UNAVAILABLE, [(header::RETRY_AFTER, "10"), (header::CACHE_CONTROL, "no-store")]).into_response(),
    }
}

/// `GET /api/closes/now`: Binance perpetuals' last prices as the screener reads them, for a browser that cannot reach Binance.
pub async fn now(State(state): State<AppState>) -> Response {
    ([(header::CACHE_CONTROL, "public, max-age=10")], Json(json!({ "prices": state.screener.binance_prices() }))).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    const M: i64 = 60_000;

    fn coin(first: i64, ticks: &[i64], scale: u8) -> Closes {
        Closes { symbol: "X".into(), scale, first, ticks: ticks.to_vec() }
    }

    #[test]
    fn new_bars_go_over_the_running_one_and_after_it() {
        let mut c = coin(100, &[10, 11, 12], 1);
        lay(&mut c, M, &[(102 * M, "1.3"), (103 * M, "1.4"), (105 * M, "1.6")]);
        assert_eq!(c, coin(100, &[10, 11, 13, 14, 14, 16], 1), "a bar the exchange left out keeps the price before it");
        lay(&mut c, M, &[(105 * M, "1.65")]);
        assert_eq!(c, coin(100, &[100, 110, 130, 140, 140, 165], 2), "a finer price makes the others finer");
        lay(&mut c, M, &[(90 * M, "9"), (106 * M, "nonsense"), (106 * M, "0")]);
        assert_eq!(c.ticks.len(), 6);
    }

    #[test]
    fn older_bars_go_before_and_only_so_many_are_kept() {
        let mut c = coin(100, &[10, 11], 1);
        dig(&mut c, M, &[(97 * M, "0.75"), (98 * M, "0.80"), (100 * M, "5")]);
        assert_eq!(c, coin(97, &[75, 80, 80, 100, 110], 2), "a gap filled, the bars held untouched");
        let rows: Vec<(i64, String)> = (0..2_000).map(|i| (i * M, format!("{}", i + 1))).collect();
        let mut c = Closes::default();
        lay(&mut c, M, &rows.iter().map(|(t, p)| (*t, p.as_str())).collect::<Vec<_>>());
        assert_eq!((c.first, c.ticks.len(), c.ticks[0]), (500, BARS, 501));
        // A coin come back after days: started over, not a flat line up to now.
        lay(&mut c, M, &[(9_000 * M, "7")]);
        assert_eq!((c.first, c.ticks), (9_000, vec![7]));
    }

    #[test]
    fn a_file_holds_the_newest_bars_and_no_needless_decimals() {
        let c = coin(100, &[4_842_890, 4_842_900, 4_841_000], 2);
        assert_eq!(newest(&c, 2), coin(101, &[48_429, 48_410], 0));
        assert_eq!(newest(&c, 500), coin(100, &[484_289, 484_290, 484_100], 1));
    }
}
