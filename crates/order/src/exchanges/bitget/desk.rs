// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! An account on Bitget. Orders go over its own socket, or over REST when the
//! socket is not there within a moment, never both; the same socket tells what
//! became of them. A position's TP / SL is an order of its own kind, which REST
//! alone takes, and one of them may hold both: here each leg is an order.

use crate::cell::Cell;
use std::rc::Rc;

use super::words::{answer, key_refused, MODE, NOT_SENT, NO_MARGIN, NO_STOPS};
use super::{category, KINDS};
use crate::account::{Account, Desk};
use crate::figures::{least, most, or, print, round, some};
use crate::hub::Markets;
use crate::json::{at, num, Json, Query, Row};
use crate::kinds::{is_market_id, is_usdc, kind_of, Ask, Fill, Held, Holding, Legs, Market, MarketKind, Name, No, Order, Paid, Past, Ref, Request, StopAsk, Tif, Told};
use crate::ledger::{dir_of, left, Ledger, Whole};
use crate::limits::Kind;
use crate::run::{all, pooled, Act, Reply, Soon};
use crate::words::{find, has, no_such, not_now, says, HALTED};

/// The account's one line.
const LINE: usize = 0;
/// Bitget takes twenty orders in one request.
const BATCH: usize = 20;
/// Its lists may be this far behind its stream.
const LAG_MS: f64 = 1_000.0;
/// Told of its positions so lately, the stream is the newer word: they are not asked for.
const TOLD_MS: f64 = 3_000.0;
/// An order or a fill priced in USDC has its position in the lists by then.
const MOVED_MS: f64 = 2_500.0;
/// It gives a month of funding at most.
const MONTH_MS: f64 = 30.0 * 86_400_000.0;
/// Its records of funding, by margin mode and way: in is taken, out paid.
const FUNDING: [&str; 4] = ["CONTRACT_MAIN_SETTLE_FEE_USER_IN", "CONTRACT_MAIN_SETTLE_FEE_USER_OUT", "MARGIN_SETTLE_FEE_USER_IN", "MARGIN_SETTLE_FEE_USER_OUT"];

#[derive(Default)]
struct State {
    /// Its settings were read since its line was last up.
    set: Cell<bool>,
    /// Its money was read once.
    read: Cell<bool>,
    /// USDT and USDC are one pool of margin; apart until Bitget says so.
    pooled: Cell<bool>,
    /// What is free of each dollar, and the margin in use, as last told.
    usdt: Cell<f64>,
    usdc: Cell<f64>,
    used: Cell<f64>,
    /// The equity it counts as margin: less than the whole where a coin owned is none.
    counted: Cell<Option<f64>>,
    /// The account has, or had, something in the markets priced in USDC.
    in_usdc: Cell<bool>,
    /// Its positions there were read; and its stream has told of one, which Bitget does not document that it does.
    usdc_known: Cell<bool>,
    usdc_told: Cell<bool>,
    /// When the stream last told of the positions; and of an order or a fill priced in USDC.
    told_at: Cell<f64>,
    moved_at: Cell<f64>,
}

#[derive(Clone, Default)]
pub struct BitgetDesk(Rc<State>);

/// What orders are asked for: the name of it on the socket for one, and for many, and its path.
#[derive(Clone, Copy, PartialEq)]
enum Op {
    Place,
    Cancel,
    Modify,
}

impl Op {
    fn topic(self, many: bool) -> &'static str {
        match (self, many) {
            (Op::Place, false) => "place-order",
            (Op::Place, true) => "batch-place",
            (Op::Cancel, false) => "cancel-order",
            (Op::Cancel, true) => "batch-cancel",
            (Op::Modify, _) => "modify-order",
        }
    }

    fn path(self) -> &'static str {
        match self {
            Op::Place => "/api/v3/trade/place-order",
            Op::Cancel => "/api/v3/trade/cancel-order",
            Op::Modify => "/api/v3/trade/modify-order",
        }
    }
}

/// An answer read: its refusal, or what it holds.
fn read(r: &Reply) -> Result<Json<'_>, String> {
    if !r.ok {
        return Err(r.text.clone());
    }
    let Some(m) = Json::read(&r.text) else { return Err(format!("Bitget answered {}", r.status)) };
    match answer(&m) {
        Some(no) => Err(no),
        None => Ok(m),
    }
}

/// The rows of a list: under `list`, or the answer's data itself.
fn list<'j>(m: &'j Json) -> &'j [Json<'j>] {
    let d = at(m, "data");
    if let Json::List(l) = d { l } else { at(d, "list").list() }
}

fn row() -> Row {
    Row::default()
}

fn of(kind: MarketKind) -> Query {
    Query::default().with("category", category(kind).0)
}

async fn post(a: &Account, path: &'static str, body: Row) -> No {
    read(&a.post(path, body).await).err()
}

/// Every page of a list, a hundred rows each: why one did not come, or none; and those that did.
async fn pages(a: &Account, path: &'static str, query: Query, most: usize) -> (No, Vec<Reply>) {
    let (mut out, mut cursor) = (Vec::new(), String::new());
    while out.len() < most {
        let r = a.get(path, query.clone().with("cursor", &cursor)).await;
        cursor = match read(&r) {
            Ok(m) if list(&m).len() >= 100 => at(at(&m, "data"), "cursor").text().into(),
            Ok(_) => String::new(),
            Err(no) => return (Some(no), out),
        };
        out.push(r);
        if cursor.is_empty() {
            break;
        }
    }
    (None, out)
}

fn yes(j: &Json, key: &str) -> bool {
    at(j, key).text().eq_ignore_ascii_case("yes")
}

/// REST has other names for some of what the socket says.
fn either(j: &Json, key: &str, rest: &str) -> f64 {
    match j.get(key) {
        Some(v) if *v != Json::Null => v.num(),
        _ => num(j, rest),
    }
}

fn side(buy: bool) -> &'static str {
    if buy { "buy" } else { "sell" }
}

fn pos_side(long: bool) -> &'static str {
    if long { "long" } else { "short" }
}

fn margin_mode(cross: bool) -> &'static str {
    if cross { "crossed" } else { "isolated" }
}

fn tif_in(tif: Tif) -> &'static str {
    match tif {
        Tif::Gtc => "gtc",
        Tif::Alo => "post_only",
        Tif::Ioc => "ioc",
    }
}

