// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! An account's perpetuals on Binance. TP / SL and stops are its algo orders,
//! apart from the others; what happens to the account comes on a stream of its
//! own, opened with a key for it alone, which the host asks for and keeps.

use crate::cell::{Cell, RefCell};
use std::rc::Rc;

use super::api::{done, get, is_open, order, side, status_of, tif_in, tif_out, Got, Op, Params, Said, SPOT, USER};
use super::spot::Wallet;
use super::words::{expired, KEY, MARGIN_LOW, MODE, MOVED_ACROSS, NO_ENTRY_EXITS, NO_ORDER, SO, SPOT_KEY, TAKEN};
use crate::account::{Account, Desk};
use crate::apart::last;
use crate::figures::{fixed, most, or, print, round, some};
use crate::hub::Markets;
use crate::json::{at, num, Json, Query};
use crate::kinds::{is_market_id, is_spot, waits, Ask, Fill, Held, Leg, Legs, Market, Name, No, Order, Paid, Past, Ref, Request, StopAsk, Told};
use crate::ledger::{dir_of, left, Ledger, Want, Whole};
use crate::limits::Kind;
use crate::map::Set;
use crate::run::{all, pooled, Act, Method, Soon};
use crate::words::key_refused;

/// Requests at once: Binance takes 300 orders in 10 s, one by one.
pub const AT_ONCE: usize = 10;
/// A stop that guards a position waits by the mark price, one that opens a position by the last.
const MARK: &str = "MARK_PRICE";
const LAST: &str = "CONTRACT_PRICE";
const TRAILING: &str = "Trailing Stop";
const DAY_MS: f64 = 86_400_000.0;

#[derive(Default)]
pub struct State {
    /// The coins ordered or filled since the page opened: Binance lists fills and past orders one coin at a time.
    touched: RefCell<Set>,
    /// Each coin's highest leverage was asked for; and which coins were traded this past week.
    leverages: Cell<bool>,
    week: Cell<bool>,
    /// Every asset counts towards one margin; none until Binance has said. If not, its totals are of USDT alone.
    multi: Cell<Option<bool>>,
    pub wallet: Wallet,
}

#[derive(Clone, Default)]
pub struct BinanceDesk(pub Rc<State>);

/// An order by what its stream and its list both say of it.
struct Seen<'a> {
    symbol: &'a str,
    id: &'a str,
    cid: &'a str,
    buy: bool,
    /// The side it is of, where long and short are held apart.
    side: &'a str,
    kind: &'a str,
    tif: &'a str,
    size: f64,
    filled: f64,
    price: f64,
    reduce: bool,
    status: &'a str,
    made: f64,
    at: f64,
}

/// The same of a stop or a TP / SL.
struct Algo<'a> {
    symbol: &'a str,
    id: &'a str,
    cid: &'a str,
    buy: bool,
    side: &'a str,
    kind: &'a str,
    size: f64,
    price: f64,
    trigger: f64,
    /// For all of a position, whatever its size is by then.
    whole: bool,
    reduce: bool,
    status: &'a str,
    at: f64,
    why: &'a str,
}

/// A fill, as the stream or the list has it.
struct Trade<'a> {
    symbol: &'a str,
    id: &'a str,
    order: &'a str,
    cid: &'a str,
    buy: bool,
    side: &'a str,
    price: f64,
    size: f64,
    pnl: f64,
    fee: f64,
    asset: &'a str,
    time: f64,
    maker: bool,
    reduce: bool,
}

fn listed<'a>(o: &'a Json) -> Seen<'a> {
    let text = |k: &str| at(o, k).text();
    Seen { symbol: text("symbol"), id: text("orderId"), cid: text("clientOrderId"), buy: text("side") == "BUY", side: text("positionSide"), kind: text("type"), tif: text("timeInForce"), size: num(o, "origQty"), filled: num(o, "executedQty"), price: num(o, "price"), reduce: at(o, "reduceOnly").yes(), status: text("status"), made: num(o, "time"), at: num(o, "updateTime") }
}

fn algo_listed<'a>(o: &'a Json) -> Algo<'a> {
    let text = |k: &str| at(o, k).text();
    Algo { symbol: text("symbol"), id: text("algoId"), cid: text("clientAlgoId"), buy: text("side") == "BUY", side: text("positionSide"), kind: text("orderType"), size: num(o, "quantity"), price: num(o, "price"), trigger: num(o, "triggerPrice"), whole: at(o, "closePosition").yes(), reduce: at(o, "reduceOnly").yes(), status: text("algoStatus"), at: or(num(o, "updateTime"), num(o, "createTime")), why: "" }
}

/// It only takes from a position: said to, or on the other side of the one it is of.
fn closes(reduce: bool, side: &str, buy: bool) -> bool {
    reduce || (side == "LONG" && !buy) || (side == "SHORT" && buy)
}

/// A position's size, signed.
fn sized(side: &str, size: f64) -> f64 {
    match side {
        "SHORT" => -size.abs(),
        "LONG" => size.abs(),
        _ => size,
    }
}

