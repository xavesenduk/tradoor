// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Gate's own count of the trades sent under tradoor's channel id, for the
//! status page: what they came to, their fees, and what Gate pays back of them.
//! Gate lists them trade by trade, a hundred a page and thirty days at most a
//! request; here they are added up into days and kept, so a longer range is
//! read from the database and no old day is asked for twice.
//!
//! `TRADOOR_GATE_KEY` and `TRADOOR_GATE_SECRET` are an API key of the Gate
//! account the channel id belongs to. It needs to read and nothing else: only
//! the two lists below are ever asked for. Without them nothing is read.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{Query, State};
use axum::http::{header, HeaderMap};
use axum::response::{IntoResponse, Response};
use axum::Json;
use deadpool_postgres::Pool;
use ring::{digest, hmac};
use serde_json::{json, Value};
use tokio::sync::Notify;
use tradoor_limits::Limited;
use tradoor_store::now_ms;

use crate::api::AppState;
use crate::liquidations::DAY_MS;
use crate::presence::refused;
use crate::trade_counts::{span, Range};

const REST: &str = "https://api.gateio.ws";
/// What Gate pays back, a record a trade.
const REBATES: &str = "/api/v4/rebate/broker/commission_history";
/// The trades themselves.
const TRADES: &str = "/api/v4/rebate/broker/transaction_history";
/// 2026-12-16 UTC, the day orders began to carry the channel id: nothing is older.
const START: i64 = 1_797_379_200_000;
/// Records a page, Gate's own default.
const PAGE: usize = 100;
/// Pages of one list of one day: past them something is wrong.
const PAGES: usize = 500;
/// Between two requests, so that everything else here that reads Gate has room.
const PAUSE: Duration = Duration::from_millis(250);
/// How often it is read with nobody looking.
const EVERY: Duration = Duration::from_secs(6 * 3600);
/// How old the figures may be before the page has them read again, and after a refusal.
const STALE_MS: i64 = 5 * 60_000;
const RETRY_MS: i64 = 60_000;
/// A day read this long after it ended is settled.
const SETTLED_MS: i64 = 2 * DAY_MS;

pub struct Channel {
    base: String,
    key: String,
    secret: hmac::Key,
    http: reqwest::Client,
    last: Mutex<Last>,
    wake: Notify,
}

/// How the last reading went.
#[derive(Default, Clone)]
struct Last {
    /// When it ended, well or not.
    tried_at: i64,
    /// When one last ended well.
    read_at: Option<i64>,
    reading: bool,
    error: Option<String>,
}

/// A day's figures of one market kind and trader.
#[derive(Default, Clone, Copy, Debug, PartialEq)]
struct Sum {
    trades: i64,
    volume: f64,
    fees: f64,
    rebate: f64,
}

/// By market kind and trader.
type Day = BTreeMap<(String, String), Sum>;

fn start_of(ms: i64) -> i64 {
    ms - ms.rem_euclid(DAY_MS)
}

/// Gate writes its figures as text, and now and then as numbers.
fn num(v: &Value, key: &str) -> f64 {
    let v = &v[key];
    v.as_f64().or_else(|| v.as_str()?.trim().parse().ok()).filter(|n| n.is_finite()).unwrap_or(0.0)
}

/// SPOT in one list, Futures in the other: one spelling, and short.
fn source(v: &Value) -> String {
    let s: String = v["source"].as_str().unwrap_or("").chars().filter(char::is_ascii_alphanumeric).take(20).collect();
    if s.is_empty() { "other".into() } else { s.to_ascii_lowercase() }
}

/// Gate's user, as kept: a hash, so the table names no one.
fn trader(v: &Value) -> String {
    crate::session::hash(&format!("gate-user:{}", v["user_id"]))
}

fn is_dollar(asset: &str) -> bool {
    ["USDT", "USDC", "USD", "USD1"].contains(&asset.to_ascii_uppercase().as_str())
}

/// A record's fee in dollars. A spot buy pays it in the coin bought: Gate gives what it
/// pays back both in that coin and in dollars, and the two say what the coin was worth.
fn fee_usd(v: &Value) -> f64 {
    let (fee, back, back_usd) = (num(v, "fee"), num(v, "amount"), num(v, "rebate_fee"));
    if is_dollar(v["fee_asset"].as_str().unwrap_or("")) {
        fee
    } else if back != 0.0 {
        fee * back_usd / back
    } else {
        0.0
    }
}

