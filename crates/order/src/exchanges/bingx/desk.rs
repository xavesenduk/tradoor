// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! An account's perpetuals on BingX. Orders go over REST alone; what comes of
//! them is on the account's stream, which leaves things out: what makes a stop
//! one, whether an order only closes, at times which way a position is. Those
//! are read from the lists.

use crate::cell::{Cell, RefCell};
use std::rc::Rc;

use super::api::{cid_in, id_in, is_open, json, query, side, status_of, tif_in, unsaid, why_not, yes, Got, Op, Params};
use super::moves::by;
use super::spot::Wallet;
use super::words::{margin_mode, GONE, MODE, TAKEN};
use super::{demo, Bingx};
use crate::account::{Account, Desk, JUST_UP_MS};
use crate::figures::{fixed, least, most, or, print, round_to, some};
use crate::hub::Markets;
use crate::json::{at, num, Json, Query};
use crate::kinds::{is_market_id, is_spot, is_usdc, waits, Ask, Fill, Held, Leg, Legs, Market, Name, No, Order, Paid, Past, Ref, StopAsk, Tif, Told};
use crate::ledger::{dir_of, left, Ledger, Whole};
use crate::map::{Map, Set};
use crate::pace::Pace;
use crate::run::{all, pooled, Act, Soon};
use crate::time::iso;
use crate::words::{has, key_refused};

/// Its lines: the perpetuals' stream, and spot's.
const USER: usize = 0;
pub const SPOT: usize = 1;

/// Requests at once: their pace is kept by each kind's own.
pub const AT_ONCE: usize = 8;
/// The most orders in one request, and the most cancels.
const BATCH: usize = 5;
const CANCELS: usize = 10;
const PAGE: f64 = 1000.0;
const DAY_MS: f64 = 86_400_000.0;
/// How long its stream may take to tell of an order it took.
const WORD_MS: f64 = 3_000.0;
/// So many orders are remembered by what the stream leaves out of them.
const KEPT: usize = 1000;

/// What tradoor asked of an order, by its client id: BingX tells neither back on its stream.
#[derive(Clone, Copy)]
pub struct Sent {
    pub tif: Tif,
    pub reduce: bool,
    pub at: f64,
}

/// What the perpetuals and the spot wallet each have of their own.
#[derive(Default)]
pub struct Half {
    /// An order at rest is NEW there, or else PENDING: BingX has two names for it, and moves one by the right one alone.
    pub as_new: Cell<bool>,
    /// When its stream last told of an order; and whether it is being waited for.
    pub heard: Cell<f64>,
    due: Cell<bool>,
    /// Until then its stream was only just asked for, and may not tell of what is done meanwhile.
    new_to: Cell<f64>,
}

/// Something read again in a moment, once however often it is asked for by then.
#[derive(Clone, Copy)]
pub enum Soonest {
    Open,
    Fills,
    Balances,
}

pub struct State {
    pub own: Bingx,
    pub pace: Pace,
    pub halves: [Half; 2],
    pub wallet: Wallet,
    soon: [Cell<bool>; 3],
    within: Cell<f64>,
    /// Its USDC wallet, apart from the other.
    usdc: Cell<f64>,
    filled_to: Cell<f64>,

    pub sent: RefCell<Map<Sent>>,
    /// Orders tradoor asked to have cancelled: the end of one needs no explaining.
    pub asked: RefCell<Set>,
    /// By a moved order's new client id, the order it is to take the place of.
    pub instead: RefCell<Map<Name>>,
    /// Orders on their way to another price: the old one's end is kept to itself until the new one is in.
    pub moving: RefCell<Map<Option<Told>>>,
    /// Orders gone for a new one in their place: a late word of them is no news.
    pub replaced: RefCell<Set>,
    /// BingX's name for each stop's kind, and which way its price has to go, as it was placed or first seen.
    types: RefCell<Map<&'static str>>,
    rising: RefCell<Map<bool>>,
}

impl State {
    pub fn mark(&self, set: &RefCell<Set>, id: &Name) {
        let mut set = set.borrow_mut();
        set.set(id, ());
        set.keep(KEPT);
    }
}

#[derive(Clone)]
pub struct BingxDesk(pub Rc<State>);

/// An order by what the stream and the lists both say of it.
#[derive(Default)]
pub struct Seen<'a> {
    pub spot: bool,
    pub symbol: &'a str,
    pub id: &'a str,
    pub cid: &'a str,
    pub buy: bool,
    pub side: &'a str,
    pub kind: &'a str,
    pub size: f64,
    pub filled: f64,
    pub price: f64,
    pub trigger: f64,
    pub reduce: bool,
    pub whole: bool,
    pub tif: Option<Tif>,
    pub status: &'a str,
    pub made: f64,
    pub at: f64,
}

impl Seen<'_> {
    /// Its id here: spot's are numbered apart.
    pub fn id(&self) -> Name {
        if self.spot { format!("s{}", self.id).into() } else { self.id.into() }
    }

    /// Why BingX ended it, where nobody asked it to.
    fn ending(&self, sent: Option<Sent>, now: f64) -> Option<&'static str> {
        let tif = sent.map(|s| s.tif);
        Some(match self.status {
            "FILLED" => return None,
            "EXPIRED" => "it expired",
            "FAILED" | "REJECTED" => "BingX could not place it",
            _ if tif == Some(Tif::Ioc) => "what did not fill at once was cancelled",
            _ if tif == Some(Tif::Alo) && !some(self.filled) && sent.is_some_and(|s| now - s.at < 5_000.0) => "post only, and it would have crossed the book",
            _ => return None,
        })
    }
}

/// As a list has it.
pub fn seen_in<'a>(o: &'a Json, spot: bool) -> Seen<'a> {
    let text = |k: &str| at(o, k).text();
    let trigger = num(o, "stopPrice");
    Seen {
        spot,
        symbol: text("symbol"),
        id: id_in(o),
        cid: cid_in(o),
        buy: text("side") == "BUY",
        side: text("positionSide"),
        kind: text("type"),
        size: num(o, "origQty"),
        filled: num(o, "executedQty"),
        price: num(o, "price"),
        trigger: if spot { or(trigger, num(o, "StopPrice")) } else { trigger },
        reduce: yes(at(o, "reduceOnly")),
        whole: yes(at(o, "closePosition")),
        tif: yes(at(o, "postOnly")).then_some(Tif::Alo),
        status: text("status"),
        made: num(o, "time"),
        at: or(num(o, "updateTime"), num(o, "time")),
    }
}

/// BingX's names for a stop's kinds, each as the page calls it.
const KINDS: [(&str, &str); 8] = [
    ("STOP_MARKET", "Stop Market"),
    ("STOP", "Stop Limit"),
    ("TAKE_PROFIT_MARKET", "Take Profit Market"),
    ("TAKE_PROFIT", "Take Profit Limit"),
    ("TRIGGER_MARKET", "Stop Market"),
    ("TRIGGER_LIMIT", "Stop Limit"),
    ("TRAILING_STOP_MARKET", TRAILING),
    ("TRAILING_TP_SL", TRAILING),
];
const TRAILING: &str = "Trailing Stop";

fn stop_kind(kind: &str) -> Option<(&'static str, &'static str)> {
    KINDS.into_iter().find(|k| k.0 == kind)
}

/// A trade as the stream or the list tells of it.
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

