// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! What traded while the footprint recorder was not listening, read back.
//!
//! A restart, or a socket that drops, takes some seconds of trades out of the
//! minutes it touches, and those would stand short for the month they are kept.
//! Binance, Bitget and Gate give every trade of a past minute: the cut minutes are
//! asked for whole once they are over, and put in the place of what was heard of
//! them. The file an exchange publishes of the day puts the whole of it right later
//! still, on Binance, Bybit and Bitget, and where its history is asked for on Gate and
//! Lighter (`mend` in footprint_history.rs).
//!
//! Elsewhere the seconds away are missing, on Bybit until that file is out: it gives
//! its last thousand trades and Hyperliquid its last ten. What was heard before a restart is written down as
//! the server stops and joined to what is heard after it (footprint.rs). Lighter
//! is read back in a way of its own (footprint_lighter.rs).

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tokio::time::sleep;
use tradoor_limits::Limited;
use tradoor_store::now_ms;
use tradoor_venues::{binance, bitget, MarketRef, Venue};

use crate::footprint::{tick_of, Bar, Footprint};
use crate::footprint_gate;

const MINUTE: i64 = 60_000;
const HOUR: i64 = 60 * MINUTE;
/// How often it is looked for minutes to read back.
const EVERY: Duration = Duration::from_secs(10);
/// After the last cut minute has ended, before it is asked for: its trades are all told by then.
const SETTLE: i64 = 20_000;
/// The most minutes read back at once: of a longer absence, the newest.
const MOST: i64 = 20 * MINUTE;
/// Between two pages: Binance futures counts 20 of 2,400 a minute for each, and others ask it too.
const PACE: Duration = Duration::from_millis(1_500);
const PAGE: usize = 1_000;
/// How often one gap is tried, a longer wait after each, before it is let go.
const TRIES: u32 = 5;

/// The minutes of a market that were not heard whole, both ends in them.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Cut {
    /// None: from the last minute kept before `again`, which only the database knows, as after a restart.
    from: Option<i64>,
    /// The minute trades were first heard again in.
    again: i64,
    to: i64,
    tries: u32,
    /// Not tried again before this.
    after: i64,
}

impl Cut {
    /// Trades are heard again at `now`, for the first time since `last`.
    fn new(last: Option<i64>, now: i64) -> Self {
        let to = now - now.rem_euclid(MINUTE);
        Self { from: last.map(|t| t - t.rem_euclid(MINUTE)), again: to, to, tries: 0, after: to + MINUTE + SETTLE }
    }

    /// Both, and what is between them: two breaks in a row are one gap.
    fn with(self, other: Self) -> Self {
        Self { from: self.from.zip(other.from).map(|(a, b)| a.min(b)), again: self.again.min(other.again), to: self.to.max(other.to), tries: 0, after: self.after.max(other.after) }
    }
}

/// Whether every past trade of the exchange can be asked for.
pub(crate) fn readable(venue: Venue) -> bool {
    matches!(venue, Venue::BinancePerp | Venue::BinanceSpot | Venue::BitgetPerp | Venue::BitgetSpot | Venue::GatePerp | Venue::GateSpot)
}

/// What the exchanges are asked with.
pub(crate) fn client(doh: &Arc<crate::dns::Doh>) -> reqwest::Result<reqwest::Client> {
    reqwest::Client::builder().dns_resolver(doh.resolver()).user_agent(concat!("tradoor/", env!("CARGO_PKG_VERSION"))).timeout(Duration::from_secs(20)).build()
}

/// A market's trades come in again, having stopped at `last` (None: before this server started).
pub(crate) fn cut(it: &Footprint, market: &str, venue: Venue, last: Option<i64>, now: i64) {
    if !readable(venue) || tick_of(market).is_none() {
        return;
    }
    let Ok(mut cuts) = it.cuts.lock() else { return };
    let new = Cut::new(last, now);
    cuts.entry(market.to_string()).and_modify(|c| *c = c.with(new)).or_insert(new);
}