/// A day of the two lists, added up. A record of another day is left out.
fn add_up(day: i64, rebates: &[Value], trades: &[Value]) -> Day {
    let within = |v: &&Value, key: &str| start_of(num(v, key) as i64 * 1000) == day;
    let mut sums = Day::new();
    for v in rebates.iter().filter(|v| within(v, "commission_time")) {
        let s = sums.entry((source(v), trader(v))).or_default();
        s.fees += fee_usd(v);
        s.rebate += num(v, "rebate_fee");
    }
    for v in trades.iter().filter(|v| within(v, "transaction_time")) {
        let s = sums.entry((source(v), trader(v))).or_default();
        s.trades += 1;
        // Below zero for a sell.
        s.volume += num(v, "amount").abs();
    }
    sums
}

/// The days to read, the newest first: all since the start but those settled.
fn due(now: i64, read: &BTreeMap<i64, i64>) -> Vec<i64> {
    let mut days = Vec::new();
    let mut day = start_of(now);
    while day >= START {
        if read.get(&day).is_none_or(|at| *at < day + DAY_MS + SETTLED_MS) {
            days.push(day);
        }
        day -= DAY_MS;
    }
    days
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A GET's signature: method, path, query, the empty body's SHA-512 and the time in seconds, a line each.
fn sign(secret: &hmac::Key, path: &str, query: &str, secs: i64) -> String {
    let body = hex(digest::digest(&digest::SHA512, b"").as_ref());
    hex(hmac::sign(secret, format!("GET\n{path}\n{query}\n{body}\n{secs}").as_bytes()).as_ref())
}

/// Why Gate said no, in its own words where it gave any.
fn said(status: u16, v: &Value) -> String {
    let word = |k: &str| v[k].as_str().unwrap_or("").chars().filter(|c| !c.is_control()).take(160).collect::<String>();
    match (word("label"), word("message")) {
        (l, m) if l.is_empty() && m.is_empty() => format!("Gate answered {status}"),
        (l, m) if m.is_empty() => format!("Gate answered {status}: {l}"),
        (l, m) => format!("Gate answered {status}: {m} ({l})"),
    }
}

impl Channel {
    fn new(base: &str, key: &str, secret: &str, http: reqwest::Client) -> Self {
        Self { base: base.to_string(), key: key.to_string(), secret: hmac::Key::new(hmac::HMAC_SHA512, secret.as_bytes()), http, last: Mutex::default(), wake: Notify::new() }
    }

    /// Read from now on, if this server has the key.
    pub fn start(pool: Pool, doh: &Arc<crate::dns::Doh>) -> anyhow::Result<Option<Arc<Self>>> {
        let get = |k: &str| std::env::var(k).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
        let (Some(key), Some(secret)) = (get("TRADOOR_GATE_KEY"), get("TRADOOR_GATE_SECRET")) else { return Ok(None) };
        let http = reqwest::Client::builder()
            .dns_resolver(doh.resolver())
            .timeout(Duration::from_secs(20))
            .connect_timeout(Duration::from_secs(5))
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        // Another address is for trying it out against a pretend Gate.
        let base = get("TRADOOR_GATE_REST").unwrap_or_else(|| REST.into());
        let channel = Arc::new(Self::new(&base, &key, &secret, http));
        let reader = channel.clone();
        tokio::spawn(async move {
            loop {
                reader.read(&pool).await;
                tokio::select! {
                    _ = tokio::time::sleep(EVERY) => {}
                    _ = reader.wake.notified() => {}
                }
            }
        });
        Ok(Some(channel))
    }

    fn last(&self) -> Last {
        self.last.lock().map(|l| l.clone()).unwrap_or_default()
    }

    fn note(&self, f: impl FnOnce(&mut Last)) {
        if let Ok(mut l) = self.last.lock() {
            f(&mut l);
        }
    }

    /// Somebody looks: read again if the figures are old. How the last reading went.
    fn looked_at(&self, now: i64) -> Last {
        let mut last = self.last();
        let old = if last.error.is_some() { RETRY_MS } else { STALE_MS };
        if !last.reading && now - last.tried_at > old {
            self.note(|l| l.reading = true);
            self.wake.notify_one();
            last.reading = true;
        }
        last
    }

    /// Every day due, one after the other; the days read before a refusal are kept.
    async fn read(&self, pool: &Pool) {
        self.note(|l| l.reading = true);
        let done = self.days(pool).await;
        if let Err(e) = &done {
            tracing::warn!(error = %e, "gate channel: not read");
        }
        self.note(|l| {
            l.tried_at = now_ms();
            l.reading = false;
            if done.is_ok() {
                l.read_at = Some(l.tried_at);
            }
            l.error = done.err();
        });
    }

    async fn days(&self, pool: &Pool) -> Result<(), String> {
        let broken = |e: &dyn std::fmt::Display| {
            tracing::error!(error = %e, "gate channel: database");
            "the database did not take it".to_string()
        };
        let read: BTreeMap<i64, i64> = {
            let client = pool.get().await.map_err(|e| broken(&e))?;
            let rows = client.query("SELECT day, read_at FROM gate_channel_read", &[]).await.map_err(|e| broken(&e))?;
            rows.iter().map(|r| (r.get(0), r.get(1))).collect()
        };
        for day in due(now_ms(), &read) {
            let at = now_ms();
            let (rebates, trades) = (self.list(REBATES, day, at).await?, self.list(TRADES, day, at).await?);
            let mut client = pool.get().await.map_err(|e| broken(&e))?;
            keep(&mut client, day, at, &add_up(day, &rebates, &trades)).await.map_err(|e| broken(&e))?;
        }
        Ok(())
    }

    /// One list of one day, whole. It is read up to `now`, so none added while its pages
    /// are read moves the rest along; when the total still moved, once more from the top.
    async fn list(&self, path: &str, day: i64, now: i64) -> Result<Vec<Value>, String> {
        let from = day / 1000;
        let to = ((day + DAY_MS).min(now) / 1000 - 1).max(from);
        'again: for _ in 0..3 {
            let mut all: Vec<Value> = Vec::new();
            let mut total = None;
            for _ in 0..PAGES {
                let page = self.page(path, &format!("from={from}&limit={PAGE}&offset={}&to={to}", all.len())).await?;
                tokio::time::sleep(PAUSE).await;
                let said = page["total"].as_u64().map(|t| t as usize);
                if total.is_some() && total != Some(said) {
                    continue 'again;
                }
                total = Some(said);
                let list = page["list"].as_array().map(Vec::as_slice).unwrap_or_default();
                all.extend_from_slice(list);
                match said {
                    Some(t) if all.len() >= t => return Ok(all),
                    Some(t) if list.is_empty() => return Err(format!("Gate listed {} of a day's {t} records", all.len())),
                    None if list.len() < PAGE => return Ok(all),
                    _ => {}
                }
            }
            return Err(format!("a day of more than {} records", PAGE * PAGES));
        }
        Err("Gate's list kept changing while it was read".into())
    }

    async fn page(&self, path: &str, query: &str) -> Result<Value, String> {
        let secs = now_ms() / 1000;
        let sent = self
            .http
            .get(format!("{}{path}?{query}", self.base))
            .header("KEY", &self.key)
            .header("Timestamp", secs.to_string())
            .header("SIGN", sign(&self.secret, path, query, secs))
            .header(header::ACCEPT, "application/json")
            .send_limited()
            .await;
        let answer = sent.map_err(|e| match e {
            tradoor_limits::Error::Held { .. } => e.to_string(),
            tradoor_limits::Error::Http(e) => format!("Gate did not answer: {}", e.without_url()),
        })?;
        let status = answer.status();
        let body = answer.bytes().await.map_err(|_| "Gate's answer was cut off".to_string())?;
        let v: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
        if !status.is_success() {
            return Err(said(status.as_u16(), &v));
        }
        if v["list"].is_null() && v["total"].is_null() {
            return Err("Gate's answer had no list in it".into());
        }
        Ok(v)
    }
}