impl Trade<'_> {
    fn fill(&self, l: &Ledger, ms: &Markets) -> Option<Fill> {
        let m = ms.symbol(self.symbol, false)?;
        if !(self.size > 0.0) {
            return None;
        }
        let closing = if l.hedge && self.side != "BOTH" {
            Some((self.side == "LONG") != self.buy)
        } else if self.reduce || some(self.pnl) {
            Some(true)
        } else {
            l.hedge.then_some(false)
        };
        // A fee paid is below zero there, a rebate above.
        let worth = if self.asset == "VST" { 1.0 } else { l.usd_of(ms, self.asset, &m.coin, self.price) };
        Some(Fill {
            coin: m.coin.clone(),
            price: self.price,
            size: self.size,
            buy: self.buy,
            time: self.time,
            dir: dir_of(&m.coin, self.buy, closing),
            pnl: self.pnl,
            fee: -self.fee * worth,
            oid: 0,
            tid: 0,
            xid: format!("{}:{}:{}", m.symbol, self.order, self.id).into(),
            crossed: !self.maker,
            cloid: Some(self.cid).filter(|c| !c.is_empty()).map(Into::into),
            order: self.order.into(),
        })
    }
}

/// Each position's maintenance margin, as a share of its value, from BingX's risk rate: that maintenance over what stands
/// behind it (seen of a real one, 2026-12-27: 0.0895 with 0.4118 behind 8.19 is 0.45%). An isolated position has its own
/// margin, its PnL in it; the cross ones have the wallet of their dollar together, and one rate between them.
fn maint_of(list: &[Json], equity: [f64; 2]) -> Vec<Option<f64>> {
    let mut out = vec![None; list.len()];
    let worth = |x: &Json| or(num(x, "positionValue"), (num(x, "positionAmt") * num(x, "markPrice")).abs());
    let rate = |x: &Json| num(x, "riskRate");
    for (equity, usdc) in equity.into_iter().zip([false, true]) {
        let mut say = |i: usize, need: f64, value: f64| {
            if need > 0.0 && value > 0.0 {
                out[i] = Some(need / value);
            }
        };
        let mine = list.iter().enumerate().filter(|(_, x)| some(num(x, "positionAmt")) && at(x, "symbol").text().ends_with("-USDC") == usdc);
        let (alone, cross): (Vec<_>, Vec<_>) = mine.partition(|(_, x)| yes(at(x, "isolated")));
        let mut behind = equity;
        for (i, x) in alone {
            let margin = margin_of(x);
            say(i, rate(x) * margin, worth(x));
            behind -= margin;
        }
        let (high, low) = cross.iter().fold((f64::NEG_INFINITY, f64::INFINITY), |(h, l), (_, x)| (most(h, rate(x)), least(l, rate(x))));
        // The wallet's one rate, on every row; told for each apart, each is its own share of it.
        let one = high - low <= high * 0.02;
        let value = cross.iter().fold(0.0, |n, (_, x)| n + worth(x));
        for (i, x) in &cross {
            say(*i, rate(x) * behind, if one { value } else { worth(x) });
        }
    }
    out
}

fn margin_of(x: &Json) -> f64 {
    or(num(x, "margin"), num(x, "initialMargin"))
}

/// A stop as BingX is asked for it; `whole`, for all of a position, whatever its size is by then.
struct Stop {
    kind: &'static str,
    buy: bool,
    trigger: f64,
    size: f64,
    price: f64,
    reduce: bool,
    /// The price that sets it off.
    by: &'static str,
    whole: bool,
}

const MARK: &str = "MARK_PRICE";
const LAST: &str = "CONTRACT_PRICE";

fn exit_kind(tp: bool) -> &'static str {
    if tp { "TAKE_PROFIT_MARKET" } else { "STOP_MARKET" }
}

impl BingxDesk {
    pub fn new(own: Bingx) -> BingxDesk {
        BingxDesk(Rc::new(State {
            own,
            pace: Pace::default(),
            halves: Default::default(),
            wallet: Wallet::default(),
            soon: Default::default(),
            within: Cell::new(WORD_MS),
            usdc: Cell::new(0.0),
            filled_to: Cell::new(0.0),
            sent: RefCell::default(),
            asked: RefCell::default(),
            instead: RefCell::default(),
            moving: RefCell::default(),
            replaced: RefCell::default(),
            types: RefCell::default(),
            rising: RefCell::default(),
        }))
    }

    // ---- its streams ----

    /// Both open with one key of the account's: they are opened again with another.
    pub fn reopen(&self, a: &Account) {
        for line in [USER, SPOT] {
            a.hub.run.act(Act::Reopen { account: a.id.clone(), line });
        }
    }

    /// BingX opens an account's stream to a key that is no longer good, and says nothing on it. An order it took (one of
    /// `no`, asked at `since`) and has not told of in three seconds shows that: the stream is then opened again, and the
    /// account read whole.
    pub fn due(&self, a: &Account, spot: bool, since: f64, no: &[No]) {
        if no.iter().all(Option::is_some) || self.0.halves[usize::from(spot)].due.replace(true) {
            return;
        }
        let me = self.clone();
        a.go(|a| async move {
            a.hub.run.sleep(me.0.within.get()).await;
            let half = &me.0.halves[usize::from(spot)];
            half.due.set(false);
            if !a.stopped() && a.line(usize::from(spot)) && half.heard.get() < since {
                me.reopen(&a);
                if spot { me.read_spot(&a) } else { a.snapshot() }
            }
        });
    }

    /// With its stream down, or only just up, the lists say what came of what was asked.
    pub fn see(&self, a: &Account, spot: bool) {
        if a.line(usize::from(spot)) && a.now() >= self.0.halves[usize::from(spot)].new_to.get() {
            return;
        }
        if spot { self.read_spot(a) } else { a.snapshot() }
    }

    pub fn soon(&self, a: &Account, what: Soonest) {
        if self.0.soon[what as usize].replace(true) {
            return;
        }
        let me = self.clone();
        a.go(|a| async move {
            let ms = match what {
                Soonest::Open => 120.0,
                Soonest::Fills => 400.0,
                Soonest::Balances => 250.0,
            };
            a.hub.run.sleep(ms).await;
            me.0.soon[what as usize].set(false);
            match what {
                Soonest::Open => me.read_open(&a).await,
                Soonest::Fills => me.read_fills(&a).await,
                Soonest::Balances => {
                    if me.read_balances(&a).await.is_none() {
                        a.unread();
                    }
                }
            }
        });
    }

    // ---- the account, read ----

    /// What its lists are asked for: not named, BingX answers for both of its dollars at once.
    fn all_of(&self, a: &Account) -> Query {
        Query::default().with("currency", if demo(&a.hub) { "VST" } else { "" })
    }

