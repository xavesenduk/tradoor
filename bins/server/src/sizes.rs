// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Trades told apart by the size of the order behind them: who bought and sold,
//! the many with a little or the few with a lot.
//!
//! An exchange reports one large market order as many trades, one for each
//! resting order it took. Counted a trade at a time a million dollars looks
//! like a crowd, so trades of one time and side are one order here, as they are
//! on the tape, and the whole of it is what its size is judged by. That needs an
//! exchange whose times tell orders apart: Hyperliquid stamps all of a block's
//! alike, and is left out for it.
//!
//! A day of a market is four files under `{data}/sizes/{venue}/{SYMBOL}/`,
//! each a gzip of `TDZ1`, whether it is the exchange's own whole record of the
//! day, and then:
//!
//! - `{day}.sums.gz`, a minute after another: coins and dollars bought and sold
//!   in each band of sizes (`EDGES`). Kept for good.
//! - `{day}.hours.gz`: those added up by the hour, for charts of longer bars.
//! - `{day}.levels.gz`: the same by price, from orders of $10K up, a footprint's
//!   levels for each band. Kept some weeks.
//! - `{day}.orders.gz`: every order of $25K and up, when, at what price on
//!   average, how much and which way. Kept as long.
//!
//! The day under way is held in memory, packed but for its last minute, and
//! written down every minute. The days before this server kept any, and those
//! it missed trades of, are read from Binance's archive of every trade; the same
//! reading puts the footprint's minutes of those days right (`footprint_history::mend`).

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use axum::extract::Query;
use axum::http::StatusCode;
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::time::sleep;
use tradoor_codec::varint::{put_i, put_u, Reader};
use tradoor_store::now_ms;

use crate::api::{aside, ApiError, ApiResult};
use crate::dns::Doh;
use crate::footprint::Bar;
use crate::footprint_history as past;

/// Where one band of sizes ends and the next starts, in dollars.
pub const EDGES: [f64; 9] = [1e3, 1e4, 2.5e4, 5e4, 1e5, 2.5e5, 5e5, 1e6, 5e6];
const BANDS: usize = EDGES.len() + 1;
/// The first band kept by price: from $10K.
const LEVELS_FROM: usize = 2;
/// The least an order kept one by one is worth.
const LISTED: f64 = 2.5e4;
/// The markets kept, and the price one level is worth on each (footprint.rs).
/// The prints come from the footprint recorder's sockets.
const MARKETS: [(&str, f64); 14] = [
    ("binance-perp:BTCUSDT", 1.0),
    ("binance-spot:BTCUSDT", 1.0),
    ("bybit-perp:BTCUSDT", 1.0),
    ("bybit-spot:BTCUSDT", 1.0),
    ("bitget-perp:BTCUSDT", 1.0),
    ("bitget-spot:BTCUSDT", 1.0),
    ("binance-perp:ETHUSDT", 0.1),
    ("binance-spot:ETHUSDT", 0.1),
    ("bybit-perp:ETHUSDT", 0.1),
    ("bybit-spot:ETHUSDT", 0.1),
    ("bitget-perp:ETHUSDT", 0.1),
    ("bitget-spot:ETHUSDT", 0.1),
    ("binance-perp:SOLUSDT", 0.01),
    ("binance-perp:XAUUSDT", 0.1),
];
const MINUTE: i64 = 60_000;
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;
const MAGIC: &[u8; 4] = b"TDZ1";
const WRITE: Duration = Duration::from_secs(60);
/// An order with nothing after it to close it is whole after this long.
const QUIET: i64 = 2_000;
/// Days of levels and of single orders kept; a day over the month a chart may ask for.
const KEPT_DAYS: i64 = 35;
/// How often the archive is looked at again for a day it did not have yet, and the rest between two files.
const ARCHIVE_EVERY: Duration = Duration::from_secs(6 * 3_600);
const ARCHIVE_REST: Duration = Duration::from_secs(5);
/// Orders one answer marks at most, as the Flow indicator's minutes, and how many where no size is asked for.
const MOST_ORDERS: usize = 1_000;
const LARGEST: usize = 200;
/// The spans the largest orders are asked for over, in whole days before today.
const SPANS: [i64; 4] = [1, 2, 7, KEPT_DAYS - 1];
/// Steps one answer holds at most, a little over what a chart asks for.
const MOST_STEPS: i64 = 20_000;
/// Answers worked out at once, whoever asks, and how long one waits for its turn.
static READING: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(3);
const TURN: Duration = Duration::from_secs(20);

/// Coins bought and sold, and dollars bought and sold, in each band.
type Sums = [[f64; 4]; BANDS];

/// One taker's order, put together from its trades.
#[derive(Clone, Debug, PartialEq)]
struct Order {
    at: i64,
    buy: bool,
    qty: f64,
    usd: f64,
    /// Where it traded: the level, and the coins taken there.
    fills: Vec<(i64, f64)>,
}

/// An order kept one by one.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Big {
    at: i64,
    price: f64,
    usd: f64,
    buy: bool,
}

fn band(usd: f64) -> usize {
    EDGES.partition_point(|edge| *edge <= usd)
}

pub fn level_of(market: &str) -> Option<f64> {
    MARKETS.iter().find(|(m, _)| *m == market).map(|(_, level)| *level)
}

/// The level a price falls on. The hair over keeps 3000.3 at a tenth a level on its own:
/// divided as it is, it comes out just under 30,003.
fn level_at(price: f64, level: f64) -> i64 {
    (price / level + 1e-6).floor() as i64
}

/// The sizes a footprint can be asked from, smallest first.
pub fn footprint_sizes() -> &'static [f64] {
    // A footprint of $5M orders alone would be an empty chart.
    &EDGES[LEVELS_FROM - 1..EDGES.len() - 1]
}

/// The trades of one time put together into orders, a side each.
#[derive(Default)]
struct Joiner {
    at: i64,
    sides: [Option<Order>; 2],
}

impl Joiner {
    /// One trade; gives back the orders it shows to be over.
    fn add(&mut self, at: i64, level: i64, price: f64, qty: f64, buy: bool) -> [Option<Order>; 2] {
        let mut over = [None, None];
        // One stamped before those held came late, and is an order of its own.
        if at < self.at {
            return [Some(Order { at, buy, qty, usd: price * qty, fills: vec![(level, qty)] }), None];
        }
        if at > self.at {
            over = std::mem::take(&mut self.sides);
            self.at = at;
        }
        let order = self.sides[usize::from(buy)].get_or_insert_with(|| Order { at, buy, qty: 0.0, usd: 0.0, fills: Vec::new() });
        order.qty += qty;
        order.usd += price * qty;
        match order.fills.last_mut() {
            Some(last) if last.0 == level => last.1 += qty,
            _ => order.fills.push((level, qty)),
        }
        over
    }

