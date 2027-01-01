// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! An account on OKX. Orders go over the account's own socket, or over REST
//! when it is not there within a moment, never both. TP / SL and stops are
//! orders of another kind there, over REST alone (`algos.rs`), and what happens
//! to them comes on a second socket.

use crate::cell::Cell;
use std::rc::Rc;

use super::algos::{algo_of, twin};
use super::words::{ending, key_refused, refusal, SPOT_MODE};
use crate::account::{Account, Desk};
use crate::figures::{fixed, least, most, or, print, round_to, some};
use crate::hub::Markets;
use crate::json::{at, num, Json, Query, Row};
use crate::kinds::{is_market_id, is_spot, Ask, Fill, Held, Holding, Legs, Market, Name, No, Order, Paid, Past, Ref, StopAsk, Tif, Told};
use crate::ledger::{dir_of, Ledger, Whole};
use crate::run::{all, pooled, Act, Method, Reply, Soon};
use crate::words::{says, HALTED};

/// Its lines: orders go on the first, which tells of the account; the second tells of TP / SL and stops.
const USER: usize = 0;
const ALGOS: usize = 1;

/// Orders in one request, and requests at once; TP / SL and stops cancelled in one.
const BATCH: usize = 20;
const AT_ONCE: usize = 3;
const ALGO_BATCH: usize = 10;
/// The rows of a page, and the most pages read of the open orders and of funding.
const PAGE: usize = 100;
const PAGES: usize = 10;
const PAID_PAGES: usize = 30;
const WEEK_MS: f64 = 7.0 * 86_400_000.0;

/// The account's mode.
#[derive(Clone, Copy, Default, PartialEq)]
pub enum Mode {
    #[default]
    Unread,
    Spot,
    Futures,
    /// Several coins' margin together.
    Multi,
    Portfolio,
}

impl Mode {
    fn read(s: &str) -> Mode {
        match s {
            "1" => Mode::Spot,
            "2" => Mode::Futures,
            "3" => Mode::Multi,
            "4" => Mode::Portfolio,
            _ => Mode::Unread,
        }
    }
}

#[derive(Default)]
struct State {
    mode: Cell<Mode>,
}

#[derive(Clone, Default)]
pub struct OkxDesk(Rc<State>);

/// An answer as it came; what it says is read from it.
pub struct Got(Reply);

/// Refused whole, or item by item.
pub struct Said<'a> {
    pub no: No,
    data: Vec<Json<'a>>,
    each: Vec<No>,
}

impl Got {
    fn none(no: &str) -> Got {
        Got(Reply { ok: false, status: 0, text: no.into() })
    }

    fn read(&self) -> Said<'_> {
        let Reply { ok, status, text } = &self.0;
        let none = |no: String| Said { no: Some(no), data: Vec::new(), each: Vec::new() };
        if !ok {
            return none(text.clone());
        }
        let Some(m) = Json::read(text) else { return none(format!("OKX answered {status}")) };
        let data = at(&m, "data").list().to_vec();
        let one = |d: &Json| match at(d, "sCode").text() {
            "" | "0" => None,
            code => Some(refusal(code, at(d, "sMsg").text())),
        };
        let each: Vec<No> = data.iter().map(one).collect();
        let code = at(&m, "code").text();
        let own = each.iter().flatten().next().cloned();
        Said { no: if code == "0" { own } else { own.or_else(|| Some(refusal(code, at(&m, "msg").text()))) }, data, each }
    }

    pub fn no(&self) -> No {
        self.read().no
    }
}

impl Said<'_> {
    /// What it says of its `n`th, of many asked for in one.
    fn of(&self, n: usize) -> No {
        if self.each.is_empty() { self.no.clone() } else { self.each.get(n).cloned().flatten() }
    }
}

/// An order request: the name of each on the socket, and its path.
#[derive(Clone, Copy, PartialEq)]
enum Op {
    Place,
    PlaceMany,
    Amend,
    CancelMany,
}