fn tif_out(tif: &str) -> Option<Tif> {
    match tif {
        "gtc" => Some(Tif::Gtc),
        "post_only" => Some(Tif::Alo),
        "ioc" | "fok" => Some(Tif::Ioc),
        _ => None,
    }
}

/// One leg of a TP / SL here: Bitget's order, and which of its two.
fn leg_id(id: &str, tp: bool) -> Name {
    format!("{id}:{}", if tp { "tp" } else { "sl" }).into()
}

fn leg_of(id: &Option<Name>) -> Option<&str> {
    id.as_deref()?.split_once(':').map(|(id, _)| id)
}

/// A leg as it is asked for: its order type only with its price.
fn leg(m: &Market, tp: bool, at: f64, limit: f64) -> Row {
    let [price, by, kind, bound] = if tp { ["takeProfit", "tpTriggerBy", "tpOrderType", "tpLimitPrice"] } else { ["stopLoss", "slTriggerBy", "slOrderType", "slLimitPrice"] };
    let r = row().text(price, &m.grid.px(at)).text(by, "mark").text(kind, if limit > 0.0 { "limit" } else { "market" });
    if limit > 0.0 { r.text(bound, &m.grid.px(limit)) } else { r }
}

/// An order there, by the best name there is for it.
fn named(r: &Ref) -> Row {
    match (&r.id, &r.cid) {
        (Some(id), _) => row().text("orderId", id),
        (None, cid) => row().text("clientOid", cid.as_deref().unwrap_or("")),
    }
}

/// An order's or a fill's market: spot's share the perpetuals' names, so its category says. None of the margin markets'.
fn market<'m>(ms: &'m Markets, o: &Json) -> Option<&'m Rc<Market>> {
    let category = at(o, "category").text().to_ascii_lowercase();
    if category == "margin" { None } else { ms.symbol(at(o, "symbol").text(), category == "spot") }
}

/// What a perpetual's fill did. Bitget has a word for each way it happens: `close`, `close_long`, and for what it did
/// itself `reduce_…`, `burst_…`, `delivery_…` and `…_adl_…`. In one-way mode a trader's own is `buy_single` or
/// `sell_single`, of an open and of a close alike: one that made or lost money closed, and any other is told as the buy
/// or the sell it was.
fn did(f: &Json, coin: &str, buy: bool, hedge: bool) -> &'static str {
    let word = at(f, "tradeSide").text();
    let any = |of: &[&str]| of.iter().any(|w| has(word, w));
    let closing = some(num(f, "execPnl")) || any(&["close", "reduce", "burst", "delivery", "adl"]);
    if !closing && !hedge && !any(&["long", "short"]) {
        return dir_of(coin, buy, None);
    }
    let held = if hedge { at(f, "holdSide").text() } else { "" };
    let short = match (find(word, "long"), find(word, "short")) {
        (None, None) if !held.is_empty() => held == "short",
        (None, None) => closing == buy,
        (Some(long), Some(short)) => short < long,
        (long, _) => long.is_none(),
    };
    // A short is closed by a buy, as a long is opened.
    dir_of(coin, closing == short, Some(closing))
}

fn fill(l: &Ledger, ms: &Markets, f: &Json, m: &Market) -> Fill {
    let text = |k: &str| at(f, k).text();
    let (buy, price) = (text("side") == "buy", num(f, "execPrice"));
    // A spot buy pays its fee in the coin bought.
    let worth = |coin: &str| if m.spot() { l.usd_of(ms, coin, &m.coin, price) } else { 1.0 };
    Fill {
        coin: m.coin.clone(),
        price,
        size: num(f, "execQty"),
        buy,
        time: or(num(f, "execTime"), or(num(f, "createdTime"), num(f, "updatedTime"))),
        dir: if m.spot() { dir_of(&m.coin, buy, None) } else { did(f, &m.coin, buy, l.hedge) },
        pnl: num(f, "execPnl"),
        fee: at(f, "feeDetail").list().iter().fold(0.0, |s, d| s + num(d, "fee").abs() * worth(at(d, "feeCoin").text())),
        oid: 0,
        tid: 0,
        xid: text("execId").into(),
        crossed: text("tradeScope") == "taker",
        cloid: Some(text("clientOid")).filter(|c| !c.is_empty()).map(Into::into),
        order: text("orderId").into(),
    }
}

/// One funding record: its type says the side, as the amount's sign does not; no rate is given.
fn payment(ms: &Markets, f: &Json) -> Option<Paid> {
    let m = ms.symbol(at(f, "symbol").text(), false)?;
    let (kind, amount) = (at(f, "type").text(), num(f, "amount").abs());
    has(kind, "SETTLE_FEE").then(|| Paid { coin: m.coin.clone(), time: num(f, "ts"), amount: if kind.ends_with("_OUT") { -amount } else { amount }, rate: f64::NAN, size: num(f, "positionAmount") })
}

impl BitgetDesk {
    // ---- the account, read ----

    /// `whole`: a list of all of it, asked for as that number.
    fn wallet(&self, l: &mut Ledger, ms: &Markets, w: &Json, whole: Option<u64>) {
        if whole.is_some_and(|asked| l.newer("wallet", asked)) {
            return;
        }
        let s = &self.0;
        let has = |k: &str| whole.is_some() || w.get(k).is_some();
        let coins = if let Some(c) = w.get("coin") { c } else { at(w, "assets") }.list();
        if has("imr") {
            s.used.set(num(w, "imr"));
        }
        if has("effEquity") {
            s.counted.set(w.get("effEquity").map(Json::num));
        }
        for (dollar, free) in [("USDT", &s.usdt), ("USDC", &s.usdc)] {
            let c = coins.iter().find(|c| at(c, "coin").text() == dollar);
            if c.is_some() || whole.is_some() {
                free.set(c.map_or(0.0, |c| num(c, "available")));
            }
        }
        let value = if has("totalEquity") || has("accountEquity") { either(w, "totalEquity", "accountEquity") } else { l.equity() };
        s.read.set(true);
        self.free(l, ms, value);
        let owned = coins.iter().map(|c| Holding { asset: at(c, "coin").text().into(), amount: either(c, "balance", "equity"), available: num(c, "available"), value: num(c, "usdValue") });
        l.own(ms, owned.collect(), whole);
    }

