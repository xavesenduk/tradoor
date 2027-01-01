// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! A footprint's history: hours of volume by price, kept for good.
//!
//! Minutes are trimmed after a month (footprint.rs). Before they go, each hour
//! of them is added up into a row of its own, and hours are what a chart of
//! hours or days is built from — a day of minutes is fourteen hundred rows and
//! a day of hours twenty-four.
//!
//! Hours from before the server recorded are read from Binance's archive of
//! every trade (data.binance.vision, aggTrades). `TRADOOR_FOOTPRINT_HISTORY`
//! names a market and a first day — `binance-perp:BTCUSDT@2026-01-01` — and the
//! server reads each month since, then each day of this one: one file at a
//! time, downloaded beside the data, checked against its checksum, added up,
//! deleted, and marked read so a restart carries on. Bitget's markets are read
//! the same way from its files of every trade, a day at a time (days of UTC+8,
//! cut into parts of 100,000 trades; kept since 2024-04-20), Gate's from a file a month
//! and its REST (footprint_gate.rs), Lighter's from a file a day of all its markets
//! (footprint_lighter_files.rs), both the newest first. An archived hour stands
//! over one added up from recorded minutes: the archive misses no trade, and a
//! recorder that restarted did. The minutes of the last month on Binance are put
//! right by it the same way, a day later, from the file the trade sizes read
//! (`mend`; sizes.rs), those on Bybit and Bitget from the files they publish
//! (`mend_published`), and those on Gate and Lighter as their history is read
//! (`keep_day`).

use tradoor_limits::Limited;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use anyhow::{anyhow, bail, Context};
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::time::sleep;
use tradoor_store::now_ms;
use tradoor_venues::{MarketRef, Venue};

use crate::api::{aside, ApiError, ApiResult, AppState};
use crate::dns::Doh;
use crate::footprint::{tick_of, unpack, Bar};
use crate::{footprint_gate, footprint_lighter_files};
use crate::liquidations::Answer;

const HOUR: i64 = 3_600_000;
const MINUTE: i64 = 60_000;
const DAY: i64 = 24 * HOUR;
/// How often finished hours of recorded minutes are added up.
const ROLL_EVERY: Duration = Duration::from_secs(300);
/// How long after an hour ends its last minutes are surely written down.
const SETTLED: i64 = 5 * MINUTE;
/// How often the archive is looked at again for a day it did not have yet.
const ARCHIVE_EVERY: Duration = Duration::from_secs(6 * 3_600);
/// Bars one request may ask for.
const MAX_BARS: i64 = 1_000;
/// Rows a typical bar is sent at most, when the chart fits them to its zoom.
const MAX_FINE_ROWS: i64 = 200;
/// The minutes after the newest hour row a chart is sent as well, so the bar
/// still forming is whole; past this the hours will have caught up.
const RECENT: i64 = 6 * HOUR;

/// How far an hour's delta swung from the hour's open, read at each minute's
/// close, in coins and in dollars: the most it reached, the least, and where
/// it ended.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Swing {
    pub delta: f64,
    pub up: f64,
    pub down: f64,
    pub delta_usd: f64,
    pub up_usd: f64,
    pub down_usd: f64,
}

impl Swing {
    /// A minute closed, having traded `delta` coins net, worth `usd`.
    fn minute(&mut self, delta: f64, usd: f64) {
        self.delta += delta;
        self.delta_usd += usd;
        self.up = self.up.max(self.delta);
        self.down = self.down.min(self.delta);
        self.up_usd = self.up_usd.max(self.delta_usd);
        self.down_usd = self.down_usd.min(self.delta_usd);
    }
}

/// An hour being added up, a trade or a level at a time, its minutes in order.
#[derive(Default)]
struct Hour {
    bar: Bar,
    swing: Swing,
    minute: Option<i64>,
    net: f64,
    net_usd: f64,
}

impl Hour {
    fn add(&mut self, minute: i64, level: i64, price: f64, buy: f64, sell: f64) {
        if self.minute != Some(minute) {
            self.close_minute();
            self.minute = Some(minute);
        }
        let at = self.bar.levels.entry(level).or_insert((0.0, 0.0));
        at.0 += buy;
        at.1 += sell;
        self.net += buy - sell;
        self.net_usd += (buy - sell) * price;
    }

    fn close_minute(&mut self) {
        if self.minute.is_some() {
            self.swing.minute(self.net, self.net_usd);
            self.net = 0.0;
            self.net_usd = 0.0;
        }
    }

    fn finish(mut self) -> (Bar, Swing) {
        self.close_minute();
        (self.bar, self.swing)
    }
}

/// An archive's trades, in order, added up into hours.
struct Hours {
    tick: f64,
    out: BTreeMap<i64, (Bar, Swing)>,
    current: Option<(i64, Hour)>,
}

impl Hours {
    fn new(tick: f64) -> Self {
        Self { tick, out: BTreeMap::new(), current: None }
    }

    fn add(&mut self, t: &Trade) {
        let hour = t.at - t.at.rem_euclid(HOUR);
        if self.current.as_ref().map(|(h, _)| *h) != Some(hour) {
            self.close();
        }
        let (_, sum) = self.current.get_or_insert_with(|| (hour, Hour::default()));
        let (buy, sell) = if t.buy { (t.qty, 0.0) } else { (0.0, t.qty) };
        sum.add(t.at - t.at.rem_euclid(MINUTE), (t.price / self.tick).floor() as i64, t.price, buy, sell);
        sum.bar.trades += t.prints;
    }

    fn close(&mut self) {
        if let Some((h, sum)) = self.current.take() {
            self.out.insert(h, sum.finish());
        }
    }

    fn finish(mut self) -> BTreeMap<i64, (Bar, Swing)> {
        self.close();
        self.out
    }
}

/// A day of an archive as a footprint keeps it: its minutes and its hours, every trade in them.
/// Bitget's begin at 16:00 UTC, the hour of its midnight.
pub(crate) struct WholeDay {
    from: i64,
    minutes: BTreeMap<i64, Bar>,
    hours: Hours,
}

impl WholeDay {
    /// None for a market whose footprint is not recorded.
    pub(crate) fn of(market: &str, from: i64) -> Option<Self> {
        tick_of(market).map(|tick| Self { from, minutes: BTreeMap::new(), hours: Hours::new(tick) })
    }

    /// The UTC day a moment is in.
    pub(crate) fn holding(market: &str, at: i64) -> Option<Self> {
        Self::of(market, at - at.rem_euclid(DAY))
    }

    pub(crate) fn from(&self) -> i64 {
        self.from
    }

    pub(crate) fn holds(&self, at: i64) -> bool {
        (self.from..self.from + DAY).contains(&at)
    }

    /// The coins traded between two moments, whole minutes.
    pub(crate) fn coins(&self, span: std::ops::Range<i64>) -> f64 {
        self.minutes.range(span).flat_map(|(_, b)| b.levels.values()).map(|(buy, sell)| buy + sell).sum()
    }

    /// An hour's trades in the place of those it has.
    pub(crate) fn again(&mut self, hour: i64, trades: impl Iterator<Item = Trade>) {
        self.minutes.retain(|m, _| !(hour..hour + HOUR).contains(m));
        // Each hour begun anew is another sum, and the later one of an hour stands.
        self.hours.close();
        trades.for_each(|t| self.add(&t));
        self.hours.close();
    }

    pub(crate) fn add(&mut self, t: &Trade) {
        if !self.holds(t.at) {
            return;
        }
        self.minutes.entry(t.at - t.at.rem_euclid(MINUTE)).or_default().add((t.price / self.hours.tick).floor() as i64, t.qty, t.buy);
        self.hours.add(t);
    }
}

#[cfg(test)]
impl WholeDay {
    /// The coins bought and sold in all of it.
    pub(crate) fn sides(&self) -> (f64, f64) {
        self.minutes.values().flat_map(|b| b.levels.values()).fold((0.0, 0.0), |sum, l| (sum.0 + l.0, sum.1 + l.1))
    }

    /// The hours it was added up into, each with its trades.
    pub(crate) fn hourly(self) -> Vec<(i64, i64)> {
        self.hours.finish().into_iter().map(|(hour, (bar, _))| (hour, bar.trades)).collect()
    }
}

/// How `footprint_archive` names a day whose minutes were read, beside the hours of the same day: by
/// the date its file bears.
fn minutes_of(day: i64) -> String {
    format!("{} minutes", day_name(day))
}

/// Whether a day's minutes stand as the archive has them.
pub(crate) async fn is_mended(pool: &deadpool_postgres::Pool, market: &str, day: i64) -> anyhow::Result<bool> {
    Ok(pool.get().await?.query_opt("SELECT 1 FROM footprint_archive WHERE market = $1 AND period = $2", &[&market, &minutes_of(day)]).await?.is_some())
}

/// A day out of the archive in the place of what was recorded of it: a restart or a socket that
/// dropped misses trades, the archive none. Its hours likewise.
pub(crate) async fn mend(pool: &deadpool_postgres::Pool, market: &str, day: i64, read: WholeDay) -> anyhow::Result<()> {
    let tick = read.hours.tick;
    let minutes: Vec<_> = read.minutes.into_iter().collect();
    if minutes.is_empty() {
        bail!("{market} {}: no trade in the archive's day", day_name(day));
    }
    let count = minutes.len() as i32;
    crate::settled::replace_minutes(pool, market, read.from, read.from + DAY, tick, &minutes).await?;
    let client = pool.get().await?;
    for (hour, (bar, swing)) in &read.hours.finish() {
        write_hour(&client, market, *hour, tick, bar, swing, true).await?;
    }
    drop(client);
    mark(pool, market, &minutes_of(day), count).await
}