    /// Its dollars, one at a time, for the lists that have them so: USDC's is asked for where there is any.
    fn dollars(&self, a: &Account, usdc: bool) -> Vec<&'static str> {
        let mut out = vec![if demo(&a.hub) { "VST" } else { "USDT" }];
        if usdc {
            out.push("USDC");
        }
        out
    }

    fn figures(&self, a: &Account, b: &Got, p: &Got, asked: u64) -> bool {
        let (bd, pd) = (b.data(), p.data());
        let one = std::slice::from_ref(if let Json::Map(_) = at(&bd, "balance") { at(&bd, "balance") } else { &bd });
        let rows = if let Json::List(l) = &bd { l } else { one };
        let of = |asset: &str| rows.iter().find(|r| b.no.is_none() && at(r, "asset").text() == asset).unwrap_or(&Json::Null);
        let (x, u) = (of(if demo(&a.hub) { "VST" } else { "USDT" }), of("USDC"));
        let (equity, usdc) = (num(x, "equity"), num(u, "equity"));
        let mut strange: Vec<String> = Vec::new();
        a.keep(|l, ms| {
            if p.no.is_none() {
                let list = pd.list();
                let mut held = Vec::new();
                for (r, maint) in list.iter().zip(maint_of(list, [equity, usdc])).filter(|(r, _)| some(num(r, "positionAmt"))) {
                    match self.held(l, ms, r, maint) {
                        Some(p) => held.push(p),
                        None => strange.push(at(r, "symbol").text().into()),
                    }
                }
                l.hold(ms, held, Some(asked));
            }
            if b.no.is_none() {
                let used = |r: &Json| num(r, "usedMargin") + num(r, if *at(r, "frozenMargin") == Json::Null { "freezedMargin" } else { "frozenMargin" });
                self.0.usdc.set(usdc);
                l.balance(ms, equity + usdc, used(x) + used(u), num(x, "availableMargin"), Some(num(u, "availableMargin")));
            }
        });
        for symbol in strange {
            a.complain(&format!("BingX holds a position in {symbol}, which tradoor does not trade: close it on BingX"), f64::INFINITY);
        }
        p.no.is_none() && b.no.is_none()
    }

    fn held(&self, l: &mut Ledger, ms: &Markets, x: &Json, maint: Option<f64>) -> Option<(Name, Held)> {
        let m = ms.symbol(at(x, "symbol").text(), false)?;
        let amount = num(x, "positionAmt");
        let which = at(x, "positionSide").text();
        let short = which == "SHORT" || (which != "LONG" && amount < 0.0);
        let size = if short { -amount.abs() } else { amount.abs() };
        let (entry, pnl, cross) = (num(x, "avgPrice"), num(x, "unrealizedProfit"), !yes(at(x, "isolated")));
        let (leverage, margin) = (num(x, "leverage"), margin_of(x));
        let key = key_of(l, m, short);
        l.set_up.set(&m.symbol, (leverage, cross));
        let p = Held {
            coin: m.coin.clone(),
            size,
            entry,
            value: or(num(x, "positionValue"), (size * entry + pnl).abs()),
            pnl,
            roe: if margin > 0.0 { pnl / margin } else { 0.0 },
            liquidation: Some(num(x, "liquidationPrice")).filter(|v| some(*v)),
            leverage,
            cross,
            margin,
            funding: l.positions.get(&key).map_or(0.0, |p| p.funding),
            maint,
            ratio: None,
        };
        Some((key, p))
    }

    /// The open orders alone: a stop's change on the stream says too little of it.
    async fn read_open(&self, a: &Account) {
        let asked = a.keep(|l, _| l.asking());
        let got = self.ask(a, Op::Open, self.all_of(a)).await;
        if got.no.is_some() {
            return a.unread();
        }
        self.listed(a, &got, asked);
    }

    fn listed(&self, a: &Account, got: &Got, asked: u64) {
        let d = got.data();
        a.keep(|l, ms| {
            let list = self.open_in(l, ms, &d, false);
            l.tell(list, Some(Whole { of: &|o| !is_spot(&o.coin), asked }));
        });
    }

    /// The orders in a list, but for those another is there for by now.
    pub fn open_in(&self, l: &Ledger, ms: &Markets, d: &Json, spot: bool) -> Vec<Told> {
        at(d, "orders").list().iter().filter_map(|o| self.told(l, ms, &seen_in(o, spot))).filter(|t| !self.0.replaced.borrow().has(&t.id)).collect()
    }

    /// The latest fills: a week's at first, then what came since the last. The oldest come first, a thousand to a page.
    async fn read_fills(&self, a: &Account) {
        let (now, to) = (a.now(), self.0.filled_to.get());
        let start = if some(to) { to - 60_000.0 } else { now - 7.0 * DAY_MS + 60_000.0 };
        let page = |dollar: &str, n: f64| {
            let q = Query::default().with("startTs", &print(start)).with("endTs", &print(now + 60_000.0)).with("currency", dollar);
            self.ask(a, Op::Fills, q.with("pageSize", &print(PAGE)).with("pageIndex", &print(n)))
        };
        let of = async |dollar: &'static str| -> Option<Vec<Got>> {
            let mut out = vec![page(dollar, 1.0).await];
            if out[0].no.is_some() {
                return None;
            }
            let pages = (num(&out[0].data(), "total") / PAGE).ceil();
            let rest = [pages - 1.0, pages].into_iter().filter(|n| *n > 1.0).map(|n| Box::pin(page(dollar, n)) as Soon<Got>).collect();
            out.extend(all(rest).await.into_iter().filter(|g| g.no.is_none()));
            Some(out)
        };
        let usdc = self.0.usdc.get() > 0.0 || a.ledger.borrow().positions.values().any(|p| is_usdc(&p.coin));
        let of = &of;
        let lists = all(self.dollars(a, usdc).into_iter().map(|d| Box::pin(of(d)) as Soon<_>).collect()).await;
        let Some(lists) = lists.into_iter().collect::<Option<Vec<Vec<Got>>>>() else { return a.unread() };
        a.keep(|l, ms| {
            let mut fills: Vec<Fill> = Vec::new();
            for got in lists.iter().flatten() {
                let d = got.data();
                fills.extend(at(&d, "fill_history_orders").list().iter().filter_map(|f| {
                    let text = |k: &str| at(f, k).text();
                    let pnl = if *at(f, "realisedPNL") == Json::Null { "realizedPnl" } else { "realisedPNL" };
                    let time = iso(text("filledTime")).unwrap_or_else(|| num(f, "filledTime"));
                    let t = Trade { symbol: text("symbol"), id: text("tradeId"), order: id_in(f), cid: cid_in(f), buy: text("side") == "BUY", side: text("positionSide"), price: num(f, "price"), size: num(f, "qty"), pnl: num(f, pnl), fee: num(f, "commission"), asset: text("commissionAsset"), time, maker: text("role") == "maker", reduce: false };
                    t.fill(l, ms)
                }));
            }
            tradoor_core::sort::insertion_sort_by(&mut fills, |x, y| x.time < y.time);
            l.filled(fills);
            self.0.filled_to.set(l.fills.iter().filter(|f| !is_spot(&f.coin)).fold(to, |t, f| most(t, f.time)));
        });
    }

    // ---- what the account stream says ----

    fn heard_order(&self, a: &Account, o: &Json, when: f64) {
        let s = &*self.0;
        let text = |k: &str| at(o, k).text();
        let row = Seen { symbol: text("s"), id: text("i"), cid: text("c"), buy: text("S") == "BUY", side: text("ps"), kind: text("o"), size: num(o, "q"), filled: num(o, "z"), price: num(o, "p"), trigger: num(o, "sp"), reduce: yes(at(o, "ro")), status: text("X"), at: when, ..Seen::default() };
        let sent = s.sent.borrow().get(row.cid).copied();
        let (mut fills, mut open) = (false, false);
        a.keep(|l, ms| {
            let was = l.open.get(row.id).cloned();
            if text("x") == "TRADE" {
                // What this fill was; where BingX says only what has filled in all, what is new of it.
                let size = or(num(o, "l"), round_to(row.filled - was.as_ref().map_or(0.0, |w| w.whole - w.size), 12));
                let price = or(or(num(o, "L"), if size > 0.0 { num(o, "tv") / size } else { 0.0 }), num(o, "ap"));
                let tif = sent.map(|s| s.tif).or(was.as_ref().and_then(|w| w.tif));
                let maker = tif == Some(Tif::Alo) || (tif == Some(Tif::Gtc) && num(o, "n").abs() < price * size * 0.000_35);
                let reduce = row.reduce || sent.is_some_and(|s| s.reduce) || was.as_ref().is_some_and(|w| w.reduce_only);
                let t = Trade { symbol: row.symbol, id: text("td"), order: row.id, cid: row.cid, buy: row.buy, side: row.side, price, size, pnl: num(o, "rp"), fee: num(o, "n"), asset: text("N"), time: when, maker, reduce };
                // Without an id of its own a fill is read from the list, where it has one: told twice, it would count twice.
                match t.fill(l, ms).filter(|_| some(num(o, "td")) && price > 0.0) {
                    Some(f) => l.filled(vec![f]),
                    None => fills = true,
                }
            }
            // The stream leaves out what makes a stop one: an open one is read from the list.
            let over = matches!(row.status, "FILLED" | "CANCELED" | "CANCELLED" | "EXPIRED" | "FAILED" | "REJECTED");
            if s.replaced.borrow().has(row.id) {
                return;
            }
            if stop_kind(row.kind).is_some() && !over {
                open = true;
                return;
            }
            // Not from here, a stop that fired or one of the app's: whether it only closes, in one-way mode the list alone says.
            open = self.land(a, l, ms, &row) && was.is_none() && sent.is_none() && !l.hedge && *at(o, "ro") == Json::Null;
        });
        if !matches!(row.status, "NEW" | "PENDING") {
            a.refresh();
        }
        if fills {
            self.soon(a, Soonest::Fills);
        }
        if open {
            self.soon(a, Soonest::Open);
        }
    }

    /// An order the stream told of, taken in; whether it is open.
    pub fn land(&self, a: &Account, l: &mut Ledger, ms: &Markets, row: &Seen) -> bool {
        let s = &*self.0;
        let Some(mut t) = self.told(l, ms, row) else { return false };
        let open = t.open;
        // The new order in a moved one's place is there: the old one is not shown beside it.
        if open && let Some(old) = s.instead.borrow_mut().take(row.cid) {
            l.forget(&old);
        }
        if !open {
            if !s.asked.borrow().has(&t.id) {
                t.why = row.ending(s.sent.borrow().get(row.cid).copied(), a.now()).map(Into::into);
            }
            if let Some(kept) = s.moving.borrow_mut().get_mut(&t.id) {
                *kept = Some(t);
                return false;
            }
        }
        l.tell(vec![t], None);
        open
    }

    /// A position's new size and entry come at once; its margin and liquidation price are read again.
    fn heard_positions(&self, a: &Account, list: &[Json]) {
        a.keep(|l, ms| {
            let held = list
                .iter()
                .filter_map(|x| {
                    let m = ms.symbol(at(x, "s").text(), false)?;
                    let (amount, which) = (num(x, "pa"), at(x, "ps").text());
                    // In one-way mode BingX may tell a size without its sign: which way it is, the list says.
                    if amount > 0.0 && !matches!(which, "LONG" | "SHORT") {
                        return None;
                    }
                    let short = which == "SHORT" || (which != "LONG" && amount < 0.0);
                    let size = if short { -amount.abs() } else { amount };
                    let key = key_of(l, m, short);
                    let was = l.positions.get(&key);
                    let (entry, pnl) = (num(x, "ep"), num(x, "up"));
                    let value = (size * entry + pnl).abs();
                    let set = l.set_up.get(&m.symbol).map_or(0.0, |s| s.0);
                    let leverage = or(was.map_or(0.0, |w| w.leverage), set);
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
                        cross: !isolated(x),
                        margin,
                        funding: was.map_or(0.0, |w| w.funding),
                        maint: None,
                        ratio: None,
                    };
                    Some((key, p))
                })
                .collect();
            l.hold(ms, held, None);
        });
        a.refresh();
    }

    /// An order as BingX tells of it, perpetual or spot.
    pub fn told(&self, l: &Ledger, ms: &Markets, o: &Seen) -> Option<Told> {
        let m = ms.symbol(o.symbol, o.spot)?;
        let id = o.id();
        let was = l.open.get(&id).filter(|_| !o.spot);
        let sent = self.0.sent.borrow().get(o.cid).copied();
        let cid = l.known_as(Some(o.cid).filter(|c| !c.is_empty()).map(Into::into));
        let stop = if o.spot { spot_stop(o) } else { stop_kind(o.kind) };
        let market = stop.is_none() && (o.kind == "MARKET" || cid.as_deref().is_some_and(is_market_id));
        let reduce = o.reduce || o.whole || was.is_some_and(|w| w.reduce_only) || sent.is_some_and(|s| s.reduce) || (l.hedge && !o.spot && o.side != "BOTH" && (o.side == "LONG") != o.buy);
        let mut order = Order {
            coin: m.coin.clone(),
            oid: 0,
            cloid: cid,
            buy: o.buy,
            price: if market { 0.0 } else { o.price },
            size: left(o.size, o.filled, m.grid.sz_decimals),
            whole: o.size,
            kind: if market { "Market" } else { "Limit" },
            trigger: None,
            condition: String::new(),
            reduce_only: reduce,
            of_position: false,
            tif: if market || stop.is_some() { None } else { sent.map(|s| s.tif).or(o.tif).or(was.and_then(|w| w.tif)).or(Some(Tif::Gtc)) },
            time: or(or(o.made, was.map_or(0.0, |w| w.time)), o.at),
        };
        let mut status = status_of(o.status);
        if let Some((kind, name)) = stop {
            order.kind = name;
            if o.spot {
                order.trigger = Some(o.trigger);
                order.condition = format!("at {}", print(o.trigger));
            } else {
                let trigger = or(o.trigger, was.and_then(|w| w.trigger).unwrap_or(0.0));
                let rises = self.rises(ms, m, o, trigger);
                self.0.types.borrow_mut().set(&id, kind);
                self.0.types.borrow_mut().keep(KEPT);
                // One that waits on either side is a stop where the price has to go against the order, a take profit where
                // it goes with it.
                if rises != o.buy {
                    order.kind = match kind {
                        "TRIGGER_MARKET" => "Take Profit Market",
                        "TRIGGER_LIMIT" => "Take Profit Limit",
                        _ => name,
                    };
                }
                order.price = if kind.ends_with("_MARKET") || kind.ends_with("TP_SL") { 0.0 } else { or(o.price, was.map_or(0.0, |w| w.price)) };
                order.trigger = Some(trigger);
                order.condition = waits(rises, trigger);
                order.of_position = o.whole || was.is_some_and(|w| w.of_position);
                if o.status == "FILLED" {
                    status = "triggered".into();
                }
            }
        }
        Some(Told { id, open: is_open(o.status), past: Past { order, status, at: o.at }, why: None, avg: 0.0 })
    }

    /// Which way the price has to go to reach a stop: BingX's plain triggers fire from either side, so it is as when first
    /// seen.
    fn rises(&self, ms: &Markets, m: &Market, o: &Seen, trigger: f64) -> bool {
        if !o.kind.starts_with("TRIGGER") {
            return o.kind.starts_with("TAKE_PROFIT") != o.buy;
        }
        let mut rising = self.0.rising.borrow_mut();
        if let Some(up) = rising.get(o.id) {
            return *up;
        }
        let Some(now) = ms.marks.get(&m.coin).copied().filter(|v| *v > 0.0) else { return o.buy };
        rising.set(&o.id.into(), trigger >= now);
        rising.keep(KEPT);
        trigger >= now
    }

    // ---- orders ----

    /// The side an order acts on, where long and short are held apart; one-way has the one.
    fn position(&self, a: &Account, buy: bool, closing: bool) -> &'static str {
        match (a.ledger.borrow().hedge, buy == closing) {
            (false, _) => "BOTH",
            (true, true) => "SHORT",
            (true, false) => "LONG",
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn limit(&self, a: &Account, m: &Market, buy: bool, size: f64, price: f64, tif: Tif, reduce: bool, id: &Name) -> Params {
        {
            let mut sent = self.0.sent.borrow_mut();
            sent.set(id, Sent { tif, reduce, at: a.now() });
            sent.keep(KEPT);
        }
        let mut p: Params = vec![("symbol", m.symbol.to_string()), ("side", side(buy).into())];
        if !m.spot() {
            p.push(("positionSide", self.position(a, buy, reduce).into()));
        }
        p.extend([("type", "LIMIT".into()), ("timeInForce", tif_in(tif).into()), ("quantity", m.grid.qty(size)), ("price", m.grid.px(price))]);
        p.push((if m.spot() { "newClientOrderId" } else { "clientOrderId" }, id.to_string()));
        if reduce && !m.spot() && !a.ledger.borrow().hedge {
            p.push(("reduceOnly", "true".into()));
        }
        p
    }

    /// An order as asked for; its TP / SL goes with it, at the mark price, at the market.
    pub fn limit_of(&self, a: &Account, k: &Ask) -> Params {
        let mut p = self.limit(a, &k.m, k.buy, k.size, k.price, k.tif, k.reduce_only, &k.id);
        for (name, price) in [("takeProfit", k.tp), ("stopLoss", k.sl)] {
            if some(price) {
                let price = k.m.grid.px(price);
                p.push((name, json(&vec![("type", exit_kind(name == "takeProfit").into()), ("stopPrice", price.clone()), ("price", price), ("workingType", MARK.into())])));
            }
        }
        p
    }

    async fn batch(&self, a: &Account, asks: &[Ask], halts: Option<u32>) -> Vec<No> {
        let list: Vec<String> = asks.iter().map(|k| json(&self.limit_of(a, k))).collect();
        let got = self.enter(a, Op::Orders, Query::default().with("batchOrders", &format!("[{}]", list.join(","))), halts).await;
        let d = got.data();
        let (rows, errors) = (at(&d, "orders").list(), at(&d, "errors"));
        let bad = if *errors == Json::Null { at(&d, "failed") } else { errors }.list();
        if got.no.is_some() && rows.is_empty() && bad.is_empty() {
            return vec![got.no; asks.len()];
        }
        // In the order they were asked, or each by its id; one BingX passes over may stand.
        let in_turn = rows.len() == asks.len();
        let named = |k: &Ask, list: &[Json]| list.iter().position(|o| cid_in(o) == &*k.id);
        let taken = |i: usize| {
            let nth = named(&asks[i], rows).or_else(|| (in_turn && cid_in(&rows[i]).is_empty()).then_some(i));
            nth.is_some_and(|n| !id_in(&rows[n]).is_empty())
        };
        let left: Vec<usize> = (0..asks.len()).filter(|i| !taken(*i)).collect();
        (0..asks.len())
            .map(|i| {
                let nth = left.iter().position(|x| *x == i)?;
                let why = named(&asks[i], bad).map(|n| &bad[n]).or_else(|| named(&asks[i], rows).map(|n| &rows[n])).or_else(|| bad.get(nth).filter(|_| bad.len() == left.len()));
                why.map_or_else(|| Some(unsaid()), |e| why_not(a, e))
            })
            .collect()
    }

    /// A stop placed: `rise`, where BingX would not say which way it waits.
    async fn stop(&self, a: &Account, m: &Market, s: Stop, rise: Option<bool>) -> No {
        let g = &m.grid;
        let mut p: Params = vec![("symbol", m.symbol.to_string()), ("side", side(s.buy).into()), ("positionSide", self.position(a, s.buy, s.reduce).into()), ("type", s.kind.into())];
        p.extend([("stopPrice", g.px(s.trigger)), ("workingType", s.by.into()), ("quantity", g.qty(s.size))]);
        if s.price > 0.0 {
            p.push(("price", g.px(s.price)));
        }
        if s.whole {
            p.push(("closePosition", "true".into()));
        } else if s.reduce && !a.ledger.borrow().hedge {
            p.push(("reduceOnly", "true".into()));
        }
        let got = self.enter(a, Op::Order, query(&p), (!s.reduce).then(|| a.halts.get())).await;
        let d = got.data();
        let id = id_in(at(&d, "order"));
        if let Some(rise) = rise.filter(|_| got.no.is_none() && !id.is_empty()) {
            self.0.rising.borrow_mut().set(&id.into(), rise);
        }
        got.no
    }

    async fn drop_one(&self, a: &Account, r: &Ref) -> No {
        let named = self.named(a, r);
        if named == (None, None) {
            return Some(GONE.into());
        }
        let mut p: Params = vec![("symbol", r.m.symbol.to_string())];
        by(&mut p, &named, "orderId", "clientOrderId");
        self.ask(a, Op::Cancel, query(&p)).await.no
    }

    async fn drop_many(&self, a: &Account, refs: &[Ref]) -> Vec<No> {
        let mut symbols = Set::default();
        refs.iter().for_each(|r| symbols.set(&r.m.symbol, ()));
        let mut lists: Vec<(Name, bool, Vec<usize>)> = Vec::new();
        for (symbol, ()) in symbols.iter() {
            for by_id in [true, false] {
                let mine: Vec<usize> = (0..refs.len()).filter(|&i| refs[i].m.symbol == *symbol && refs[i].id.is_some() == by_id).collect();
                lists.extend(mine.chunks(CANCELS).map(|part| (symbol.clone(), by_id, part.to_vec())));
            }
        }
        let lists = &lists;
        let said = pooled(lists.len(), 4, |n| {
            Box::pin(async move {
                let (symbol, by_id, list) = &lists[n];
                let names: Vec<String> = list.iter().map(|&i| self.named(a, &refs[i])).map(|(id, cid)| if *by_id { id } else { cid }.map_or(String::new(), |n| n.to_string())).collect();
                let q = Query::default().with("symbol", symbol);
                // Its own ids are numbers, as they are; tradoor's go in quotes.
                let q = if *by_id { q.with("orderIdList", &format!("[{}]", names.join(","))) } else { q.with("clientOrderIdList", &format!("[\"{}\"]", names.join("\",\""))) };
                let got = self.ask(a, Op::Cancels, q).await;
                let d = got.data();
                let of = |rows: &'static str, name: &str| at(&d, rows).list().iter().find(|o| if *by_id { id_in(o) } else { cid_in(o) } == name);
                names.iter().map(|name| match of("failed", name) {
                    Some(e) => why_not(a, e),
                    None if got.no.is_some() => got.no.clone(),
                    None => if of("success", name).is_some() { None } else { Some(unsaid()) },
                }).collect::<Vec<No>>()
            })
        })
        .await;
        let mut out: Vec<No> = vec![None; refs.len()];
        for ((_, _, list), said) in lists.iter().zip(said) {
            list.iter().zip(said).for_each(|(i, no)| out[*i] = no);
        }
        out
    }

    /// BingX's name for a stop's kind: as it told it, or as tradoor places one of its sort.
    fn type_of(&self, id: &str, o: &Order) -> &'static str {
        if let Some(kind) = self.0.types.borrow().get(id) {
            return kind;
        }
        match (o.reduce_only, o.takes_profit(), o.price > 0.0) {
            (false, _, true) => "TRIGGER_LIMIT",
            (false, _, false) => "TRIGGER_MARKET",
            (true, true, true) => "TAKE_PROFIT",
            (true, false, true) => "STOP",
            (true, tp, false) => exit_kind(tp),
        }
    }

    /// The TP or SL of all of a position: at its mark price, at the market. The new one is there before the old one goes.
    async fn whole(&self, a: &Account, m: &Rc<Market>, buy: bool, tp: bool, at: f64, size: f64, old: Option<Leg>) -> No {
        let on = |trigger: f64| self.stop(a, m, Stop { kind: exit_kind(tp), buy, trigger, size, price: 0.0, reduce: true, by: MARK, whole: true }, None);
        let no = on(at).await;
        self.soon(a, Soonest::Open);
        match (no, old) {
            // Where BingX keeps one: refused for the one there, that one gives way.
            (Some(no), Some(old)) if no == TAKEN => {
                let was = old.order.trigger.unwrap_or(at);
                let r = Ref { m: m.clone(), id: Some(old.id), cid: None, order: Some(old.order) };
                a.swap(Box::pin(self.off(a, &r)), Box::pin(on(at)), Box::pin(on(was))).await
            }
            (None, Some(old)) => a.stand_in(m, vec![old]).await,
            (no, _) => no,
        }
    }

    async fn off(&self, a: &Account, r: &Ref) -> No {
        self.take_off(a, std::slice::from_ref(r)).await.pop().flatten()
    }

    /// Asked in the mode the account is thought to be in; refused for that alone, once more in the other.
    async fn in_mode(&self, a: &Account, op: Op, asks: impl Fn(bool) -> Vec<Query>) -> No {
        let hedge = a.ledger.borrow().hedge;
        for hedge in [hedge, !hedge] {
            a.keep(|l, _| if l.hedge != hedge { l.set_hedge(hedge) });
            let mut no = None;
            for q in asks(hedge) {
                if no.is_none() {
                    no = self.ask(a, op, q).await.no;
                }
            }
            if no.as_deref() != Some(MODE) {
                return no;
            }
        }
        Some(MODE.into())
    }
}