/// A day written in place of what was kept of it, all or nothing.
async fn keep(client: &mut tokio_postgres::Client, day: i64, at: i64, sums: &Day) -> Result<(), tokio_postgres::Error> {
    let client = client.transaction().await?;
    client.execute("DELETE FROM gate_channel WHERE day = $1", &[&day]).await?;
    for ((source, account), s) in sums {
        client
            .execute(
                "INSERT INTO gate_channel (day, source, account, trades, volume, fees, rebate) VALUES ($1, $2, $3, $4, $5, $6, $7)",
                &[&day, source, account, &s.trades, &s.volume, &s.fees, &s.rebate],
            )
            .await?;
    }
    client.execute("INSERT INTO gate_channel_read (day, read_at) VALUES ($1, $2) ON CONFLICT (day) DO UPDATE SET read_at = $2", &[&day, &at]).await?;
    client.commit().await
}

/// `GET /api/admin/gate-channel?from=&to=`: Gate's count in the days asked for (the last 30
/// if none), by market kind and by day, beside tradoor's own count of the same days.
pub async fn admin(State(state): State<AppState>, headers: HeaderMap, Query(q): Query<Range>) -> Response {
    if let Some(answer) = refused(&state, &headers).await {
        return answer;
    }
    let now = now_ms();
    let body = match &state.gate_channel {
        None => json!({ "configured": false }),
        Some(channel) => {
            let last = channel.looked_at(now);
            let (from, end) = span(&q, now);
            let mut body = match figures(&state.pool, from, end, now).await {
                Ok(v) => v,
                Err(e) => {
                    tracing::error!(error = %e, "gate channel: the page");
                    return crate::api::ApiError::from(e).into_response();
                }
            };
            body["configured"] = json!(true);
            body["reading"] = json!(last.reading);
            if let Some(at) = last.read_at {
                body["readAt"] = json!(at);
            }
            body["error"] = json!(last.error);
            body
        }
    };
    ([(header::CACHE_CONTROL, "no-store")], Json(body)).into_response()
}

