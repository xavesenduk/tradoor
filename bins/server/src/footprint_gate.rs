// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Gate's trades, for its footprint: a file of every one a month
//! (download.gatedata.org), out some hours after the month ends, and its REST for
//! the days no file has, which are those of the month under way and of one it never
//! published (futures have none of November 2026). REST goes back 180 days on futures
//! and thirty on spot, a thousand trades a page.
//!
//! A future counts contracts, not coins, and since 2026 parts of one: REST and the
//! socket cut those off, to nothing where it was less than one, unless a header
//! asks for them (feed::DECIMAL_SIZES).
//!
//! What is read by REST is whole when it comes to the coins of Gate's own candle of it.
//! The numbers trades bear do not tell: REST skips some, the liquidations taken over off
//! the book by the look of them, at prices of their own, and so do the candles. A futures
//! file has them, unmarked: an hour they weigh in is read again by REST (`put_right`).

use std::collections::HashMap;
use std::io::BufRead;
use std::path::Path;
use std::time::Duration;

use anyhow::{anyhow, bail, ensure, Context};
use serde_json::Value;
use tokio::time::sleep;
use tradoor_limits::Limited;
use tradoor_venues::feed::DECIMAL_SIZES;
use tradoor_venues::{gate, MarketRef, Venue};

use crate::footprint_gaps::Past;
use crate::footprint_history::{Trade, WholeDay};

const FILES: &str = "https://download.gatedata.org";
const PAGE: usize = 1_000;
/// Between two askings: Gate allows two hundred pages in ten seconds, and others ask it too.
const PACE: Duration = Duration::from_millis(200);
/// Pages asked for at once past a window's first: Gate takes most of a second over one.
const ABREAST: usize = 4;
/// What is asked for at once: of a busy day some dozen pages. One with more than Gate pages through
/// is halved until it fits.
const WINDOW: i64 = 600_000;
/// Pages Gate gives of one window: it refuses to go a hundred thousand trades in.
const DEEPEST: usize = 100;
/// How far back a future's trades are told, and a little less.
const REACH: i64 = 179 * 24 * HOUR;
/// How often one page is tried, a longer wait after each.
const TRIES: u32 = 6;
const MINUTE: i64 = 60_000;
const HOUR: i64 = 60 * MINUTE;
/// How far what was read may be from its candle, of the candle: of the busiest hours a page is some
/// three times as much.
const CLOSE: f64 = 0.001;
/// How far a candle itself may be off. One hour of ETH spot in December 2026 was, by a thousandth:
/// the file and REST had the same trades.
const ASTRAY: f64 = 0.01;

pub(crate) fn is(venue: Venue) -> bool {
    matches!(venue, Venue::GatePerp | Venue::GateSpot)
}

/// Gate's own name of a market: `BTC_USDT`.
fn native(m: &MarketRef) -> Option<String> {
    Some(format!("{}_USDT", m.symbol.strip_suffix("USDT")?))
}

/// The file of a month's trades.
pub(crate) fn month_url(market: &str, year: i32, month: u32) -> Option<String> {
    let m = MarketRef::parse(market).filter(|m| is(m.venue))?;
    let (kind, name) = (if m.venue == Venue::GatePerp { "futures_usdt/trades" } else { "spot/deals" }, native(&m)?);
    Some(format!("{FILES}/{kind}/{year}{month:02}/{name}-{year}{month:02}.csv.gz"))
}

fn num(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_str()?.parse().ok()).filter(|n: &f64| n.is_finite())
}

async fn get(http: &reqwest::Client, url: &str) -> anyhow::Result<Value> {
    let res = http.get(url).header(DECIMAL_SIZES.0, DECIMAL_SIZES.1).send_limited().await?;
    Ok(serde_json::from_slice(&res.error_for_status()?.bytes().await?)?)
}

/// What one of a trade's size is worth in coins: a contract's on futures, a coin on spot.
pub(crate) async fn coins_each(http: &reqwest::Client, market: &str) -> anyhow::Result<f64> {
    let m = MarketRef::parse(market).filter(|m| is(m.venue)).ok_or_else(|| anyhow!("{market} is not Gate's"))?;
    if m.venue == Venue::GateSpot {
        return Ok(1.0);
    }
    let name = native(&m).ok_or_else(|| anyhow!("{market} has no name on Gate"))?;
    let contract = get(http, &format!("{}/futures/usdt/contracts/{name}", gate::REST)).await.with_context(|| format!("asking for {market}'s contract"))?;
    num(&contract["quanto_multiplier"]).filter(|n| *n > 0.0).ok_or_else(|| anyhow!("{market}: Gate does not say what a contract holds"))
}