/// A stop placed on spot at BingX itself: listed, and cancelled like any other.
fn spot_stop(o: &Seen) -> Option<(&'static str, &'static str)> {
    let has = |w: &str| has(o.kind, w);
    if !(o.trigger > 0.0 && (has("STOP") || has("TRIGGER") || has("PROFIT"))) {
        return None;
    }
    Some(("", if has("LIMIT") { "Stop Limit" } else { "Stop Market" }))
}

/// A margin mode, however BingX writes it.
fn isolated(x: &Json) -> bool {
    at(x, "mt").text().eq_ignore_ascii_case("isolated")
}

fn key_of(l: &Ledger, m: &Market, short: bool) -> Name {
    match (l.hedge, short) {
        (false, _) => m.symbol.clone(),
        (true, true) => format!("{}:short", m.symbol).into(),
        (true, false) => format!("{}:long", m.symbol).into(),
    }
}

/// One funding payment of BingX's income list: taken above zero, paid below. It says neither the rate nor the size.
fn payment(ms: &Markets, f: &Json) -> Option<Paid> {
    let (m, amount) = (ms.symbol(at(f, "symbol").text(), false)?, num(f, "income"));
    (at(f, "incomeType").text() == "FUNDING_FEE" && some(amount)).then(|| Paid { coin: m.coin.clone(), time: num(f, "time"), amount, rate: f64::NAN, size: 0.0 })
}