    /// What is free to open positions with. Where USDT and USDC are one pool, both: but no more than the account's
    /// margin has left, as each may be told without what the other's positions take, and never less than the USDT there is.
    fn free(&self, l: &mut Ledger, ms: &Markets, value: f64) {
        let s = &self.0;
        let (usdt, usdc, used, pooled) = (s.usdt.get(), s.usdc.get(), s.used.get(), s.pooled.get());
        let both = most(usdt, least(usdt + usdc, s.counted.get().unwrap_or(value) - used));
        let available = if pooled && usdc > 0.0 { both } else { usdt };
        l.balance(ms, value, used, available, Some(if pooled { available } else { usdc }));
    }

    fn held(&self, l: &mut Ledger, ms: &Markets, p: &Json) -> Option<(Name, Held)> {
        let text = |k: &str| at(p, k).text();
        if !text("holdMode").is_empty() {
            l.set_hedge(text("holdMode") == "hedge_mode");
        }
        let m = ms.symbol(text("symbol"), false)?;
        let size = either(p, "size", "total");
        let size = if text("positionStatus") == "ended" || !(size > 0.0) { 0.0 } else { size };
        let (entry, pnl, margin) = (num(p, "avgPrice"), num(p, "unrealisedPnl"), either(p, "marginSize", "positionBalance"));
        let held = Held {
            coin: m.coin.clone(),
            size: if text("posSide") == "short" { -size } else { size },
            entry,
            value: size * or(num(p, "markPrice"), entry),
            pnl,
            roe: if margin > 0.0 { pnl / margin } else { 0.0 },
            liquidation: Some(either(p, "liqPrice", "liquidationPrice")).filter(|v| *v > 0.0),
            leverage: num(p, "leverage"),
            cross: text("marginMode") != "isolated",
            margin,
            funding: either(p, "totalFundingFee", "totalFunding"),
            maint: Some(num(p, "mmr")).filter(|v| *v > 0.0),
            ratio: None,
        };
        Some((format!("{}:{}", m.symbol, text("posSide")).into(), held))
    }

    /// The figures, and the positions: in a `whole` read, or where the stream has not just told of them. Those priced in
    /// USDC where there may be any.
    async fn read_figures(&self, a: &Account, whole: bool, usdc: bool) -> No {
        let s = &self.0;
        let asked = a.keep(|l, _| l.asking());
        let told = !whole && self.streaming(a) && a.now() - s.told_at.get() < TOLD_MS;
        let usdc = usdc && !(told && s.usdc_told.get());
        let held = |on: bool, kind: MarketKind| -> Soon<'_, Option<Reply>> { Box::pin(async move { if on { Some(a.get("/api/v3/position/current-position", of(kind)).await) } else { None } }) };
        let assets = Box::pin(async { Some(a.get("/api/v3/account/assets", Query::default()).await) });
        let got = all(vec![assets, held(!told, MarketKind::Perp), held(usdc, MarketKind::Usdc)]).await;
        let mut read = got.iter().map(|r| r.as_ref().map(read));
        let (w, usdt, usdc) = (read.next().flatten(), read.next().flatten(), read.next().flatten());
        let refused = |r: &Option<Result<Json, String>>| r.as_ref().and_then(|r| r.as_ref().err().cloned());
        a.keep(|l, ms| {
            // A list of one kind: the positions of the other, or all of them where it did not come, stay as they are.
            let came = |r: &Option<Result<Json, String>>| matches!(r, Some(Ok(_)));
            if came(&usdt) || came(&usdc) {
                let mut now: Vec<(Name, Held)> = Vec::new();
                for (r, dollar) in [(&usdt, false), (&usdc, true)] {
                    match r {
                        Some(Ok(m)) => now.extend(list(m).iter().filter_map(|p| self.held(l, ms, p)).filter(|(_, p)| is_usdc(&p.coin) == dollar && some(p.size))),
                        _ => now.extend(l.positions.iter().filter(|(_, p)| is_usdc(&p.coin) == dollar).map(|(k, p)| (k.clone(), p.clone()))),
                    }
                }
                s.in_usdc.set(s.in_usdc.get() || now.iter().any(|(_, p)| is_usdc(&p.coin)));
                l.hold(ms, now, Some(asked));
            }
            // Refused outright (a demo without them), there are none; not answered, it is not known.
            if usdc.is_some() && refused(&usdc).is_none_or(|no| !not_now(&no)) {
                s.usdc_known.set(true);
                l.usdc_unread = false;
            }
            if let Some(Ok(m)) = &w {
                self.wallet(l, ms, at(m, "data"), Some(asked));
            }
        });
        refused(&usdt).or_else(|| refused(&w))
    }

    /// Its position mode, so an order is right with no position open to tell it; how its margin is counted; and what
    /// each market's leverage is set to.
    fn settings(&self, l: &mut Ledger, ms: &Markets, d: &Json) {
        let mode = if at(d, "holdMode").text().is_empty() { at(d, "posMode").text() } else { at(d, "holdMode").text() };
        if !mode.is_empty() {
            l.set_hedge(says(mode, &["hedge"]));
        }
        let (uid, level) = (at(d, "uid").text(), at(d, "accountLevel").text());
        if !uid.is_empty() {
            l.uid = Some(uid.into());
        }
        if !level.is_empty() {
            self.0.pooled.set(matches!(level, "basic" | "advanced"));
        }
        for c in at(d, "symbolConfigList").list() {
            let (symbol, leverage, cross) = (at(c, "symbol").text(), num(c, "leverage"), at(c, "marginMode").text() != "isolated");
            if !matches!(at(c, "category").text(), "USDT-FUTURES" | "USDC-FUTURES") || !(leverage > 0.0) {
                continue;
            }
            match ms.symbol(symbol, false).filter(|m| l.rooms.has(&m.coin)) {
                Some(m) => l.set_to(m, leverage, cross),
                None => l.set_up.set(&symbol.into(), (leverage, cross)),
            }
        }
        l.room(ms, true);
        if self.0.read.get() {
            let value = l.equity();
            self.free(l, ms, value);
        }
    }

    /// The open orders of one kind, or its TP / SL.
    async fn read_open(&self, a: &Account, kind: MarketKind, exits: bool) -> (No, Vec<Reply>) {
        let (path, q) = if exits { ("/api/v3/trade/unfilled-strategy-orders", of(kind)) } else { ("/api/v3/trade/unfilled-orders", of(kind).with("limit", "100")) };
        pages(a, path, q, 5).await
    }