impl Op {
    fn at(self) -> (&'static str, &'static str) {
        match self {
            Op::Place => ("order", "/api/v5/trade/order"),
            Op::PlaceMany => ("batch-orders", "/api/v5/trade/batch-orders"),
            Op::Amend => ("amend-order", "/api/v5/trade/amend-order"),
            Op::CancelMany => ("batch-cancel-orders", "/api/v5/trade/cancel-batch-orders"),
        }
    }

    fn many(self) -> bool {
        matches!(self, Op::PlaceMany | Op::CancelMany)
    }
}

pub fn row() -> Row {
    Row::default()
}

fn query() -> Query {
    Query::default()
}

/// Many as one text.
pub fn list(rows: impl Iterator<Item = Row>) -> String {
    format!("[{}]", rows.map(Row::end).collect::<Vec<_>>().join(","))
}

fn margin_word(cross: bool) -> &'static str {
    if cross { "cross" } else { "isolated" }
}

fn tif_in(tif: Tif) -> &'static str {
    match tif {
        Tif::Gtc => "limit",
        Tif::Alo => "post_only",
        Tif::Ioc => "ioc",
    }
}

fn tif_out(kind: &str) -> Option<Tif> {
    Some(match kind {
        "limit" => Tif::Gtc,
        "post_only" => Tif::Alo,
        "ioc" | "fok" | "optimal_limit_ioc" => Tif::Ioc,
        _ => return None,
    })
}

async fn get(a: &Account, path: &'static str, query: Query) -> Got {
    Got(a.get(path, query).await)
}

pub async fn post(a: &Account, path: &'static str, body: String) -> Got {
    Got(a.rest(Method::Post, path, query(), body).await)
}

/// One order request: over the socket, or over REST when it is not there in time. The first names a market by its
/// number, the second by its name. `halts`, of one that opens something: how often the kill switch was pressed as it
/// was asked for; pressed again since, it does not go.
async fn order(a: &Account, op: Op, rows: &[(Rc<Market>, Row)], halts: Option<u32>) -> Got {
    let (name, path) = op.at();
    let ready = a.ready(USER).await;
    if a.halted(halts) {
        return Got::none(HALTED);
    }
    let rows = rows.iter().map(|(m, r)| if ready { row().num("instIdCode", m.number.into()) } else { row().text("instId", &m.symbol) }.with(r.clone()));
    if ready {
        return Got(a.asked(USER, name.into(), list(rows)).await);
    }
    let body = if op.many() { list(rows) } else { rows.map(Row::end).collect() };
    post(a, path, body).await
}

/// Many of one request: each one's refusal, or none.
async fn many(a: &Account, op: Op, rows: &[(Rc<Market>, Row)], halts: Option<u32>) -> Vec<No> {
    let parts: Vec<_> = rows.chunks(BATCH).collect();
    let one = |i: usize| -> Soon<'_, Vec<No>> {
        let part = parts[i];
        Box::pin(async move {
            let got = order(a, op, part, halts).await;
            let r = got.read();
            (0..part.len()).map(|n| r.of(n)).collect()
        })
    };
    pooled(parts.len(), AT_ONCE, one).await.concat()
}

/// An order there, by the best name there is for it.
fn named(r: &Ref) -> Row {
    match (&r.id, &r.cid) {
        (Some(id), _) => row().text("ordId", id),
        (None, cid) => row().text("clOrdId", cid.as_deref().unwrap_or("")),
    }
}

/// A market by its name there, a swap's or a spot pair's.
pub fn market<'a>(ms: &'a Markets, o: &Json) -> Option<&'a Rc<Market>> {
    let symbol = at(o, "instId").text();
    ms.symbol(symbol, true).or_else(|| ms.symbol(symbol, false))
}

/// Contracts as coins.
pub fn coins(m: &Market, contracts: f64) -> f64 {
    round_to(contracts * m.grid.lot, m.grid.sz_decimals)
}

pub fn closes(o: &Json) -> bool {
    let only = at(o, "reduceOnly");
    only.yes() || only.text() == "true" || matches!((at(o, "posSide").text(), at(o, "side").text()), ("long", "sell") | ("short", "buy"))
}