    /// What is held, where nothing has followed it for a while.
    fn quiet(&mut self, now: i64) -> [Option<Order>; 2] {
        if now - self.at < QUIET {
            return [None, None];
        }
        std::mem::take(&mut self.sides)
    }
}

/// A minute being added up.
#[derive(Clone, Debug, Default, PartialEq)]
struct Minute {
    sums: Sums,
    levels: BTreeMap<(usize, i64), (f64, f64)>,
}

impl Minute {
    fn add(&mut self, order: &Order) {
        let k = band(order.usd);
        let side = usize::from(!order.buy);
        self.sums[k][side] += order.qty;
        self.sums[k][2 + side] += order.usd;
        if k < LEVELS_FROM {
            return;
        }
        for (level, qty) in &order.fills {
            let at = self.levels.entry((k, *level)).or_insert((0.0, 0.0));
            if order.buy {
                at.0 += qty;
            } else {
                at.1 += qty;
            }
        }
    }
}

/// Coins are kept as footprints keep them, in thousandths; dollars whole.
const COINS: f64 = tradoor_codec::footprint::SCALE;
const UNITS: [f64; 4] = [COINS, COINS, 1.0, 1.0];

/// Which bands traded, a bit each, then the four figures of each that did.
fn pack_sums(sums: &Sums) -> Vec<u8> {
    let mut out = Vec::with_capacity(48);
    put_u(&mut out, sums.iter().enumerate().filter(|(_, s)| s[2] + s[3] > 0.0).fold(0, |m, (k, _)| m | 1 << k));
    for s in sums.iter().filter(|s| s[2] + s[3] > 0.0) {
        for (v, unit) in s.iter().zip(UNITS) {
            put_u(&mut out, (v * unit).round() as u64);
        }
    }
    out
}

fn unpack_sums(bytes: &[u8]) -> Option<Sums> {
    let mut r = Reader::new(bytes);
    let mut out = Sums::default();
    let mask = r.u()?;
    for (k, s) in out.iter_mut().enumerate() {
        if mask >> k & 1 == 1 {
            for (v, unit) in s.iter_mut().zip(UNITS) {
                *v = r.u()? as f64 / unit;
            }
        }
    }
    Some(out)
}

/// Each band's levels: how many, the lowest, then a footprint's own packing of them.
fn pack_levels(levels: &BTreeMap<(usize, i64), (f64, f64)>) -> Vec<u8> {
    let mut out = Vec::new();
    for k in LEVELS_FROM..BANDS {
        let bar = Bar { levels: levels.range((k, i64::MIN)..=(k, i64::MAX)).map(|(&(_, level), &v)| (level, v)).collect(), trades: 0 };
        let (base, bytes) = bar.pack();
        put_u(&mut out, bytes.len() as u64);
        if !bytes.is_empty() {
            put_i(&mut out, base);
            out.extend_from_slice(&bytes);
        }
    }
    out
}

fn unpack_levels(bytes: &[u8]) -> Option<BTreeMap<(usize, i64), (f64, f64)>> {
    let mut r = Reader::new(bytes);
    let mut out = BTreeMap::new();
    for k in LEVELS_FROM..BANDS {
        let len = r.u()? as usize;
        if len == 0 {
            continue;
        }
        let base = r.i()?;
        let bytes: Vec<u8> = (0..len).map(|_| r.u8()).collect::<Option<_>>()?;
        out.extend(crate::footprint::unpack(base, &bytes).into_iter().map(|(level, buy, sell)| ((k, level), (buy, sell))));
    }
    Some(out)
}

/// A day of one market: its minutes packed, by their number in the day, but the one still filling.
#[derive(Clone, Default)]
struct Day {
    start: i64,
    /// The exchange's own record of every trade of the day, rather than what this server saw of it.
    whole: bool,
    sums: BTreeMap<i64, Vec<u8>>,
    levels: BTreeMap<i64, Vec<u8>>,
    orders: Vec<Big>,
    filling: Option<(i64, Minute)>,
}

impl Day {
    fn new(start: i64) -> Self {
        Self { start, ..Default::default() }
    }

    fn add(&mut self, order: &Order) {
        let minute = (order.at - self.start).div_euclid(MINUTE);
        if self.filling.as_ref().is_none_or(|(at, _)| *at != minute) {
            self.settle();
            // A minute gone back to, for a trade that came late, is taken up as it was left.
            let sums = self.sums.get(&minute).and_then(|b| unpack_sums(b)).unwrap_or_default();
            let levels = self.levels.get(&minute).and_then(|b| unpack_levels(b)).unwrap_or_default();
            self.filling = Some((minute, Minute { sums, levels }));
        }
        if let Some((_, m)) = &mut self.filling {
            m.add(order);
        }
        if order.usd >= LISTED {
            self.orders.push(Big { at: order.at, price: order.usd / order.qty, usd: order.usd, buy: order.buy });
        }
    }

    /// The minute filling put with the others.
    fn settle(&mut self) {
        if let Some((at, m)) = self.filling.take() {
            self.sums.insert(at, pack_sums(&m.sums));
            if !m.levels.is_empty() {
                self.levels.insert(at, pack_levels(&m.levels));
            }
        }
    }
}

/// A day's minutes added up by the hour, each under the minute it starts at.
fn by_hour(sums: &BTreeMap<i64, Vec<u8>>) -> BTreeMap<i64, Vec<u8>> {
    let mut hours: BTreeMap<i64, Sums> = BTreeMap::new();
    for (at, minute) in sums.iter().filter_map(|(at, bytes)| Some((at, unpack_sums(bytes)?))) {
        let hour = hours.entry(at.div_euclid(60) * 60).or_default();
        for (h, m) in hour.iter_mut().flatten().zip(minute.iter().flatten()) {
            *h += m;
        }
    }
    hours.iter().map(|(at, s)| (*at, pack_sums(s))).collect()
}

#[derive(Clone, Copy, PartialEq)]
enum Part {
    Sums,
    Hours,
    Levels,
    Orders,
}