/// Reads the gaps back for as long as the server runs, one market at a time.
pub(crate) async fn fill(it: Arc<Footprint>) {
    let http = match client(it.doh()) {
        Ok(http) => http,
        Err(e) => return tracing::error!(error = %e, "footprint gaps are not read back"),
    };
    loop {
        sleep(EVERY).await;
        let now = now_ms();
        let due: Vec<(String, Cut)> = it.cuts.lock().map(|cuts| cuts.iter().filter(|(_, c)| c.after <= now).map(|(m, c)| (m.clone(), *c)).collect()).unwrap_or_default();
        for (market, cut) in due {
            let done = one(&it, &http, &market, cut).await;
            let Ok(mut cuts) = it.cuts.lock() else { continue };
            // Broken again meanwhile, it stays, for the whole of both.
            let same = cuts.get(&market) == Some(&cut);
            match done {
                Ok(()) if same => drop(cuts.remove(&market)),
                Ok(()) => {}
                Err(e) if same && cut.tries + 1 >= TRIES => {
                    tracing::warn!(market, error = %e, "a footprint gap could not be read back");
                    cuts.remove(&market);
                }
                Err(e) => {
                    tracing::info!(market, error = %e, "a footprint gap is asked for again later");
                    if let Some(c) = cuts.get_mut(&market).filter(|_| same) {
                        c.tries += 1;
                        c.after = now_ms() + 30_000 * i64::from(c.tries);
                    }
                }
            }
        }
    }
}

/// One market's cut minutes asked for and put in the place of what is kept of them.
async fn one(it: &Footprint, http: &reqwest::Client, market: &str, cut: Cut) -> anyhow::Result<()> {
    let (Some(m), Some(tick)) = (MarketRef::parse(market), tick_of(market)) else { return Ok(()) };
    let from = match cut.from {
        Some(from) => from,
        // The last minute the run before wrote, it too: the server may have stopped in the middle of it.
        None => it.pool().get().await?.query_one("SELECT max(minute) FROM footprint_minute WHERE market = $1 AND minute < $2", &[&market, &cut.again]).await?.get::<_, Option<i64>>(0).unwrap_or(cut.again),
    }
    .max(cut.to - MOST);
    let until = cut.to + MINUTE;
    let trades = match m.venue {
        Venue::BinancePerp | Venue::BinanceSpot => from_binance(http, &m, from, until).await?,
        Venue::GatePerp | Venue::GateSpot => footprint_gate::trades(http, market, footprint_gate::coins_each(http, market).await?, from, until).await?,
        _ => from_bitget(http, &m, from, until).await?,
    };
    // Minutes with no trade at all are not told from an answer that is not to be trusted: what is kept stays.
    if trades.is_empty() {
        return Ok(());
    }
    let coins: f64 = trades.iter().map(|t| t.qty).sum();
    let was = put(it, market, tick, from, until, minutes(&trades, tick)).await?;
    tracing::info!(market, minutes = (until - from) / MINUTE, trades = trades.len(), coins, was, "footprint gap read back");
    Ok(())
}

/// One past trade.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Past {
    pub(crate) id: i64,
    pub(crate) at: i64,
    pub(crate) price: f64,
    pub(crate) qty: f64,
    pub(crate) buy: bool,
}

fn minutes(trades: &[Past], tick: f64) -> BTreeMap<i64, Bar> {
    let mut out = BTreeMap::<i64, Bar>::new();
    for t in trades {
        out.entry(t.at - t.at.rem_euclid(MINUTE)).or_default().add((t.price / tick).floor() as i64, t.qty, t.buy);
    }
    out
}

async fn page(http: &reqwest::Client, url: &str) -> anyhow::Result<Value> {
    Ok(serde_json::from_slice(&http.get(url).send_limited().await?.error_for_status()?.bytes().await?)?)
}