/// An order as OKX tells of it.
fn told(ms: &Markets, o: &Json) -> Option<Told> {
    let m = market(ms, o)?;
    let text = |k: &str| at(o, k).text();
    let (state, kind, filled) = (text("state"), text("ordType"), num(o, "accFillSz"));
    let open = matches!(state, "live" | "partially_filled");
    let cloid = Some(text("clOrdId")).filter(|c| !c.is_empty());
    let market = matches!(kind, "market" | "optimal_limit_ioc") || cloid.is_some_and(is_market_id);
    // A market buy on spot may be sized in USDT: what it bought is all there is to say of it.
    let size = if m.spot() && text("tgtCcy") == "quote_ccy" { filled } else { num(o, "sz") };
    let coins = |contracts: f64| most(0.0, coins(m, contracts));
    let order = Order {
        coin: m.coin.clone(),
        oid: 0,
        cloid: cloid.map(Into::into),
        buy: text("side") == "buy",
        price: if market { 0.0 } else { num(o, "px") },
        size: coins(size - filled),
        whole: coins(size),
        kind: if market { "Market" } else { "Limit" },
        trigger: None,
        condition: String::new(),
        reduce_only: !m.spot() && closes(o),
        of_position: false,
        tif: if market { None } else { tif_out(kind) },
        time: num(o, "cTime"),
    };
    let status = if state == "filled" || open { state } else { "canceled" };
    let why = if open || state == "filled" { None } else { ending(text("cancelSource")).map(Into::into) };
    Some(Told { id: text("ordId").into(), open, past: Past { order, status: status.into(), at: num(o, "uTime") }, why, avg: num(o, "avgPx") })
}

fn fill(l: &Ledger, ms: &Markets, f: &Json) -> Option<Fill> {
    let m = market(ms, f)?;
    let text = |k: &str| at(f, k).text();
    if text("tradeId").is_empty() {
        return None;
    }
    // An order's own message has this fill's, and the whole order's beside it; the list of fills has the one.
    let own = |k: &'static str, other: &'static str| if *at(f, k) == Json::Null { other } else { k };
    let (buy, price, made) = (text("side") == "buy", num(f, "fillPx"), num(f, "fillPnl"));
    let closing = match text("posSide") {
        "long" => Some(!buy),
        "short" => Some(buy),
        _ => (text("reduceOnly") == "true" || some(made)).then_some(true),
    };
    Some(Fill {
        coin: m.coin.clone(),
        price,
        size: coins(m, num(f, "fillSz")),
        buy,
        time: or(num(f, "fillTime"), num(f, "ts")),
        dir: dir_of(&m.coin, buy, closing),
        pnl: if m.spot() { 0.0 } else { made },
        // OKX's fee is below zero when paid.
        fee: -num(f, own("fillFee", "fee")) * l.usd_of(ms, text(own("fillFeeCcy", "feeCcy")), &m.coin, price),
        oid: 0,
        tid: 0,
        xid: format!("{}:{}", m.symbol, text("tradeId")).into(),
        crossed: text("execType") != "M",
        cloid: Some(text("clOrdId")).filter(|c| !c.is_empty()).map(Into::into),
        order: text("ordId").into(),
    })
}

/// One funding payment of OKX's bills: taken above zero, paid below. It gives no rate.
fn payment(ms: &Markets, f: &Json) -> Option<Paid> {
    let m = ms.symbol(at(f, "instId").text(), false)?;
    // An isolated position's is taken from its own margin, not the account's balance.
    let amount = or(num(f, "balChg"), or(num(f, "posBalChg"), num(f, "pnl")));
    (at(f, "type").text() == "8" && some(amount)).then(|| Paid { coin: m.coin.clone(), time: num(f, "ts"), amount, rate: f64::NAN, size: round_to(num(f, "sz") * m.grid.lot, 10) })
}