/// Binance's name for a stop's kind, and in words.
const KINDS: [(&str, &str); 5] = [("STOP_MARKET", "Stop Market"), ("STOP", "Stop Limit"), ("TAKE_PROFIT_MARKET", "Take Profit Market"), ("TAKE_PROFIT", "Take Profit Limit"), ("TRAILING_STOP_MARKET", TRAILING)];

fn kind_in(tp: bool, limit: bool) -> &'static str {
    KINDS[usize::from(tp) * 2 + usize::from(limit)].0
}

fn told(l: &Ledger, ms: &Markets, o: &Seen) -> Option<Told> {
    let m = ms.symbol(o.symbol, false)?;
    let market = o.kind == "MARKET" || is_market_id(o.cid);
    let order = Order {
        coin: m.coin.clone(),
        oid: 0,
        cloid: Some(o.cid.into()),
        buy: o.buy,
        price: if market { 0.0 } else { o.price },
        size: left(o.size, o.filled, m.grid.sz_decimals),
        whole: o.size,
        kind: if market { "Market" } else { "Limit" },
        trigger: None,
        condition: String::new(),
        reduce_only: closes(o.reduce, o.side, o.buy),
        of_position: false,
        tif: if market { None } else { tif_out(o.tif) },
        time: or(or(o.made, l.open.get(o.id).map_or(0.0, |was| was.time)), o.at),
    };
    Some(Told { id: o.id.into(), open: is_open(o.status), past: Past { order, status: status_of(o.status), at: o.at }, why: None, avg: 0.0 })
}

fn algo_told(l: &Ledger, ms: &Markets, o: &Algo) -> Option<Told> {
    let m = ms.symbol(o.symbol, false)?;
    let id: Name = format!("t{}", o.id).into();
    let order = Order {
        coin: m.coin.clone(),
        oid: 0,
        cloid: Some(o.cid.into()),
        buy: o.buy,
        price: o.price,
        size: o.size,
        whole: o.size,
        kind: KINDS.iter().find(|k| k.0 == o.kind).unwrap_or(&KINDS[0]).1,
        trigger: Some(o.trigger),
        condition: waits(o.kind.starts_with("TAKE_PROFIT") != o.buy, o.trigger),
        reduce_only: o.whole || closes(o.reduce, o.side, o.buy),
        of_position: o.whole,
        tif: None,
        time: or(l.open.get(&id).map_or(0.0, |was| was.time), o.at),
    };
    let status = if o.status.starts_with("TRIGGER") || o.status.starts_with("FINISH") { "triggered".into() } else { status_of(o.status) };
    let why = (o.status == "REJECTED").then(|| if o.why.is_empty() { "it could not be placed when its trigger was reached".into() } else { o.why.into() });
    Some(Told { id, open: o.status == "NEW", past: Past { order, status, at: o.at }, why, avg: 0.0 })
}

impl Trade<'_> {
    fn fill(&self, l: &Ledger, ms: &Markets) -> Option<Fill> {
        let m = ms.symbol(self.symbol, false)?;
        let closing = match self.side {
            "LONG" => Some(!self.buy),
            "SHORT" => Some(self.buy),
            // Of the account's one position in a coin, Binance says it only by what the fill made.
            _ if self.reduce || some(self.pnl) => Some(true),
            _ => l.hedge.then_some(false),
        };
        Some(Fill {
            coin: m.coin.clone(),
            price: self.price,
            size: self.size,
            buy: self.buy,
            time: self.time,
            dir: dir_of(&m.coin, self.buy, closing),
            pnl: self.pnl,
            fee: self.fee * l.usd_of(ms, self.asset, &m.coin, self.price),
            oid: 0,
            tid: 0,
            xid: format!("{}:{}", m.symbol, self.id).into(),
            crossed: !self.maker,
            cloid: Some(self.cid).filter(|c| !c.is_empty()).map(Into::into),
            order: self.order.into(),
        })
    }
}

/// One funding payment of Binance's income list: taken above zero, paid below. It says neither the rate nor the size.
fn payment(ms: &Markets, f: &Json) -> Option<Paid> {
    let m = ms.symbol(at(f, "symbol").text(), false)?;
    let amount = num(f, "income");
    (at(f, "incomeType").text() == "FUNDING_FEE" && some(amount)).then(|| Paid { coin: m.coin.clone(), time: num(f, "time"), amount, rate: f64::NAN, size: 0.0 })
}

/// The name Binance has an order by: tradoor's own, or the one Binance gave it.
fn name_of(r: &Ref) -> Option<String> {
    r.cid.as_ref().or_else(|| r.order.as_ref()?.cloid.as_ref()).map(ToString::to_string)
}

fn no_name() -> No {
    Some(NO_ORDER.into())
}

/// A stop as it is asked for; at the market once it is set off, or (`price`) at that.
struct Stop {
    kind: &'static str,
    buy: bool,
    trigger: f64,
    size: f64,
    price: f64,
    reduce: bool,
    by: &'static str,
}

impl BinanceDesk {
    pub fn touch(&self, symbol: &Name) {
        self.0.touched.borrow_mut().set(symbol, ());
    }