impl Desk for BingxDesk {
    /// BingX says no position's funding with it.
    fn begins(&self, l: &mut Ledger) {
        l.funding_apart = true;
    }

    fn patience(&self) -> u32 {
        2
    }

    // ---- its lines ----

    fn beat(&self, a: &Account) {
        self.beat_spot(a);
    }

    fn streaming(&self, a: &Account) -> bool {
        a.line(USER)
    }

    fn up(&self, a: &Account, line: usize) {
        self.0.halves[line].new_to.set(a.now() + JUST_UP_MS);
        if line == SPOT { self.up_spot(a) } else { a.snapshot() }
    }

    fn down(&self, a: &Account, line: usize, why: &str, first: bool) {
        if line == SPOT {
            if first && !key_refused(why) {
                a.complain(&format!("Spot: {why}"), f64::INFINITY);
            }
            return;
        }
        // Refused, the key is asked about once a minute; else the account is read until the stream is there.
        a.down_every.set(if key_refused(why) { 12 } else { 2 });
        if first {
            a.complain(why, f64::INFINITY);
        }
        a.snapshot();
    }

    fn heard(&self, a: &Account, line: usize, m: &Json) {
        if line == SPOT {
            return self.heard_spot(a, m);
        }
        match at(m, "e").text() {
            "ORDER_TRADE_UPDATE" | "TRADE_UPDATE" => {
                self.0.halves[0].heard.set(a.now());
                let o = at(m, "o");
                if let Json::Map(_) = o {
                    self.heard_order(a, o, or(or(num(o, "T"), num(m, "T")), num(m, "E")));
                }
            }
            "ACCOUNT_UPDATE" => self.heard_positions(a, at(at(m, "a"), "P").list()),
            "ACCOUNT_CONFIG_UPDATE" | "SNAPSHOT" => {
                let ac = at(m, "ac");
                a.keep(|l, ms| {
                    if let Some(m) = ms.symbol(at(ac, "s").text(), false) {
                        l.set_to(m, or(num(ac, "l"), num(ac, "S")), !isolated(ac));
                        l.room(ms, true);
                    }
                });
                a.changed();
            }
            "ForBiddenMsg" => a.complain(&format!("BingX says: {}", at(m, "msg").text()), f64::INFINITY),
            "listenKeyExpired" => self.reopen(a),
            _ => {}
        }
    }