    fn opened(&self, l: &Ledger, ms: &Markets, pages: &[Reply], kind: MarketKind, exits: bool) -> Vec<Told> {
        let mut out = Vec::new();
        for m in pages.iter().filter_map(|r| read(r).ok()) {
            for o in list(&m) {
                let Some(on) = ms.symbol(at(o, "symbol").text(), kind == MarketKind::Spot) else { continue };
                if exits { out.extend(self.legs(l, o, on)) } else { out.push(self.told(l.hedge, o, on)) }
            }
        }
        out
    }

    async fn read_fills(&self, a: &Account, usdc: bool) {
        let spot = !a.hub.markets.borrow().spot_by_symbol.is_empty();
        let on = |kind: &MarketKind| match kind {
            MarketKind::Perp => true,
            MarketKind::Usdc => usdc,
            MarketKind::Spot => spot,
        };
        let kinds: Vec<MarketKind> = KINDS.into_iter().filter(on).collect();
        let got = pooled(kinds.len(), KINDS.len(), |i| Box::pin(a.get("/api/v3/trade/fills", of(kinds[i]).with("limit", "100")))).await;
        let read: Vec<_> = got.iter().map(read).collect();
        if read.iter().any(|r| r.as_ref().is_err_and(|no| not_now(no))) {
            a.unread();
        }
        a.keep(|l, ms| {
            let mut out: Vec<Fill> = Vec::new();
            for (m, kind) in read.iter().zip(&kinds).filter_map(|(r, k)| Some((r.as_ref().ok()?, k))) {
                out.extend(list(m).iter().filter_map(|f| Some(fill(l, ms, f, ms.symbol(at(f, "symbol").text(), *kind == MarketKind::Spot)?))));
            }
            tradoor_core::sort::insertion_sort_by(&mut out, |x, y| x.time < y.time);
            l.filled(out);
        });
    }

    /// An order as Bitget tells of it.
    fn told(&self, hedge: bool, o: &Json, m: &Market) -> Told {
        let text = |k: &str| at(o, k).text();
        let (status, buy, size) = (text("orderStatus"), text("side") == "buy", num(o, "qty"));
        let cloid = Some(text("clientOid")).filter(|c| !c.is_empty());
        let open = matches!(status, "new" | "live" | "partially_filled");
        if m.usdc() {
            self.0.in_usdc.set(true);
        }
        // In hedge mode a close may say so by its side and posSide alone: a sell of the long, a buy of the short.
        let closes = hedge && matches!(text("posSide"), "long" | "short") && buy == (text("posSide") == "short");
        let order = Order {
            coin: m.coin.clone(),
            oid: 0,
            cloid: cloid.map(Into::into),
            buy,
            price: or(num(o, "price"), num(o, "avgPrice")),
            size: left(size, num(o, "cumExecQty"), m.grid.sz_decimals),
            whole: size,
            kind: if text("orderType") == "market" || cloid.is_some_and(is_market_id) { "Market" } else { "Limit" },
            trigger: None,
            condition: String::new(),
            reduce_only: !m.spot() && (yes(o, "reduceOnly") || text("tradeSide") == "close" || closes),
            of_position: false,
            tif: tif_out(text("timeInForce")),
            time: num(o, "createdTime"),
        };
        let why = Some(text("cancelReason")).filter(|w| status == "cancelled" && !matches!(*w, "" | "normal_cancel")).map(|w| w.replace('_', " "));
        Told { id: text("orderId").into(), open, past: Past { order, status: status.into(), at: or(num(o, "updatedTime"), num(o, "createdTime")) }, why, avg: num(o, "avgPrice") }
    }

    /// The legs a TP / SL has now, each as an order of its own; none once it is over.
    fn legs(&self, l: &Ledger, o: &Json, m: &Market) -> Vec<Told> {
        let text = |k: &str| at(o, k).text();
        let (id, side, status) = (text("orderId"), text("side"), text("status"));
        if m.spot() || !matches!(status, "" | "pending" | "live") {
            return Vec::new();
        }
        let (qty, tp, sl, one) = (num(o, "qty"), num(o, "takeProfit"), num(o, "stopLoss"), num(o, "triggerPrice"));
        let short = text("posSide") == "short";
        let held = |any: bool| l.positions.values().find(|p| p.coin == m.coin && (any || (p.size < 0.0) == short)).map(|p| p.size);
        let held = held(false).or(held(true));
        let on = |is_tp: bool| match text("triggerType") {
            "takeProfit" => is_tp,
            "stopLoss" => !is_tp,
            _ if is_tp => tp > 0.0,
            _ => sl > 0.0 || (one > 0.0 && !(tp > 0.0)),
        };
        let leg = |is_tp: bool| {
            let trigger = or(if is_tp { tp } else { sl }, one);
            let size = or(qty, held.unwrap_or(0.0).abs());
            // The whole position's, unless it is a part of it.
            let part = match text("tpslMode") {
                "" => qty > 0.0 && held.is_some_and(|p| qty < p.abs() * 0.999),
                mode => mode == "partial",
            };
            let order = Order {
                coin: m.coin.clone(),
                oid: 0,
                cloid: Some(text("clientOid")).filter(|c| !c.is_empty()).map(Into::into),
                buy: if side.is_empty() { held.map_or(short, |p| p < 0.0) } else { side == "buy" },
                price: num(o, if is_tp { "tpLimitPrice" } else { "slLimitPrice" }),
                size,
                whole: size,
                kind: if is_tp { "Take Profit Market" } else { "Stop Market" },
                trigger: Some(trigger).filter(|t| some(*t)),
                condition: if some(trigger) { waits_at(trigger) } else { String::new() },
                reduce_only: true,
                of_position: !part,
                tif: None,
                time: num(o, "createdTime"),
            };
            Told { id: leg_id(id, is_tp), open: true, past: Past { order, status: status.into(), at: num(o, "createdTime") }, why: None, avg: 0.0 }
        };
        [true, false].into_iter().filter(|is_tp| on(*is_tp)).map(leg).collect()
    }

    /// Something in the markets priced in USDC changed: what it made of their positions is read, and once more when it
    /// is quiet, as the lists may be a moment behind.
    fn moved(&self, a: &Account) {
        self.0.in_usdc.set(true);
        if self.0.usdc_told.get() {
            return;
        }
        let (me, now) = (self.clone(), a.now());
        self.0.moved_at.set(now);
        a.go(|a| async move {
            a.hub.run.sleep(MOVED_MS - LAG_MS).await;
            if me.0.moved_at.get() == now && !a.stopped() {
                a.refresh();
            }
        });
    }