    // ---- the account, read ----

    fn figures(&self, a: &Account, w: &Said, p: &Said, set: &Said, asked: u64) -> bool {
        a.keep(|l, ms| {
            for s in set.list() {
                if let Some(m) = ms.symbol(at(s, "symbol").text(), false) {
                    l.set_to(m, num(s, "leverage"), at(s, "marginType").text() != "ISOLATED");
                }
            }
            if let Some(rows) = p.rows() {
                let held = rows.iter().filter_map(|x| held(l, ms, x)).collect();
                l.hold(ms, held, Some(asked));
            }
            if w.no.is_none() {
                let (d, multi) = (w.result(), self.0.multi.get());
                let usdc = at(d, "assets").list().iter().find(|x| at(x, "asset").text() == "USDC").unwrap_or(&Json::Null);
                let more = |k: &str| if multi == Some(false) { num(usdc, k) } else { 0.0 };
                let free = (multi != Some(true)).then(|| num(usdc, "availableBalance"));
                l.balance(ms, num(d, "totalMarginBalance") + more("marginBalance"), num(d, "totalInitialMargin") + more("initialMargin"), num(d, "availableBalance"), free);
            }
        });
        w.no.is_none() && p.rows().is_some()
    }

    /// The highest leverage of each coin, which Binance tells an account alone: once a session.
    fn read_leverages(&self, a: &Account) {
        if self.0.leverages.replace(true) {
            return;
        }
        let me = self.clone();
        a.go(|a| async move {
            let got = get(&a, "/fapi/v1/leverageBracket", Query::default()).await;
            let r = got.read();
            if r.no.is_some() {
                return me.0.leverages.set(false);
            }
            let most = |x: &Json| at(x, "brackets").list().first().map_or(0.0, |b| num(b, "initialLeverage"));
            a.hub.levered(&r.list().iter().map(|x| (at(x, "symbol").text().into(), most(x))).collect::<Vec<(Name, f64)>>());
        });
    }

    /// The latest fills, a coin at a time: those held or ordered now, and those traded last, this past week's among them.
    async fn read_fills(&self, a: &Account) {
        let s = &*self.0;
        if !s.week.replace(true) {
            let q = Query::default().with("incomeType", "COMMISSION").with("startTime", &print(a.now() - 7.0 * DAY_MS)).with("limit", "1000");
            let got = get(a, "/fapi/v1/income", q).await;
            let r = got.read();
            s.week.set(r.no.is_none());
            let mut touched = s.touched.borrow_mut();
            for x in r.list().iter().rev() {
                if touched.len() < 20 {
                    touched.set(&at(x, "symbol").text().into(), ());
                }
            }
        }
        let symbols: Vec<Name> = {
            let (l, ms, mut out) = (a.ledger.borrow(), a.hub.markets.borrow(), Set::default());
            let coins = l.positions.values().map(|p| &p.coin).chain(l.open.values().map(|o| &o.coin));
            coins.filter(|c| !is_spot(c)).filter_map(|c| ms.by_coin.get(c)).for_each(|m| out.set(&m.symbol, ()));
            last(&s.touched.borrow(), 30).iter().rev().for_each(|symbol| out.set(symbol, ()));
            out.iter().take(30).map(|(symbol, ())| symbol.clone()).collect()
        };
        let got = pooled(symbols.len(), 5, |i| Box::pin(get(a, "/fapi/v1/userTrades", Query::default().with("symbol", &symbols[i]).with("limit", "100")))).await;
        let read: Vec<Said> = got.iter().map(Got::read).collect();
        if !s.week.get() || read.iter().any(|r| r.no.is_some()) {
            a.unread();
        }
        a.keep(|l, ms| {
            let of = |f: &Json| {
                let text = |k: &str| at(f, k).text();
                Trade { symbol: text("symbol"), id: text("id"), order: text("orderId"), cid: "", buy: text("side") == "BUY", side: text("positionSide"), price: num(f, "price"), size: num(f, "qty"), pnl: num(f, "realizedPnl"), fee: num(f, "commission"), asset: text("commissionAsset"), time: num(f, "time"), maker: at(f, "maker").yes(), reduce: false }.fill(l, ms)
            };
            let mut fills: Vec<Fill> = read.iter().flat_map(|r| r.list()).filter_map(of).collect();
            tradoor_core::sort::insertion_sort_by(&mut fills, |x, y| x.time < y.time);
            l.filled(fills);
        });
    }

    // ---- what the account stream says ----