impl Part {
    /// The sums last: a day is on file once they are.
    const ALL: [Self; 4] = [Self::Hours, Self::Levels, Self::Orders, Self::Sums];

    fn name(self) -> &'static str {
        match self {
            Self::Sums => "sums",
            Self::Hours => "hours",
            Self::Levels => "levels",
            Self::Orders => "orders",
        }
    }
}

/// `quick` for the day under way, written over a minute later.
fn gzipped(raw: &[u8], quick: bool) -> Vec<u8> {
    let mut gz = flate2::write::GzEncoder::new(Vec::with_capacity(raw.len() / 2), if quick { flate2::Compression::fast() } else { flate2::Compression::default() });
    gz.write_all(raw).expect("writing to a Vec cannot fail");
    gz.finish().expect("writing to a Vec cannot fail")
}

fn opened(whole: bool) -> Vec<u8> {
    let mut raw = MAGIC.to_vec();
    raw.push(u8::from(whole));
    raw
}

/// A file's bytes unzipped, and whether it is the exchange's own record.
fn read_file(path: &Path) -> Option<(bool, Vec<u8>)> {
    let mut raw = Vec::new();
    flate2::read::GzDecoder::new(std::fs::File::open(path).ok()?).read_to_end(&mut raw).ok()?;
    let whole = *raw.strip_prefix(MAGIC)?.first()? == 1;
    raw.drain(..MAGIC.len() + 1);
    Some((whole, raw))
}

fn pack_minutes(whole: bool, quick: bool, minutes: &BTreeMap<i64, Vec<u8>>) -> Vec<u8> {
    let mut raw = opened(whole);
    let mut last = 0;
    for (at, bytes) in minutes {
        put_u(&mut raw, (at - last) as u64);
        put_u(&mut raw, bytes.len() as u64);
        raw.extend_from_slice(bytes);
        last = *at;
    }
    gzipped(&raw, quick)
}

fn unpack_minutes(raw: &[u8]) -> BTreeMap<i64, Vec<u8>> {
    let mut r = Reader::new(raw);
    let mut out = BTreeMap::new();
    let mut at = 0;
    // A file cut short is what it has.
    while let (Some(gap), Some(len)) = (r.u(), r.u()) {
        at += gap as i64;
        let Some(bytes) = (0..len).map(|_| r.u8()).collect::<Option<Vec<u8>>>() else { break };
        out.insert(at, bytes);
    }
    out
}

/// Orders as they came, the time and price of each from the one before: the price in tenths of a level.
fn pack_orders(whole: bool, quick: bool, start: i64, level: f64, orders: &[Big]) -> Vec<u8> {
    let mut raw = opened(whole);
    let (mut at, mut price) = (start, 0);
    for o in orders {
        let p = (o.price / level * 10.0).round() as i64;
        put_i(&mut raw, o.at - at);
        put_i(&mut raw, p - price);
        put_u(&mut raw, (o.usd.round() as u64) << 1 | u64::from(o.buy));
        (at, price) = (o.at, p);
    }
    gzipped(&raw, quick)
}

fn unpack_orders(start: i64, level: f64, raw: &[u8]) -> Vec<Big> {
    let mut r = Reader::new(raw);
    let (mut at, mut price) = (start, 0);
    let mut out = Vec::new();
    while let (Some(after), Some(moved), Some(size)) = (r.i(), r.i(), r.u()) {
        at += after;
        price += moved;
        out.push(Big { at, price: price as f64 * level / 10.0, usd: (size >> 1) as f64, buy: size & 1 == 1 });
    }
    out
}

/// The largest of them, largest first, and no more than one answer marks.
fn foremost(orders: &mut Vec<Big>) {
    orders.sort_by(|a, b| b.usd.total_cmp(&a.usd));
    orders.truncate(MOST_ORDERS);
}

/// One market's day under way, and the trades not yet known to be a whole order.
#[derive(Default)]
struct Live {
    day: Day,
    joiner: Joiner,
}

pub struct Sizes {
    root: PathBuf,
    live: Mutex<HashMap<&'static str, Live>>,
    /// Days over and not yet written down: read from here till they are.
    over: Mutex<Vec<(&'static str, Day)>>,
    /// The largest orders of the days before today, by market and the first of them, and today: read once a day.
    largest: Mutex<HashMap<(String, i64), Largest>>,
}

/// Those orders, and the day they were read on.
type Largest = (i64, Arc<Vec<Big>>);

static SIZES: OnceLock<Sizes> = OnceLock::new();

pub fn get() -> Option<&'static Sizes> {
    SIZES.get()
}