/// One of Gate's own candles: when it began, and the coins traded in it.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Candle {
    at: i64,
    coins: f64,
}

/// A market's candles that begin from `from` until `until`, of `bar` each: an hour, or a minute.
async fn candles(http: &reqwest::Client, market: &str, each: f64, bar: i64, from: i64, until: i64) -> anyhow::Result<Vec<Candle>> {
    let m = MarketRef::parse(market).filter(|m| is(m.venue)).ok_or_else(|| anyhow!("{market} is not Gate's"))?;
    let name = native(&m).ok_or_else(|| anyhow!("{market} has no name on Gate"))?;
    let perp = m.venue == Venue::GatePerp;
    let asked = if perp { format!("futures/usdt/candlesticks?contract={name}") } else { format!("spot/candlesticks?currency_pair={name}") };
    let url = format!("{}/{asked}&interval={}&from={}&to={}", gate::REST, if bar == HOUR { "1h" } else { "1m" }, from.div_euclid(1_000), (until - 1).div_euclid(1_000));
    let mut out = asked_for(http, &url, |v| candle_list(v, perp, each)).await?;
    // Gate adds one of nothing after the last.
    out.retain(|c| (from..until).contains(&c.at));
    Ok(out)
}

fn candle_list(v: &Value, perp: bool, each: f64) -> anyhow::Result<Vec<Candle>> {
    let list = v.as_array().ok_or_else(|| anyhow!("no list of candles"))?;
    let read = |c: &Value| {
        // Spot's are lists: time, dollars, close, high, low, open, coins.
        let (at, coins) = if perp { (&c["t"], &c["v"]) } else { (&c[0], &c[6]) };
        Some(Candle { at: num(at)? as i64 * 1_000, coins: num(coins)? * each })
    };
    list.iter().map(|c| read(c).ok_or_else(|| anyhow!("a candle that cannot be read: {c}"))).collect()
}

/// The coins Gate's candles have in each hour of a month; none where it no longer has them.
pub(crate) async fn said(http: &reqwest::Client, market: &str, each: f64, from: i64, until: i64) -> anyhow::Result<HashMap<i64, f64>> {
    match candles(http, market, each, HOUR, from, until).await {
        Ok(hours) => Ok(hours.into_iter().map(|c| (c.at, c.coins)).collect()),
        // Older than the ten thousand candles it goes back.
        Err(e) if refused(&e) => {
            tracing::info!(market, error = %format!("{e:#}"), "no candles to hold a month of Gate's to");
            Ok(HashMap::new())
        }
        Err(e) => Err(e),
    }
}

/// The hours of a day out of a file that do not come to what was `said` of them, read again by REST;
/// how many were. One it does not give, too long ago or not whole either, stays as the file has it.
pub(crate) async fn put_right(http: &reqwest::Client, market: &str, each: f64, day: &mut WholeDay, said: &HashMap<i64, f64>) -> usize {
    let (from, mut right) = (day.from(), 0);
    for hour in (0..24).map(|n| from + n * HOUR) {
        if said.get(&hour).is_none_or(|said| whole(day.coins(hour..hour + HOUR), *said).is_ok()) {
            continue;
        }
        match an_hour(http, market, each, hour).await {
            Ok(trades) => {
                day.again(hour, trades.iter().map(trade));
                right += 1;
            }
            Err(_) if hour < tradoor_store::now_ms() - REACH => {}
            Err(e) => tracing::warn!(market, hour, error = %format!("{e:#}"), "an hour of Gate's file differs from its candle"),
        }
    }
    right
}

fn trade(t: &Past) -> Trade {
    Trade { at: t.at, price: t.price, qty: t.qty, buy: t.buy, prints: 1 }
}