    fn heard_order(&self, a: &Account, o: &Json) {
        let text = |k: &str| at(o, k).text();
        let row = Seen { symbol: text("s"), id: text("i"), cid: text("c"), buy: text("S") == "BUY", side: text("ps"), kind: text("o"), tif: text("f"), size: num(o, "q"), filled: num(o, "z"), price: num(o, "p"), reduce: at(o, "R").yes(), status: text("X"), made: 0.0, at: num(o, "T") };
        self.touch(&row.symbol.into());
        a.keep(|l, ms| {
            if text("x") == "TRADE" {
                let t = Trade { symbol: row.symbol, id: text("t"), order: row.id, cid: row.cid, buy: row.buy, side: row.side, price: num(o, "L"), size: num(o, "l"), pnl: num(o, "rp"), fee: num(o, "n"), asset: text("N"), time: row.at, maker: at(o, "m").yes(), reduce: row.reduce };
                let fills = t.fill(l, ms).into_iter().collect();
                l.filled(fills);
            }
            if let Some(mut t) = told(l, ms, &row) {
                if row.status.starts_with("EXPIRED") {
                    t.why = Some(expired(text("er"), row.tif == "GTX").into());
                }
                l.tell(vec![t], None);
            }
        });
        if row.status != "NEW" {
            a.refresh();
        }
    }

    fn heard_algo(&self, a: &Account, o: &Json, when: f64) {
        let text = |k: &str| at(o, k).text();
        let row = Algo { symbol: text("s"), id: text("aid"), cid: text("caid"), buy: text("S") == "BUY", side: text("ps"), kind: text("o"), size: num(o, "q"), price: num(o, "p"), trigger: num(o, "tp"), whole: at(o, "cp").yes(), reduce: at(o, "R").yes(), status: text("X"), at: or(when, a.now()), why: text("rm") };
        a.keep(|l, ms| {
            if let Some(t) = algo_told(l, ms, &row) {
                l.tell(vec![t], None);
            }
        });
    }

    /// A position's new size and entry come at once; its margin and liquidation price are read again.
    fn heard_positions(&self, a: &Account, list: &[Json]) {
        a.keep(|l, ms| {
            let held = list.iter().filter_map(|x| moved(l, ms, x)).collect();
            l.hold(ms, held, None);
        });
        a.refresh();
    }

    // ---- orders ----

    /// What an order of a perpetual says of its position: that it only takes from it, and the side it acts on where long
    /// and short are held apart.
    fn acts_on(&self, a: &Account, p: &mut Params, buy: bool, closing: bool) {
        if a.ledger.borrow().hedge {
            p.push(("positionSide", if buy == closing { "SHORT" } else { "LONG" }.into()));
        } else if closing {
            p.push(("reduceOnly", "true".into()));
        }
    }

    async fn place(&self, a: &Account, k: &Ask, halts: u32) -> No {
        self.touch(&k.m.symbol);
        let g = &k.m.grid;
        let mut p: Params = vec![("symbol", k.m.symbol.to_string()), ("side", side(k.buy).into()), ("type", "LIMIT".into()), ("timeInForce", tif_in(k.tif).into()), ("quantity", g.qty(k.size)), ("price", g.px(k.price)), ("newClientOrderId", k.id.to_string()), ("newOrderRespType", "RESULT".into())];
        self.acts_on(a, &mut p, k.buy, k.reduce_only);
        let got = order(a, Op::Place, p, (!k.reduce_only).then_some(halts)).await;
        let r = got.read();
        let (tp, sl) = (Some(k.tp).filter(|v| some(*v)), Some(k.sl).filter(|v| some(*v)));
        if r.no.is_some() || (tp.is_none() && sl.is_none()) {
            return r.no;
        }
        // Nothing filled, there is no position to guard, and why is told by the order itself.
        if !some(num(r.result(), "executedQty")) {
            return None;
        }
        let p = Held { coin: k.m.coin.clone(), size: if k.buy { k.size } else { -k.size }, ..Held::default() };
        let there = a.whole_legs(&p);
        let not = self.set_exits(a, k.m.clone(), p, tp, sl, there).await?;
        Some(format!("The entry filled, its TP / SL did not go on. {not}"))
    }

    /// An algo order placed, under a name of its own.
    async fn algo(&self, a: &Account, p: Params, halts: Option<u32>) -> No {
        let mut all: Params = vec![("algoType", "CONDITIONAL".into()), ("clientAlgoId", a.client_id(false).to_string())];
        all.extend(p);
        order(a, Op::PlaceStop, all, halts).await.no()
    }

    async fn stop(&self, a: &Account, m: &Market, s: Stop) -> No {
        let (g, halts) = (&m.grid, a.halts.get());
        let mut p: Params = vec![("symbol", m.symbol.to_string()), ("side", side(s.buy).into()), ("type", s.kind.into()), ("triggerPrice", g.px(s.trigger)), ("workingType", s.by.into()), ("quantity", g.qty(s.size))];
        if s.price > 0.0 {
            p.extend([("price", g.px(s.price)), ("timeInForce", "GTC".into())]);
        }
        self.acts_on(a, &mut p, s.buy, s.reduce);
        self.algo(a, p, (!s.reduce).then_some(halts)).await
    }

    async fn off(&self, a: &Account, r: &Ref) -> No {
        self.take_off(a, std::slice::from_ref(r)).await.pop().flatten()
    }