/// Kept from now on. `days` before today are read from Binance's archive, where they are not whole already.
pub fn start(pool: deadpool_postgres::Pool, data_dir: &Path, doh: &Arc<Doh>, days: i64) -> anyhow::Result<()> {
    let sizes = Sizes::new(data_dir.join("sizes"));
    let now = now_ms();
    let today = now - now.rem_euclid(DAY);
    if let Ok(mut live) = sizes.live.lock() {
        for (market, _) in MARKETS {
            // Today as the run before left it, or, on the first, what the tape has of it.
            let day = sizes.day(market, today).unwrap_or_else(|| from_tape(market, today));
            live.insert(market, Live { day, joiner: Joiner::default() });
        }
    }
    for (market, _) in MARKETS {
        if !sizes.path(market, today - DAY, Part::Sums).exists() {
            let day = from_tape(market, today - DAY);
            if !day.sums.is_empty() {
                sizes.put(market, &day, false)?;
            }
        }
    }
    if SIZES.set(sizes).is_err() {
        return Ok(());
    }
    tokio::spawn(async {
        let mut every = tokio::time::interval(WRITE);
        loop {
            every.tick().await;
            if let Err(e) = tokio::task::spawn_blocking(|| SIZES.get().map(Sizes::write).unwrap_or(Ok(()))).await.unwrap_or_else(|e| Err(e.into())) {
                tracing::warn!(error = %e, "writing trade sizes");
            }
        }
    });
    if days > 0 {
        let http = reqwest::Client::builder()
            .dns_resolver(doh.resolver())
            .user_agent(concat!("tradoor/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(1_800))
            .build()?;
        tokio::spawn(async move {
            loop {
                if let Some(sizes) = SIZES.get() {
                    if let Err(e) = sizes.archive(&pool, &http, days.min(KEPT_DAYS - 1)).await {
                        tracing::warn!(error = %e, "reading trade sizes from the archive");
                    }
                }
                sleep(ARCHIVE_EVERY).await;
            }
        });
    }
    Ok(())
}

/// A day put together from the last day of trades the tape holds, for the markets it does.
fn from_tape(market: &str, start: i64) -> Day {
    let mut day = Day::new(start);
    let Some(level) = level_of(market) else { return day };
    let trades = crate::tape::get().map(|t| t.day(market, start)).unwrap_or_default();
    let mut joiner = Joiner::default();
    for t in &trades {
        for order in joiner.add(t.at, level_at(t.price, level), t.price, t.qty, t.buy).into_iter().flatten() {
            day.add(&order);
        }
    }
    for order in joiner.sides.into_iter().flatten() {
        day.add(&order);
    }
    day.settle();
    day
}

/// A day put together from the exchange's archive of it: Binance's CSV, zipped. Its footprint
/// too, where one is asked for.
fn from_archive(file: &Path, start: i64, level: f64, footprint: &mut Option<past::WholeDay>) -> anyhow::Result<Day> {
    let mut day = Day { whole: true, ..Day::new(start) };
    let mut joiner = Joiner::default();
    let mut zip = zip::ZipArchive::new(std::fs::File::open(file)?)?;
    let entry = zip.by_index(0)?;
    for (n, line) in BufReader::with_capacity(1 << 20, entry).lines().enumerate() {
        let line = line?;
        let Some(t) = past::parse_trade(&line) else {
            if n == 0 {
                continue;
            }
            anyhow::bail!("{}: line {} is not a trade: {line:?}", file.display(), n + 1);
        };
        // The archive's day is UTC's; one trade of another would land in no minute of this.
        if t.at.div_euclid(DAY) * DAY != start {
            continue;
        }
        if let Some(f) = footprint {
            f.add(&t);
        }
        for order in joiner.add(t.at, level_at(t.price, level), t.price, t.qty, t.buy).into_iter().flatten() {
            day.add(&order);
        }
    }
    for order in joiner.sides.into_iter().flatten() {
        day.add(&order);
    }
    day.settle();
    Ok(day)
}

impl Sizes {
    fn new(root: PathBuf) -> Self {
        Self { root, live: Mutex::default(), over: Mutex::default(), largest: Mutex::default() }
    }

    fn path(&self, market: &str, day: i64, part: Part) -> PathBuf {
        let (venue, symbol) = market.split_once(':').unwrap_or((market, ""));
        self.root.join(venue).join(symbol).join(format!("{}.{}.gz", past::day_name(day), part.name()))
    }

    /// One trade, at the exchange's own time.
    pub fn add(&self, market: &str, at: i64, price: f64, qty: f64, buy: bool) {
        let Some((name, level)) = MARKETS.iter().find(|(m, _)| *m == market) else { return };
        if !(price.is_finite() && price > 0.0 && qty.is_finite() && qty > 0.0) {
            return;
        }
        let Ok(mut live) = self.live.lock() else { return };
        let Some(live) = live.get_mut(name) else { return };
        for order in live.joiner.add(at, level_at(price, *level), price, qty, buy).into_iter().flatten() {
            self.count(name, live, &order);
        }
    }

    fn count(&self, market: &'static str, live: &mut Live, order: &Order) {
        let start = order.at.div_euclid(DAY) * DAY;
        if start < live.day.start {
            return;
        }
        if start > live.day.start {
            let mut done = std::mem::replace(&mut live.day, Day::new(start));
            done.settle();
            if let Ok(mut over) = self.over.lock() {
                over.push((market, done));
            }
        }
        live.day.add(order);
    }

    /// The days over written for good, those under way as they stand, and what is past its time let go of.
    fn write(&self) -> anyhow::Result<()> {
        let now = now_ms();
        let days: Vec<(&'static str, Day)> = {
            let mut live = self.live.lock().map_err(|_| anyhow::anyhow!("sizes lock poisoned"))?;
            live.iter_mut()
                .map(|(market, live)| {
                    for order in live.joiner.quiet(now).into_iter().flatten() {
                        self.count(market, live, &order);
                    }
                    (*market, live.day.clone())
                })
                .collect()
        };
        let over = self.over.lock().map_err(|_| anyhow::anyhow!("sizes lock poisoned"))?.clone();
        for (market, day) in &over {
            self.put(market, day, false)?;
        }
        // Written, they are read from their files; any that ended meanwhile wait for the next round.
        self.over.lock().map_err(|_| anyhow::anyhow!("sizes lock poisoned"))?.drain(..over.len());
        for (market, mut day) in days {
            day.settle();
            if !day.sums.is_empty() {
                self.put(market, &day, true)?;
            }
        }
        let oldest = past::day_name(now - KEPT_DAYS * DAY);
        for (market, _) in MARKETS {
            let Some(dir) = self.path(market, now, Part::Sums).parent().map(Path::to_path_buf) else { continue };
            for file in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
                let name = file.file_name().to_string_lossy().into_owned();
                let goes = [Part::Levels, Part::Orders].iter().any(|p| name.strip_suffix(&format!(".{}.gz", p.name())).is_some_and(|day| day < oldest.as_str()));
                if goes {
                    let _ = std::fs::remove_file(file.path());
                }
            }
        }
        Ok(())
    }

    fn put(&self, market: &str, day: &Day, quick: bool) -> anyhow::Result<()> {
        for part in Part::ALL {
            let path = self.path(market, day.start, part);
            if let Some(dir) = path.parent() {
                std::fs::create_dir_all(dir)?;
            }
            let bytes = match part {
                Part::Sums => pack_minutes(day.whole, quick, &day.sums),
                Part::Hours => pack_minutes(day.whole, quick, &by_hour(&day.sums)),
                Part::Levels => pack_minutes(day.whole, quick, &day.levels),
                Part::Orders => pack_orders(day.whole, quick, day.start, level_of(market).unwrap_or(1.0), &day.orders),
            };
            let half = path.with_extension("part");
            std::fs::write(&half, bytes)?;
            std::fs::rename(&half, &path)?;
        }
        // A day before today written anew: what was read of it no longer stands.
        if !quick {
            if let Ok(mut largest) = self.largest.lock() {
                largest.retain(|(m, _), _| m != market);
            }
        }
        Ok(())
    }

    /// A day as its files have it.
    fn day(&self, market: &str, start: i64) -> Option<Day> {
        let (whole, sums) = read_file(&self.path(market, start, Part::Sums))?;
        let (_, levels) = read_file(&self.path(market, start, Part::Levels))?;
        let (_, orders) = read_file(&self.path(market, start, Part::Orders))?;
        Some(Day { start, whole, sums: unpack_minutes(&sums), levels: unpack_minutes(&levels), orders: unpack_orders(start, level_of(market)?, &orders), filling: None })
    }

    /// `take` of the day under way, or of one over and not yet written: None for one only its files have.
    fn held<T>(&self, market: &str, start: i64, take: impl FnOnce(&Day) -> T) -> Option<T> {
        {
            let live = self.live.lock().ok()?;
            if let Some(live) = live.get(market).filter(|l| l.day.start == start) {
                return Some(take(&live.day));
            }
        }
        let over = self.over.lock().ok()?;
        over.iter().find(|(m, d)| *m == market && d.start == start).map(|(_, d)| take(d))
    }

    /// The packed minutes of `part` from `from` to `to`, by the time each starts.
    fn minutes(&self, market: &str, from: i64, to: i64, part: Part) -> BTreeMap<i64, Vec<u8>> {
        let mut out = BTreeMap::new();
        let mut start = from.div_euclid(DAY) * DAY;
        while start <= to {
            let held = self.held(market, start, |day| {
                let mut minutes = if part == Part::Levels { day.levels.clone() } else { day.sums.clone() };
                if let Some((at, m)) = &day.filling {
                    let packed = if part == Part::Levels { pack_levels(&m.levels) } else { pack_sums(&m.sums) };
                    minutes.insert(*at, packed);
                }
                if part == Part::Hours { by_hour(&minutes) } else { minutes }
            });
            let minutes = held.or_else(|| read_file(&self.path(market, start, part)).map(|(_, raw)| unpack_minutes(&raw))).unwrap_or_default();
            out.extend(minutes.into_iter().map(|(at, bytes)| (start + at * MINUTE, bytes)).filter(|(at, _)| *at >= from && *at <= to));
            start += DAY;
        }
        out
    }

    /// The levels of orders worth at least `least` dollars, a minute at a time, packed as a footprint's minutes are.
    pub fn levels(&self, market: &str, from: i64, to: i64, least: f64) -> BTreeMap<i64, (i64, Vec<u8>)> {
        let first = band(least);
        let minutes = self.minutes(market, from, to, Part::Levels);
        minutes
            .into_iter()
            .filter_map(|(at, bytes)| {
                let mut bar = Bar::default();
                for ((_, level), (buy, sell)) in unpack_levels(&bytes)?.into_iter().filter(|((k, _), _)| *k >= first) {
                    let row = bar.levels.entry(level).or_insert((0.0, 0.0));
                    row.0 += buy;
                    row.1 += sell;
                }
                (!bar.levels.is_empty()).then(|| (at, bar.pack()))
            })
            .collect()
    }

    /// The largest orders of today and the `days` before it, the largest first.
    fn largest(&self, market: &str, days: i64) -> Vec<Big> {
        let Some(level) = level_of(market) else { return Vec::new() };
        let now = now_ms();
        let today = now - now.rem_euclid(DAY);
        let first = today - days * DAY;
        // The days before today change no more: read once, and kept as the few that can be asked for.
        let key = (market.to_string(), first);
        let held = self.largest.lock().ok().and_then(|l| l.get(&key).filter(|(read_on, _)| *read_on == today).map(|(_, o)| o.clone()));
        let before = held.unwrap_or_else(|| {
            let mut out: Vec<Big> = Vec::new();
            for start in (0..days).map(|d| first + d * DAY) {
                let day = self
                    .held(market, start, |day| day.orders.clone())
                    .or_else(|| read_file(&self.path(market, start, Part::Orders)).map(|(_, raw)| unpack_orders(start, level, &raw)));
                out.extend(day.unwrap_or_default());
                foremost(&mut out);
            }
            let out = Arc::new(out);
            if let Ok(mut largest) = self.largest.lock() {
                largest.retain(|_, (read_on, _)| *read_on == today);
                largest.insert(key, (today, out.clone()));
            }
            out
        });
        let mut out = before.to_vec();
        out.extend(self.held(market, today, |day| day.orders.clone()).unwrap_or_default());
        foremost(&mut out);
        out
    }

    /// The first day kept of a market, if any.
    fn since(&self, market: &str) -> Option<i64> {
        let dir = self.path(market, 0, Part::Sums).parent()?.to_path_buf();
        let days: BTreeSet<i64> = std::fs::read_dir(dir).ok()?.flatten().filter_map(|f| past::day_ms(f.file_name().to_str()?.strip_suffix(".sums.gz")?)).collect();
        days.first().copied()
    }

    /// The days before today not yet whole, here or in the footprint, read from Binance's archive one
    /// at a time, the newest first.
    async fn archive(&self, pool: &deadpool_postgres::Pool, http: &reqwest::Client, days: i64) -> anyhow::Result<()> {
        let now = now_ms();
        let today = now - now.rem_euclid(DAY);
        for back in 1..=days {
            let start = today - back * DAY;
            for (market, level) in MARKETS.iter().filter(|(m, _)| m.starts_with("binance-")) {
                let whole = read_file(&self.path(market, start, Part::Sums)).is_some_and(|(whole, _)| whole);
                let mut footprint = if past::is_mended(pool, market, start).await? { None } else { past::WholeDay::of(market, start) };
                if whole && footprint.is_none() {
                    continue;
                }
                let Some(url) = past::archive_day(market, start) else { continue };
                let started = std::time::Instant::now();
                // A folder of its own: footprints' history may be reading the same day.
                let Some(file) = past::download(http, &url, &self.root.join("archive"), true).await? else { continue };
                let read = tokio::task::spawn_blocking({
                    let (file, level) = (file.clone(), *level);
                    move || from_archive(&file, start, level, &mut footprint).map(|day| (day, footprint))
                })
                .await;
                let _ = std::fs::remove_file(&file);
                let (day, footprint) = read??;
                let orders = day.orders.len();
                if !whole {
                    tokio::task::block_in_place(|| self.put(market, &day, false))?;
                }
                let mended = footprint.is_some();
                if let Some(read) = footprint {
                    past::mend(pool, market, start, read).await?;
                }
                tracing::info!(market, day = %past::day_name(start), orders, mended, secs = started.elapsed().as_secs(), "trade sizes read from the archive");
                sleep(ARCHIVE_REST).await;
            }
        }
        Ok(())
    }
}

/// Which orders a script asks for: `trades-100k-max` or `trades-usd-0-10k`, and after a `+` each, the
/// markets to add up; every one kept where none is named. A size is one of `EDGES`, nought or `max`.
#[derive(Debug, PartialEq)]
struct Wanted {
    usd: bool,
    bands: std::ops::Range<usize>,
    venues: Vec<String>,
}

fn edge(text: &str) -> Option<usize> {
    let text = text.to_ascii_lowercase();
    if text == "max" {
        return Some(BANDS);
    }
    let (digits, scale) = match text.strip_suffix('k') {
        Some(n) => (n, 1e3),
        None => text.strip_suffix('m').map_or((&text[..], 1.0), |n| (n, 1e6)),
    };
    let usd = digits.parse::<f64>().ok()? * scale;
    if usd == 0.0 {
        return Some(0);
    }
    EDGES.iter().position(|e| *e == usd).map(|i| i + 1)
}

impl Wanted {
    fn read(of: &str) -> Option<Self> {
        // A plus comes out of an address as a space.
        let mut parts = of.split(['+', ' ']);
        let sizes = parts.next()?.strip_prefix("trades-")?;
        let (usd, sizes) = sizes.strip_prefix("usd-").map_or((false, sizes), |s| (true, s));
        let (from, to) = sizes.split_once('-')?;
        let bands = edge(from)?..edge(to)?;
        (!bands.is_empty()).then(|| Self { usd, bands, venues: parts.map(str::to_string).collect() })
    }
}

#[derive(Deserialize)]
pub struct Ask {
    of: String,
    coin: String,
    step: i64,
    from: i64,
}

async fn turn() -> ApiResult<tokio::sync::SemaphorePermit<'static>> {
    let busy = || ApiError(StatusCode::SERVICE_UNAVAILABLE, "many are being read just now: ask again in a moment".into());
    tokio::time::timeout(TURN, READING.acquire()).await.map_err(|_| busy())?.map_err(|_| busy())
}