/// A line of a futures file: `time (s, with a fraction),id,price,contracts`, fewer than none sold.
/// Of a spot file: `time,id,price,coins,1|2`, bought and sold (told from REST by the ids: 695 of 695).
fn parse(line: &str, each: f64) -> Option<Trade> {
    let mut f = line.split(',');
    let at: f64 = f.next()?.parse().ok()?;
    let _id = f.next()?;
    let (price, size): (f64, f64) = (f.next()?.parse().ok()?, f.next()?.parse().ok()?);
    let buy = match f.next() {
        None => size > 0.0,
        Some("1") => true,
        Some("2") => false,
        Some(_) => return None,
    };
    (price > 0.0 && size != 0.0 && size.is_finite()).then_some(Trade { at: (at * 1_000.0) as i64, price, qty: size.abs() * each, buy, prints: 1 })
}

/// A month's file, its days one at a time as they end: `keep` takes each, and says to stop by failing.
pub(crate) fn read_month(file: &Path, market: &str, each: f64, mut keep: impl FnMut(WholeDay) -> anyhow::Result<()>) -> anyhow::Result<()> {
    let mut lines = std::io::BufReader::with_capacity(1 << 20, flate2::read::MultiGzDecoder::new(std::fs::File::open(file)?));
    let (mut line, mut day) = (String::new(), None::<WholeDay>);
    for n in 1.. {
        line.clear();
        if lines.read_line(&mut line)? == 0 {
            break;
        }
        let trade = match parse(line.trim_end(), each) {
            Some(trade) => trade,
            // What the columns are, should it ever say.
            None if n == 1 => continue,
            None => bail!("{}: line {n} is not a trade: {line:?}", file.display()),
        };
        if day.as_ref().is_none_or(|d| !d.holds(trade.at)) {
            let next = WholeDay::holding(market, trade.at).ok_or_else(|| anyhow!("{market} is not recorded"))?;
            if let Some(over) = day.replace(next) {
                ensure!(trade.at > over.from(), "{}: line {n} goes back a day", file.display());
                keep(over)?;
            }
        }
        if let Some(d) = &mut day {
            d.add(&trade);
        }
    }
    day.map_or(Ok(()), keep)
}

/// Every trade from `from` until `until`, whole minutes, the oldest first; an error where it is not all
/// that Gate's candles of it say was traded.
pub(crate) async fn trades(http: &reqwest::Client, market: &str, each: f64, from: i64, until: i64) -> anyhow::Result<Vec<Past>> {
    let read = told(http, market, each, from, until).await?;
    let said: f64 = candles(http, market, each, MINUTE, from, until).await?.iter().map(|c| c.coins).sum();
    whole(coins(&read), said).with_context(|| format!("{market} from {from} until {until}"))?;
    Ok(read)
}

/// An hour long over, held to its candle as well; read a second time where it does not come to it, for
/// now and then it is the candle that is off.
async fn an_hour(http: &reqwest::Client, market: &str, each: f64, hour: i64) -> anyhow::Result<Vec<Past>> {
    let read = told(http, market, each, hour, hour + HOUR).await?;
    let said: f64 = candles(http, market, each, HOUR, hour, hour + HOUR).await?.iter().map(|c| c.coins).sum();
    if whole(coins(&read), said).is_ok() {
        return Ok(read);
    }
    let again = told(http, market, each, hour, hour + HOUR).await?;
    if twice(&read, &again, said) {
        tracing::info!(market, hour, read = coins(&read), said, "a candle of Gate's is off its trades");
        return Ok(read);
    }
    whole(coins(&again), said).with_context(|| format!("{market}, the hour from {hour}"))?;
    Ok(again)
}

/// Whether the same trades were told both times, and near enough to what was said of them.
fn twice(read: &[Past], again: &[Past], said: f64) -> bool {
    read == again && (coins(read) - said).abs() <= said * ASTRAY
}

fn coins(trades: &[Past]) -> f64 {
    trades.iter().map(|t| t.qty).sum()
}