fn held(l: &mut Ledger, ms: &Markets, x: &Json) -> Option<(Name, Held)> {
    let m = ms.symbol(at(x, "instId").text(), false)?;
    let text = |k: &str| at(x, k).text();
    let way = text("posSide");
    let size = coins(m, num(x, "pos") * if way == "short" { -1.0 } else { 1.0 });
    let cross = text("mgnMode") != "isolated";
    let (margin, pnl, leverage, worth) = (num(x, if cross { "imr" } else { "margin" }), num(x, "upl"), num(x, "lever"), num(x, "notionalUsd"));
    if some(size) && some(leverage) {
        l.set_up.set(&m.symbol, (leverage, cross));
    }
    let id = text("posId");
    let key = if id.is_empty() { format!("{}:{}:{way}", m.symbol, text("mgnMode")).into() } else { id.into() };
    let there = |v: f64| Some(v).filter(|v| some(*v) && v.is_finite());
    let p = Held {
        coin: m.coin.clone(),
        size,
        entry: num(x, "avgPx"),
        value: or(size.abs() * num(x, "markPx"), worth),
        pnl,
        roe: if margin > 0.0 { pnl / margin } else { num(x, "uplRatio") },
        liquidation: there(num(x, "liqPx")),
        leverage,
        cross,
        margin,
        funding: num(x, "fundingFee"),
        maint: there(num(x, "mmr") / worth),
        ratio: there(num(x, "mgnRatio")),
    };
    Some((key, p))
}

fn figures(l: &mut Ledger, ms: &Markets, w: &Json, whole: Option<u64>) {
    if whole.is_some_and(|asked| l.newer("wallet", asked)) {
        return;
    }
    let owns = at(w, "details").list();
    let usdt = owns.iter().find(|c| at(c, "ccy").text() == "USDT");
    if whole.is_some() || usdt.is_some() || !at(w, "availEq").text().is_empty() {
        let margin = or(num(w, "imr"), owns.iter().fold(0.0, |s, c| s + num(c, "imr")));
        let free = usdt.map_or(0.0, |u| or(num(u, "availEq"), num(u, "availBal")));
        l.balance(ms, num(w, "totalEq"), margin, or(num(w, "availEq"), free), None);
    }
    let own = owns.iter().map(|c| {
        let (amount, equity) = (num(c, "cashBal"), num(c, "eq"));
        // OKX's worth is of the equity, a position's PnL in it: the coins' own share here.
        Holding { asset: at(c, "ccy").text().into(), amount, available: least(amount, num(c, "availBal")), value: if some(equity) { num(c, "eqUsd") * amount / equity } else { 0.0 } }
    });
    l.own(ms, own.collect(), whole);
}

impl OkxDesk {
    // ---- the account, read ----

    pub fn mode(&self) -> Mode {
        self.0.mode.get()
    }

    async fn read_figures(&self, a: &Account) -> No {
        let asked = a.keep(|l, _| l.asking());
        let works: Vec<Soon<Got>> = vec![Box::pin(get(a, "/api/v5/account/balance", query())), Box::pin(get(a, "/api/v5/account/positions", query().with("instType", "SWAP")))];
        let got = all(works).await;
        let (b, p) = (got[0].read(), got[1].read());
        a.keep(|l, ms| {
            if p.no.is_none() {
                let list = p.data.iter().filter_map(|x| held(l, ms, x)).collect();
                l.hold(ms, list, Some(asked));
            }
            if let Some(w) = b.data.first().filter(|_| b.no.is_none()) {
                figures(l, ms, w, Some(asked));
            }
        });
        p.no.or(b.no)
    }

    /// Every open order, a page at a time, or why not.
    async fn read_open(&self, a: &Account) -> (No, Vec<Told>) {
        let (mut out, mut after) = (Vec::new(), String::new());
        for _ in 0..PAGES {
            let got = get(a, "/api/v5/trade/orders-pending", query().with("limit", &PAGE.to_string()).with("after", &after)).await;
            let r = got.read();
            if r.no.is_some() {
                return (r.no, out);
            }
            out.extend(r.data.iter().filter_map(|o| told(&a.hub.markets.borrow(), o)));
            if r.data.len() < PAGE {
                break;
            }
            after = r.data.last().map_or("", |o| at(o, "ordId").text()).into();
        }
        (None, out)
    }