/// Writes down that a part of an archive was read, for a restart to carry on after it.
async fn mark(pool: &deadpool_postgres::Pool, market: &str, period: &str, hours: i32) -> anyhow::Result<()> {
    pool.get()
        .await?
        .execute(
            "INSERT INTO footprint_archive (market, period, hours, read_at) VALUES ($1, $2, $3, $4) ON CONFLICT (market, period) DO UPDATE SET hours = EXCLUDED.hours, read_at = EXCLUDED.read_at",
            &[&market, &period, &hours, &now_ms()],
        )
        .await?;
    Ok(())
}

/// What of a market's archive was read.
async fn read_before(pool: &deadpool_postgres::Pool, market: &str) -> anyhow::Result<HashSet<String>> {
    Ok(pool.get().await?.query("SELECT period FROM footprint_archive WHERE market = $1", &[&market]).await?.iter().map(|r| r.get(0)).collect())
}

/// The files Bybit and Bitget publish of every trade of a day, which put its minutes right as
/// Binance's do (sizes.rs reads that one). Bybit's day is out an hour or two after it ends, Bitget's
/// a day and a half after.
struct Published {
    /// When the day named by a date begins, after its midnight UTC.
    begins: i64,
    /// How long after its end it is surely out, all the parts of it.
    out: i64,
    parse: fn(&str) -> Option<Trade>,
}

fn published(venue: Venue) -> Option<Published> {
    let bybit = |parse| Published { begins: 0, out: 3 * HOUR, parse };
    Some(match venue {
        Venue::BybitPerp => bybit(parse_bybit_perp),
        Venue::BybitSpot => bybit(parse_bybit_spot),
        Venue::BitgetPerp | Venue::BitgetSpot => Published { begins: -8 * HOUR, out: 36 * HOUR, parse: parse_bitget },
        _ => return None,
    })
}

/// Between two days read: they are large, and the server has other work.
const DAY_REST: Duration = Duration::from_secs(5);
/// Days of a market that may fail in one round before the rest of it waits for the next.
const FAILURES: u32 = 3;

/// The last `days` days of the markets recorded on Bybit and Bitget, each once, the newest first; and
/// each new one as its file is out.
async fn mend_published(pool: deadpool_postgres::Pool, http: reqwest::Client, dir: PathBuf, days: i64) {
    loop {
        for market in crate::footprint::markets() {
            let Some(of) = MarketRef::parse(&market).and_then(|m| published(m.venue)) else { continue };
            let (mut failed, mut missing) = (0, 0);
            let today = now_ms().div_euclid(DAY) * DAY;
            for back in 0..=days {
                let day = today - back * DAY;
                if now_ms() < day + of.begins + DAY + of.out {
                    continue;
                }
                match mend_one(&pool, &http, &dir, &market, day, &of).await {
                    Ok(Some(true)) => sleep(DAY_REST).await,
                    Ok(Some(false)) => {}
                    Ok(None) => missing += 1,
                    Err(e) => {
                        tracing::warn!(market, day = %day_name(day), error = %e, "putting a day of the footprint right");
                        failed += 1;
                        if failed == FAILURES {
                            break;
                        }
                    }
                }
            }
            if missing > 0 {
                tracing::warn!(market, missing, "days the exchange has not published");
            }
        }
        sleep(ARCHIVE_EVERY).await;
    }
}

/// One day put right: true if it was now, false if it had been, None if it is not published.
async fn mend_one(pool: &deadpool_postgres::Pool, http: &reqwest::Client, dir: &Path, market: &str, day: i64, of: &Published) -> anyhow::Result<Option<bool>> {
    if is_mended(pool, market, day).await? {
        return Ok(Some(false));
    }
    let started = std::time::Instant::now();
    let from = day + of.begins;
    let whole = WholeDay::of(market, from).ok_or_else(|| anyhow!("{market} is not recorded"))?;
    let files = parts(http, dir, market, day).await?;
    if files.is_empty() {
        return Ok(None);
    }
    let read = tokio::task::spawn_blocking({
        let (files, parse) = (files.clone(), of.parse);
        move || read_day(&files, parse, whole)
    })
    .await;
    files.iter().for_each(|f| { let _ = std::fs::remove_file(f); });
    let read = read??;
    // Every hour of these markets has trades: a file that ends before the day does is not all of it.
    if read.minutes.last_key_value().is_none_or(|(last, _)| *last < from + 23 * HOUR) {
        bail!("the file ends before the day does");
    }
    let trades: i64 = read.minutes.values().map(|b| b.trades).sum();
    mend(pool, market, day, read).await?;
    tracing::info!(market, day = %day_name(day), parts = files.len(), trades, secs = started.elapsed().as_secs(), "footprint day put right");
    Ok(Some(true))
}

/// Trades of a day out of its files, in order.
fn read_day(files: &[PathBuf], parse: fn(&str) -> Option<Trade>, mut whole: WholeDay) -> anyhow::Result<WholeDay> {
    for file in files {
        let packed = std::fs::File::open(file)?;
        if file.extension().is_some_and(|e| e == "gz") {
            read_lines(flate2::read::MultiGzDecoder::new(packed), file, parse, &mut whole)?;
        } else {
            read_lines(zip::ZipArchive::new(packed)?.by_index(0)?, file, parse, &mut whole)?;
        }
    }
    Ok(whole)
}

/// Bybit's day of BTC is five million lines: one buffer for them all.
fn read_lines(from: impl std::io::Read, file: &Path, parse: fn(&str) -> Option<Trade>, whole: &mut WholeDay) -> anyhow::Result<()> {
    let mut lines = BufReader::with_capacity(1 << 20, from);
    let mut line = String::new();
    for n in 1.. {
        line.clear();
        if lines.read_line(&mut line)? == 0 {
            break;
        }
        match parse(line.trim_end()) {
            Some(trade) => whole.add(&trade),
            // What the columns are.
            None if n == 1 => {}
            None => bail!("{}: line {n} is not a trade: {line:?}", file.display()),
        }
    }
    Ok(())
}