/// The oldest first: a page by its time, and each after it by the id that follows.
async fn from_binance(http: &reqwest::Client, m: &MarketRef, from: i64, until: i64) -> anyhow::Result<Vec<Past>> {
    let base = if m.venue == Venue::BinancePerp { format!("{}/fapi/v1/aggTrades", binance::PERP_REST) } else { format!("{}/api/v3/aggTrades", binance::SPOT_REST) };
    let mut out = Vec::new();
    let mut ask = format!("startTime={from}&endTime={}", until - 1);
    loop {
        let trades = binance_page(&page(http, &format!("{base}?symbol={}&{ask}&limit={PAGE}", m.symbol)).await?)?;
        let last = trades.last().copied();
        out.extend(trades.iter().filter(|t| (from..until).contains(&t.at)));
        match last {
            Some(t) if trades.len() == PAGE && t.at < until => ask = format!("fromId={}", t.id + 1),
            _ => return Ok(out),
        }
        sleep(PACE).await;
    }
}

/// The newest first, each page the trades before the last one's oldest.
async fn from_bitget(http: &reqwest::Client, m: &MarketRef, from: i64, until: i64) -> anyhow::Result<Vec<Past>> {
    let kind = if m.venue == Venue::BitgetPerp { "mix/market/fills-history?productType=usdt-futures&" } else { "spot/market/fills-history?" };
    let mut out = Vec::new();
    let mut before = String::new();
    loop {
        let trades = bitget_page(&page(http, &format!("{}/api/v2/{kind}symbol={}&startTime={from}&endTime={}&limit={PAGE}{before}", bitget::REST, m.symbol, until - 1)).await?)?;
        out.extend(trades.iter().filter(|t| (from..until).contains(&t.at)));
        match trades.iter().map(|t| t.id).min() {
            Some(oldest) if trades.len() == PAGE => before = format!("&idLessThan={oldest}"),
            _ => return Ok(out),
        }
        sleep(PACE).await;
    }
}

fn num(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_str()?.parse().ok()).filter(|n: &f64| n.is_finite() && *n > 0.0)
}

/// All of a page's trades, or none: one that cannot be read would leave the minute short unseen.
fn binance_page(v: &Value) -> anyhow::Result<Vec<Past>> {
    let list = v.as_array().ok_or_else(|| anyhow::anyhow!("no list of trades"))?;
    list.iter()
        .map(|t| Some(Past { id: t["a"].as_i64()?, at: t["T"].as_i64()?, price: num(&t["p"])?, qty: num(&t["q"])?, buy: !t["m"].as_bool()? }))
        .map(|t| t.ok_or_else(|| anyhow::anyhow!("a trade that cannot be read")))
        .collect()
}

fn bitget_page(v: &Value) -> anyhow::Result<Vec<Past>> {
    let list = v["data"].as_array().filter(|_| v["code"] == "00000").ok_or_else(|| anyhow::anyhow!("no list of trades"))?;
    list.iter()
        .map(|t| {
            let whole = |name: &str| t[name].as_str()?.parse::<i64>().ok();
            let buy = match t["side"].as_str()?.to_ascii_lowercase().as_str() {
                "buy" => true,
                "sell" => false,
                _ => return None,
            };
            Some(Past { id: whole("tradeId")?, at: whole("ts")?, price: num(&t["price"])?, qty: num(&t["size"])?, buy })
        })
        .map(|t| t.ok_or_else(|| anyhow::anyhow!("a trade that cannot be read")))
        .collect()
}