/// Every trade REST tells of from `from` until `until`, the oldest first.
async fn told(http: &reqwest::Client, market: &str, each: f64, from: i64, until: i64) -> anyhow::Result<Vec<Past>> {
    let m = MarketRef::parse(market).filter(|m| is(m.venue)).ok_or_else(|| anyhow!("{market} is not Gate's"))?;
    let name = native(&m).ok_or_else(|| anyhow!("{market} has no name on Gate"))?;
    let perp = m.venue == Venue::GatePerp;
    let mut out = Vec::<Past>::new();
    let (mut start, mut window) = (from, WINDOW);
    while start < until {
        let end = until.min(start + window);
        // Whole seconds, the last one included: what is past the end is let go of below.
        let span = format!("from={}&to={}&limit={PAGE}", start.div_euclid(1_000), end.div_euclid(1_000));
        let (mut next, mut abreast) = (0, 1);
        let all = loop {
            if next + abreast > DEEPEST {
                break false;
            }
            let pages = (next..next + abreast).map(|n| {
                let url = if perp { format!("{}/futures/usdt/trades?contract={name}&{span}&offset={}", gate::REST, n * PAGE) } else { format!("{}/spot/trades?currency_pair={name}&{span}&page={}", gate::REST, n + 1) };
                async move { asked_for(http, &url, |v| page(v, perp, each)).await }
            });
            let pages = futures_util::future::try_join_all(pages).await?;
            let last = pages.iter().any(|(told, _)| *told < PAGE);
            out.extend(pages.into_iter().flat_map(|p| p.1).filter(|t| (from..until).contains(&t.at)));
            sleep(PACE).await;
            if last {
                break true;
            }
            (next, abreast) = (next + abreast, ABREAST);
        };
        if all {
            start = end;
        } else {
            window /= 2;
            ensure!(window >= 1_000, "{market}: more trades in a second than Gate gives");
        }
    }
    // The second two windows share is in both, and what was read of one too full.
    out.sort_unstable_by_key(|t| t.id);
    out.dedup_by_key(|t| t.id);
    Ok(out)
}

fn whole(read: f64, said: f64) -> anyhow::Result<()> {
    ensure!((read - said).abs() <= said * CLOSE, "{read} coins were read where its candles have {said}");
    Ok(())
}

/// An answer of Gate's as `read` takes it, asked for again where it does not come.
async fn asked_for<T>(http: &reqwest::Client, url: &str, read: impl Fn(&Value) -> anyhow::Result<T>) -> anyhow::Result<T> {
    let mut tries = 0;
    loop {
        match get(http, url).await.and_then(|v| read(&v)) {
            Ok(answer) => return Ok(answer),
            // Spot's trades of more than thirty days ago, say: asked again it says the same.
            Err(e) if refused(&e) => return Err(e.context(format!("asking for {url}"))),
            Err(e) if tries + 1 >= TRIES => return Err(e.context(format!("asking for {url}"))),
            Err(_) => tries += 1,
        }
        sleep(Duration::from_secs(2 << tries)).await;
    }
}

fn refused(e: &anyhow::Error) -> bool {
    e.downcast_ref::<reqwest::Error>().and_then(reqwest::Error::status).is_some_and(|s| s.is_client_error() && s != reqwest::StatusCode::TOO_MANY_REQUESTS)
}

/// All of a page's trades, or none, for one that cannot be read would leave the minute short unseen;
/// and how many it told of, those taken over off the book with them.
fn page(v: &Value, perp: bool, each: f64) -> anyhow::Result<(usize, Vec<Past>)> {
    let list = v.as_array().ok_or_else(|| anyhow!("no list of trades"))?;
    let read = |t: &Value| {
        let (id, at, size) = if perp { (t["id"].as_i64()?, num(&t["create_time"])? * 1_000.0, num(&t["size"])?) } else { (t["id"].as_str()?.parse().ok()?, num(&t["create_time_ms"])?, num(&t["amount"])?) };
        let buy = if perp { size > 0.0 } else { crate::footprint_history::side(t["side"].as_str()?)? };
        Some(Past { id, at: at as i64, price: num(&t["price"]).filter(|p| *p > 0.0)?, qty: size.abs() * each, buy }).filter(|t| t.qty > 0.0)
    };
    let trades = list.iter().filter(|t| t["is_internal"] != true).map(|t| read(t).ok_or_else(|| anyhow!("a trade that cannot be read: {t}"))).collect::<anyhow::Result<_>>()?;
    Ok((list.len(), trades))
}