/// `minutes` is how many days of the footprint's minutes are put right from the files Bybit and
/// Bitget publish, 0 for none.
pub fn start(pool: deadpool_postgres::Pool, doh: &Arc<Doh>, data_dir: PathBuf, history: Vec<String>, minutes: i64) -> anyhow::Result<()> {
    tokio::spawn(roll(pool.clone()));
    let mut asked: Vec<(String, i64)> = history.iter().map(|h| parse_history(h)).collect::<anyhow::Result<_>>()?;
    if asked.is_empty() && minutes <= 0 {
        return Ok(());
    }
    let http = reqwest::Client::builder()
        .dns_resolver(doh.resolver())
        .user_agent(concat!("tradoor/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(1_800))
        .build()?;
    if minutes > 0 {
        // Its own folder: the history of a market may be reading the same file.
        tokio::spawn(mend_published(pool.clone(), http.clone(), data_dir.join("days"), minutes.min(crate::footprint::KEPT_MS / DAY)));
    }
    if asked.is_empty() {
        return Ok(());
    }
    tracing::info!(?asked, "reading footprint history from the archive");
    // Gate and Lighter each by itself: a month Gate has no file of takes hours to page through.
    let on = |venues: fn(Venue) -> bool| -> Vec<(String, i64)> { asked.iter().filter(|(m, _)| MarketRef::parse(m).is_some_and(|m| venues(m.venue))).cloned().collect() };
    let (gate, lighter) = (on(footprint_gate::is), on(|v| v == Venue::LighterPerp));
    asked.retain(|a| !gate.contains(a) && !lighter.contains(a));
    if !gate.is_empty() {
        let (pool, http, dir) = (pool.clone(), http.clone(), data_dir.join("gate"));
        tokio::spawn(async move {
            loop {
                let mut days = Vec::new();
                for (market, from) in &gate {
                    match gate_months(&pool, &http, &dir, market, *from).await {
                        Ok(left) => days.extend(left),
                        Err(e) => tracing::warn!(market, error = %format!("{e:#}"), "reading footprint history"),
                    }
                }
                gate_days(&pool, &http, days).await;
                sleep(ARCHIVE_EVERY).await;
            }
        });
    }
    if !lighter.is_empty() {
        let (pool, http) = (pool.clone(), http.clone());
        tokio::spawn(async move {
            loop {
                if let Err(e) = archive_lighter(&pool, &http, &lighter).await {
                    tracing::warn!(error = %format!("{e:#}"), "reading Lighter's footprint history");
                }
                sleep(ARCHIVE_EVERY).await;
            }
        });
    }
    if asked.is_empty() {
        return Ok(());
    }
    tokio::spawn(async move {
        loop {
            for (market, from) in &asked {
                if let Err(e) = archive_market(&pool, &http, &data_dir, market, *from).await {
                    tracing::warn!(market, error = %e, "reading footprint history");
                }
            }
            sleep(ARCHIVE_EVERY).await;
        }
    });
    Ok(())
}

/// Bitget's files of every trade: `{SPBL|UMCBL}/{SYMBOL}/{YYYYMMDD}_{NNN}.zip`,
/// from 2026-08-18 `.../{SYMBOL}_{YYYYMMDD}_{NNN}.zip`; a day is out some days after.
const BITGET_TRADES: &str = "https://img.bitgetimg.com/online/trades";

/// Bybit's, a day each: `trading/{SYMBOL}/{SYMBOL}{YYYY-MM-DD}.csv.gz` for perpetuals,
/// `spot/{SYMBOL}/{SYMBOL}_{YYYY-MM-DD}.csv.gz` for spot.
const BYBIT_TRADES: &str = "https://public.bybit.com";

/// `binance-perp:BTCUSDT@2026-01-01`: a recorded market of an exchange that publishes its trades, and its first day.
fn parse_history(raw: &str) -> anyhow::Result<(String, i64)> {
    let (market, day) = raw.trim().split_once('@').ok_or_else(|| anyhow!("TRADOOR_FOOTPRINT_HISTORY: {raw:?} is not market@YYYY-MM-DD"))?;
    let parsed = MarketRef::parse(market).ok_or_else(|| anyhow!("TRADOOR_FOOTPRINT_HISTORY: {market:?} is not a market"))?;
    let published = matches!(parsed.venue, Venue::BinancePerp | Venue::BinanceSpot | Venue::BitgetPerp | Venue::BitgetSpot) || footprint_gate::is(parsed.venue) || footprint_lighter_files::has(market);
    if !published || tick_of(market).is_none() {
        bail!("TRADOOR_FOOTPRINT_HISTORY: {market} is not a Binance, Bitget, Gate or Lighter market whose footprint is recorded");
    }
    Ok((market.to_string(), day_ms(day).ok_or_else(|| anyhow!("TRADOOR_FOOTPRINT_HISTORY: {day:?} is not YYYY-MM-DD"))?))
}

// ---------------------------------------------------------------- recorded minutes into hours

/// Every finished hour of recorded minutes, added up into its own row, the
/// oldest first: at the start the month the minutes cover, then each hour as
/// it ends.
async fn roll(pool: deadpool_postgres::Pool) {
    let mut since = now_ms() - 32 * DAY;
    loop {
        match roll_round(&pool, since).await {
            Ok(Some(next)) => since = next,
            Ok(None) => {}
            Err(e) => tracing::warn!(error = %e, "adding up footprint hours"),
        }
        sleep(ROLL_EVERY).await;
    }
}

/// One round: the hours since `since` that have minutes but no row. Returns
/// where the next round starts: two hours back from the last finished one, in
/// case a late minute landed in it.
async fn roll_round(pool: &deadpool_postgres::Pool, since: i64) -> anyhow::Result<Option<i64>> {
    let until = (now_ms() - SETTLED).div_euclid(HOUR) * HOUR;
    let client = pool.get().await?;
    let missing = client
        .query(
            "SELECT DISTINCT m.market, m.minute - m.minute % $3 AS hour FROM footprint_minute m
             WHERE m.minute >= $1 AND m.minute < $2
               AND NOT EXISTS (SELECT 1 FROM footprint_hour h WHERE h.market = m.market AND h.hour = m.minute - m.minute % $3)
             ORDER BY hour",
            &[&since, &until, &HOUR],
        )
        .await?;
    for row in &missing {
        let (market, hour): (String, i64) = (row.get(0), row.get(1));
        let Some(tick) = tick_of(&market) else { continue };
        let minutes = client
            .query("SELECT minute, base, levels, trades FROM footprint_minute WHERE market = $1 AND minute >= $2 AND minute < $3 ORDER BY minute", &[&market, &hour, &(hour + HOUR)])
            .await?;
        let mut sum = Hour::default();
        for m in &minutes {
            let minute: i64 = m.get(0);
            for (level, buy, sell) in unpack(m.get(1), m.get(2)) {
                sum.add(minute, level, level as f64 * tick, buy, sell);
            }
            sum.bar.trades += m.get::<_, i64>(3);
        }
        let (bar, swing) = sum.finish();
        write_hour(&client, &market, hour, tick, &bar, &swing, false).await?;
    }
    Ok(Some((until - 2 * HOUR).max(since)))
}

/// An hour's row. One read from the archive replaces whatever was there; one
/// added up from minutes never replaces an archived one.
async fn write_hour(client: &tokio_postgres::Client, market: &str, hour: i64, tick: f64, bar: &Bar, swing: &Swing, archived: bool) -> anyhow::Result<()> {
    let (base, bytes) = bar.pack();
    let sql = if archived {
        "INSERT INTO footprint_hour (market, hour, tick, base, levels, trades, swing_up, swing_down, swing_up_usd, swing_down_usd, archived)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, true)
         ON CONFLICT (market, hour) DO UPDATE SET tick = EXCLUDED.tick, base = EXCLUDED.base, levels = EXCLUDED.levels, trades = EXCLUDED.trades,
             swing_up = EXCLUDED.swing_up, swing_down = EXCLUDED.swing_down, swing_up_usd = EXCLUDED.swing_up_usd, swing_down_usd = EXCLUDED.swing_down_usd, archived = true"
    } else {
        "INSERT INTO footprint_hour (market, hour, tick, base, levels, trades, swing_up, swing_down, swing_up_usd, swing_down_usd, archived)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, false)
         ON CONFLICT (market, hour) DO NOTHING"
    };
    client.execute(sql, &[&market, &hour, &tick, &base, &bytes, &bar.trades, &swing.up, &swing.down, &swing.up_usd, &swing.down_usd]).await?;
    Ok(())
}

// ---------------------------------------------------------------- the archive

/// A month of the archive, or a day of the month still running.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Period {
    Month(i32, u32),
    Day(i32, u32, u32),
}

impl Period {
    fn name(self) -> String {
        match self {
            Self::Month(y, m) => format!("{y}-{m:02}"),
            Self::Day(y, m, d) => format!("{y}-{m:02}-{d:02}"),
        }
    }
}

/// The archive's periods from `from` until yesterday: whole months while they
/// are over, then the days of this one. A month the archive has not packed
/// yet is read by its days instead (see `archive_market`).
fn periods(from: i64, now: i64) -> Vec<Period> {
    let (today, _) = ymd(now);
    let (start, _) = ymd(from);
    let (mut y, mut m) = (start.0, start.1);
    let mut out = Vec::new();
    while (y, m) < (today.0, today.1) {
        out.push(Period::Month(y, m));
        (y, m) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
    }
    // This month from its first day, or from the day asked for when that is in it.
    let first = if (start.0, start.1) == (today.0, today.1) { start.2 } else { 1 };
    for d in first..today.2 {
        out.push(Period::Day(today.0, today.1, d));
    }
    out
}

/// Every day of a month up to yesterday, for one the archive has not packed yet.
fn days_of(y: i32, m: u32, now: i64) -> Vec<Period> {
    let today = now - now.rem_euclid(DAY);
    (1..=days_in(y, m)).filter(|d| day_ms(&format!("{y}-{m:02}-{d:02}")).is_some_and(|t| t < today)).map(|d| Period::Day(y, m, d)).collect()
}

fn archive_url(market: &str, period: Period) -> Option<String> {
    let m = MarketRef::parse(market)?;
    let segment = match m.venue {
        Venue::BinancePerp => "futures/um",
        Venue::BinanceSpot => "spot",
        _ => return None,
    };
    let (frequency, name) = match period {
        Period::Month(..) => ("monthly", period.name()),
        Period::Day(..) => ("daily", period.name()),
    };
    Some(format!("{}/data/{segment}/{frequency}/aggTrades/{s}/{s}-aggTrades-{name}.zip", tradoor_venues::binance::ARCHIVE, s = m.symbol))
}

/// The archive's file of the UTC day starting at `day`.
pub(crate) fn archive_day(market: &str, day: i64) -> Option<String> {
    let ((y, m, d), _) = ymd(day);
    archive_url(market, Period::Day(y, m, d))
}

/// Bitget's days from `from` until yesterday: it writes no months.
fn bitget_days(from: i64, now: i64) -> Vec<Period> {
    let today = now - now.rem_euclid(DAY);
    (0..).map(|n| from - from.rem_euclid(DAY) + n * DAY).take_while(|&t| t < today).map(|t| {
        let ((y, m, d), _) = ymd(t);
        Period::Day(y, m, d)
    }).collect()
}

/// Part `part` (from 1) of one of Bitget's days, named by its date in UTC+8.
fn bitget_url(market: &str, period: Period, part: u32) -> Option<String> {
    let m = MarketRef::parse(market)?;
    let kind = match m.venue {
        Venue::BitgetPerp => "UMCBL",
        Venue::BitgetSpot => "SPBL",
        _ => return None,
    };
    let Period::Day(y, mo, d) = period else { return None };
    let named = if (y, mo, d) >= (2026, 8, 18) { format!("{}_", m.symbol) } else { String::new() };
    Some(format!("{BITGET_TRADES}/{kind}/{}/{named}{y}{mo:02}{d:02}_{part:03}.zip", m.symbol))
}

/// One of a day's files of every trade, by the date it bears: Bybit's one, or a part of Bitget's.
fn day_url(market: &str, day: i64, part: u32) -> Option<String> {
    let m = MarketRef::parse(market)?;
    let (name, s) = (day_name(day), &m.symbol);
    match m.venue {
        Venue::BybitPerp if part == 1 => Some(format!("{BYBIT_TRADES}/trading/{s}/{s}{name}.csv.gz")),
        Venue::BybitSpot if part == 1 => Some(format!("{BYBIT_TRADES}/spot/{s}/{s}_{name}.csv.gz")),
        _ => {
            let ((y, m, d), _) = ymd(day);
            bitget_url(market, Period::Day(y, m, d), part)
        }
    }
}

/// A day's files in order, until the one after the last; none where the day is not out.
async fn parts(http: &reqwest::Client, dir: &Path, market: &str, day: i64) -> anyhow::Result<Vec<PathBuf>> {
    let mut files = Vec::new();
    while let Some(url) = day_url(market, day, files.len() as u32 + 1) {
        match download(http, &url, dir, false).await {
            Ok(Some(file)) => files.push(file),
            Ok(None) => break,
            Err(e) => {
                files.iter().for_each(|f| { let _ = std::fs::remove_file(f); });
                return Err(e);
            }
        }
    }
    Ok(files)
}

/// Every period of a market not read yet, one at a time, the oldest first.
async fn archive_market(pool: &deadpool_postgres::Pool, http: &reqwest::Client, dir: &Path, market: &str, from: i64) -> anyhow::Result<()> {
    let tick = tick_of(market).ok_or_else(|| anyhow!("{market} is not recorded"))?;
    let done = read_before(pool, market).await?;
    let bitget = matches!(MarketRef::parse(market).map(|m| m.venue), Some(Venue::BitgetPerp | Venue::BitgetSpot));
    let all = if bitget { bitget_days(from, now_ms()) } else { periods(from, now_ms()) };
    let mut queue: std::collections::VecDeque<Period> = all.into_iter().filter(|p| !done.contains(&p.name())).collect();
    while let Some(period) = queue.pop_front() {
        // A month already read day by day, while it ran, is not read again whole.
        if let Period::Month(y, m) = period {
            let days = days_of(y, m, now_ms());
            if !days.is_empty() && days.len() == days_in(y, m) as usize && days.iter().all(|d| done.contains(&d.name())) {
                mark(pool, market, &period.name(), 0).await?;
                continue;
            }
        }
        let started = std::time::Instant::now();
        if bitget {
            let Period::Day(y, m, d) = period else { continue };
            let day = day_ms(&format!("{y}-{m:02}-{d:02}")).ok_or_else(|| anyhow!("{period:?} is not a day"))?;
            // A day with none is not out yet.
            let files = parts(http, dir, market, day).await?;
            if files.is_empty() {
                continue;
            }
            let read = tokio::task::spawn_blocking({
                let files = files.clone();
                move || read_archive(&files, tick)
            })
            .await
            .map_err(|e| anyhow!("reading {market} {}: {e}", period.name()));
            files.iter().for_each(|f| { let _ = std::fs::remove_file(f); });
            let hours = read??;
            let client = pool.get().await?;
            for (hour, (bar, swing)) in &hours {
                write_hour(&client, market, *hour, tick, bar, swing, true).await?;
            }
            mark(pool, market, &period.name(), hours.len() as i32).await?;
            tracing::info!(market, period = %period.name(), parts = files.len(), hours = hours.len(), secs = started.elapsed().as_secs(), "footprint history read");
            continue;
        }
        let url = archive_url(market, period).ok_or_else(|| anyhow!("{market} has no archive"))?;
        let Some(file) = download(http, &url, dir, true).await? else {
            // A month not packed yet is there by its days; a day not out yet, next time.
            if let Period::Month(y, m) = period {
                for day in days_of(y, m, now_ms()).into_iter().rev() {
                    if !done.contains(&day.name()) {
                        queue.push_front(day);
                    }
                }
            }
            continue;
        };
        let read = tokio::task::spawn_blocking({
            let file = file.clone();
            move || read_archive(std::slice::from_ref(&file), tick)
        })
        .await
        .map_err(|e| anyhow!("reading {url}: {e}"));
        let _ = std::fs::remove_file(&file);
        let hours = read??;
        let client = pool.get().await?;
        for (hour, (bar, swing)) in &hours {
            write_hour(&client, market, *hour, tick, bar, swing, true).await?;
        }
        mark(pool, market, &period.name(), hours.len() as i32).await?;
        tracing::info!(market, period = %period.name(), hours = hours.len(), secs = started.elapsed().as_secs(), "footprint history read");
    }
    Ok(())
}

/// A UTC day of every trade, written down: its hours for good, its minutes as well for as long as
/// those are kept. How many hours it has.
async fn keep_day(pool: &deadpool_postgres::Pool, market: &str, read: WholeDay) -> anyhow::Result<i32> {
    let (day, count) = (read.from, read.minutes.keys().map(|m| m.div_euclid(HOUR)).collect::<BTreeSet<_>>().len() as i32);
    // Every one of these markets trades in every hour: a day that ends before it is over is not all of it.
    if read.minutes.last_key_value().is_none_or(|(last, _)| *last < day + 23 * HOUR) {
        bail!("{market} {}: its trades end before the day does", day_name(day));
    }
    if day >= now_ms() - crate::footprint::KEPT_MS {
        mend(pool, market, day, read).await?;
        return Ok(count);
    }
    let client = pool.get().await?;
    for (hour, (bar, swing)) in &read.hours.finish() {
        write_hour(&client, market, *hour, tick_of(market).unwrap_or(1.0), bar, swing, true).await?;
    }
    Ok(count)
}

/// A day of a market of Gate's that no file has: the market, what a contract of it holds, the day.
type GateDay = (String, f64, i64);

/// Gate's months not read yet from their files, the newest first. The days of those without one, which
/// are left to `gate_days`: the month under way, and one that was never published.
async fn gate_months(pool: &deadpool_postgres::Pool, http: &reqwest::Client, dir: &Path, market: &str, from: i64) -> anyhow::Result<Vec<GateDay>> {
    let done = read_before(pool, market).await?;
    // A day's last trades are surely told of by then.
    let now = now_ms() - SETTLED;
    let wanted: Vec<Period> = periods(from, now).into_iter().rev().filter(|p| !done.contains(&p.name())).collect();
    if wanted.is_empty() {
        return Ok(Vec::new());
    }
    let each = footprint_gate::coins_each(http, market).await?;
    let mut alone = Vec::new();
    for period in wanted {
        let Period::Month(y, m) = period else {
            alone.push(period);
            continue;
        };
        let left: Vec<Period> = days_of(y, m, now).into_iter().rev().filter(|d| !done.contains(&d.name())).collect();
        if left.is_empty() {
            mark(pool, market, &period.name(), 0).await?;
            continue;
        }
        let started = std::time::Instant::now();
        let begins = day_ms(&format!("{y}-{m:02}-01")).ok_or_else(|| anyhow!("{period:?} is not a month"))?;
        let said = footprint_gate::said(http, market, each, begins, begins + i64::from(days_in(y, m)) * DAY).await?;
        let url = footprint_gate::month_url(market, y, m).ok_or_else(|| anyhow!("{market} has no files"))?;
        let Some(file) = download(http, &url, dir, false).await? else {
            alone.extend(left);
            continue;
        };
        // A day is written down as the next is read: a month of BTC is fifty million trades.
        let (give, mut days) = tokio::sync::mpsc::channel(1);
        let reading = tokio::task::spawn_blocking({
            let market = market.to_string();
            move || {
                let read = footprint_gate::read_month(&file, &market, each, |day| give.blocking_send(day).map_err(|_| anyhow!("a day of it could not be written down")));
                let _ = std::fs::remove_file(&file);
                read
            }
        });
        let (mut hours, mut again) = (0, 0);
        while let Some(mut day) = days.recv().await {
            again += footprint_gate::put_right(http, market, each, &mut day, &said).await;
            hours += keep_day(pool, market, day).await?;
        }
        reading.await??;
        mark(pool, market, &period.name(), hours).await?;
        tracing::info!(market, period = %period.name(), hours, again, secs = started.elapsed().as_secs(), "footprint history read");
    }
    alone.iter().map(|p| Ok((market.to_string(), each, day_ms(&p.name()).ok_or_else(|| anyhow!("{p:?} is not a day"))?))).collect()
}

/// Days of Gate's by its REST, all markets' newest first: a busy one takes a quarter of an hour, so
/// every file is read before the first of them.
async fn gate_days(pool: &deadpool_postgres::Pool, http: &reqwest::Client, mut days: Vec<GateDay>) {
    days.sort_by_key(|d| std::cmp::Reverse(d.2));
    let mut failed = HashMap::<String, u32>::new();
    for (market, each, day) in days {
        if failed.get(&market).is_some_and(|n| *n >= FAILURES) {
            continue;
        }
        let (name, started) = (day_name(day), std::time::Instant::now());
        let kept = async {
            let hours = keep_day(pool, &market, footprint_gate::day(http, &market, each, day).await?).await?;
            mark(pool, &market, &name, hours).await?;
            anyhow::Ok(hours)
        };
        match kept.await {
            Ok(hours) => tracing::info!(market, period = %name, hours, secs = started.elapsed().as_secs(), "footprint history read"),
            Err(e) => {
                tracing::warn!(market, period = %name, error = %format!("{e:#}"), "reading a day of footprint history");
                *failed.entry(market).or_default() += 1;
            }
        }
    }
}

/// Lighter's days not read yet, the newest first: one file is all its markets', so they are read together.
async fn archive_lighter(pool: &deadpool_postgres::Pool, http: &reqwest::Client, asked: &[(String, i64)]) -> anyhow::Result<()> {
    let mut done = HashMap::new();
    for (market, _) in asked {
        done.insert(market, read_before(pool, market).await?);
    }
    let Some(first) = asked.iter().map(|a| a.1).min() else { return Ok(()) };
    let (today, mut failed) = (now_ms().div_euclid(DAY) * DAY, 0);
    for day in (1..).map(|n| today - n * DAY).take_while(|d| *d >= first) {
        let name = day_name(day);
        let markets: Vec<String> = asked.iter().filter(|(m, from)| *from <= day && !done[m].contains(&name)).map(|(m, _)| m.clone()).collect();
        if markets.is_empty() {
            continue;
        }
        let started = std::time::Instant::now();
        let kept = async {
            // Yesterday's is out by eight in the morning.
            let Some(days) = footprint_lighter_files::day(http, &markets, day).await? else { return Ok(false) };
            for (market, read) in markets.iter().zip(days) {
                let hours = keep_day(pool, market, read).await?;
                mark(pool, market, &name, hours).await?;
            }
            anyhow::Ok(true)
        };
        match kept.await {
            Ok(true) => {
                tracing::info!(?markets, period = %name, secs = started.elapsed().as_secs(), "footprint history read");
                sleep(DAY_REST).await;
            }
            Ok(false) => {}
            Err(e) => {
                tracing::warn!(period = %name, error = %format!("{e:#}"), "reading a day of Lighter's footprint history");
                failed += 1;
                if failed == FAILURES {
                    break;
                }
            }
        }
    }
    Ok(())
}

/// The file at `url`, written beside the data and, where the archive
/// publishes one (`checked`), checked against its checksum; None where the
/// archive has no such file. Bitget's storage answers 403 for a file it lacks.
pub(crate) async fn download(http: &reqwest::Client, url: &str, dir: &Path, checked: bool) -> anyhow::Result<Option<PathBuf>> {
    let mut res = http.get(url).send_limited().await.with_context(|| format!("asking for {url}"))?;
    if res.status() == reqwest::StatusCode::NOT_FOUND || (!checked && res.status() == reqwest::StatusCode::FORBIDDEN) {
        return Ok(None);
    }
    if !res.status().is_success() {
        bail!("{url}: {}", res.status());
    }
    let expected = if checked {
        let text = http.get(format!("{url}.CHECKSUM")).send_limited().await?.error_for_status()?.text().await?;
        Some(text.split_whitespace().next().unwrap_or_default().to_ascii_lowercase())
    } else {
        None
    };
    std::fs::create_dir_all(dir)?;
    let path = dir.join(url.rsplit('/').next().unwrap_or("archive.zip"));
    let mut out = std::fs::File::create(&path)?;
    let mut hash = Sha256::new();
    while let Some(chunk) = res.chunk().await? {
        hash.update(&chunk);
        out.write_all(&chunk)?;
    }
    out.flush()?;
    let got: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if let Some(expected) = expected.filter(|e| *e != got) {
        let _ = std::fs::remove_file(&path);
        bail!("{url}: checksum {got} is not the {expected} published");
    }
    Ok(Some(path))
}

/// Archive files' trades added up into hours, the files in order (a day's
/// parts: an hour may run on into the next). Binance's CSV is the aggregate
/// trades in order: id, price, quantity, first and last trade id, time, and
/// whether the buyer was the maker — the taker sold, then. Futures files open
/// with a header; spot files from 2025 on stamp times in microseconds.
/// Bitget's is each trade: id, time, price, the taker's side, quote, coins.
fn read_archive(files: &[PathBuf], tick: f64) -> anyhow::Result<BTreeMap<i64, (Bar, Swing)>> {
    let mut hours = Hours::new(tick);
    for file in files {
    let mut zip = zip::ZipArchive::new(std::fs::File::open(file)?)?;
    let entry = zip.by_index(0)?;
    for (n, line) in BufReader::with_capacity(1 << 20, entry).lines().enumerate() {
        let line = line?;
        let Some(trade) = parse_trade(&line).or_else(|| parse_bitget(&line)) else {
            if n == 0 {
                continue;
            }
            bail!("{}: line {} is not a trade: {line:?}", file.display(), n + 1);
        };
        hours.add(&trade);
    }
    }
    Ok(hours.finish())
}

#[derive(Debug, PartialEq)]
pub(crate) struct Trade {
    pub(crate) at: i64,
    pub(crate) price: f64,
    pub(crate) qty: f64,
    pub(crate) buy: bool,
    pub(crate) prints: i64,
}

pub(crate) fn parse_trade(line: &str) -> Option<Trade> {
    let f: Vec<&str> = line.trim().split(',').collect();
    if f.len() < 7 {
        return None;
    }
    let (price, qty): (f64, f64) = (f[1].parse().ok()?, f[2].parse().ok()?);
    let (first, last): (i64, i64) = (f[3].parse().ok()?, f[4].parse().ok()?);
    let raw: i64 = f[5].parse().ok()?;
    let maker = match f[6].to_ascii_lowercase().as_str() {
        "true" => true,
        "false" => false,
        _ => return None,
    };
    (price > 0.0 && qty > 0.0).then_some(Trade { at: if raw >= 100_000_000_000_000 { raw / 1_000 } else { raw }, price, qty, buy: !maker, prints: (last - first + 1).max(1) })
}

/// One of Bitget's trades: `id,time (ms),price,buy|sell,quote,coins`.
fn parse_bitget(line: &str) -> Option<Trade> {
    let f: Vec<&str> = line.trim().split(',').collect();
    let [_, at, price, side, _, qty] = f.as_slice() else { return None };
    let (price, qty): (f64, f64) = (price.parse().ok()?, qty.parse().ok()?);
    let buy = match *side {
        "buy" => true,
        "sell" => false,
        _ => return None,
    };
    (price > 0.0 && qty > 0.0).then_some(Trade { at: at.parse().ok()?, price, qty, buy, prints: 1 })
}

pub(crate) fn side(word: &str) -> Option<bool> {
    match word {
        "buy" | "Buy" => Some(true),
        "sell" | "Sell" => Some(false),
        _ => None,
    }
}

/// One of Bybit's perpetual trades: `time (s, with a fraction),symbol,Buy|Sell,coins,price,...`.
fn parse_bybit_perp(line: &str) -> Option<Trade> {
    let mut f = line.split(',');
    let at: f64 = f.next()?.parse().ok()?;
    let buy = side(f.nth(1)?)?;
    let (qty, price): (f64, f64) = (f.next()?.parse().ok()?, f.next()?.parse().ok()?);
    (price > 0.0 && qty > 0.0).then_some(Trade { at: (at * 1_000.0) as i64, price, qty, buy, prints: 1 })
}

/// One of its spot trades: `number,time (ms),price,coins,buy|sell,...`.
fn parse_bybit_spot(line: &str) -> Option<Trade> {
    let mut f = line.split(',');
    let at = f.nth(1)?.parse().ok()?;
    let (price, qty): (f64, f64) = (f.next()?.parse().ok()?, f.next()?.parse().ok()?);
    let buy = side(f.next()?)?;
    (price > 0.0 && qty > 0.0).then_some(Trade { at, price, qty, buy, prints: 1 })
}

// ---------------------------------------------------------------- the chart's side

#[derive(Deserialize)]
pub struct Ask {
    market: String,
    from: i64,
    to: i64,
    /// The bar, in milliseconds: an hour, or a whole number of hours in a day.
    bar: i64,
    /// `usd` for dollars at each level's price; coins otherwise.
    unit: Option<String>,
    /// Ticks a row covers, or 0 to fit the rows to the chart.
    ticks: Option<i64>,
    /// The `mark` of the answer the chart holds: where every bar up to it is still the same, only those after are sent.
    held: Option<String>,
    /// Only the orders worth this many dollars or more (footprint.rs, `sized`).
    min: Option<f64>,
}

/// A chart's history as last sent, by what it asked: every chart of a market at
/// one bar asks the same of a minute, so one reading serves them all — and when
/// it was last asked for, so one nobody wants any more goes.
type Key = (String, i64, bool, i64, i64, i64);
type Slot = Arc<tokio::sync::Mutex<Option<History>>>;
struct Sent {
    used: std::time::Instant,
    /// What its answer takes, once there is one.
    bytes: usize,
    slot: Slot,
}
static SENT: OnceLock<std::sync::Mutex<HashMap<Key, Sent>>> = OnceLock::new();
/// How long a history as sent stands: the bar still forming moves, slowly.
const FRESH: Duration = Duration::from_secs(60);
/// The most kept at once, by count and by size together. One of a thousand bars is
/// several megabytes and anyone may ask for one of their own (another start, another
/// grouping), so past this the ones longest unasked go.
const SENT_KEPT: usize = 500;
const SENT_BYTES: usize = 64 << 20;
/// Histories worked out at once, whoever asks: each unpacks a lot more than it answers.
static READING: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(3);
/// How long one waits for its turn before it is told to ask again.
const TURN: Duration = Duration::from_secs(20);

/// A history as it is sent, and how a chart holding an earlier one is brought up to it.
#[derive(Clone)]
struct History {
    answer: Answer,
    /// What stands before the bars, without its closing of the head.
    head: Arc<str>,
    /// After each bar: its time, a digest of the head and every bar up to it, and where it ends in the answer.
    marks: Arc<Vec<(i64, String, usize)>>,
}

/// Bars at the end of an answer its `mark` leaves out: the one under way, and the one before, whose
/// last minutes may not be written yet. An archive's day replaces older ones too: the digest tells.
const MOVING: usize = 2;

impl History {
    fn new(head: &Value, bars: &[(i64, Vec<u8>)]) -> Self {
        let mut head = head.to_string();
        head.pop();
        let mut so_far = Sha256::new_with_prefix(&head);
        let mut marks: Vec<(i64, String, usize)> = Vec::with_capacity(bars.len());
        for (at, bar) in bars {
            so_far.update(bar);
            marks.push((*at, so_far.clone().finalize().iter().take(16).map(|b| format!("{b:02x}")).collect(), 0));
        }
        let mut body = Self::opening(&head, &marks, None);
        for (i, (_, bar)) in bars.iter().enumerate() {
            if i > 0 {
                body.push(b',');
            }
            body.extend_from_slice(bar);
            marks[i].2 = body.len();
        }
        body.extend_from_slice(b"]}");
        Self { answer: Answer::new(body), head: head.into(), marks: Arc::new(marks) }
    }

    fn opening(head: &str, marks: &[(i64, String, usize)], after: Option<i64>) -> Vec<u8> {
        let mark = marks.len().checked_sub(MOVING + 1).map(|i| format!("{}.{}", marks[i].0, marks[i].1));
        let after = after.map(|t| format!(r#","after":{t}"#)).unwrap_or_default();
        format!(r#"{head},"mark":{}{after},"bars":["#, json!(mark)).into_bytes()
    }

    /// Only the bars after the one `held` names, where everything up to it is as it was sent.
    fn since(&self, held: &str) -> Option<Vec<u8>> {
        let (at, digest) = held.split_once('.')?;
        let at: i64 = at.parse().ok()?;
        let (_, _, end) = self.marks.iter().find(|m| m.0 == at && m.1 == digest)?;
        let mut body = Self::opening(&self.head, &self.marks, Some(at));
        // The bars after it and what closes the answer, without the comma between.
        let rest = &self.answer.plain()[*end..];
        body.extend_from_slice(rest.strip_prefix(b",").unwrap_or(rest));
        Some(body)
    }

    fn send(self, headers: &HeaderMap, held: Option<&str>) -> Response {
        match held.and_then(|h| self.since(h)) {
            Some(body) => ([(axum::http::header::CONTENT_TYPE, "application/json")], body).into_response(),
            None => self.answer.send(headers),
        }
    }

    fn bytes(&self) -> usize {
        self.answer.bytes() + self.marks.len() * 80
    }
}

/// Lets go of the histories longest unasked until what is left fits.
fn trim(sent: &mut HashMap<Key, Sent>, most: usize, most_bytes: usize) {
    let mut bytes: usize = sent.values().map(|s| s.bytes).sum();
    while sent.len() > most || bytes > most_bytes {
        let Some(key) = sent.iter().min_by_key(|(_, s)| s.used).map(|(k, _)| k.clone()) else { return };
        bytes -= sent.remove(&key).map_or(0, |s| s.bytes);
    }
}

/// `GET /api/footprint/history?market=&from=&to=&bar=`: the hours in that
/// span added up into bars, their levels grouped onto one grid — with each
/// bar's most and least delta from its open — and the minutes since the
/// newest hour, so the bar still forming is whole. A span reaching now, as an
/// open chart asks, is read once a minute for everyone who asks it; asked again
/// with the `mark` of the answer before (`held`), it sends the bars since then,
/// or all of them where any before has changed.
pub async fn history(State(state): State<AppState>, headers: HeaderMap, Query(ask): Query<Ask>) -> ApiResult<Response> {
    let Some(tick) = tick_of(&ask.market) else {
        return Err(ApiError::bad_request("this server does not record that market's footprint"));
    };
    if ask.bar < HOUR || ask.bar % HOUR != 0 || DAY % ask.bar != 0 {
        return Err(ApiError::bad_request("a bar is an hour, or a whole number of hours that divides a day"));
    }
    let Some((from, to)) = crate::span::span(ask.from, ask.to, ask.bar, MAX_BARS) else {
        return Err(ApiError::bad_request(format!("ask for at most {MAX_BARS} bars at a time")));
    };
    let min = crate::footprint::sized(&ask.market, ask.min)?;
    let usd = ask.unit.as_deref() == Some("usd");
    let ticks = ask.ticks.filter(|t| *t > 0).unwrap_or(0).min(1_000);
    let now = now_ms();
    if to < now - MINUTE {
        let history = read(&state, &ask.market, tick, ask.bar, usd, ticks, from, to, min).await?;
        return Ok(history.send(&headers, None));
    }
    let kept = || SENT.get_or_init(Default::default).lock().map_err(|_| ApiError(axum::http::StatusCode::INTERNAL_SERVER_ERROR, "the history cache is poisoned".into()));
    let key: Key = (ask.market.clone(), ask.bar, usd, ticks, from, min.unwrap_or(0.0) as i64);
    let slot = {
        let mut sent = kept()?;
        sent.retain(|_, s| s.used.elapsed() < 10 * FRESH);
        let entry = sent.entry(key.clone()).or_insert_with(|| Sent { used: std::time::Instant::now(), bytes: 0, slot: Slot::default() });
        entry.used = std::time::Instant::now();
        let slot = entry.slot.clone();
        trim(&mut sent, SENT_KEPT, SENT_BYTES);
        slot
    };
    let mut held = slot.lock().await;
    if let Some(history) = held.as_ref().filter(|h| h.answer.at.elapsed() < FRESH) {
        return Ok(history.clone().send(&headers, ask.held.as_deref()));
    }
    let history = read(&state, &ask.market, tick, ask.bar, usd, ticks, from, now, min).await?;
    *held = Some(history.clone());
    // Counted where it is still kept: let go of meanwhile, it is this answer's alone.
    let mut sent = kept()?;
    if let Some(s) = sent.get_mut(&key).filter(|s| Arc::ptr_eq(&s.slot, &slot)) {
        s.bytes = history.bytes();
        trim(&mut sent, SENT_KEPT, SENT_BYTES);
    }
    drop(sent);
    Ok(history.send(&headers, ask.held.as_deref()))
}

/// An hour as it is kept: its base, its levels, and its delta's swings.
type HeldHour = (i64, Vec<u8>, [f64; 4]);

/// The answer. Months of hours are a lot to unpack and add up, so all but
/// the asking of the database is done off the threads that answer everyone else.
#[allow(clippy::too_many_arguments)]
async fn read(state: &AppState, market: &str, tick: f64, bar_ms: i64, usd: bool, ticks: i64, from: i64, to: i64, min: Option<f64>) -> ApiResult<History> {
    let busy = || ApiError(axum::http::StatusCode::SERVICE_UNAVAILABLE, "many histories are being read just now: ask again in a moment".into());
    let _turn = tokio::time::timeout(TURN, READING.acquire()).await.map_err(|_| busy())?.map_err(|_| busy())?;
    if let Some(least) = min {
        // Orders of a size are kept by the minute alone: no hour is on file, and none is needed for some weeks of them.
        let market = market.to_string();
        return aside(move || {
            let minutes: Vec<(i64, i64, Vec<u8>)> = crate::sizes::get().map(|s| s.levels(&market, from, to, least)).unwrap_or_default().into_iter().map(|(at, (base, levels))| (at, base, levels)).collect();
            folded(&market, tick, bar_ms, usd, ticks, &BTreeMap::new(), &minutes)
        })
        .await;
    }
    let client = state.pool.get().await?;
    let hours = client
        .query(
            "SELECT hour, base, levels, swing_up, swing_down, swing_up_usd, swing_down_usd FROM footprint_hour WHERE market = $1 AND hour >= $2 AND hour <= $3 ORDER BY hour",
            &[&market, &from, &to],
        )
        .await?;
    // The settled hours from their files, the database's rows over them.
    let name = market.to_string();
    let mut held: BTreeMap<i64, HeldHour> = aside(move || {
        let mut held = BTreeMap::new();
        for (at, bytes) in crate::settled::get().map(|s| s.footprint_hours.read(&name, from, to)).unwrap_or_default() {
            if let Some(h) = crate::settled::unpack_hour(&bytes) {
                held.insert(at, (h.base, h.levels.to_vec(), h.swing));
            }
        }
        held
    })
    .await?;
    for r in &hours {
        held.insert(r.get(0), (r.get(1), r.get::<_, &[u8]>(2).to_vec(), [r.get(3), r.get(4), r.get(5), r.get(6)]));
    }
    let newest = held.keys().next_back().copied().unwrap_or(from - HOUR);
    let minutes = client
        .query(
            "SELECT minute, base, levels FROM footprint_minute WHERE market = $1 AND minute >= $2 AND minute <= $3 ORDER BY minute",
            &[&market, &(newest + HOUR).max(from).max(to - RECENT), &to],
        )
        .await?;
    let minutes: Vec<(i64, i64, Vec<u8>)> = minutes.iter().map(|r| (r.get(0), r.get(1), r.get(2))).collect();
    drop(client);
    let market = market.to_string();
    aside(move || folded(&market, tick, bar_ms, usd, ticks, &held, &minutes)).await
}

/// Hours, and the minutes since the last of them, added up into bars on one grid.
fn folded(market: &str, tick: f64, bar_ms: i64, usd: bool, ticks: i64, held: &BTreeMap<i64, HeldHour>, minutes: &[(i64, i64, Vec<u8>)]) -> History {
    // Each bar: its levels in ticks, and its delta as it went — hours carry
    // their own swing, minutes are read one close at a time.
    let mut bars: BTreeMap<i64, Folded> = BTreeMap::new();
    let worth = |level: i64| if usd { level as f64 * tick } else { 1.0 };
    for (&at, (base, levels, swing)) in held {
        let bar = bars.entry(at.div_euclid(bar_ms) * bar_ms).or_default();
        let mut net = 0.0;
        for (level, buy, sell) in unpack(*base, levels) {
            let held = bar.levels.entry(level).or_insert((0.0, 0.0));
            held.0 += buy * worth(level);
            held.1 += sell * worth(level);
            net += (buy - sell) * worth(level);
        }
        let (up, down) = if usd { (swing[2], swing[3]) } else { (swing[0], swing[1]) };
        bar.swing(up, down, net);
    }
    for (at, base, levels) in minutes {
        let bar = bars.entry(at.div_euclid(bar_ms) * bar_ms).or_default();
        let mut net = 0.0;
        for (level, buy, sell) in unpack(*base, levels) {
            let held = bar.levels.entry(level).or_insert((0.0, 0.0));
            held.0 += buy * worth(level);
            held.1 += sell * worth(level);
            net += (buy - sell) * worth(level);
        }
        bar.swing(net.max(0.0), net.min(0.0), net);
    }

    // One grid for every bar, the reader's or fitted: no more than a couple of
    // hundred rows in a typical bar, for the chart to join further as it zooms out.
    let fitted = ticks == 0;
    let by = if fitted {
        let mut spans: Vec<i64> = bars.values().filter_map(|b| Some(b.levels.keys().next_back()? - b.levels.keys().next()? + 1)).collect();
        spans.sort_unstable();
        let typical = spans.get(spans.len() * 4 / 5).copied().unwrap_or(0);
        let mut by = 1;
        while typical / by > MAX_FINE_ROWS {
            by = coarser(by);
        }
        by
    } else {
        ticks
    };
    let out: Vec<(i64, Vec<u8>)> = bars
        .iter()
        .map(|(at, bar)| {
            let mut rows: BTreeMap<i64, (f64, f64)> = BTreeMap::new();
            for (level, (buy, sell)) in &bar.levels {
                let row = rows.entry(level.div_euclid(by) * by).or_insert((0.0, 0.0));
                row.0 += buy;
                row.1 += sell;
            }
            let bar = json!({
                "time": at,
                "levels": rows.iter().map(|(level, (buy, sell))| json!([*level as f64 * tick, buy, sell])).collect::<Vec<_>>(),
                "maxDelta": bar.max,
                "minDelta": bar.min,
            });
            (*at, bar.to_string().into_bytes())
        })
        .collect();
    History::new(&json!({ "market": market, "tick": tick, "grid": by as f64 * tick, "fitted": fitted }), &out)
}

/// A bar being added up from hours and minutes.
#[derive(Default)]
struct Folded {
    levels: BTreeMap<i64, (f64, f64)>,
    delta: f64,
    max: f64,
    min: f64,
}

impl Folded {
    /// A stretch of the bar — an hour or a minute — whose delta swung `up` and
    /// `down` from where it started and ended `net` from it.
    fn swing(&mut self, up: f64, down: f64, net: f64) {
        self.max = self.max.max(self.delta + up);
        self.min = self.min.min(self.delta + down);
        self.delta += net;
    }
}

/// The next grouping up: 1, 2, 5, 10, 20, 50, and so on.
fn coarser(by: i64) -> i64 {
    let power = 10_i64.pow((by as f64).log10().floor() as u32);
    let head = by / power;
    (if head < 2 { 2 } else if head < 5 { 5 } else { 10 }) * power
}

// ---------------------------------------------------------------- days

/// `2026-01-01` as the UTC midnight it starts at.
pub(crate) fn day_ms(day: &str) -> Option<i64> {
    let mut parts = day.trim().split('-');
    let (y, m, d): (i32, u32, u32) = (parts.next()?.parse().ok()?, parts.next()?.parse().ok()?, parts.next()?.parse().ok()?);
    if parts.next().is_some() || !(1..=12).contains(&m) || d == 0 || d > days_in(y, m) {
        return None;
    }
    // Days from 1970-01-01, by the civil calendar.
    let (yy, mm) = if m <= 2 { (y - 1, m + 9) } else { (y, m - 3) };
    let era = yy.div_euclid(400);
    let yoe = yy - era * 400;
    let doy = (153 * mm + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy as i32;
    Some((i64::from(era) * 146_097 + i64::from(doe) - 719_468) * DAY)
}

/// The UTC day a moment falls on, as `day_ms` reads it.
pub(crate) fn day_name(ms: i64) -> String {
    let ((y, m, d), _) = ymd(ms);
    Period::Day(y, m, d).name()
}

/// The UTC date a moment falls on, and how far into the day it is.
fn ymd(ms: i64) -> ((i32, u32, u32), i64) {
    let days = ms.div_euclid(DAY);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = (yoe + era * 400 + i64::from(m <= 2)) as i32;
    ((y, m, d), ms.rem_euclid(DAY))
}

fn days_in(y: i32, m: u32) -> u32 {
    match m {
        2 if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bybits_and_bitgets_files_are_found_by_day_and_read_by_line() {
        let day = day_ms("2026-12-30").unwrap();
        let url = |market: &str, part| day_url(market, day, part);
        assert_eq!(url("bybit-perp:BTCUSDT", 1).unwrap(), "https://public.bybit.com/trading/BTCUSDT/BTCUSDT2026-12-30.csv.gz");
        assert_eq!(url("bybit-spot:ETHUSDT", 1).unwrap(), "https://public.bybit.com/spot/ETHUSDT/ETHUSDT_2026-12-30.csv.gz");
        assert_eq!((url("bybit-perp:BTCUSDT", 2), url("binance-perp:BTCUSDT", 1)), (None, None), "one file a day; Binance's is read with the trade sizes");
        assert_eq!(url("bitget-perp:BTCUSDT", 3).unwrap(), "https://img.bitgetimg.com/online/trades/UMCBL/BTCUSDT/BTCUSDT_20261230_003.zip");

        let perp = "1798588800.1036,BTCUSDT,Buy,0.028,48050.40,PlusTick,71682424-606d-5b80-8282-3b2c123f0fae,1.3454112e+11,0.028,1345.4112,0";
        assert_eq!(parse_bybit_perp(perp), Some(Trade { at: 1_798_588_800_103, price: 48_050.4, qty: 0.028, buy: true, prints: 1 }));
        assert_eq!(parse_bybit_spot("2,1798588800097,48074.1,0.18551,sell,0"), Some(Trade { at: 1_798_588_800_097, price: 48_074.1, qty: 0.18551, buy: false, prints: 1 }));
        assert_eq!(parse_bybit_spot("2,1798588800097,48074.1,0.18551,sell"), parse_bybit_spot("2,1798588800097,48074.1,0.18551,sell,0"), "before they told one kind from another");
        assert!(parse_bybit_perp("timestamp,symbol,side,size,price,tickDirection,trdMatchID,grossValue,homeNotional,foreignNotional,RPI").is_none());
        assert!(parse_bybit_spot("id,timestamp,price,volume,side,rpi").is_none() && parse_bitget("trade_id,timestamp,price,side,volume(quote),size(base)").is_none());
    }

    #[test]
    fn a_published_day_is_read_whole_from_the_hour_it_begins() {
        let dir = std::env::temp_dir().join(format!("tradoor-published-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("day.csv.gz");
        let write = |text: &str| {
            let mut gz = flate2::write::GzEncoder::new(std::fs::File::create(&file).unwrap(), flate2::Compression::fast());
            gz.write_all(text.as_bytes()).unwrap();
            gz.finish().unwrap();
        };
        // Bitget's 30 December begins at 16:00 UTC on the 29th.
        let from = day_ms("2026-12-30").unwrap() - 8 * HOUR;
        let line = |at: i64, side: &str, qty: f64| format!("1,{at},50000.5,{side},1,{qty}\n");
        write(&format!("trade_id,timestamp,price,side,volume(quote),size(base)\n{}{}{}{}{}", line(from - 1, "buy", 9.0), line(from, "buy", 1.5), line(from + MINUTE - 1, "sell", 0.5), line(from + DAY - 1, "buy", 2.0), line(from + DAY, "buy", 9.0)));
        let read = |files: &[PathBuf]| read_day(files, parse_bitget, WholeDay::of("bitget-perp:BTCUSDT", from).unwrap());
        let day = read(std::slice::from_ref(&file)).unwrap();
        assert_eq!(day.minutes.iter().map(|(at, b)| (at - from, b.trades, b.levels[&50_000])).collect::<Vec<_>>(), [(0, 2, (1.5, 0.5)), (DAY - MINUTE, 1, (2.0, 0.0))]);
        assert_eq!(day.hours.finish().keys().map(|h| h - from).collect::<Vec<_>>(), [0, 23 * HOUR]);

        write(&format!("trade_id,timestamp\n{}broken\n", line(from, "buy", 1.0)));
        assert!(read(std::slice::from_ref(&file)).is_err(), "a line that cannot be read leaves the day as it was");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn histories_kept_have_a_bound_and_the_longest_unasked_go_first() {
        let t0 = std::time::Instant::now();
        let mut sent: HashMap<Key, Sent> = HashMap::new();
        // Anyone may ask for a grouping of their own: each is another to keep.
        for ticks in 1..=1_000 {
            let key = ("binance-perp:BTCUSDT".to_string(), HOUR, false, ticks, 0, 0);
            sent.insert(key, Sent { used: t0 + Duration::from_secs(ticks as u64), bytes: 6 << 20, slot: Slot::default() });
            trim(&mut sent, SENT_KEPT, SENT_BYTES);
            assert!(sent.values().map(|s| s.bytes).sum::<usize>() <= SENT_BYTES);
        }
        let mut left: Vec<i64> = sent.keys().map(|k| k.3).collect();
        left.sort_unstable();
        assert_eq!(left, (991..=1_000).collect::<Vec<_>>(), "ten of six megabytes, the last asked for");
        // Slots whose answer has not come weigh nothing yet, and are held to a count.
        sent.clear();
        for ticks in 0..1_000 {
            sent.insert((String::new(), HOUR, false, ticks, 0, 0), Sent { used: t0 + Duration::from_secs(ticks as u64), bytes: 0, slot: Slot::default() });
        }
        trim(&mut sent, SENT_KEPT, SENT_BYTES);
        assert_eq!((sent.len(), sent.keys().map(|k| k.3).min()), (SENT_KEPT, Some(500)));
        // One larger than all there is room for is sent and not kept.
        sent.clear();
        sent.insert((String::new(), HOUR, false, 0, 0, 0), Sent { used: t0, bytes: SENT_BYTES + 1, slot: Slot::default() });
        trim(&mut sent, SENT_KEPT, SENT_BYTES);
        assert!(sent.is_empty());
    }

    #[test]
    fn days_are_read_and_written_as_the_calendar_has_them() {
        assert_eq!(day_ms("1970-01-01"), Some(0));
        assert_eq!(day_ms("2026-01-01"), Some(1_767_225_600_000));
        assert_eq!(ymd(1_767_225_600_000 + 5 * HOUR), ((2026, 1, 1), 5 * HOUR));
        assert_eq!(ymd(day_ms("2024-02-29").unwrap()).0, (2024, 2, 29));
        assert_eq!(day_ms("2026-02-29"), None, "not a leap year");
        assert_eq!(day_ms("2026-13-01"), None);
    }

    #[test]
    fn the_archive_is_read_by_months_while_they_are_over_then_by_days() {
        let now = day_ms("2026-03-04").unwrap() + 10 * HOUR;
        let names: Vec<String> = periods(day_ms("2026-01-15").unwrap(), now).iter().map(|p| p.name()).collect();
        assert_eq!(names, ["2026-01", "2026-02", "2026-03-01", "2026-03-02", "2026-03-03"], "today is not out yet");
        let recent: Vec<String> = periods(day_ms("2026-03-02").unwrap(), now).iter().map(|p| p.name()).collect();
        assert_eq!(recent, ["2026-03-02", "2026-03-03"], "a first day in this month starts there");
        let late: Vec<String> = days_of(2026, 2, now).iter().map(|p| p.name()).collect();
        assert_eq!((late.len(), late[0].as_str(), late[27].as_str()), (28, "2026-02-01", "2026-02-28"), "a month not packed yet, by its days");
        assert_eq!(
            archive_url("binance-perp:BTCUSDT", Period::Month(2026, 9)).as_deref(),
            Some("https://data.binance.vision/data/futures/um/monthly/aggTrades/BTCUSDT/BTCUSDT-aggTrades-2026-09.zip")
        );
        assert_eq!(
            archive_url("binance-spot:ETHUSDT", Period::Day(2026, 10, 5)).as_deref(),
            Some("https://data.binance.vision/data/spot/daily/aggTrades/ETHUSDT/ETHUSDT-aggTrades-2026-10-05.zip")
        );
    }

    #[test]
    fn a_trade_line_is_read_whichever_file_it_comes_from() {
        // Futures: the buyer was the maker, so the taker sold.
        assert_eq!(parse_trade("2950000000,87150.10,0.012,6000000000,6000000002,1767225600123,true"), Some(Trade { at: 1_767_225_600_123, price: 87_150.1, qty: 0.012, buy: false, prints: 3 }));
        // Spot from 2025: microseconds, a capitalised flag, and one more column.
        assert_eq!(parse_trade("1,87150.1,0.5,7,7,1767225600123456,False,True").map(|t| (t.at, t.buy)), Some((1_767_225_600_123, true)));
        assert_eq!(parse_trade("agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker"), None, "the header");
    }

    #[test]
    fn bitget_is_read_a_day_and_a_part_at_a_time() {
        // Lines of BTCUSDT_UMCBL_20241201_001.csv: the day of UTC+8 begins at 16:00 UTC.
        assert_eq!(parse_bitget("1246784044935655426,1732982401000,96707.7,buy,29399.1408,0.304"), Some(Trade { at: 1_732_982_401_000, price: 96_707.7, qty: 0.304, buy: true, prints: 1 }));
        assert_eq!(parse_bitget("1,1732982401000,96707.7,sell,1,0.5").map(|t| t.buy), Some(false));
        assert_eq!(parse_bitget("trade_id,timestamp,price,side,volume(quote),size(base)"), None, "the header");
        assert_eq!(parse_trade("1246784044935655426,1732982401000,96707.7,buy,29399.1408,0.304"), None, "not taken for Binance's");
        assert_eq!(
            bitget_url("bitget-perp:BTCUSDT", Period::Day(2024, 12, 1), 2).as_deref(),
            Some("https://img.bitgetimg.com/online/trades/UMCBL/BTCUSDT/20241201_002.zip")
        );
        assert_eq!(
            bitget_url("bitget-spot:ETHUSDT", Period::Day(2026, 12, 8), 20).as_deref(),
            Some("https://img.bitgetimg.com/online/trades/SPBL/ETHUSDT/ETHUSDT_20261208_020.zip"),
            "the name it gives from 2026-08-18"
        );
        let now = day_ms("2026-03-04").unwrap() + 10 * HOUR;
        let names: Vec<String> = bitget_days(day_ms("2026-02-27").unwrap(), now).iter().map(|p| p.name()).collect();
        assert_eq!(names, ["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-02", "2026-03-03"]);
    }

    #[test]
    fn an_hour_keeps_how_far_its_delta_swung_at_each_minute_close() {
        let mut hour = Hour::default();
        // Minute one: three bought. Minute two: five sold. Minute three: one bought.
        hour.add(0, 100, 100.0, 3.0, 0.0);
        hour.add(MINUTE, 100, 100.0, 0.0, 5.0);
        hour.add(2 * MINUTE, 101, 101.0, 1.0, 0.0);
        let (bar, swing) = hour.finish();
        assert_eq!(bar.levels.get(&100), Some(&(3.0, 5.0)));
        assert_eq!((swing.delta, swing.up, swing.down), (-1.0, 3.0, -2.0));
        assert_eq!((swing.up_usd, swing.down_usd), (300.0, -200.0));
    }

    #[test]
    fn a_bar_of_hours_knows_its_extremes_from_theirs() {
        let mut bar = Folded::default();
        // An hour that rose to +5 and ended +2; one that fell 6 below where it started and ended -4.
        bar.swing(5.0, 0.0, 2.0);
        bar.swing(0.0, -6.0, -4.0);
        assert_eq!((bar.max, bar.min, bar.delta), (5.0, -4.0, -2.0));
    }

    /// What a chart holding `was` shows after it is sent `now`, asked for with its mark (web/src/lib/footprint.ts, `followHistory`).
    fn brought_up(was: &History, now: &History) -> (bool, Value) {
        let read = |b: &[u8]| serde_json::from_slice::<Value>(b).unwrap();
        let old = read(was.answer.plain());
        let Some(body) = old["mark"].as_str().and_then(|m| now.since(m)) else { return (false, read(now.answer.plain())) };
        let mut new = read(&body);
        let after = new["after"].as_i64().unwrap();
        let mut bars: Vec<Value> = old["bars"].as_array().unwrap().iter().filter(|b| b["time"].as_i64().unwrap() <= after).cloned().collect();
        bars.extend(new["bars"].as_array().unwrap().iter().cloned());
        new["bars"] = Value::Array(bars);
        new.as_object_mut().unwrap().remove("after");
        (true, new)
    }

    #[test]
    fn a_chart_sent_only_what_changed_shows_what_the_whole_would() {
        let hours = |edit: &dyn Fn(i64) -> f64, n: i64| -> BTreeMap<i64, HeldHour> {
            (0..n)
                .map(|h| {
                    let bar = Bar { levels: BTreeMap::from([(100 + h % 7, (edit(h), 0.25)), (103 + h % 3, (0.0, 1.5))]), trades: 2 };
                    let (base, levels) = bar.pack();
                    (h * HOUR, (base, levels, [1.0, -1.0, 100.0, -100.0]))
                })
                .collect()
        };
        let plain = |_: i64| 2.0;
        let of = |held: &BTreeMap<i64, HeldHour>, ticks: i64| folded("a:B", 0.5, HOUR, false, ticks, held, &[]);
        let whole = |h: &History| serde_json::from_slice::<Value>(h.answer.plain()).unwrap();
        let was = of(&hours(&plain, 40), 0);
        // The bar under way grown, and one more begun: the bars since, and the same chart.
        let grown = of(&hours(&|h| if h >= 38 { 9.0 } else { 2.0 }, 41), 0);
        assert!(brought_up(&was, &grown) == (true, whole(&grown)));
        assert!(grown.since(whole(&was)["mark"].as_str().unwrap()).unwrap().len() < grown.answer.plain().len() / 5);
        // Nothing new at all.
        assert!(brought_up(&was, &was) == (true, whole(&was)));
        // An hour long past replaced from the archive, one more put in, one gone, or other rows: all of it.
        for now in [of(&hours(&|h| if h == 8 { 2.001 } else { 2.0 }, 40), 0), of(&hours(&plain, 40), 2), {
            let mut one_less = hours(&plain, 40);
            one_less.remove(&(5 * HOUR));
            of(&one_less, 0)
        }] {
            assert!(whole(&now) != whole(&was) && brought_up(&was, &now) == (false, whole(&now)));
        }
        // Too short to have a bar that stands, and marks that are none.
        assert_eq!(whole(&of(&hours(&plain, 2), 0))["mark"], Value::Null);
        assert_eq!(whole(&of(&BTreeMap::new(), 0))["bars"], json!([]));
        for mark in ["", ".", "0", "0.", "x.y", "999999999999999999999.00"] {
            assert!(was.since(mark).is_none(), "{mark}");
        }
    }

    #[test]
    fn rows_group_by_round_numbers_of_ticks() {
        assert_eq!([1, 2, 5, 10, 20].map(coarser), [2, 5, 10, 20, 50]);
    }
}