    async fn read_fills(&self, a: &Account) {
        let got = get(a, "/api/v5/trade/fills", query().with("limit", &PAGE.to_string())).await;
        let r = got.read();
        if r.no.is_some() {
            return a.unread();
        }
        a.keep(|l, ms| {
            let list = r.data.iter().rev().filter_map(|f| fill(l, ms, f)).collect();
            l.filled(list);
        });
    }

    // ---- orders ----

    /// Cross or isolated for an order: its position's, else the coin's as it was set.
    fn margin_of(&self, l: &Ledger, m: &Market) -> &'static str {
        if m.spot() {
            return if matches!(self.mode(), Mode::Multi | Mode::Portfolio) { "cross" } else { "cash" };
        }
        let set = || l.set_up.get(&m.symbol).is_none_or(|s| s.1);
        margin_word(l.positions.values().find(|p| p.coin == m.coin).map_or_else(set, |p| p.cross))
    }

    /// What every order says of its side: hedge mode names the position, one-way mode says what only reduces.
    pub fn side(&self, a: &Account, m: &Market, buy: bool, reduce: bool) -> Row {
        let l = a.ledger.borrow();
        let row = row().text("tdMode", self.margin_of(&l, m)).text("side", if buy { "buy" } else { "sell" });
        match (m.spot(), l.hedge) {
            (true, _) => row,
            (_, true) => row.text("posSide", if buy != reduce { "long" } else { "short" }),
            (_, false) if reduce => row.yes("reduceOnly", true),
            _ => row,
        }
    }

    /// With a stream down, the lists say what became of it.
    pub fn see(&self, a: &Account) {
        if !self.streaming(a) {
            a.snapshot();
        }
    }

    /// Spot mode trades no perpetual.
    pub fn shut(&self, m: &Market) -> No {
        (self.mode() == Mode::Spot && !m.spot()).then(|| SPOT_MODE.into())
    }

    async fn drop_each(&self, a: &Account, refs: &[Ref]) -> Vec<No> {
        let mut out: Vec<No> = vec![None; refs.len()];
        let algo = |i: usize| refs[i].id.as_deref().and_then(algo_of);
        let (algos, orders): (Vec<usize>, Vec<usize>) = (0..refs.len()).partition(|&i| algo(i).is_some());
        if !orders.is_empty() {
            let rows: Vec<_> = orders.iter().map(|&i| (refs[i].m.clone(), named(&refs[i]))).collect();
            let no = many(a, Op::CancelMany, &rows, None).await;
            orders.iter().zip(no).for_each(|(&i, no)| out[i] = no);
        }
        // A leg whose twin stays is taken off its order; else the order goes, once for both.
        let stays = |i: usize| {
            let other = refs[i].id.as_deref().and_then(twin);
            other.is_some_and(|t| a.ledger.borrow().open.has(&t) && !refs.iter().any(|r| r.id.as_deref() == Some(&t)))
        };
        let (alone, whole): (Vec<usize>, Vec<usize>) = algos.into_iter().partition(|&i| stays(i));
        let off = |n: usize| -> Soon<'_, No> {
            let r = &refs[alone[n]];
            Box::pin(async move {
                let (id, part) = r.id.as_deref().and_then(algo_of)?;
                self.change(a, &r.m, id, part.none()).await
            })
        };
        let no = pooled(alone.len(), 5, off).await;
        alone.iter().zip(no).for_each(|(&i, no)| out[i] = no);
        let mut gone: Vec<(&str, Vec<usize>)> = Vec::new();
        for (i, id) in whole.into_iter().filter_map(|i| Some((i, algo(i)?.0))) {
            match gone.iter_mut().find(|g| g.0 == id) {
                Some(g) => g.1.push(i),
                None => gone.push((id, vec![i])),
            }
        }
        for part in gone.chunks(ALGO_BATCH) {
            let rows = part.iter().map(|(id, at)| row().text("instId", &refs[at[0]].m.symbol).text("algoId", id));
            let got = post(a, "/api/v5/trade/cancel-algos", list(rows)).await;
            let r = got.read();
            for (n, (_, at)) in part.iter().enumerate() {
                at.iter().for_each(|&i| out[i] = r.of(n));
            }
        }
        self.see(a);
        out
    }
}