async fn figures(pool: &Pool, from: i64, end: i64, now: i64) -> anyhow::Result<Value> {
    let client = pool.get().await?;
    let whole = client
        .query_one(
            "SELECT count(DISTINCT account) FILTER (WHERE trades > 0 AND day >= $1 AND day < $2),
                    coalesce(sum(volume) FILTER (WHERE day = $3), 0), coalesce(sum(rebate) FILTER (WHERE day = $3), 0), coalesce(sum(rebate), 0)
             FROM gate_channel",
            &[&from, &end, &start_of(now)],
        )
        .await?;
    // The day read last: when the figures are from, after a restart too.
    let kept: Option<i64> = client.query_one("SELECT max(read_at) FROM gate_channel_read", &[]).await?.get(0);
    let sources = client
        .query(
            "SELECT source, sum(trades)::BIGINT, count(DISTINCT account) FILTER (WHERE trades > 0), sum(volume), sum(fees), sum(rebate)
             FROM gate_channel WHERE day >= $1 AND day < $2 GROUP BY 1 ORDER BY 4 DESC, 1",
            &[&from, &end],
        )
        .await?;
    let days = client
        .query(
            "SELECT day, coalesce(g.trades, 0), coalesce(g.volume, 0), coalesce(g.fees, 0), coalesce(g.rebate, 0), coalesce(o.fills, 0), coalesce(o.volume, 0)
             FROM (SELECT day, sum(trades)::BIGINT AS trades, sum(volume) AS volume, sum(fees) AS fees, sum(rebate) AS rebate
                   FROM gate_channel WHERE day >= $1 AND day < $2 GROUP BY 1) g
             FULL JOIN (SELECT at - at % $3 AS day, count(*) AS fills, sum(notional) AS volume
                   FROM trade_fill WHERE venue = 'gate' AND network = 'mainnet' AND at >= $1 AND at < $2 GROUP BY 1) o USING (day)
             ORDER BY 1 DESC",
            &[&from, &end, &DAY_MS],
        )
        .await?;
    let sources: Vec<Value> = sources
        .iter()
        .map(|r| json!({ "source": r.get::<_, &str>(0), "trades": r.get::<_, i64>(1), "traders": r.get::<_, i64>(2), "volume": r.get::<_, f64>(3), "fees": r.get::<_, f64>(4), "rebate": r.get::<_, f64>(5) }))
        .collect();
    let days: Vec<Value> = days
        .iter()
        .map(|r| {
            json!({ "day": r.get::<_, i64>(0), "trades": r.get::<_, i64>(1), "volume": r.get::<_, f64>(2), "fees": r.get::<_, f64>(3), "rebate": r.get::<_, f64>(4),
                    "ownFills": r.get::<_, i64>(5), "ownVolume": r.get::<_, f64>(6) })
        })
        .collect();
    Ok(json!({
        "now": now, "from": from, "to": end - DAY_MS, "readAt": kept,
        "traders": whole.get::<_, i64>(0), "volumeToday": whole.get::<_, f64>(1), "rebateToday": whole.get::<_, f64>(2), "rebateEver": whole.get::<_, f64>(3),
        "sources": sources, "days": days,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::RawQuery;
    use axum::http::StatusCode;

    const DAY: i64 = START + 3 * DAY_MS;

    /// The two records of Gate's own documentation, on this test's day.
    fn documented() -> (Value, Value) {
        let at = DAY / 1000 + 60;
        let rebate = json!({ "user_id": 110285113, "group_name": "", "commission_time": at, "fee": "0.0020000000", "source": "SPOT", "amount": "0.00040000",
                             "rebate_fee": "0.0008000000", "fee_asset": "BEAM", "currency_pair": "BEAM_USDT" });
        let trade = json!({ "user_id": 110285442, "group_name": "", "fee": "0.5000045000", "transaction_time": at, "amount": "-1000.00900000",
                            "currency_pair": "DOGE_USDT", "source": "Futures", "fee_asset": "USDT" });
        (rebate, trade)
    }

    #[test]
    fn signed_as_gate_checks_it() {
        // Worked out apart, with Python's hmac.
        let key = hmac::Key::new(hmac::HMAC_SHA512, b"secret");
        assert_eq!(sign(&key, REBATES, "from=1&limit=100&offset=0&to=2", 1_700_000_000), "4eab18759cfe8762b2448d7ee16a26d215cf34ab939e1e83091aa47506a7c00a49dba85c7b25b8da2800f2b99fe0459f6c4909d5d4a7d69e0970959348e4648e");
    }

    #[test]
    fn a_sell_counts_as_volume_and_a_fee_in_a_coin_becomes_dollars() {
        let (rebate, trade) = documented();
        let day = add_up(DAY, &[rebate], &[trade]);
        let of = |s: &str| day.iter().find(|(k, _)| k.0 == s).map(|(_, v)| *v).unwrap();
        // 0.0004 BEAM paid back was worth $0.0008, so the fee of 0.002 BEAM was $0.004.
        let spot = of("spot");
        assert!((spot.fees - 0.004).abs() < 1e-12 && (spot.rebate - 0.0008).abs() < 1e-12, "{spot:?}");
        assert_eq!(spot.trades, 0);
        assert_eq!(of("futures"), Sum { trades: 1, volume: 1000.009, fees: 0.0, rebate: 0.0 });
        assert!(day.keys().all(|(_, who)| who.len() == 64 && !who.contains("1102854")), "no user is named");
    }

    #[test]
    fn a_record_of_another_day_or_out_of_shape_adds_nothing() {
        let (mut rebate, mut trade) = documented();
        rebate["commission_time"] = json!((DAY + DAY_MS) / 1000);
        trade["transaction_time"] = json!(DAY / 1000 - 1);
        assert!(add_up(DAY, &[rebate, json!({}), json!(null)], &[trade, json!("x")]).is_empty());
        // Nothing paid back in the coin says nothing of its worth: no fee, never a NaN.
        assert_eq!(fee_usd(&json!({ "fee": "1", "amount": "0", "rebate_fee": "0", "fee_asset": "BEAM" })), 0.0);
        assert_eq!(fee_usd(&json!({ "fee": 1.5, "fee_asset": "usdt" })), 1.5);
    }

    #[test]
    fn a_day_is_read_until_well_after_it_ended() {
        let now = DAY + DAY_MS / 2;
        assert_eq!(due(now, &BTreeMap::new()), [DAY, DAY - DAY_MS, DAY - 2 * DAY_MS, START], "the newest first, back to the start");
        let read = BTreeMap::from([(START, START + 3 * DAY_MS), (START + DAY_MS, now), (DAY, now)]);
        assert_eq!(due(now, &read), [DAY, DAY - DAY_MS, DAY - 2 * DAY_MS], "the first is settled");
        assert!(due(START - 1, &BTreeMap::new()).is_empty());
    }

    #[test]
    fn a_refusal_is_told_in_gates_words() {
        assert_eq!(said(401, &json!({ "label": "INVALID_KEY", "message": "Invalid key provided" })), "Gate answered 401: Invalid key provided (INVALID_KEY)");
        assert_eq!(said(502, &Value::Null), "Gate answered 502");
    }

    /// A pretend Gate: `trades` trades a day, a page at a time, for the right signature alone.
    async fn pretend(trades: usize) -> String {
        let answer = move |path: &'static str| {
            move |headers: HeaderMap, RawQuery(q): RawQuery| async move {
                let q = q.unwrap_or_default();
                let h = |k: &str| headers.get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
                let good = sign(&hmac::Key::new(hmac::HMAC_SHA512, b"secret"), path, &q, h("Timestamp").parse().unwrap_or(0));
                if h("KEY") != "key" || h("SIGN") != good {
                    return (StatusCode::UNAUTHORIZED, Json(json!({ "label": "INVALID_SIGNATURE", "message": "Signature mismatch" })));
                }
                let get = |k: &str| q.split('&').find_map(|p| p.strip_prefix(k)?.strip_prefix('=')?.parse::<usize>().ok()).unwrap_or(0);
                let (rebate, trade) = documented();
                let list: Vec<Value> = (get("offset")..trades.min(get("offset") + get("limit")))
                    .map(|n| {
                        let mut v = if path == REBATES { rebate.clone() } else { trade.clone() };
                        v[if path == REBATES { "commission_time" } else { "transaction_time" }] = json!(get("from") + n);
                        v["user_id"] = json!(n % 2);
                        v
                    })
                    .collect();
                (StatusCode::OK, Json(json!({ "total": trades, "list": list })))
            }
        };
        let app = axum::Router::new().route(REBATES, axum::routing::get(answer(REBATES))).route(TRADES, axum::routing::get(answer(TRADES)));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        base
    }

    #[tokio::test]
    async fn a_day_is_read_page_by_page_and_a_wrong_key_is_refused() {
        let base = pretend(230).await;
        let gate = Channel::new(&base, "key", "secret", reqwest::Client::new());
        let list = gate.list(TRADES, DAY, DAY + 2 * DAY_MS).await.unwrap();
        assert_eq!(list.len(), 230);
        let mut at: Vec<u64> = list.iter().map(|v| v["transaction_time"].as_u64().unwrap()).collect();
        at.dedup();
        assert_eq!(at.len(), 230, "each once");
        let wrong = Channel::new(&base, "key", "another", reqwest::Client::new());
        assert_eq!(wrong.list(TRADES, DAY, DAY + DAY_MS).await.unwrap_err(), "Gate answered 401: Signature mismatch (INVALID_SIGNATURE)");
        let gone = Channel::new("http://127.0.0.1:9", "key", "secret", reqwest::Client::new());
        let e = gone.list(TRADES, DAY, DAY + DAY_MS).await.unwrap_err();
        assert!(e.starts_with("Gate did not answer") && !e.contains("offset"), "{e}");
    }

    /// On the scenarios' database, which CI has. Days long before the start, so nothing else is counted with them.
    #[tokio::test]
    async fn a_day_read_again_takes_the_place_of_the_last() {
        let Some(pool) = crate::training::scenarios::database().await else { return };
        let day = START - 700 * DAY_MS;
        let mut client = pool.get().await.unwrap();
        let sum = |trades: i64, volume: f64| Sum { trades, volume, fees: 1.0, rebate: 0.4 };
        let key = |s: &str, who: &str| (s.to_string(), who.to_string());
        keep(&mut client, day, day, &Day::from([(key("spot", "a"), sum(9, 900.0))])).await.unwrap();
        keep(&mut client, day, day + 5, &Day::from([(key("futures", "a"), sum(2, 100.0)), (key("futures", "b"), sum(1, 50.0)), (key("spot", "a"), sum(1, 10.0))])).await.unwrap();
        keep(&mut client, day + DAY_MS, day + 5, &Day::from([(key("futures", "a"), sum(4, 40.0))])).await.unwrap();
        client
            .execute("INSERT INTO trade_fill (venue, network, account, tid, at, notional, fee, taker) VALUES ('gate', 'mainnet', 'gc-test', '1', $1, 170, 0.1, true) ON CONFLICT DO NOTHING", &[&(day + 7)])
            .await
            .unwrap();
        let v = figures(&pool, day, day + 2 * DAY_MS, day + DAY_MS + 9).await.unwrap();
        assert_eq!((v["traders"].as_i64(), v["volumeToday"].as_f64()), (Some(2), Some(40.0)));
        assert_eq!(v["sources"][0], json!({ "source": "futures", "trades": 7, "traders": 2, "volume": 190.0, "fees": 3.0, "rebate": 0.4 + 0.4 + 0.4 }));
        assert_eq!(v["sources"][1]["volume"], json!(10.0));
        // The newest day first; tradoor's own count beside Gate's.
        let days = v["days"].as_array().unwrap();
        assert_eq!(days.iter().map(|d| (d["volume"].as_f64().unwrap(), d["ownVolume"].as_f64().unwrap())).collect::<Vec<_>>(), [(40.0, 0.0), (160.0, 170.0)]);
        for table in ["gate_channel", "gate_channel_read"] {
            client.execute(&format!("DELETE FROM {table} WHERE day < $1"), &[&START]).await.unwrap();
        }
        client.execute("DELETE FROM trade_fill WHERE account = 'gc-test'", &[]).await.unwrap();
    }
}