/// `GET /api/trades?of=trades-100k-max+binance-perp&coin=BTC&step=60000&from=`: what orders of
/// those sizes bought and sold in each step, in coins or, `trades-usd-…`, dollars. Answered as
/// liquidations are (web/src/engine/served.ts): `shortUsd` is what was bought, `longUsd` what was sold.
pub async fn history(Query(ask): Query<Ask>) -> ApiResult<Json<Value>> {
    let Some(wanted) = Wanted::read(&ask.of) else {
        return Err(ApiError::bad_request("ask for trades-FROM-TO: 0, 1k, 10k, 25k, 50k, 100k, 250k, 500k, 1m, 5m or max"));
    };
    let now = now_ms();
    if ask.step < MINUTE || ask.step % MINUTE != 0 || DAY % ask.step != 0 || ask.from > now || now.saturating_sub(ask.from) / ask.step > MOST_STEPS {
        return Err(ApiError::bad_request(format!("a step is a whole number of minutes that divides a day, and at most {MOST_STEPS} of them are asked for")));
    }
    let markets: Vec<&'static str> = MARKETS
        .iter()
        .map(|(m, _)| *m)
        .filter(|m| m.split_once(':').is_some_and(|(venue, symbol)| symbol.strip_suffix("USDT") == Some(ask.coin.as_str()) && (wanted.venues.is_empty() || wanted.venues.iter().any(|v| v == venue))))
        .collect();
    let _turn = turn().await?;
    let body = aside(move || {
        // As they are kept, without the tail adding them up leaves.
        let short = |v: f64| (v * COINS).round() / COINS;
        let mut steps: BTreeMap<i64, (f64, f64)> = BTreeMap::new();
        let mut since: Option<i64> = None;
        let of = if wanted.usd { 2 } else { 0 };
        for (market, sizes) in markets.iter().filter_map(|m| Some((m, SIZES.get()?))) {
            let first = sizes.since(market);
            since = since.into_iter().chain(first).min();
            // Nothing is on file before the first day: not a day of it is looked for.
            let part = if ask.step >= HOUR { Part::Hours } else { Part::Sums };
            for (at, bytes) in sizes.minutes(market, ask.from.max(first.unwrap_or(now - DAY)), now, part) {
                let Some(sums) = unpack_sums(&bytes) else { continue };
                let step = steps.entry(at.div_euclid(ask.step) * ask.step).or_default();
                for s in &sums[wanted.bands.clone()] {
                    step.0 += s[of];
                    step.1 += s[of + 1];
                }
            }
        }
        json!({
            "time": steps.keys().collect::<Vec<_>>(),
            "shortUsd": steps.values().map(|s| short(s.0)).collect::<Vec<_>>(),
            "longUsd": steps.values().map(|s| short(s.1)).collect::<Vec<_>>(),
            "since": since,
        })
    })
    .await?;
    Ok(Json(body))
}