    // ---- orders ----

    /// `n` orders of one kind of market in one request, over the socket if it is there or is within a moment; else over
    /// REST one by one, as Bitget does not document its batches there. `one` words an order, for REST or for the socket.
    /// `halts`: of what opens a position, as it was asked for (`Account::opening`).
    async fn request(&self, a: &Account, kind: MarketKind, op: Op, n: usize, one: &dyn Fn(usize, bool) -> Row, halts: Option<u32>) -> Vec<No> {
        let (rest, socket) = category(kind);
        let up = a.ready(LINE).await;
        if a.halted(halts) {
            return vec![Some(HALTED.into()); n];
        }
        if !up {
            let mut out = Vec::new();
            for i in 0..n {
                if a.halted(halts) {
                    out.push(Some(HALTED.into()));
                    continue;
                }
                out.push(post(a, op.path(), one(i, true).text("category", rest)).await);
            }
            return out;
        }
        let args: Vec<String> = (0..n).map(|i| one(i, false).end()).collect();
        let r = a.asked(LINE, format!("{socket} {}", op.topic(n > 1)), format!("[{}]", args.join(","))).await;
        match read(&r) {
            Err(no) => vec![Some(no); n],
            // Each of a batch has its own answer.
            Ok(m) => (0..n).map(|i| at(&m, "args").list().get(i).filter(|x| x.get("code").is_some()).and_then(answer)).collect(),
        }
    }

    /// The side of a position an order takes: in hedge mode said by itself, else by reduce-only.
    fn sided(&self, hedge: bool, k: &Ask, rest: bool) -> Row {
        let r = row().text("side", side(k.buy));
        match (k.m.spot(), hedge, k.reduce_only) {
            (true, ..) | (false, false, false) => r,
            (false, true, reduce) => r.text("posSide", pos_side(k.buy != reduce)),
            (false, false, true) => r.text("reduceOnly", if rest { "yes" } else { "YES" }),
        }
    }

    fn placed(&self, hedge: bool, k: &Ask, rest: bool) -> Row {
        let g = &k.m.grid;
        let mut r = row().text("symbol", &k.m.symbol).text("qty", &g.qty(k.size)).text("clientOid", &k.id).with(self.sided(hedge, k, rest));
        r = match k.slip.filter(|_| !k.m.spot()) {
            // A person's at the market is Bitget's own market order, held to the slippage in whole hundredths, one to five.
            Some(slip) => r.text("orderType", "market").text("slippageTolerance", &print(least(0.05, most(0.01, round(slip * 100.0) / 100.0)))),
            None => r.text("orderType", "limit").text("price", &g.px(k.price)).text("timeInForce", tif_in(k.tif)),
        };
        // Bitget refuses a limit past its own band: a spot order at the market is brought inside it instead.
        if k.market && k.m.spot() {
            r = r.text("pxAmendType", "yes");
        }
        for (price, key) in [(k.tp, if rest { "takeProfit" } else { "takeprofit" }), (k.sl, if rest { "stopLoss" } else { "stoploss" })] {
            if some(price) {
                r = r.text(key, &g.px(price));
            }
        }
        r
    }

    /// Its answer says that it was done: where the stream was not there for all of it since `from`, the lists say what
    /// became of it.
    fn see(&self, a: &Account, kind: MarketKind, from: f64) {
        if !self.streaming(a) || a.up_at.get() >= from {
            a.catch_up();
        }
        if kind == MarketKind::Usdc {
            self.moved(a);
        }
    }

    /// What every request for a position's TP / SL says.
    fn exit(&self, a: &Account, m: &Market, p: &Held, part: Option<f64>) -> Row {
        let r = row()
            .text("category", category(kind_of(&m.coin)).0)
            .text("symbol", &m.symbol)
            .text("posSide", pos_side(p.size > 0.0))
            .text("marginMode", margin_mode(p.cross))
            .text("type", "tpsl")
            .text("clientOid", &a.client_id(false));
        match part {
            Some(size) => r.text("tpslMode", "partial").text("qty", &m.grid.qty(size)),
            None => r.text("tpslMode", "full"),
        }
    }

    /// One TP / SL cancelled, `id` Bitget's of it. Bitget documents no way to clear one leg: one that is not to go
    /// (`kept`) is placed again on its own, as it was.
    async fn drop_exit(&self, a: &Account, m: &Rc<Market>, id: &str, kept: Vec<Order>) -> No {
        let no = post(a, "/api/v3/trade/cancel-strategy-order", row().text("category", category(kind_of(&m.coin)).0).text("orderId", id)).await;
        if no.is_some() {
            return no;
        }
        a.keep(|l, _| [true, false].into_iter().for_each(|tp| l.forget(&leg_id(id, tp))));
        let mut lost = None;
        for o in kept {
            // The side it closes: in hedge mode the coin may be held both ways.
            let p = a.ledger.borrow().positions.values().find(|p| p.coin == o.coin && some(p.size) && (p.size < 0.0) == o.buy).cloned();
            let (Some(p), Some(at)) = (p, o.trigger) else { continue };
            let set = self.exit(a, m, &p, (!o.of_position).then_some(o.size)).with(leg(m, o.takes_profit(), at, o.price));
            if let Some(no) = post(a, "/api/v3/trade/place-strategy-order", set).await {
                lost = Some(format!("The {} at {} went with it and could not be placed again: set it again. {no}", if o.takes_profit() { "take profit" } else { "stop loss" }, print(at)));
            }
        }
        lost
    }

    /// Legs of a TP / SL there changed where they are: the other it holds stays.
    async fn change(&self, a: &Account, m: &Market, id: &str, size: f64, legs: [(bool, Option<f64>); 2]) -> No {
        let mut set = row().text("category", category(kind_of(&m.coin)).0).text("orderId", id).text("qty", &m.grid.qty(size));
        for (tp, price) in legs {
            if let Some(price) = price {
                set = set.text(if tp { "takeProfit" } else { "stopLoss" }, &m.grid.px(price));
            }
        }
        let no = post(a, "/api/v3/trade/modify-strategy-order", set).await;
        if no.is_none() {
            // Known here at once: a leg placed again before Bitget's own word of it would go at the old price.
            a.keep(|l, _| {
                let moved = legs.into_iter().filter_map(|(tp, price)| {
                    let id = leg_id(id, tp);
                    let mut order = l.open.get(&id)?.clone();
                    (order.trigger, order.condition) = (price, waits_at(price?));
                    Some(Told { id, open: true, past: Past { at: order.time, order, status: "live".into() }, why: None, avg: 0.0 })
                });
                let moved = moved.collect();
                l.tell(moved, None);
            });
        }
        no
    }
}