    /// The TP or SL of all of a position: at its mark price, at the market, whatever its size is by then.
    async fn whole(&self, a: &Account, m: &Rc<Market>, buy: bool, tp: bool, trigger: f64, old: Option<Leg>) -> No {
        let on = async |trigger: f64| {
            let mut p: Params = vec![("symbol", m.symbol.to_string()), ("side", side(buy).into()), ("type", kind_in(tp, false).into()), ("triggerPrice", m.grid.px(trigger)), ("workingType", MARK.into()), ("closePosition", "true".into())];
            if a.ledger.borrow().hedge {
                p.push(("positionSide", if buy { "SHORT" } else { "LONG" }.into()));
            }
            self.algo(a, p, None).await
        };
        match (on(trigger).await, old) {
            // Binance keeps one: refused for the one there, that one gives way.
            (Some(no), Some(old)) if no == TAKEN => {
                let was = old.order.trigger.unwrap_or(trigger);
                let r = Ref { m: m.clone(), id: Some(old.id), cid: None, order: Some(old.order) };
                a.swap(Box::pin(self.off(a, &r)), Box::pin(on(trigger)), Box::pin(on(was))).await
            }
            (None, Some(old)) => a.stand_in(m, vec![old]).await,
            (no, _) => no,
        }
    }

    /// Something the account is set to.
    async fn set(&self, a: &Account, path: &str, p: Params) -> No {
        done(a, Method::Post, path, &p).await.no()
    }
}

fn held(l: &Ledger, ms: &Markets, x: &Json) -> Option<(Name, Held)> {
    let m = ms.symbol(at(x, "symbol").text(), false)?;
    let which = at(x, "positionSide").text();
    let size = sized(which, num(x, "positionAmt"));
    if !some(size) {
        return None;
    }
    let set = l.set_up.get(&m.symbol).copied();
    let apart = num(x, "isolatedMargin");
    let cross = !(apart > 0.0) && set.is_none_or(|s| s.1);
    let value = or(num(x, "notional").abs(), size.abs() * num(x, "markPrice"));
    let (used, pnl) = (or(num(x, "positionInitialMargin"), num(x, "initialMargin")), num(x, "unRealizedProfit"));
    let key: Name = format!("{}:{which}", m.symbol).into();
    let p = Held {
        coin: m.coin.clone(),
        size,
        entry: num(x, "entryPrice"),
        value,
        pnl,
        roe: if used > 0.0 { pnl / used } else { 0.0 },
        liquidation: Some(num(x, "liquidationPrice")).filter(|v| some(*v)),
        leverage: or(set.map_or(0.0, |s| s.0), if used > 0.0 { most(1.0, round(value / used)) } else { 0.0 }),
        cross,
        margin: if cross { used } else { or(apart, used) },
        funding: l.positions.get(&key).map_or(0.0, |p| p.funding),
        maint: Some(num(x, "maintMargin") / value).filter(|v| some(*v) && v.is_finite()),
        ratio: None,
    };
    Some((key, p))
}

/// A position as its stream tells of it.
fn moved(l: &Ledger, ms: &Markets, x: &Json) -> Option<(Name, Held)> {
    let m = ms.symbol(at(x, "s").text(), false)?;
    let which = at(x, "ps").text();
    let key: Name = format!("{}:{which}", m.symbol).into();
    let was = l.positions.get(&key);
    let (size, entry, pnl) = (sized(which, num(x, "pa")), num(x, "ep"), num(x, "up"));
    let leverage = or(was.map_or(0.0, |w| w.leverage), l.set_up.get(&m.symbol).map_or(0.0, |s| s.0));
    let value = (size * entry + pnl).abs();
    let margin = match was {
        Some(w) if some(w.size) => w.margin * size.abs() / w.size.abs(),
        _ if leverage > 0.0 => value / leverage,
        _ => 0.0,
    };
    let p = Held {
        coin: m.coin.clone(),
        size,
        entry,
        value,
        pnl,
        roe: if margin > 0.0 { pnl / margin } else { 0.0 },
        liquidation: was.and_then(|w| w.liquidation),
        leverage,
        cross: at(x, "mt").text() != "isolated",
        margin,
        funding: was.map_or(0.0, |w| w.funding),
        maint: None,
        ratio: None,
    };
    Some((key, p))
}

impl Desk for BinanceDesk {
    /// Binance says no position's funding with it.
    fn begins(&self, l: &mut Ledger) {
        l.funding_apart = true;
    }

    fn patience(&self) -> u32 {
        3
    }

    // ---- its lines ----

    fn streaming(&self, a: &Account) -> bool {
        a.line(USER)
    }

    fn up(&self, a: &Account, line: usize) {
        match line {
            USER => a.snapshot(),
            SPOT => self.up_spot(a),
            _ => {}
        }
    }

    fn down(&self, a: &Account, line: usize, why: &str, first: bool) {
        match line {
            USER => {
                // Refused, the key is asked about once a minute; else the account is read until the stream is there.
                a.down_every.set(if key_refused(why) { 12 } else { 3 });
                if first {
                    a.complain(why, f64::INFINITY);
                }
                a.snapshot();
            }
            // The one number is the perpetuals' word there and spot's.
            SPOT => self.down_spot(a, if why == KEY { SPOT_KEY } else { why }, first),
            _ => {}
        }
    }