/// The minutes from `from` until `until` as read back, and nothing else of what was kept there; gives
/// back the coins that were. Hours already added up from them are added up again (`roll`), but those
/// an archive gave.
async fn put(it: &Footprint, market: &str, tick: f64, from: i64, until: i64, bars: BTreeMap<i64, Bar>) -> anyhow::Result<f64> {
    let _turn = it.writing.lock().await;
    // What was heard of them and not yet written down would be added to them.
    it.forget(market, from, until);
    let mut client = it.pool().get().await?;
    let tx = client.transaction().await?;
    let was = tx.query("DELETE FROM footprint_minute WHERE market = $1 AND minute >= $2 AND minute < $3 RETURNING base, levels", &[&market, &from, &until]).await?;
    for (minute, bar) in &bars {
        let (base, bytes) = bar.pack();
        tx.execute("INSERT INTO footprint_minute (market, minute, tick, base, levels, trades) VALUES ($1, $2, $3, $4, $5, $6)", &[&market, minute, &tick, &base, &bytes, &bar.trades]).await?;
    }
    tx.execute("DELETE FROM footprint_hour WHERE market = $1 AND hour > $2 AND hour < $3 AND NOT archived", &[&market, &(from - HOUR), &until]).await?;
    tx.commit().await?;
    Ok(was.iter().flat_map(|r| crate::footprint::unpack(r.get(0), r.get(1))).map(|(_, buy, sell)| buy + sell).sum())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_gap_is_the_minutes_from_the_last_trade_heard_to_the_next_and_two_are_one() {
        let at = 1_798_000_020_000;
        let one = Cut::new(Some(at - 90_000), at + 5_000);
        assert_eq!((one.from, one.to, one.after), (Some(at - 120_000), at, at + 80_000), "both minutes whole, once the second is over");
        let two = one.with(Cut::new(Some(at + 30_000), at + 65_000));
        assert_eq!((two.from, two.to, two.after), (Some(at - 120_000), at + 60_000, at + 140_000));
        let restarted = Cut::new(None, at).with(two);
        assert_eq!((restarted.from, restarted.again, restarted.to), (None, at, at + 60_000), "from wherever the run before got to, not from what this one has kept since");
    }

    #[test]
    fn past_trades_are_read_whole_or_not_at_all() {
        let binance = json!([{ "a": 7, "p": "50876.80", "q": "0.002", "nq": "0.001", "f": 1, "l": 2, "T": 1_798_712_400_100i64, "m": false }, { "a": 8, "p": "50876.70", "q": "1.5", "f": 3, "l": 3, "T": 1_798_712_460_000i64, "m": true }]);
        let trades = binance_page(&binance).unwrap();
        assert_eq!(trades[0], Past { id: 7, at: 1_798_712_400_100, price: 50_876.8, qty: 0.002, buy: true });
        assert!(!trades[1].buy, "the buyer made it, so the seller took it");
        let bars = minutes(&trades, 1.0);
        assert_eq!(bars.iter().map(|(at, b)| (*at, b.trades, b.levels[&50_876])).collect::<Vec<_>>(), [(1_798_712_400_000, 1, (0.002, 0.0)), (1_798_712_460_000, 1, (0.0, 1.5))]);
        assert!(binance_page(&json!([{ "a": 7, "p": "x", "q": "1", "T": 1, "m": true }])).is_err() && binance_page(&json!({ "code": -1003 })).is_err());

        let bitget = json!({ "code": "00000", "data": [{ "tradeId": "1522475891356876806", "price": "50879.1", "size": "0.0005", "side": "Buy", "ts": "1798712459410", "symbol": "BTCUSDT" }] });
        assert_eq!(bitget_page(&bitget).unwrap(), [Past { id: 1_522_475_891_356_876_806, at: 1_798_712_459_410, price: 50_879.1, qty: 0.0005, buy: true }]);
        assert!(bitget_page(&json!({ "code": "429", "data": [] })).is_err());
    }

    #[test]
    fn every_market_recorded_is_read_back_added_up_from_two_runs_or_lighters() {
        let left: Vec<String> = crate::footprint::markets().into_iter().filter(|m| !MarketRef::parse(m).is_some_and(|m| readable(m.venue))).collect();
        assert!(left.iter().all(|m| ["bybit-", "hyperliquid-", "lighter-"].iter().any(|v| m.starts_with(v))), "{left:?}");
    }

    /// A run stops within a minute and the next goes on in it: both parts are kept, once each. Then
    /// the minutes read back stand alone. Needs DATABASE_URL with the schema applied.
    #[tokio::test]
    #[ignore = "needs a Postgres at DATABASE_URL"]
    async fn a_minute_of_two_runs_is_one_and_what_is_read_back_takes_its_place() {
        const M: &str = "hyperliquid-perp:HYPEUSD";
        const L: &str = "lighter-perp:BTCUSD";
        let it = || Footprint::idle(&std::env::var("DATABASE_URL").expect("DATABASE_URL"));
        let kept = |market: &'static str| async move {
            let client = it().pool().get().await.unwrap();
            let rows = client.query("SELECT minute, base, levels, trades FROM footprint_minute WHERE market = $1 ORDER BY minute", &[&market]).await.unwrap();
            rows.iter().map(|r| (r.get::<_, i64>(0), crate::footprint::unpack(r.get(1), r.get(2)), r.get::<_, i64>(3))).collect::<Vec<_>>()
        };
        let client = it().pool().get().await.unwrap();
        client.execute("DELETE FROM footprint_minute WHERE market IN ($1, $2)", &[&M, &L]).await.unwrap();
        client.execute("DELETE FROM footprint_hour WHERE market = $1", &[&M]).await.unwrap();
        // The minute under way, whichever it is by now: neither run may take it for one that is over.
        let minute = now_ms().div_euclid(MINUTE) * MINUTE + MINUTE;
        let heard = |f: &Footprint, market: &str, level: i64, qty: f64, buy: bool| f.told(market, minute, level, qty, buy);
        let (one, two) = (it(), it());
        heard(&one, M, 60, 1.5, true);
        heard(&one, L, 60, 1.0, true);
        one.stop().await;
        one.stop().await;
        heard(&two, M, 60, 0.5, true);
        heard(&two, M, 61, 2.0, false);
        two.stop().await;
        // Heard and not written down when the minute is read back: it is in that already.
        heard(&two, M, 62, 7.0, false);
        assert_eq!(kept(M).await, [(minute, vec![(60, 2.0, 0.0), (61, 0.0, 2.0)], 3)]);
        assert_eq!(kept(L).await, [], "Lighter's is read back whole");

        let bar = |level: i64, qty: f64| { let mut b = Bar::default(); b.add(level, qty, true); b };
        for (hour, archived) in [(minute - minute.rem_euclid(HOUR), false), (minute - minute.rem_euclid(HOUR) - HOUR, true)] {
            client.execute("INSERT INTO footprint_hour (market, hour, tick, base, levels, trades, swing_up, swing_down, swing_up_usd, swing_down_usd, archived) VALUES ($1, $2, 1, 0, '', 0, 0, 0, 0, 0, $3)", &[&M, &hour, &archived]).await.unwrap();
        }
        let was = put(&two, M, 1.0, minute - HOUR, minute + MINUTE, [(minute - MINUTE, bar(59, 3.0)), (minute, bar(60, 9.0))].into()).await.unwrap();
        assert_eq!(was, 4.0);
        two.stop().await;
        assert_eq!(kept(M).await, [(minute - MINUTE, vec![(59, 3.0, 0.0)], 1), (minute, vec![(60, 9.0, 0.0)], 1)]);
        let hours: Vec<bool> = client.query("SELECT archived FROM footprint_hour WHERE market = $1", &[&M]).await.unwrap().iter().map(|r| r.get(0)).collect();
        assert_eq!(hours, [true], "an hour added up from minutes is added up again, an archived one stands");
        client.execute("DELETE FROM footprint_minute WHERE market IN ($1, $2)", &[&M, &L]).await.unwrap();
        client.execute("DELETE FROM footprint_hour WHERE market = $1", &[&M]).await.unwrap();
    }
}