/// A trigger in words: Bitget does not say which way it waits.
fn waits_at(trigger: f64) -> String {
    format!("at {}", print(trigger))
}

impl Desk for BitgetDesk {
    fn begins(&self, l: &mut Ledger) {
        l.lag = LAG_MS;
        // Until they are read once.
        l.usdc_unread = true;
    }

    // ---- its line ----

    fn streaming(&self, a: &Account) -> bool {
        a.line(LINE)
    }

    fn up(&self, a: &Account, line: usize) {
        a.down_every.set(1);
        a.up_at.set(a.now());
        self.0.set.set(false);
        let topic = |t: &str| format!(r#"{{"instType":"UTA","topic":"{t}"}}"#);
        let topics = ["account", "position", "order", "fill"].map(topic).join(",");
        a.hub.run.act(Act::Tell { account: a.id.clone(), line, text: format!(r#"{{"op":"subscribe","args":[{topics},{{"instType":"UTA","topic":"strategy-order","symbol":"default"}}]}}"#) });
        a.catch_up();
    }

    fn down(&self, a: &Account, _line: usize, why: &str, first: bool) {
        a.down_every.set(if key_refused(why) { 12 } else { 1 });
        self.0.set.set(false);
        if first {
            a.complain(why, f64::INFINITY);
        }
        a.snapshot();
    }

    fn heard(&self, a: &Account, _line: usize, m: &Json) {
        let data = at(m, "data").list();
        let snapshot = at(m, "action").text() == "snapshot";
        let topic = at(at(m, "arg"), "topic").text();
        // Whether any of it is priced in USDC.
        let usdc = |ms: &Markets| data.iter().any(|x| market(ms, x).is_some_and(|m| m.usdc()));
        match topic {
            "account" => {
                if let Some(w) = data.first() {
                    a.keep(|l, ms| {
                        let whole = snapshot.then(|| l.asking());
                        self.wallet(l, ms, w, whole);
                    });
                }
                return;
            }
            "strategy-order" => {
                return a.keep(|l, ms| {
                    for o in data {
                        let Some(m) = market(ms, o) else { continue };
                        let legs = self.legs(l, o, m);
                        for id in [true, false].map(|tp| leg_id(at(o, "orderId").text(), tp)) {
                            if !legs.iter().any(|t| t.id == id) {
                                l.forget(&id);
                            }
                        }
                        l.tell(legs, None);
                    }
                });
            }
            "position" => {
                self.0.told_at.set(a.now());
                a.keep(|l, ms| {
                    if usdc(ms) {
                        [&self.0.in_usdc, &self.0.usdc_known, &self.0.usdc_told].into_iter().for_each(|x| x.set(true));
                        l.usdc_unread = false;
                    }
                    let mut held: Vec<(Name, Held)> = data.iter().filter_map(|p| self.held(l, ms, p)).collect();
                    if snapshot {
                        // All there is: what it leaves out is gone, where the stream tells of its market at all.
                        let gone = |(k, p): &(&Name, &Held)| (!is_usdc(&p.coin) || self.0.usdc_told.get()) && !held.iter().any(|(there, _)| there == *k);
                        let gone: Vec<(Name, Held)> = l.positions.iter().filter(gone).map(|(k, p)| (k.clone(), Held { size: 0.0, ..p.clone() })).collect();
                        held.extend(gone);
                    }
                    l.hold(ms, held, None);
                });
            }
            "order" => a.keep(|l, ms| {
                let told = data.iter().filter_map(|o| Some(self.told(l.hedge, o, market(ms, o)?))).collect();
                l.tell(told, None);
            }),
            "fill" => a.keep(|l, ms| {
                let fills = data.iter().filter_map(|f| Some(fill(l, ms, f, market(ms, f)?))).collect();
                l.filled(fills);
            }),
            _ => return,
        }
        // Margin in use and what is free move with each of these, and Bitget's word of the account may not follow.
        a.refresh();
        if topic != "position" && usdc(&a.hub.markets.borrow()) {
            self.moved(a);
        }
    }

    // ---- read ----

    fn read_account<'a>(&'a self, a: &'a Account) -> Soon<'a, bool> {
        Box::pin(async { self.read_figures(a, false, a.hub.usdc_there.get() && self.0.in_usdc.get()).await.is_none() })
    }

    fn read_all<'a>(&'a self, a: &'a Account) -> Soon<'a, bool> {
        Box::pin(async {
            let s = &self.0;
            let first = !s.set.get();
            let (spot, there) = (!a.hub.markets.borrow().spot_by_symbol.is_empty(), a.hub.usdc_there.get());
            let usdc = there && (first || !s.usdc_known.get() || s.in_usdc.get());
            let asked = a.keep(|l, _| l.asking());
            // Which lists of orders, and whether of TP / SL.
            let lists: Vec<(MarketKind, bool)> = [(MarketKind::Perp, false), (MarketKind::Perp, true), (MarketKind::Usdc, false), (MarketKind::Usdc, true), (MarketKind::Spot, false)]
                .into_iter()
                .filter(|(kind, _)| match kind {
                    MarketKind::Perp => true,
                    MarketKind::Usdc => usdc,
                    MarketKind::Spot => spot,
                })
                .collect();
            let mut works: Vec<Soon<(No, Vec<Reply>)>> = vec![
                Box::pin(async { (self.read_figures(a, true, usdc).await, Vec::new()) }),
                Box::pin(async { if first { pages(a, "/api/v3/account/settings", Query::default(), 1).await } else { (None, Vec::new()) } }),
            ];
            works.extend(lists.iter().map(|&(kind, exits)| Box::pin(self.read_open(a, kind, exits)) as Soon<_>));
            let (no, pages): (Vec<No>, Vec<Vec<Reply>>) = all(works).await.into_iter().unzip();
            let why = no[0].clone().or_else(|| no[2].clone());
            if let Some(why) = &why {
                a.complain(why, f64::INFINITY);
            }
            s.set.set(no[1].as_ref().is_none_or(|no| !not_now(no)));
            a.keep(|l, ms| {
                // The settings first: an order in hedge mode is told by them.
                if let Some(m) = pages[1].first().and_then(|r| read(r).ok()) {
                    self.settings(l, ms, at(&m, "data"));
                }
                for ((&(kind, exits), pages), no) in lists.iter().zip(&pages[2..]).zip(&no[2..]) {
                    if no.is_none() {
                        let told = self.opened(l, ms, pages, kind, exits);
                        l.tell(told, Some(Whole { of: &|o| kind_of(&o.coin) == kind && o.trigger.is_some() == exits, asked }));
                    }
                    // A key that may not trade spot has none.
                    l.spot_known |= kind == MarketKind::Spot && no.as_ref().is_none_or(|no| says(no, &["permission"]));
                }
            });
            if no.iter().flatten().any(|no| not_now(no)) || (there && !s.usdc_known.get()) {
                a.unread();
            }
            let me = self.clone();
            a.go(move |a| async move { me.read_fills(&a, usdc).await });
            why.is_none()
        })
    }

    // ---- orders ----

    fn cannot(&self, req: &Request) -> No {
        matches!(req.kind, Kind::Stop | Kind::StopLimit).then(|| NO_STOPS.into())
    }

    /// Bitget reduces by what there is.
    fn reduces_any(&self) -> bool {
        true
    }

    fn send<'a>(&'a self, a: &'a Account, asks: &'a [Ask]) -> Soon<'a, Vec<No>> {
        Box::pin(async move {
            let (mut out, from): (Vec<No>, f64) = (vec![None; asks.len()], a.now());
            let hedge = a.ledger.borrow().hedge;
            let halts = a.opening(asks.iter().any(|k| !k.reduce_only));
            let mut stop: No = None;
            for kind in KINDS {
                let of: Vec<usize> = (0..asks.len()).filter(|&i| kind_of(&asks[i].m.coin) == kind).collect();
                // A batch takes no reduce-only, nor a hedge-mode close: those go one by one.
                let apart = of.iter().any(|&i| asks[i].reduce_only);
                for part in of.chunks(if apart { 1 } else { BATCH }) {
                    if let Some(no) = &stop {
                        // Refused for the position mode, those after it would be too: they go again with it.
                        part.iter().for_each(|&i| out[i] = Some(if no == MODE { MODE } else { NOT_SENT }.into()));
                        continue;
                    }
                    let no = self.request(a, kind, Op::Place, part.len(), &|n, rest| self.placed(hedge, &asks[part[n]], rest), halts).await;
                    stop = no.iter().flatten().next().cloned();
                    part.iter().zip(no).for_each(|(&i, no)| out[i] = no);
                }
                if !of.is_empty() {
                    self.see(a, kind, from);
                }
            }
            out
        })
    }

    fn send_stop<'a>(&'a self, _a: &'a Account, _ask: StopAsk) -> Soon<'a, No> {
        Box::pin(async { Some(NO_STOPS.into()) })
    }

    /// The price alone: a size is the order's whole one to Bitget, and what was left would cut one that filled in part.
    fn amend<'a>(&'a self, a: &'a Account, r: Ref, price: f64, _size: f64, _buy: bool) -> Soon<'a, No> {
        Box::pin(async move {
            let (kind, from) = (kind_of(&r.m.coin), a.now());
            let one = |_: usize, _: bool| named(&r).text("symbol", &r.m.symbol).text("price", &r.m.grid.px(price)).text("autoCancel", "no");
            let no = self.request(a, kind, Op::Modify, 1, &one, None).await.pop().flatten();
            self.see(a, kind, from);
            no
        })
    }

    fn take_off<'a>(&'a self, a: &'a Account, refs: &'a [Ref]) -> Soon<'a, Vec<No>> {
        Box::pin(async move {
            let (mut out, from): (Vec<No>, f64) = (vec![None; refs.len()], a.now());
            // A TP / SL's legs go together: one request for each of Bitget's orders.
            let mut exits: Vec<(Rc<Market>, Name)> = Vec::new();
            for r in refs {
                if let Some(id) = leg_of(&r.id).filter(|id| !exits.iter().any(|(_, have)| **have == **id)) {
                    exits.push((r.m.clone(), id.into()));
                }
            }
            let off = pooled(exits.len(), 5, |n| {
                let (m, id) = &exits[n];
                let kept = {
                    let l = a.ledger.borrow();
                    [true, false].map(|tp| leg_id(id, tp)).iter().filter(|leg| !refs.iter().any(|r| r.id.as_ref() == Some(leg))).filter_map(|leg| l.open.get(leg).cloned()).collect()
                };
                Box::pin(self.drop_exit(a, m, id, kept))
            })
            .await;
            for (i, r) in refs.iter().enumerate() {
                if let Some(id) = leg_of(&r.id) {
                    out[i] = exits.iter().position(|(_, have)| **have == *id).and_then(|n| off[n].clone());
                }
            }
            for kind in KINDS {
                let of: Vec<usize> = (0..refs.len()).filter(|&i| leg_of(&refs[i].id).is_none() && kind_of(&refs[i].m.coin) == kind).collect();
                for part in of.chunks(BATCH) {
                    let no = self.request(a, kind, Op::Cancel, part.len(), &|n, _| named(&refs[part[n]]), None).await;
                    part.iter().zip(no).for_each(|(&i, no)| out[i] = no);
                }
                if !of.is_empty() {
                    self.see(a, kind, from);
                }
            }
            if !exits.is_empty() {
                a.catch_up();
            }
            out
        })
    }