    fn heard(&self, a: &Account, line: usize, m: &Json) {
        if line == SPOT {
            return self.heard_spot(a, at(m, "event"));
        }
        let m = if *at(m, "data") == Json::Null { m } else { at(m, "data") };
        match at(m, "e").text() {
            "ORDER_TRADE_UPDATE" => self.heard_order(a, at(m, "o")),
            "ALGO_UPDATE" => self.heard_algo(a, at(m, "o"), or(num(m, "T"), num(m, "E"))),
            "ACCOUNT_UPDATE" => self.heard_positions(a, at(at(m, "a"), "P").list()),
            "ACCOUNT_CONFIG_UPDATE" => {
                let (ac, ai) = (at(m, "ac"), at(m, "ai"));
                a.keep(|l, ms| {
                    if let Some(m) = ms.symbol(at(ac, "s").text(), false) {
                        l.set_to(m, num(ac, "l"), l.set_up.get(&m.symbol).is_none_or(|s| s.1));
                    }
                });
                if *ai != Json::Null {
                    self.0.multi.set(Some(at(ai, "j").yes()));
                }
                a.refresh();
            }
            "CONDITIONAL_ORDER_TRIGGER_REJECT" => {
                let or = at(m, "or");
                a.keep(|l, ms| {
                    let symbol = at(or, "s").text();
                    let coin = ms.symbol(symbol, false).map_or(symbol, |m| &m.coin);
                    let why = Some(at(or, "r").text()).filter(|r| !r.is_empty()).unwrap_or("no reason given");
                    l.wants.push(Want::Undone(format!("{coin} stop or TP / SL"), format!("Its trigger was reached and Binance did not place the order: {why}")));
                });
            }
            "MARGIN_CALL" => a.complain(MARGIN_LOW, 600_000.0),
            "listenKeyExpired" => a.hub.run.act(Act::Reopen { account: a.id.clone(), line: USER }),
            _ => {}
        }
    }

    // ---- read ----

    fn read_account<'a>(&'a self, a: &'a Account) -> Soon<'a, bool> {
        Box::pin(async {
            let asked = a.keep(|l, _| l.asking());
            let got = all(["/fapi/v3/account", "/fapi/v3/positionRisk", "/fapi/v1/symbolConfig"].map(|path| Box::pin(get(a, path, Query::default())) as Soon<Got>).into()).await;
            let read: Vec<Said> = got.iter().map(Got::read).collect();
            let known = self.figures(a, &read[0], &read[1], &read[2], asked);
            a.read_paid();
            known
        })
    }

    fn read_all<'a>(&'a self, a: &'a Account) -> Soon<'a, bool> {
        Box::pin(async {
            // Beside it, not after: a request here that is not answered is not to hold spot up as well.
            self.read_spot(a);
            let asked = a.keep(|l, _| l.asking());
            self.read_leverages(a);
            let lists = ["/fapi/v1/accountConfig", "/fapi/v3/account", "/fapi/v3/positionRisk", "/fapi/v1/symbolConfig", "/fapi/v1/openOrders", "/fapi/v1/openAlgoOrders"];
            let got = all(lists.map(|path| Box::pin(get(a, path, Query::default())) as Soon<Got>).into()).await;
            let read: Vec<Said> = got.iter().map(Got::read).collect();
            let (mode, open, algos) = (&read[0], &read[4], &read[5]);
            if let Some(no) = [&read[1], &read[2], open, algos].iter().find_map(|r| r.no.as_ref()) {
                a.complain(no, f64::INFINITY);
            }
            if mode.no.is_none() {
                a.keep(|l, _| l.set_hedge(at(mode.result(), "dualSidePosition").yes()));
                self.0.multi.set(Some(at(mode.result(), "multiAssetsMargin").yes()));
            }
            let known = self.figures(a, &read[1], &read[2], &read[3], asked);
            a.keep(|l, ms| {
                if let Some(rows) = open.rows() {
                    let list = rows.iter().filter_map(|o| told(l, ms, &listed(o))).collect();
                    l.tell(list, Some(Whole { of: &|o| o.trigger.is_none() && !is_spot(&o.coin), asked }));
                }
                if let Some(rows) = algos.rows() {
                    let list = rows.iter().filter_map(|o| algo_told(l, ms, &algo_listed(o))).collect();
                    l.tell(list, Some(Whole { of: &|o| o.trigger.is_some() && !is_spot(&o.coin), asked }));
                }
            });
            let me = self.clone();
            a.go(|a| async move {
                me.read_fills(&a).await;
                a.read_paid();
            });
            known && open.rows().is_some() && algos.rows().is_some()
        })
    }

    fn spot_whole<'a>(&'a self, a: &'a Account) -> Soon<'a, bool> {
        Box::pin(self.whole_wallet(a))
    }

    // ---- orders ----

    fn wrong_mode(&self, no: &str) -> bool {
        no == MODE
    }

    fn cannot(&self, req: &Request) -> No {
        (req.kind != Kind::Market && (some(req.tp) || some(req.sl))).then(|| NO_ENTRY_EXITS.into())
    }