impl Desk for OkxDesk {
    fn streaming(&self, a: &Account) -> bool {
        a.line(USER) && a.line(ALGOS)
    }

    fn up(&self, a: &Account, line: usize) {
        a.down_every.set(1);
        a.up_at.set(a.now());
        let args = if line == USER {
            r#"{"channel":"account"},{"channel":"positions","instType":"SWAP"},{"channel":"orders","instType":"SWAP"},{"channel":"orders","instType":"SPOT"}"#
        } else {
            r#"{"channel":"orders-algo","instType":"SWAP"},{"channel":"orders-algo","instType":"SPOT"}"#
        };
        a.hub.run.act(Act::Tell { account: a.id.clone(), line, text: format!(r#"{{"op":"subscribe","args":[{args}]}}"#) });
        a.snapshot();
    }

    fn down(&self, a: &Account, line: usize, why: &str, first: bool) {
        if line == USER {
            a.down_every.set(if key_refused(why) { 12 } else { 1 });
            if first {
                a.complain(why, f64::INFINITY);
            }
            a.snapshot();
        }
    }

    fn heard(&self, a: &Account, _line: usize, m: &Json) {
        let list = at(m, "data").list();
        match at(at(m, "arg"), "channel").text() {
            "account" => {
                if let Some(w) = list.first() {
                    a.keep(|l, ms| figures(l, ms, w, None));
                }
            }
            "positions" => a.keep(|l, ms| {
                let held = list.iter().filter_map(|x| held(l, ms, x)).collect();
                l.hold(ms, held, None);
            }),
            "orders" => {
                a.keep(|l, ms| {
                    let fills = list.iter().filter(|o| num(o, "fillSz") > 0.0).filter_map(|o| fill(l, ms, o)).collect();
                    l.filled(fills);
                    l.tell(list.iter().filter_map(|o| told(ms, o)).collect(), None);
                });
                if list.iter().any(|o| at(o, "state").text() != "live") {
                    a.refresh();
                }
            }
            "orders-algo" => a.keep(|l, ms| {
                let told = list.iter().flat_map(|o| self.told_algo(l, ms, o)).collect();
                l.tell(told, None);
            }),
            _ => {}
        }
    }

    // ---- read ----

    fn read_account<'a>(&'a self, a: &'a Account) -> Soon<'a, bool> {
        Box::pin(async { self.read_figures(a).await.is_none() })
    }

    fn read_all<'a>(&'a self, a: &'a Account) -> Soon<'a, bool> {
        Box::pin(async move {
            let asked = a.keep(|l, _| l.asking());
            let got = get(a, "/api/v5/account/config", query()).await;
            let conf = got.read();
            if let Some(no) = &conf.no {
                a.complain(no, f64::INFINITY);
            } else if let Some(c) = conf.data.first() {
                self.0.mode.set(Mode::read(at(c, "acctLv").text()));
                a.keep(|l, _| l.set_hedge(at(c, "posMode").text() == "long_short_mode"));
                if self.mode() == Mode::Spot {
                    a.complain(SPOT_MODE, f64::INFINITY);
                }
            }
            // The refusal of one, the orders of the book, and the answers with TP / SL and stops.
            type Part = (No, Vec<Told>, Option<Got>);
            let algos = |kind: &'static str| -> Soon<'_, Part> { Box::pin(async move { (None, Vec::new(), Some(get(a, "/api/v5/trade/orders-algo-pending", query().with("ordType", kind)).await)) }) };
            let works: Vec<Soon<Part>> = vec![
                Box::pin(async { (self.read_figures(a).await, Vec::new(), None) }),
                Box::pin(async {
                    let (no, list) = self.read_open(a).await;
                    (no, list, None)
                }),
                algos("conditional,oco"),
                algos("trigger"),
                algos("move_order_stop"),
            ];
            let mut parts = all(works).await;
            let orders = std::mem::take(&mut parts[1].1);
            let waits: Vec<Said> = parts.iter().filter_map(|p| p.2.as_ref()).map(Got::read).collect();
            let waits_read = waits.iter().all(|r| r.no.is_none());
            let why = parts.iter().map(|p| &p.0).chain(waits.iter().map(|r| &r.no)).flatten().next().cloned();
            if let Some(why) = &why {
                a.complain(why, f64::INFINITY);
            }
            a.keep(|l, ms| {
                if parts[1].0.is_none() {
                    let spot = !ms.spot_by_symbol.is_empty();
                    l.tell(orders, Some(Whole { of: &|o| o.trigger.is_none() && (spot || !is_spot(&o.coin)), asked }));
                    l.spot_known = spot && waits_read;
                }
                if waits_read {
                    let list = waits.iter().flat_map(|r| &r.data).flat_map(|o| self.told_algo(l, ms, o)).collect();
                    l.tell(list, Some(Whole { of: &|o| o.trigger.is_some(), asked }));
                }
            });
            let me = self.clone();
            a.go(|a| async move { me.read_fills(&a).await });
            why.is_none()
        })
    }

    /// A coin's leverage with no position open.
    fn read_set_up(&self, a: &Account, m: Rc<Market>) {
        a.go(|a| async move {
            let cross = a.ledger.borrow().set_up.get(&m.symbol).is_none_or(|s| s.1);
            let got = get(&a, "/api/v5/account/leverage-info", query().with("instId", &m.symbol).with("mgnMode", margin_word(cross))).await;
            let r = got.read();
            let Some(x) = r.data.first().filter(|_| r.no.is_none()) else { return };
            a.keep(|l, ms| {
                l.set_to(&m, num(x, "lever"), cross);
                l.room(ms, true);
            });
            a.changed();
        });
    }

    // ---- orders ----

    fn send<'a>(&'a self, a: &'a Account, asks: &'a [Ask]) -> Soon<'a, Vec<No>> {
        Box::pin(async move {
            if let Some(no) = self.shut(&asks[0].m) {
                return vec![Some(no); asks.len()];
            }
            let halts = a.opening(asks.iter().any(|k| !k.reduce_only));
            let one = |k: &Ask| {
                let g = &k.m.grid;
                let r = self.side(a, &k.m, k.buy, k.reduce_only).text("ordType", tif_in(k.tif)).text("sz", &g.qty(k.size)).text("px", &g.px(k.price)).text("clOrdId", &k.id);
                // At the market, a price past OKX's band is brought to its edge; a limit's own price is never changed.
                let r = if k.market { r.text("pxAmendType", "1") } else { r };
                let r = match self.legs(&k.m, Some(k.tp).filter(|v| some(*v)), Some(k.sl).filter(|v| some(*v))) {
                    Some(legs) => r.raw("attachAlgoOrds", &list([row().text("attachAlgoClOrdId", &a.client_id(false)).with(legs)].into_iter())),
                    None => r,
                };
                (k.m.clone(), r)
            };
            let rows: Vec<_> = asks.iter().map(one).collect();
            let no = if rows.len() == 1 { vec![order(a, Op::Place, &rows, halts).await.no()] } else { many(a, Op::PlaceMany, &rows, halts).await };
            self.see(a);
            no
        })
    }

    fn send_stop<'a>(&'a self, a: &'a Account, k: StopAsk) -> Soon<'a, No> {
        Box::pin(self.stop(a, k))
    }

    fn amend<'a>(&'a self, a: &'a Account, r: Ref, price: f64, _size: f64, _buy: bool) -> Soon<'a, No> {
        Box::pin(async move {
            let set = named(&r).text("newPx", &r.m.grid.px(price));
            order(a, Op::Amend, &[(r.m, set)], None).await.no()
        })
    }

    fn take_off<'a>(&'a self, a: &'a Account, refs: &'a [Ref]) -> Soon<'a, Vec<No>> {
        Box::pin(self.drop_each(a, refs))
    }

    fn move_trigger<'a>(&'a self, a: &'a Account, r: Ref, trigger: f64) -> Soon<'a, No> {
        Box::pin(self.move_algo(a, r, trigger))
    }

    fn set_exits<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, tp: Option<f64>, sl: Option<f64>, there: Legs) -> Soon<'a, No> {
        Box::pin(self.exits(a, m, p, tp, sl, there))
    }

    fn add_exit<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, tp: bool, at: f64, size: f64) -> Soon<'a, No> {
        Box::pin(self.part(a, m, p, tp, at, size))
    }

    fn set_leverage<'a>(&'a self, a: &'a Account, m: Rc<Market>, leverage: f64, cross: bool) -> Soon<'a, No> {
        Box::pin(async move {
            if let Some(no) = self.shut(&m) {
                return Some(no);
            }
            let (held, hedge) = {
                let l = a.ledger.borrow();
                (l.positions.values().find(|p| p.coin == m.coin).map(|p| p.cross), l.hedge)
            };
            if let Some(is) = held.filter(|is| *is != cross) {
                return Some(format!("The {} position is {}: OKX changes that only once it is closed", m.coin, margin_word(is)));
            }
            // Isolated in hedge mode, the long and the short each have their own.
            let sides: &[&str] = if !cross && hedge { &["long", "short"] } else { &[""] };
            for side in sides {
                let set = row().text("instId", &m.symbol).text("lever", &print(leverage)).text("mgnMode", margin_word(cross));
                let set = if side.is_empty() { set } else { set.text("posSide", side) };
                if let Some(no) = post(a, "/api/v5/account/set-leverage", set.end()).await.no() {
                    return Some(no);
                }
            }
            None
        })
    }

    fn add_margin<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, usd: f64) -> Soon<'a, No> {
        Box::pin(async move {
            let side = if !a.ledger.borrow().hedge { "net" } else if p.size < 0.0 { "short" } else { "long" };
            post(a, "/api/v5/account/position/margin-balance", row().text("instId", &m.symbol).text("posSide", side).text("type", "add").text("amt", &fixed(usd, 2)).end()).await.no()
        })
    }

    fn wrong_mode(&self, no: &str) -> bool {
        says(no, &["posSide"])
    }

    // ---- what is over ----

    fn look_up<'a>(&'a self, a: &'a Account, m: Rc<Market>, cid: Name) -> Soon<'a, Result<Option<Told>, String>> {
        Box::pin(async move {
            let got = get(a, "/api/v5/trade/order", query().with("instId", &m.symbol).with("clOrdId", &cid)).await;
            let r = got.read();
            match r.no {
                Some(no) => Err(no),
                None => Ok(r.data.first().and_then(|o| told(&a.hub.markets.borrow(), o))),
            }
        })
    }

    fn past<'a>(&'a self, a: &'a Account) -> Soon<'a, Vec<Past>> {
        Box::pin(async {
            let of = |kind: &'static str| -> Soon<'_, Got> { Box::pin(get(a, "/api/v5/trade/orders-history", query().with("instType", kind).with("limit", &PAGE.to_string()))) };
            let got = all(vec![of("SWAP"), of("SPOT")]).await;
            a.keep(|l, ms| {
                let mut out = Vec::new();
                for r in got.iter().map(Got::read) {
                    for mut t in r.data.iter().filter_map(|o| told(ms, o)).filter(|t| !t.open) {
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
            // A week is one list, three months another; a page at a time, back from the newest.
            let path = if a.now() - since > WEEK_MS { "/api/v5/account/bills-archive" } else { "/api/v5/account/bills" };
            let (mut out, mut after) = (Vec::new(), String::new());
            for _ in 0..PAID_PAGES {
                let got = get(a, path, query().with("instType", "SWAP").with("type", "8").with("limit", &PAGE.to_string()).with("after", &after)).await;
                let r = got.read();
                if let Some(no) = r.no {
                    return Err(no);
                }
                out.extend(r.data.iter().filter(|f| num(f, "ts") >= since).filter_map(|f| payment(&a.hub.markets.borrow(), f)));
                let Some(last) = r.data.last().filter(|f| r.data.len() >= PAGE && num(f, "ts") >= since) else { break };
                after = at(last, "billId").text().into();
            }
            Ok(out)
        })
    }

    #[cfg(feature = "checks")]
    fn poke(&self, _a: &Account, what: &str, v: &Json) {
        if what == "level" {
            self.0.mode.set(Mode::read(v.text()));
        }
    }
}