    // ---- read ----

    fn read_account<'a>(&'a self, a: &'a Account) -> Soon<'a, bool> {
        Box::pin(async {
            let asked = a.keep(|l, _| l.asking());
            let got = all(vec![Box::pin(self.ask(a, Op::Balance, self.all_of(a))) as Soon<Got>, Box::pin(self.ask(a, Op::Positions, self.all_of(a)))]).await;
            let known = self.figures(a, &got[0], &got[1], asked);
            a.read_paid();
            known
        })
    }

    fn read_all<'a>(&'a self, a: &'a Account) -> Soon<'a, bool> {
        Box::pin(async {
            // Beside it, not after: a request here that is not answered is not to hold spot up as well.
            self.read_spot(a);
            let asked = a.keep(|l, _| l.asking());
            let ask = |op: Op, q: Query| Box::pin(self.ask(a, op, q)) as Soon<Got>;
            let got = all(vec![ask(Op::Mode, Query::default()), ask(Op::Balance, self.all_of(a)), ask(Op::Positions, self.all_of(a)), ask(Op::Open, self.all_of(a))]).await;
            if let Some(no) = got[1..].iter().find_map(|g| g.no.as_ref()) {
                a.complain(no, f64::INFINITY);
            }
            if got[0].no.is_none() {
                let two = yes(at(&got[0].data(), "dualSidePosition"));
                a.keep(|l, _| l.set_hedge(two));
            }
            let known = self.figures(a, &got[1], &got[2], asked);
            let open = got[3].no.is_none();
            if open {
                self.listed(a, &got[3], asked);
            }
            let me = self.clone();
            a.go(|a| async move {
                me.read_fills(&a).await;
                a.read_paid();
            });
            known && open
        })
    }

    fn spot_whole<'a>(&'a self, a: &'a Account) -> Soon<'a, bool> {
        Box::pin(async { demo(&a.hub) || a.hub.markets.borrow().spot_by_symbol.is_empty() || self.read_wallet(a).await })
    }

    fn read_set_up(&self, a: &Account, m: Rc<Market>) {
        let me = self.clone();
        a.go(|a| async move {
            let q = || Query::default().with("symbol", &m.symbol);
            let got = all(vec![Box::pin(me.ask(&a, Op::Leverage, q())) as Soon<Got>, Box::pin(me.ask(&a, Op::MarginType, q()))]).await;
            let (d, t) = (got[0].data(), got[1].data());
            if got[0].no.is_some() {
                return;
            }
            a.hub.levered(&[(m.symbol.clone(), most(num(&d, "maxLongLeverage"), num(&d, "maxShortLeverage")))]);
            let leverage = or(or(num(&d, "longLeverage"), num(&d, "shortLeverage")), num(&d, "leverage"));
            let cross = got[1].no.is_some() || !at(&t, "marginType").text().eq_ignore_ascii_case("ISOLATED");
            a.keep(|l, ms| {
                l.set_to(&m, leverage, cross);
                l.room(ms, true);
            });
            a.changed();
        });
    }

    // ---- orders ----

    fn wrong_mode(&self, no: &str) -> bool {
        no == MODE
    }