    fn move_trigger<'a>(&'a self, a: &'a Account, r: Ref, trigger: f64) -> Soon<'a, No> {
        Box::pin(async move {
            let (id, o) = (leg_of(&r.id)?, r.order.as_ref()?);
            let held = a.ledger.borrow().positions.values().find(|p| p.coin == o.coin && (p.size < 0.0) == o.buy).map(|p| p.size.abs());
            let size = held.filter(|_| o.of_position).unwrap_or(o.size);
            let tp = o.takes_profit();
            let no = self.change(a, &r.m, id, size, [(true, Some(trigger).filter(|_| tp)), (false, Some(trigger).filter(|_| !tp))]).await;
            a.snapshot();
            no
        })
    }

    fn set_exits<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, tp: Option<f64>, sl: Option<f64>, there: Legs) -> Soon<'a, No> {
        Box::pin(async move {
            // The one there already is changed, so the other leg it holds stays.
            let whole = [there.tp, there.sl].into_iter().flatten().find(|l| l.order.of_position).map(|l| l.id);
            if let Some(id) = leg_of(&whole) {
                return self.change(a, &m, id, p.size.abs(), [(true, tp), (false, sl)]).await;
            }
            let mut set = self.exit(a, &m, &p, None);
            for (is_tp, price) in [(true, tp), (false, sl)] {
                if let Some(price) = price {
                    set = set.with(leg(&m, is_tp, price, 0.0));
                }
            }
            post(a, "/api/v3/trade/place-strategy-order", set).await
        })
    }

    fn add_exit<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, tp: bool, price: f64, size: f64) -> Soon<'a, No> {
        Box::pin(async move { post(a, "/api/v3/trade/place-strategy-order", self.exit(a, &m, &p, Some(size)).with(leg(&m, tp, price, 0.0))).await })
    }

    fn set_leverage<'a>(&'a self, a: &'a Account, m: Rc<Market>, leverage: f64, cross: bool) -> Soon<'a, No> {
        Box::pin(async move {
            let set = row().text("category", category(kind_of(&m.coin)).0).text("symbol", &m.symbol).text("leverage", &print(leverage)).text("marginMode", margin_mode(cross));
            // Isolated margin is set for a side: the position's, or a long's where there is none.
            let long = a.ledger.borrow().positions.values().find(|p| p.coin == m.coin).is_none_or(|p| p.size > 0.0);
            post(a, "/api/v3/account/set-leverage", if cross { set } else { set.text("posSide", pos_side(long)) }).await
        })
    }

    fn add_margin<'a>(&'a self, _a: &'a Account, _m: Rc<Market>, _p: Held, _usd: f64) -> Soon<'a, No> {
        Box::pin(async { Some(NO_MARGIN.into()) })
    }

    fn wrong_mode(&self, no: &str) -> bool {
        no == MODE
    }

    /// An algo knows its orders by their names; any other goes again under a new one, as Bitget may know the old.
    fn other_mode(&self, a: &Account, asks: &mut [Ask]) {
        a.keep(|l, _| l.set_hedge(!l.hedge));
        for k in asks {
            if !a.ledger.borrow().kids.has(&k.id) {
                k.id = a.client_id(k.market);
            }
        }
    }

    fn late(&self, a: &Account, coin: &str) -> bool {
        is_usdc(coin) && !self.0.usdc_told.get() && a.now() - self.0.moved_at.get() < MOVED_MS
    }

    // ---- what is over ----

    /// Only what names the order and says how it stands is an answer.
    fn look_up<'a>(&'a self, a: &'a Account, m: Rc<Market>, cid: Name) -> Soon<'a, Result<Option<Told>, String>> {
        Box::pin(async move {
            let r = a.get("/api/v3/trade/order-info", Query::default().with("clientOid", &cid)).await;
            let m2 = match read(&r) {
                Ok(m) => m,
                Err(no) if no_such(&no) => return Ok(None),
                Err(no) => return Err(no),
            };
            let o = at(&m2, "data");
            let state = matches!(at(o, "orderStatus").text(), "new" | "live" | "partially_filled" | "filled" | "cancelled" | "canceled" | "rejected" | "expired");
            if at(o, "clientOid").text() != &*cid || !state {
                return Err("Bitget does not say how this order stands".into());
            }
            Ok(Some(self.told(a.ledger.borrow().hedge, o, &m)))
        })
    }

    fn past<'a>(&'a self, a: &'a Account) -> Soon<'a, Vec<Past>> {
        Box::pin(async {
            let spot = !a.hub.markets.borrow().spot_by_symbol.is_empty();
            let kinds: Vec<MarketKind> = KINDS.into_iter().filter(|k| *k == MarketKind::Perp || (*k == MarketKind::Usdc && self.0.in_usdc.get()) || (*k == MarketKind::Spot && spot)).collect();
            let got = pooled(kinds.len(), KINDS.len(), |i| Box::pin(a.get("/api/v3/trade/history-orders", of(kinds[i]).with("limit", "100")))).await;
            a.keep(|l, ms| {
                let mut out = Vec::new();
                for (r, kind) in got.iter().zip(&kinds) {
                    let Ok(m) = read(r) else { continue };
                    for o in list(&m) {
                        let Some(on) = ms.symbol(at(o, "symbol").text(), *kind == MarketKind::Spot) else { continue };
                        let mut t = self.told(l.hedge, o, on);
                        t.past.order.oid = l.id_of(&t.id);
                        out.push(t.past);
                    }
                }
                out
            })
        })
    }

    fn funding<'a>(&'a self, a: &'a Account, since: f64) -> Soon<'a, Result<Vec<Paid>, String>> {
        Box::pin(async move {
            let from = print(most(since, a.now() - MONTH_MS));
            let kinds = if self.0.in_usdc.get() { &KINDS[..2] } else { &KINDS[..1] };
            let asks: Vec<Query> = kinds.iter().flat_map(|k| FUNDING.map(|t| of(*k).with("type", t).with("startTime", &from).with("limit", "100"))).collect();
            // One that does not come leaves the others.
            let lists = pooled(asks.len(), 4, |i| {
                let q = asks[i].clone();
                Box::pin(async move {
                    let (_, pages) = pages(a, "/api/v3/account/financial-records", q, 3).await;
                    let ms = a.hub.markets.borrow();
                    pages.iter().filter_map(|r| read(r).ok()).flat_map(|m| list(&m).iter().filter_map(|f| payment(&ms, f)).collect::<Vec<Paid>>()).collect::<Vec<Paid>>()
                })
            })
            .await;
            let mut out: Vec<Paid> = lists.into_iter().flatten().collect();
            tradoor_core::sort::insertion_sort_by(&mut out, |x, y| x.time > y.time);
            Ok(out)
        })
    }

    #[cfg(feature = "checks")]
    fn poke(&self, _a: &Account, what: &str, v: &Json) {
        match what {
            "set" => self.0.set.set(v.yes()),
            "toldAt" => self.0.told_at.set(v.num()),
            _ => {}
        }
    }
}