    fn send<'a>(&'a self, a: &'a Account, asks: &'a [Ask]) -> Soon<'a, Vec<No>> {
        let halts = a.halts.get();
        Box::pin(async move {
            if asks[0].m.spot() {
                return pooled(asks.len(), AT_ONCE, |i| Box::pin(self.place_spot(a, &asks[i], halts))).await;
            }
            let no = pooled(asks.len(), AT_ONCE, |i| Box::pin(self.place(a, &asks[i], halts))).await;
            if !self.streaming(a) {
                a.snapshot();
            }
            no
        })
    }

    fn send_stop<'a>(&'a self, a: &'a Account, k: StopAsk) -> Soon<'a, No> {
        Box::pin(async move {
            self.touch(&k.m.symbol);
            let no = self.stop(a, &k.m, Stop { kind: kind_in(k.tp, k.limit), buy: k.buy, trigger: k.trigger, size: k.size, price: if k.limit { k.price } else { 0.0 }, reduce: k.reduce_only, by: LAST }).await;
            a.snapshot();
            no
        })
    }

    fn amend<'a>(&'a self, a: &'a Account, r: Ref, price: f64, size: f64, buy: bool) -> Soon<'a, No> {
        Box::pin(async move {
            if r.m.spot() {
                return self.move_spot(a, &r, price, size, buy).await;
            }
            let Some(name) = name_of(&r) else { return no_name() };
            let g = &r.m.grid;
            let got = order(a, Op::Modify, vec![("symbol", r.m.symbol.to_string()), ("side", side(buy).into()), ("origClientOrderId", name), ("quantity", g.qty(size)), ("price", g.px(price))], None).await;
            let said = got.read();
            let status = at(said.result(), "status").text();
            match said.no {
                None if status.starts_with("CANCELED") || status.starts_with("EXPIRED") => Some(MOVED_ACROSS.into()),
                // The same price again is no change, and no fault.
                no => no.filter(|no| no != SO),
            }
        })
    }

    fn take_off<'a>(&'a self, a: &'a Account, refs: &'a [Ref]) -> Soon<'a, Vec<No>> {
        Box::pin(async move {
            if refs.first().is_some_and(|r| r.m.spot()) {
                return pooled(refs.len(), AT_ONCE, |i| Box::pin(self.cancel_spot(a, &refs[i]))).await;
            }
            let one = async |r: &Ref| {
                let Some(name) = name_of(r) else { return no_name() };
                if r.order.as_ref().is_some_and(|o| o.trigger.is_some()) {
                    return order(a, Op::CancelStop, vec![("clientAlgoId", name)], None).await.no();
                }
                order(a, Op::Cancel, vec![("symbol", r.m.symbol.to_string()), ("origClientOrderId", name)], None).await.no()
            };
            let one = &one;
            let no = pooled(refs.len(), AT_ONCE, |i| Box::pin(one(&refs[i]))).await;
            if !self.streaming(a) {
                a.snapshot();
            }
            no
        })
    }

    /// Binance changes no algo order: another goes in its place. A stop that guards a position is there before the old one
    /// goes.
    fn move_trigger<'a>(&'a self, a: &'a Account, r: Ref, trigger: f64) -> Soon<'a, No> {
        Box::pin(async move {
            let (m, id, o) = (r.m.clone(), r.id.clone()?, r.order.clone()?);
            if o.kind == TRAILING {
                return Some("A trailing stop follows the price by itself: tradoor does not move it".into());
            }
            if o.of_position {
                return self.whole(a, &m, o.buy, o.takes_profit(), trigger, Some(Leg { id, order: o })).await;
            }
            let was = o.trigger.unwrap_or(trigger);
            let kind = KINDS.iter().find(|k| k.1 == o.kind).unwrap_or(&KINDS[0]).0;
            let on = |t: f64| {
                let price = if o.price > 0.0 { o.price + (t - was) } else { 0.0 };
                self.stop(a, &m, Stop { kind, buy: o.buy, trigger: t, size: o.size, price, reduce: o.reduce_only, by: if o.reduce_only { MARK } else { LAST } })
            };
            if o.reduce_only {
                let no = on(trigger).await;
                return if no.is_some() { no } else { self.off(a, &r).await };
            }
            // An entry's never stands twice: both could fill.
            a.swap(Box::pin(self.off(a, &r)), Box::pin(on(trigger)), Box::pin(on(was))).await
        })
    }

    fn set_exits<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, tp: Option<f64>, sl: Option<f64>, there: Legs) -> Soon<'a, No> {
        Box::pin(async move {
            let mut no: Vec<String> = Vec::new();
            // The stop first: it is the one that guards.
            for (is_tp, at, old) in [(false, sl, there.sl), (true, tp, there.tp)] {
                let Some(at) = at else { continue };
                if let Some(not) = self.whole(a, &m, p.size < 0.0, is_tp, at, old).await {
                    no.push(format!("{}: {not}", if is_tp { "Take profit" } else { "Stop" }));
                }
            }
            (!no.is_empty()).then(|| no.join(". "))
        })
    }

    fn add_exit<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, tp: bool, at: f64, size: f64) -> Soon<'a, No> {
        Box::pin(async move { self.stop(a, &m, Stop { kind: kind_in(tp, false), buy: p.size < 0.0, trigger: at, size, price: 0.0, reduce: true, by: MARK }).await })
    }

    fn set_leverage<'a>(&'a self, a: &'a Account, m: Rc<Market>, leverage: f64, cross: bool) -> Soon<'a, No> {
        Box::pin(async move {
            let symbol = || ("symbol", m.symbol.to_string());
            let was = a.ledger.borrow().set_up.get(&m.symbol).map(|s| s.1);
            if was != Some(cross) {
                let no = self.set(a, "/fapi/v1/marginType", vec![symbol(), ("marginType", if cross { "CROSSED" } else { "ISOLATED" }.into())]).await;
                if no.as_deref().is_some_and(|no| no != SO) {
                    return no;
                }
            }
            self.set(a, "/fapi/v1/leverage", vec![symbol(), ("leverage", print(leverage))]).await
        })
    }

    fn add_margin<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, usd: f64) -> Soon<'a, No> {
        Box::pin(async move {
            let mut set: Params = vec![("symbol", m.symbol.to_string()), ("amount", fixed(usd, 2)), ("type", "1".into())];
            if a.ledger.borrow().hedge {
                set.push(("positionSide", if p.size < 0.0 { "SHORT" } else { "LONG" }.into()));
            }
            self.set(a, "/fapi/v1/positionMargin", set).await
        })
    }

    // ---- what is over ----

    fn look_up<'a>(&'a self, a: &'a Account, m: Rc<Market>, cid: Name) -> Soon<'a, Result<Option<Told>, String>> {
        Box::pin(async move {
            if m.spot() {
                return self.look_spot(a, &m, &cid).await;
            }
            let got = get(a, "/fapi/v1/order", Query::default().with("symbol", &m.symbol).with("origClientOrderId", &cid)).await;
            let r = got.read();
            if let Some(no) = r.no {
                return Err(no);
            }
            let avg = num(r.result(), "avgPrice");
            Ok(told(&a.ledger.borrow(), &a.hub.markets.borrow(), &listed(r.result())).map(|t| Told { avg, ..t }))
        })
    }

    fn past<'a>(&'a self, a: &'a Account) -> Soon<'a, Vec<Past>> {
        Box::pin(async {
            let symbols = last(&self.0.touched.borrow(), 20);
            let (perps, spot) = (RefCell::default(), RefCell::default());
            all(vec![
                Box::pin(async { drop(perps.replace(pooled(symbols.len(), 5, |i| Box::pin(get(a, "/fapi/v1/allOrders", Query::default().with("symbol", &symbols[i]).with("limit", "100")))).await)) }) as Soon<()>,
                Box::pin(async { drop(spot.replace(self.past_spot(a).await)) }),
            ])
            .await;
            a.keep(|l, ms| {
                let mut list: Vec<Told> = Vec::new();
                for got in perps.take().iter() {
                    list.extend(got.read().list().iter().filter_map(|o| told(l, ms, &listed(o))));
                }
                list.extend(spot.take());
                list.retain(|t| !t.open);
                list.into_iter()
                    .map(|mut t| {
                        t.past.order.oid = l.id_of(&t.id);
                        t.past
                    })
                    .collect()
            })
        })
    }

    fn funding<'a>(&'a self, a: &'a Account, since: f64) -> Soon<'a, Result<Vec<Paid>, String>> {
        Box::pin(async move {
            let (mut out, mut from) = (Vec::new(), since);
            // The oldest first, a thousand at a time.
            for _ in 0..10 {
                let got = get(a, "/fapi/v1/income", Query::default().with("incomeType", "FUNDING_FEE").with("startTime", &print(from)).with("limit", "1000")).await;
                let r = got.read();
                if let Some(no) = r.no {
                    return Err(no);
                }
                out.extend(r.list().iter().filter_map(|f| payment(&a.hub.markets.borrow(), f)));
                match r.list().last() {
                    Some(end) if r.list().len() >= 1000 => from = num(end, "time") + 1.0,
                    _ => break,
                }
            }
            out.reverse();
            Ok(out)
        })
    }

    #[cfg(feature = "checks")]
    fn reads(&self) -> bool {
        self.0.wallet.apart.reads()
    }

    #[cfg(feature = "checks")]
    fn poke(&self, _a: &Account, what: &str, v: &Json) {
        match what {
            "fillsRead" => self.0.wallet.apart.fills_came(),
            "weekRead" => self.0.week.set(v.yes()),
            "leveragesAsked" => self.0.leverages.set(v.yes()),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stops_kind_is_the_same_in_binances_words_and_in_ours() {
        assert_eq!([(false, false), (false, true), (true, false), (true, true)].map(|(tp, limit)| kind_in(tp, limit)), ["STOP_MARKET", "STOP", "TAKE_PROFIT_MARKET", "TAKE_PROFIT"]);
        assert!(KINDS.iter().all(|(there, here)| there.starts_with("TAKE_PROFIT") == here.contains("Take Profit")));
    }
}