#[derive(Deserialize)]
pub struct OrdersAsk {
    market: String,
    /// The least marked, in dollars or, with `coins=1`, coins; the `LARGEST` of them where none is given.
    min: Option<f64>,
    coins: Option<u8>,
    /// How many days before today, up to the next of `SPANS`.
    days: Option<i64>,
}

/// `GET /api/orders?market=&min=&days=`: the largest single orders of the last days, for a chart to
/// mark where they traded, as `/api/flow/minutes` gives the minutes that ran hard. None smaller than
/// `LISTED` is kept, whatever is asked.
pub async fn orders(Query(ask): Query<OrdersAsk>) -> ApiResult<Json<Value>> {
    if level_of(&ask.market).is_none() {
        return Ok(Json(json!({ "market": ask.market, "minutes": [] })));
    }
    let days = SPANS.into_iter().find(|s| *s >= ask.days.unwrap_or(1)).unwrap_or(KEPT_DAYS - 1);
    let min = ask.min.filter(|m| m.is_finite() && *m > 0.0);
    let _turn = turn().await?;
    let body = aside(move || {
        let mut found = SIZES.get().map(|s| s.largest(&ask.market, days)).unwrap_or_default();
        match min {
            Some(min) => found.retain(|o| (if ask.coins == Some(1) { o.usd / o.price } else { o.usd }) >= min),
            None => found.truncate(LARGEST),
        }
        let minutes: Vec<Value> = found.iter().map(|o| json!({ "at": o.at, "price": o.price, "deltaUsd": if o.buy { o.usd } else { -o.usd } })).collect();
        json!({ "market": ask.market, "minutes": minutes })
    })
    .await?;
    Ok(Json(body))
}