    fn send<'a>(&'a self, a: &'a Account, asks: &'a [Ask]) -> Soon<'a, Vec<No>> {
        let halts = a.halts.get();
        Box::pin(async move {
            if asks[0].m.spot() {
                return pooled(asks.len(), AT_ONCE, |i| Box::pin(self.place_spot(a, &asks[i], halts))).await;
            }
            let halts = asks.iter().any(|k| !k.reduce_only).then_some(halts);
            let since = a.now();
            let no = if let [one] = asks {
                vec![self.enter(a, Op::Order, query(&self.limit_of(a, one)), halts).await.no]
            } else {
                let parts: Vec<&[Ask]> = asks.chunks(BATCH).collect();
                let parts = &parts;
                pooled(parts.len(), 4, |i| Box::pin(self.batch(a, parts[i], halts))).await.concat()
            };
            self.see(a, false);
            // A TP / SL that went with its entry is an order of its own once that fills.
            if self.streaming(a) && asks.iter().any(|k| some(k.tp) || some(k.sl)) {
                self.soon(a, Soonest::Open);
            }
            self.due(a, false, since, &no);
            no
        })
    }

    /// An entry waits on BingX's plain trigger, by the last price; a stop that closes is one of its TP / SL kinds.
    fn send_stop<'a>(&'a self, a: &'a Account, k: StopAsk) -> Soon<'a, No> {
        Box::pin(async move {
            let kind = match (k.reduce_only, k.tp, k.limit) {
                (false, _, true) => "TRIGGER_LIMIT",
                (false, _, false) => "TRIGGER_MARKET",
                (true, true, true) => "TAKE_PROFIT",
                (true, false, true) => "STOP",
                (true, tp, false) => exit_kind(tp),
            };
            let stop = Stop { kind, buy: k.buy, trigger: k.trigger, size: k.size, price: if k.limit { k.price } else { 0.0 }, reduce: k.reduce_only, by: LAST, whole: false };
            let no = self.stop(a, &k.m, stop, Some(k.rise)).await;
            self.soon(a, Soonest::Open);
            no
        })
    }

    fn amend<'a>(&'a self, a: &'a Account, r: Ref, price: f64, size: f64, buy: bool) -> Soon<'a, No> {
        Box::pin(async move { self.moved(a, &r, price, size, buy).await })
    }

    fn take_off<'a>(&'a self, a: &'a Account, refs: &'a [Ref]) -> Soon<'a, Vec<No>> {
        Box::pin(async move {
            let since = a.now();
            let (s, spot) = (&*self.0, refs.first().is_some_and(|r| r.m.spot()));
            refs.iter().filter_map(|r| r.id.as_ref()).for_each(|id| s.mark(&s.asked, id));
            if spot {
                return pooled(refs.len(), AT_ONCE, |i| Box::pin(self.cancel_spot(a, &refs[i]))).await;
            }
            // One by itself; more together. Where BingX has the one way shut, the other is its own.
            let alone = if refs.len() == 1 { !self.shut(a, Op::Cancel) } else { self.shut(a, Op::Cancels) };
            let no = if alone { pooled(refs.len(), AT_ONCE, |i| Box::pin(self.drop_one(a, &refs[i]))).await } else { self.drop_many(a, refs).await };
            self.see(a, false);
            let plain = |r: &Ref| r.order.as_ref().is_some_and(|o| o.trigger.is_none());
            if self.streaming(a) && refs.iter().any(|r| r.order.is_some() && !plain(r)) {
                self.soon(a, Soonest::Open);
            }
            // Its stream says little of a stop: an order's end is what it is held to.
            let told: Vec<No> = no.iter().zip(refs).filter(|(_, r)| plain(r)).map(|(no, _)| no.clone()).collect();
            self.due(a, false, since, &told);
            no
        })
    }

    /// Another goes in a stop's place. One that guards a position is there before the old one goes.
    fn move_trigger<'a>(&'a self, a: &'a Account, r: Ref, trigger: f64) -> Soon<'a, No> {
        Box::pin(async move {
            let (m, id, o) = (r.m.clone(), r.id.clone()?, r.order.clone()?);
            if o.kind == TRAILING {
                return Some("A trailing stop follows the price by itself: tradoor does not move it".into());
            }
            if o.of_position {
                return self.whole(a, &m, o.buy, o.takes_profit(), trigger, o.size, Some(Leg { id, order: o })).await;
            }
            let was = o.trigger.unwrap_or(trigger);
            let kind = self.type_of(&id, &o);
            let on = |t: f64| {
                let price = if o.price > 0.0 { o.price + (t - was) } else { 0.0 };
                self.stop(a, &m, Stop { kind, buy: o.buy, trigger: t, size: o.size, price, reduce: o.reduce_only, by: if o.reduce_only { MARK } else { LAST }, whole: false }, None)
            };
            let no = if o.reduce_only { on(trigger).await } else { None };
            // An entry's never stands twice: both could fill. Nor do two where BingX keeps one.
            let said = if !o.reduce_only || no.as_deref() == Some(TAKEN) {
                a.swap(Box::pin(self.off(a, &r)), Box::pin(on(trigger)), Box::pin(on(was))).await
            } else if no.is_some() {
                no
            } else {
                self.off(a, &r).await
            };
            self.soon(a, Soonest::Open);
            said
        })
    }

    fn set_exits<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, tp: Option<f64>, sl: Option<f64>, there: Legs) -> Soon<'a, No> {
        Box::pin(async move {
            let mut no: Vec<String> = Vec::new();
            // The stop first: it is the one that guards.
            for (is_tp, at, old) in [(false, sl, there.sl), (true, tp, there.tp)] {
                let Some(at) = at else { continue };
                if let Some(not) = self.whole(a, &m, p.size < 0.0, is_tp, at, p.size.abs(), old).await {
                    no.push(format!("{}: {not}", if is_tp { "Take profit" } else { "Stop" }));
                }
            }
            (!no.is_empty()).then(|| no.join(". "))
        })
    }

    fn add_exit<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, tp: bool, at: f64, size: f64) -> Soon<'a, No> {
        Box::pin(async move { self.stop(a, &m, Stop { kind: exit_kind(tp), buy: p.size < 0.0, trigger: at, size, price: 0.0, reduce: true, by: MARK, whole: false }, None).await })
    }

    fn set_leverage<'a>(&'a self, a: &'a Account, m: Rc<Market>, leverage: f64, cross: bool) -> Soon<'a, No> {
        Box::pin(async move {
            let q = || Query::default().with("symbol", &m.symbol);
            let was = a.ledger.borrow().set_up.get(&m.symbol).map(|s| s.1);
            if was != Some(cross) {
                let no = self.ask(a, Op::SetMarginType, q().with("marginType", if cross { "CROSSED" } else { "ISOLATED" })).await.no;
                if no.is_some() {
                    return no.map(margin_mode);
                }
            }
            let sides = |hedge: bool| if hedge { vec!["LONG", "SHORT"] } else { vec!["BOTH"] };
            self.in_mode(a, Op::SetLeverage, |hedge| sides(hedge).into_iter().map(|side| q().with("side", side).with("leverage", &print(leverage))).collect()).await
        })
    }

    fn add_margin<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, usd: f64) -> Soon<'a, No> {
        Box::pin(async move {
            let which = |hedge: bool| match (hedge, p.size < 0.0) {
                (false, _) => "BOTH",
                (true, true) => "SHORT",
                (true, false) => "LONG",
            };
            self.in_mode(a, Op::AddMargin, |hedge| vec![Query::default().with("symbol", &m.symbol).with("amount", &fixed(usd, 2)).with("type", "1").with("positionSide", which(hedge))]).await
        })
    }

    // ---- what is over ----

    fn look_up<'a>(&'a self, a: &'a Account, m: Rc<Market>, cid: Name) -> Soon<'a, Result<Option<Told>, String>> {
        Box::pin(async move {
            let got = self.ask(a, if m.spot() { Op::SpotOne } else { Op::One }, Query::default().with("symbol", &m.symbol).with("clientOrderId", &cid)).await;
            let d = got.data();
            if let Some(no) = got.no {
                return Err(no);
            }
            let o = if let Json::Map(_) = at(&d, "order") { at(&d, "order") } else { &d };
            if id_in(o).is_empty() {
                return Ok(None);
            }
            let filled = num(o, "executedQty");
            let avg = if !m.spot() { num(o, "avgPrice") } else if filled > 0.0 { num(o, "cummulativeQuoteQty") / filled } else { 0.0 };
            Ok(self.told(&a.ledger.borrow(), &a.hub.markets.borrow(), &seen_in(o, m.spot())).map(|t| Told { avg, ..t }))
        })
    }

    fn past<'a>(&'a self, a: &'a Account) -> Soon<'a, Vec<Past>> {
        Box::pin(async {
            let has_spot = !a.hub.markets.borrow().spot_by_symbol.is_empty();
            let mut works: Vec<Soon<Got>> = Vec::new();
            for dollar in self.dollars(a, self.0.usdc.get() > 0.0) {
                works.push(Box::pin(self.ask(a, Op::Past, Query::default().with("limit", "200").with("currency", dollar))));
            }
            let perps = works.len();
            if has_spot {
                works.push(Box::pin(self.ask(a, Op::SpotPast, Query::default().with("pageSize", "100").with("pageIndex", "1"))));
            }
            let got = all(works).await;
            a.keep(|l, ms| {
                let mut out = Vec::new();
                for (i, g) in got.iter().enumerate().filter(|(_, g)| g.no.is_none()) {
                    let d = g.data();
                    let list: Vec<Told> = at(&d, "orders").list().iter().filter_map(|o| self.told(l, ms, &seen_in(o, i >= perps))).filter(|t| !t.open).collect();
                    for mut t in list {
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
            let mut out: Map<Paid> = Map::default();
            let second = |t: f64| (t / 1000.0).floor() * 1000.0;
            // It keeps three months, a thousand rows at a time, whole seconds.
            let (mut from, mut to) = (second(most(since, a.now() - 89.0 * DAY_MS)), (a.now() / 1000.0).ceil() * 1000.0 + 1000.0);
            for _ in 0..10 {
                let q = Query::default().with("incomeType", "FUNDING_FEE").with("startTime", &print(from)).with("endTime", &print(to)).with("limit", "1000");
                let got = self.ask(a, Op::Income, q).await;
                let d = got.data();
                if let Some(no) = got.no {
                    return Err(no);
                }
                let rows = d.list();
                for f in rows {
                    if let Some(paid) = payment(&a.hub.markets.borrow(), f) {
                        let tran = at(f, "tranId").text();
                        out.set(&format!("{}:{}", at(f, "symbol").text(), if matches!(tran, "" | "0") { at(f, "time").text() } else { tran }).into(), paid);
                    }
                }
                if rows.len() < 1000 {
                    break;
                }
                // The next page goes on from where this one ends, whichever end BingX starts at.
                let (first, last) = (num(&rows[0], "time"), num(&rows[rows.len() - 1], "time"));
                if first <= last {
                    from = second(last);
                } else {
                    to = second(last) + 1000.0;
                }
                if first == last {
                    break;
                }
            }
            let mut list: Vec<Paid> = out.values().cloned().collect();
            tradoor_core::sort::insertion_sort_by(&mut list, |x, y| x.time > y.time);
            Ok(list)
        })
    }

    #[cfg(feature = "checks")]
    fn reads(&self) -> bool {
        self.0.wallet.apart.reads()
    }

    #[cfg(feature = "checks")]
    fn poke(&self, a: &Account, what: &str, v: &Json) {
        let s = &*self.0;
        match what {
            "within" => s.within.set(v.num()),
            "readFills" => {
                let me = self.clone();
                a.go(|a| async move { me.read_fills(&a).await });
            }
            "fillsRead" => self.0.wallet.apart.fills_came(),
            "sent" => {
                let of = |i: usize| &v.list()[i];
                s.sent.borrow_mut().set(&of(0).text().into(), Sent { tif: Tif::read(of(1).text()).unwrap_or(Tif::Gtc), reduce: of(2).yes(), at: a.now() });
            }
            "tell" => a.keep(|l, ms| {
                let list = v.list().iter().filter_map(|o| self.told(l, ms, &seen_in(o, false))).collect();
                l.tell(list, None);
            }),
            "hold" => a.keep(|l, ms| {
                let held = v.list().iter().filter_map(|x| self.held(l, ms, x, None)).collect();
                l.hold(ms, held, None);
            }),
            "own" => a.keep(|l, ms| {
                let list = v.list().iter().map(|h| crate::kinds::Holding { asset: at(h, "asset").text().into(), amount: num(h, "amount"), available: num(h, "available"), value: num(h, "value") }).collect();
                l.own(ms, list, None);
            }),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The rows' maintenance, a cross one of 1,000 dollars unless said, to seven places.
    fn maint(rows: &[&str], equity: [f64; 2]) -> Vec<Option<f64>> {
        let row = |more: &&str| {
            let mut all: Vec<(&str, &str)> = vec![("symbol", "BTC-USDT"), ("isolated", "false"), ("positionAmt", "1"), ("positionValue", "1000"), ("margin", "100"), ("riskRate", "0.1")];
            for (k, v) in more.split_whitespace().filter_map(|x| x.split_once('=')) {
                all.retain(|(was, _)| *was != k);
                all.push((k, v));
            }
            let fields: Vec<String> = all.iter().map(|(k, v)| if *k == "isolated" { format!("\"{k}\":{v}") } else { format!("\"{k}\":\"{v}\"") }).collect();
            format!("{{{}}}", fields.join(","))
        };
        let texts: Vec<String> = rows.iter().map(row).collect();
        let list: Vec<Json> = texts.iter().filter_map(|t| Json::read(t)).collect();
        maint_of(&list, equity).into_iter().map(|m| m.map(|x| (x * 1e7).round() / 1e7)).collect()
    }

    #[test]
    fn the_maintenance_comes_from_the_risk_rate_of_a_positions_margin_or_of_the_wallet() {
        // A real isolated one of theirs.
        let real = maint(&["isolated=true positionAmt=0.0001 initialMargin=0.4095 margin=0.4118 riskRate=0.0895 positionValue=8.19"], [50.0, 0.0]);
        assert!((real[0].unwrap_or(0.0) - 0.0045).abs() < 1e-5, "{real:?}");
        // Two cross ones with the wallet's one rate: 1,000 less the isolated one's 100, a hundredth of it maintenance, over 3,000.
        assert_eq!(maint(&["isolated=true", "riskRate=0.0100", "symbol=ETH-USDT positionValue=2000 riskRate=0.0101"], [1_000.0, 0.0]), [Some(0.01), Some(0.003), Some(0.00303)]);
        // Told for each apart: each its own share.
        assert_eq!(maint(&["riskRate=0.004", "positionValue=2000 riskRate=0.02"], [1_000.0, 0.0]), [Some(0.004), Some(0.01)]);
        // USDC's is a wallet of its own; no rate, or a wallet not read, says nothing.
        assert_eq!(maint(&["riskRate=0.01", "symbol=BTC-USDC riskRate=0.01"], [1_000.0, 500.0]), [Some(0.01), Some(0.005)]);
        assert_eq!(maint(&["symbol=BTC-USDC riskRate=0.01", "riskRate="], [0.0, 0.0]), [None, None]);
    }
}