/// A UTC day by REST.
pub(crate) async fn day(http: &reqwest::Client, market: &str, each: f64, day: i64) -> anyhow::Result<WholeDay> {
    let mut whole = WholeDay::holding(market, day).ok_or_else(|| anyhow!("{market} is not recorded"))?;
    // An hour at a time: a day of BTC held at once is a hundred megabytes.
    for hour in (0..24).map(|n| day + n * HOUR) {
        for t in an_hour(http, market, each, hour).await? {
            whole.add(&trade(&t));
        }
    }
    Ok(whole)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_month_is_found_by_the_name_gate_gives_it() {
        assert_eq!(month_url("gate-perp:BTCUSDT", 2026, 7).as_deref(), Some("https://download.gatedata.org/futures_usdt/trades/202607/BTC_USDT-202607.csv.gz"));
        assert_eq!(month_url("gate-spot:SOLUSDT", 2026, 12).as_deref(), Some("https://download.gatedata.org/spot/deals/202612/SOL_USDT-202612.csv.gz"));
        assert_eq!(month_url("bitget-spot:SOLUSDT", 2026, 12), None);
    }

    #[test]
    fn a_line_says_its_side_by_its_sign_or_its_number() {
        // Lines of the December files.
        assert_eq!(parse("1796083200.166879,902246869,59580,218", 0.0001), Some(Trade { at: 1_796_083_200_166, price: 59_580.0, qty: 218.0 * 0.0001, buy: true, prints: 1 }));
        assert_eq!(parse("1796083200.421791,203227919,72.53,-6.8", 1.0).map(|t| (t.qty, t.buy)), Some((6.8, false)), "a part of a contract, sold");
        assert_eq!(parse("1796083203.858333,101231852,72.6,0.051,1", 1.0).map(|t| (t.at, t.qty, t.buy)), Some((1_796_083_203_858, 0.051, true)));
        assert_eq!(parse("1796083203.861693,101231853,72.58,9.993,2", 1.0).map(|t| t.buy), Some(false));
        assert!(parse("timestamp,id,price,size", 1.0).is_none() && parse("1796083203.8,1,72.58,9.993,3", 1.0).is_none());
    }

    #[test]
    fn a_page_is_read_whole_or_not_at_all() {
        let perp = json!([{ "id": 1_051_067_364, "contract": "ETH_USDT", "create_time": 1_798_782_240.966, "create_time_ms": 1_798_782_240.966, "size": "-59.5", "price": "1593.05" }]);
        assert_eq!(page(&perp, true, 0.01).unwrap().1, [Past { id: 1_051_067_364, at: 1_798_782_240_966, price: 1_593.05, qty: 59.5 * 0.01, buy: false }]);
        let spot = json!([{ "id": "246439831", "create_time": "1798778318", "create_time_ms": "1798778318784.005000", "side": "sell", "amount": "0.020001", "price": "49181.2" }]);
        assert_eq!(page(&spot, false, 1.0).unwrap().1, [Past { id: 246_439_831, at: 1_798_778_318_784, price: 49_181.2, qty: 0.020_001, buy: false }]);
        // Cut to whole contracts, as without the header: refused rather than kept as nothing.
        assert!(page(&json!([{ "id": 1, "create_time": 1.0, "size": 0, "price": "1" }]), true, 0.01).is_err());
        assert!(page(&json!({ "label": "INVALID_PARAM_VALUE" }), true, 1.0).is_err());
        // Taken over off the book: counted, so that the next page is asked for, and not kept.
        let taken = json!([{ "id": 2, "create_time": 1.0, "size": "3", "price": "1", "is_internal": true }]);
        assert_eq!(page(&taken, true, 1.0).unwrap(), (1, Vec::new()));
    }

    #[tokio::test]
    #[ignore = "asks the exchange"]
    async fn the_busiest_hour_of_a_month_is_read_whole() {
        const M: &str = "gate-perp:ETHUSDT";
        let (http, now) = (reqwest::Client::new(), tradoor_store::now_ms());
        let (each, this) = (coins_each(&http, M).await.unwrap(), now - now.rem_euclid(HOUR));
        let hours = candles(&http, M, each, HOUR, this - 30 * 24 * HOUR, this).await.unwrap();
        let busy = hours.iter().max_by(|a, b| a.coins.total_cmp(&b.coins)).unwrap();
        // Held to its candle as it is read.
        let read = an_hour(&http, M, each, busy.at).await.unwrap();
        println!("{busy:?}: {} trades", read.len());
        assert!(read.len() > DEEPEST * PAGE, "a month this quiet does not try it");
    }

    #[test]
    fn an_hour_read_again_takes_the_place_of_the_files() {
        let day = 1_796_083_200_000;
        let t = |at: i64, price: f64, qty: f64| Past { id: at, at: day + at, price, qty, buy: true };
        for hour in [0, 23] {
            let at = hour * HOUR;
            let mut d = WholeDay::holding("gate-perp:SOLUSDT", day).unwrap();
            // The file's: one taken over off the book between two of the market's.
            for t in [t(5 * HOUR, 64.9, 7.0), t(at + 1, 64.85, 2.0), t(at + 2, 66.18, 166.6), t(at + MINUTE, 64.86, 3.0)] {
                d.add(&trade(&t));
            }
            assert!(whole(d.coins(day + at..day + at + HOUR), 5.0).is_err());
            d.again(day + at, [t(at + 1, 64.85, 2.0), t(at + MINUTE, 64.86, 3.0)].iter().map(trade));
            assert_eq!((d.coins(day + at..day + at + HOUR), d.coins(day..i64::MAX)), (5.0, 12.0));
            let mut told = [(day + at, 2), (day + 5 * HOUR, 1)];
            told.sort_unstable();
            assert_eq!(d.hourly(), told, "its hour as well, the last of the day's too");
        }
    }

    #[test]
    fn what_was_read_is_held_to_gates_own_candles() {
        // As Gate answers, SOL of 3 December 2026.
        let perp = json!([{ "o": "66.91", "v": "1077459.2", "t": 1_796_288_400, "c": "65.32", "l": "64.18", "h": "67.05", "sum": "70714237.147" }]);
        assert_eq!(candle_list(&perp, true, 1.0).unwrap(), [Candle { at: 1_796_288_400_000, coins: 1_077_459.2 }]);
        let spot = json!([["1798416000", "13184.1", "59.74", "59.81", "59.7", "59.75", "220.163", "true"]]);
        assert_eq!(candle_list(&spot, false, 1.0).unwrap(), [Candle { at: 1_798_416_000_000, coins: 220.163 }]);
        assert!(candle_list(&json!({ "label": "INVALID_PARAM_VALUE" }), true, 1.0).is_err());
        assert!(whole(1_077_459.2, 1_077_459.2).is_ok() && whole(0.0, 0.0).is_ok());
        assert!(whole(1_074_000.0, 1_077_459.2).is_err(), "a page of it did not come");
        assert!(whole(5.0, 0.0).is_err() && whole(0.0, 5.0).is_err());
        // ETH spot, 9 December 2026, 01:00: the candle has 4.9 more than the file and REST both have.
        let t = |id: i64, qty: f64| Past { id, at: id, price: 1_650.0, qty, buy: true };
        let all = [t(1, 4_000.0), t(2, 672.8325)];
        assert!(whole(coins(&all), 4_677.7551).is_err() && twice(&all, &all, 4_677.7551));
        assert!(!twice(&all[..1], &all, 4_677.7551), "told otherwise the second time");
        assert!(!twice(&all[..1], &all[..1], 4_677.7551), "the same twice, and far from all of it");
    }

    #[test]
    fn a_month_is_given_a_day_at_a_time() {
        let file = std::env::temp_dir().join(format!("tradoor-gate-{}.csv.gz", std::process::id()));
        let write = |text: &str| {
            let mut gz = flate2::write::GzEncoder::new(std::fs::File::create(&file).unwrap(), flate2::Compression::fast());
            std::io::Write::write_all(&mut gz, text.as_bytes()).unwrap();
            gz.finish().unwrap();
        };
        let read = || {
            let mut days = Vec::new();
            read_month(&file, "gate-perp:BTCUSDT", 0.0001, |d| { days.push((d.from(), d.coins(d.from()..i64::MAX))); Ok(()) }).map(|()| days)
        };
        // 2026-12-01, and the next day from its first moment.
        write("1796083200.1,1,59580.5,20000\n1796169599.999,2,59580.5,-10000\n1796169600.0,3,59580.5,5000\n");
        assert_eq!(read().unwrap(), [(1_796_083_200_000, 3.0), (1_796_169_600_000, 0.5)]);
        write("1796169600.0,1,59580.5,5000\n1796083200.1,2,59580.5,20000\n");
        assert!(read().is_err(), "out of order, a day would be kept twice, each time a part of it");
        write("1796083200.1,1,59580.5,20000\nbroken\n");
        assert!(read().is_err());
        std::fs::remove_file(&file).ok();
    }
}