#[cfg(test)]
mod tests {
    use super::*;

    const START: i64 = 1_800_057_600_000;

    fn order(at: i64, buy: bool, fills: &[(i64, f64)], price: f64) -> Order {
        let qty = fills.iter().map(|f| f.1).sum::<f64>();
        Order { at, buy, qty, usd: qty * price, fills: fills.to_vec() }
    }

    fn sizes(name: &str) -> Sizes {
        let root = std::env::temp_dir().join(format!("tradoor-sizes-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        Sizes::new(root)
    }

    #[test]
    fn trades_of_one_time_and_side_are_one_order() {
        assert_eq!(START.rem_euclid(DAY), 0);
        let mut j = Joiner::default();
        // A large buy takes three resting orders, a small sell in the same instant one.
        assert_eq!(j.add(10, 100, 100.2, 1.0, true), [None, None]);
        assert_eq!(j.add(10, 100, 100.9, 2.0, true), [None, None]);
        assert_eq!(j.add(10, 99, 99.9, 0.5, false), [None, None]);
        assert_eq!(j.add(10, 101, 101.0, 3.0, true), [None, None]);
        // The next instant shows both to be over.
        let [sell, buy] = j.add(11, 101, 101.0, 1.0, true);
        assert_eq!(sell, Some(Order { at: 10, buy: false, qty: 0.5, usd: 49.95, fills: vec![(99, 0.5)] }));
        let buy = buy.unwrap();
        assert_eq!((buy.at, buy.qty, buy.fills), (10, 6.0, vec![(100, 3.0), (101, 3.0)]), "its levels each once");
        assert!((buy.usd - (100.2 + 201.8 + 303.0)).abs() < 1e-9);
        // One stamped earlier came late: an order of its own, and what is held stays.
        assert_eq!(j.add(9, 98, 98.0, 1.0, false)[0].as_ref().map(|o| (o.at, o.qty)), Some((9, 1.0)));
        assert_eq!(j.quiet(11 + QUIET - 1), [None, None], "it may have more to come");
        assert_eq!(j.quiet(11 + QUIET)[1].as_ref().map(|o| o.at), Some(11));
        assert_eq!(j.quiet(11 + 2 * QUIET), [None, None], "and is counted once");
    }

    #[test]
    fn a_size_on_an_edge_is_of_the_band_above_it() {
        assert_eq!((band(0.5), band(999.0), band(1e3), band(9_999.0), band(1e4), band(4.9e6), band(5e6), band(1e9)), (0, 0, 1, 1, 2, 8, 9, 9));
        assert!((30_000..40_000).all(|tenths| level_at(f64::from(tenths) / 10.0, 0.1) == i64::from(tenths)), "each price on its own level");
        assert_eq!((level_at(48_912.9, 1.0), level_at(3_000.39, 0.1)), (48_912, 30_003), "and those between on the one under them");
        assert_eq!(footprint_sizes(), [1e4, 2.5e4, 5e4, 1e5, 2.5e5, 5e5, 1e6]);
        assert!(footprint_sizes().iter().all(|s| band(*s) >= LEVELS_FROM), "each kept by price");
    }

    #[test]
    fn a_day_comes_back_from_its_files_as_it_was_counted() {
        let s = sizes("day");
        let mut day = Day::new(START);
        day.add(&order(START + 1_000, true, &[(50_000, 0.01)], 50_000.0));
        day.add(&order(START + 2_000, true, &[(50_000, 1.0), (50_001, 1.0)], 50_000.5));
        day.add(&order(START + 3_000, false, &[(49_999, 30.0)], 49_999.0));
        day.add(&order(START + 5 * MINUTE, false, &[(49_990, 0.25)], 49_990.0));
        // One come late, to a minute already packed.
        day.add(&order(START + 4_000, false, &[(50_000, 1.0)], 50_000.0));
        day.settle();
        s.put("binance-perp:BTCUSDT", &day, false).unwrap();
        let back = s.day("binance-perp:BTCUSDT", START).unwrap();
        assert_eq!((&back.sums, &back.levels, back.whole), (&day.sums, &day.levels, false));
        assert_eq!(back.orders.len(), 3, "of $25K and up");
        assert_eq!(back.orders[0], Big { at: START + 2_000, price: 50_000.5, usd: 100_001.0, buy: true });

        let sums = s.minutes("binance-perp:BTCUSDT", START, START + DAY - 1, Part::Sums);
        assert_eq!(sums.keys().copied().collect::<Vec<_>>(), [START, START + 5 * MINUTE]);
        let first = unpack_sums(&sums[&START]).unwrap();
        assert_eq!(first[band(500.0)], [0.01, 0.0, 500.0, 0.0]);
        assert_eq!(first[band(1e5)], [2.0, 0.0, 100_001.0, 0.0]);
        assert_eq!(first[band(5e4)], [0.0, 1.0, 0.0, 50_000.0], "the late one is in it");
        assert_eq!(first[band(1.4e6)], [0.0, 30.0, 0.0, 1_499_970.0]);

        // By the hour, the same added up.
        let hours = s.minutes("binance-perp:BTCUSDT", START, START + DAY - 1, Part::Hours);
        assert_eq!(hours.keys().copied().collect::<Vec<_>>(), [START]);
        let hour = unpack_sums(&hours[&START]).unwrap();
        assert_eq!((hour[band(500.0)][0], hour[band(12_497.5)], hour[band(1e5)][2]), (0.01, [0.0, 0.25, 0.0, 12_498.0], 100_001.0));

        // By price, from a size up: every band of it added together, and nothing smaller.
        let from = |least: f64| {
            let got = s.levels("binance-perp:BTCUSDT", START, START + DAY - 1, least);
            got.into_iter().flat_map(|(at, (base, bytes))| crate::footprint::unpack(base, &bytes).into_iter().map(move |l| (at, l))).collect::<Vec<_>>()
        };
        assert_eq!(from(1e4), [(START, (49_999, 0.0, 30.0)), (START, (50_000, 1.0, 1.0)), (START, (50_001, 1.0, 0.0)), (START + 5 * MINUTE, (49_990, 0.0, 0.25))]);
        assert_eq!(from(1e5), [(START, (49_999, 0.0, 30.0)), (START, (50_000, 1.0, 0.0)), (START, (50_001, 1.0, 0.0))]);
        assert_eq!(from(1e6), [(START, (49_999, 0.0, 30.0))]);
        assert_eq!(s.since("binance-perp:BTCUSDT"), Some(START));
        assert_eq!(s.since("binance-perp:ETHUSDT"), None);
        let _ = std::fs::remove_dir_all(&s.root);
    }

    #[test]
    fn the_day_under_way_is_read_with_its_last_minute_and_the_next_starts_clean() {
        let s = sizes("live");
        s.live.lock().unwrap().insert("binance-perp:BTCUSDT", Live { day: Day::new(START), joiner: Joiner::default() });
        let add = |at: i64, qty: f64| s.add("binance-perp:BTCUSDT", at, 50_000.0, qty, true);
        add(START + 10, 1.0);
        add(START + 10, 1.0);
        add(START + 20, 4.0);
        assert_eq!(s.minutes("binance-perp:BTCUSDT", START, START + DAY - 1, Part::Sums).len(), 1, "though nothing is written");
        // Trades of what is not kept, or no trade at all, count for nothing.
        s.add("okx-perp:BTCUSDT", START + 30, 50_000.0, 1.0, true);
        s.add("binance-perp:BTCUSDT", START + 30, f64::NAN, 1.0, true);
        // Midnight: the day before waits to be written, and is still read.
        add(START + DAY + 5, 2.0);
        add(START + DAY + 6, 2.0);
        assert_eq!(s.over.lock().unwrap().len(), 1);
        let orders: Vec<f64> = s.held("binance-perp:BTCUSDT", START, |d| d.orders.iter().map(|o| o.usd).collect()).unwrap();
        assert_eq!(orders, [100_000.0, 200_000.0], "two fills of one order, and one of its own");
        assert_eq!(s.held("binance-perp:BTCUSDT", START + DAY, |d| d.orders.len()), Some(1), "the newest is still open");
        s.write().unwrap();
        assert!(s.over.lock().unwrap().is_empty());
        assert_eq!(s.day("binance-perp:BTCUSDT", START).unwrap().orders.len(), 2);
        let _ = std::fs::remove_dir_all(&s.root);
    }

    #[test]
    fn the_largest_orders_are_of_every_day_asked_for_and_read_anew_when_one_is_written() {
        let s = sizes("largest");
        let now = now_ms();
        let today = now - now.rem_euclid(DAY);
        let m = "binance-perp:BTCUSDT";
        let day = |start: i64, usd: &[f64]| {
            let mut day = Day::new(start);
            for (i, usd) in usd.iter().enumerate() {
                day.add(&order(start + i as i64 * 1_000, i % 2 == 0, &[(50_000, usd / 50_000.0)], 50_000.0));
            }
            day.settle();
            day
        };
        s.put(m, &day(today - 3 * DAY, &[9e6]), false).unwrap();
        s.put(m, &day(today - DAY, &[3e4, 2e6, 1e4]), false).unwrap();
        s.live.lock().unwrap().insert(m, Live { day: day(today, &[1e6, 5e4]), joiner: Joiner::default() });
        let worth = |days: i64| s.largest(m, days).iter().map(|o| o.usd).collect::<Vec<_>>();
        assert_eq!(worth(1), [2e6, 1e6, 5e4, 3e4], "none under what is listed");
        assert_eq!(worth(7), [9e6, 2e6, 1e6, 5e4, 3e4]);
        // The archive's own record of a day takes the place of what was seen of it.
        s.put(m, &day(today - DAY, &[4e6]), false).unwrap();
        assert_eq!(worth(7), [9e6, 4e6, 1e6, 5e4]);
        assert!(s.largest("binance-perp:DOGEUSDT", 7).is_empty());
        let _ = std::fs::remove_dir_all(&s.root);
    }

    #[test]
    fn a_script_names_the_sizes_and_the_markets_it_wants() {
        let all = |usd, bands| Some(Wanted { usd, bands, venues: vec![] });
        assert_eq!(Wanted::read("trades-100k-max"), all(false, 5..10));
        assert_eq!(Wanted::read("trades-usd-0-10k"), all(true, 0..2));
        assert_eq!(Wanted::read("trades-usd-0-10K"), all(true, 0..2), "as a menu writes it");
        assert_eq!(Wanted::read("trades-1m-5m+binance-perp bybit-spot"), Some(Wanted { usd: false, bands: 8..9, venues: vec!["binance-perp".into(), "bybit-spot".into()] }));
        for wrong in ["trades-", "trades-100k", "trades-max-100k", "trades-100k-100k", "trades-30k-max", "depth-1", "trades--1-10k", "trades-usd-", "trades-nan-max"] {
            assert_eq!(Wanted::read(wrong), None, "{wrong}");
        }
        // Every band once, whichever way they are split.
        assert_eq!(edge("0"), Some(0));
        assert_eq!(edge("max"), Some(BANDS));
        assert_eq!(["1k", "10k", "25k", "50k", "100k", "250k", "500k", "1m", "5m"].map(|e| edge(e).unwrap()), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    }

    #[test]
    fn every_market_kept_has_its_prints_recorded_at_the_same_level() {
        for (market, level) in MARKETS {
            let recorded = crate::footprint::tick_of(market);
            assert!(recorded == Some(level) || recorded.is_none() && crate::tape::kept(market), "{market}");
        }
    }

    #[test]
    fn a_file_cut_short_or_of_another_kind_is_no_panic() {
        let mut minutes = BTreeMap::new();
        minutes.insert(3, vec![1, 2, 3]);
        minutes.insert(9, vec![4]);
        let mut gz = Vec::new();
        flate2::read::GzDecoder::new(&pack_minutes(true, false, &minutes)[..]).read_to_end(&mut gz).unwrap();
        for cut in 5..=gz.len() {
            let got = unpack_minutes(&gz[5..cut]);
            assert!(got.iter().all(|(at, b)| minutes.get(at) == Some(b)));
        }
        assert_eq!(unpack_minutes(&gz[5..]), minutes);
        assert_eq!(unpack_sums(&[255, 255]), None);
        assert_eq!(unpack_levels(&[9, 1]), None);
    }
}
