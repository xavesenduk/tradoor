// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! An account on Gate. Its perpetuals and its spot are apart, each with a
//! socket of its own: orders go over it, or over REST when it is not there
//! within a moment, never both, and it tells what became of them. TP / SL and
//! stops go over REST alone (`waits.rs`).

use crate::cell::{Cell, RefCell};
use std::rc::Rc;

use super::waits::{coins, contracts, Wait};
use super::words::{self, ended, no_spot, of_price, read, slip_limit, NOT_OPEN, NOT_YET, NO_FUTURES, NO_MARGIN, NO_ORDER, NO_WORD, ON_POSITION, THERE};
use super::{of, Slips, PERPS, SPOT};
use crate::account::{Account, Desk};
use crate::figures::{least, most, or, print, some};
use crate::hub::Markets;
use crate::json::{at, num, Json, Query, Row};
use crate::kinds::{base_of, is_market_id, is_spot, Ask, Fill, Held, Holding, Leg, Legs, Market, Name, No, Order, Paid, Past, Ref, Request, StopAsk, Tif, Told};
use crate::ledger::{dir_of, Ledger, Whole};
use crate::limits::Kind;
use crate::map::Map;
use crate::run::{all, pooled, Method, Reply, Soon};
use crate::words::{gone, no_such, not_now, says, unanswered, HALTED};

/// Its lines: the perpetuals', and spot's.
const PERP_LINE: usize = 0;
const SPOT_LINE: usize = 1;
/// Its lists may be this far behind its stream.
const LAG_MS: f64 = 1_000.0;
/// Cancels at once: quick, and well inside Gate's limit.
const AT_ONCE: usize = 10;
/// Spot takes ten orders and moves a second, cancels apart: the eleventh waits this long after the first.
const TURN: usize = 10;
const TURN_MS: f64 = 1_050.0;
const TURN_LOOK_MS: f64 = 50.0;
/// Several TP / SL told of at once are read together.
const WAITS_MS: f64 = 50.0;
/// Gate may say that one moved is over this long after it answered, and go on with it under another number.
const MOVED_MS: f64 = 2_000.0;
/// An order not found is not there once it was not found again this much later.
const SURE_MS: f64 = 2_000.0;
/// A leverage that could not be read is asked for again this much later; one Gate refuses to tell, as of a contract
/// never traded, much later.
const GEAR_MS: f64 = 5_000.0;
const GEAR_LATE_MS: f64 = 60_000.0;
/// So many of an account's orders are remembered by tradoor's name for them.
const NAMED: usize = 500;
/// The rows of a page, and the most pages read of a list.
const PAGE: usize = 100;
const PAGES: usize = 5;

struct State {
    slips: Slips,
    /// Its TP / SL and stops as Gate has them, by the ids they have here.
    waits: RefCell<Map<Wait>>,
    /// Those of a whole position being moved, by when each is no more: until then its line stays as it is, whatever is
    /// said of its number, till another is there in its place or the lists have it no more.
    moving: RefCell<Map<f64>>,
    /// When one of them was last told of, and whether they are to be read again for it.
    waits_at: Cell<f64>,
    waits_due: Cell<bool>,
    /// The ids of orders by tradoor's names for them, as placing them was answered: known before the stream tells of them.
    named: RefCell<Map<Name>>,
    /// What the last order at the market did not fill, by coin and side.
    rests: RefCell<Map<f64>>,
    /// When an algo's order was first not found.
    missed: RefCell<Map<f64>>,
    /// A line is up and yet told nothing: what it was to follow was refused.
    deaf: Cell<bool>,
    /// Goes up as a leverage is being set and once it was: one read meanwhile may be the one before.
    geared: Cell<u32>,

    // ---- spot ----
    /// The key may not trade it: there is nothing of it to read.
    spotless: Cell<bool>,
    /// It is to be read whole: never read, missed, or its line was away.
    spot_due: Cell<bool>,
    /// When something last moved the balances, and whether they are to be read again for it.
    wallet_at: Cell<f64>,
    wallet_due: Cell<bool>,
    /// The fills are to be read again, and what closing made with them.
    fills_due: Cell<bool>,
    /// When the latest orders and moves went, or are to go; and how often the kill switch was pressed.
    slots: RefCell<Vec<f64>>,
    halts: Cell<u32>,
}

#[derive(Clone)]
pub struct GateDesk(Rc<State>);

/// What is asked of an order, by Gate's id for it.
#[derive(Clone, Copy)]
enum Op<'a> {
    Place,
    Amend(&'a str),
    Cancel(&'a str),
}

/// What an order's answer says of it.
struct Took {
    id: Option<Name>,
    /// What it did not fill, where it is over.
    left: Option<f64>,
}

fn row() -> Row {
    Row::default()
}

fn text<'j>(j: &'j Json, key: &str) -> &'j str {
    at(j, key).text()
}

fn side(buy: bool) -> &'static str {
    if buy { "buy" } else { "sell" }
}

fn tif_in(tif: Tif) -> &'static str {
    match tif {
        Tif::Gtc => "gtc",
        Tif::Alo => "poc",
        Tif::Ioc => "ioc",
    }
}

fn tif_out(tif: &str) -> Option<Tif> {
    Some(match tif {
        "gtc" => Tif::Gtc,
        "poc" => Tif::Alo,
        "ioc" | "fok" => Tif::Ioc,
        _ => return None,
    })
}

/// An order's id as it is kept here: a TP / SL's or a stop's with a `p` before it, spot's with an `s`.
fn number(o: &Json) -> String {
    text(o, if at(o, "id_string").text().is_empty() { "id" } else { "id_string" }).into()
}

/// The same as Gate has it.
fn bare(id: &str) -> &str {
    id.strip_prefix(['p', 's']).unwrap_or(id)
}

/// The leverage a contract is set to, and whether it is cross: a leverage of 0 with a limit of its own. Gate is moving
/// both into one field, `lever`; 0 where it says none.
fn gear(p: &Json) -> (f64, bool) {
    let (own, limit) = (num(p, "leverage"), num(p, "cross_leverage_limit"));
    if own > 0.0 {
        (own, false)
    } else if limit > 0.0 {
        (limit, true)
    } else {
        (or(num(p, "lever"), 0.0), text(p, "pos_margin_mode") != "isolated")
    }
}

fn is_wait(id: &Option<Name>) -> bool {
    id.as_deref().is_some_and(|id| id.starts_with('p'))
}

/// Whole ms, of a time in ms or else in seconds.
fn when(j: &Json, ms: &str, s: &str) -> f64 {
    or(num(j, ms), num(j, s) * 1000.0).trunc()
}

fn beside(coin: &str, buy: bool) -> Name {
    format!("{} {coin}", side(buy)).into()
}

fn took(o: &Json, spot: bool) -> Took {
    let id = number(o);
    let left = Some(num(o, "left").abs()).filter(|_| text(o, "status") == "finished");
    Took { id: (!id.is_empty()).then(|| if spot { format!("s{id}") } else { id }.into()), left }
}

/// A perpetual's order as Gate tells of it.
fn told(o: &Json, m: &Market) -> Told {
    let (size, price, cid) = (num(o, "size"), num(o, "price"), text(o, "text"));
    let (open, by) = (text(o, "status") == "open", text(o, "finish_as"));
    let yes = |a: &str, b: &str| o.get(a).or(o.get(b)).is_some_and(Json::yes);
    let order = Order {
        coin: m.coin.clone(),
        oid: 0,
        cloid: Some(cid).filter(|c| !c.is_empty()).map(Into::into),
        buy: size > 0.0,
        price: or(price, num(o, "fill_price")),
        size: coins(m, num(o, "left").abs()),
        whole: coins(m, size.abs()),
        kind: if price == 0.0 || is_market_id(cid) { "Market" } else { "Limit" },
        trigger: None,
        condition: String::new(),
        reduce_only: yes("is_reduce_only", "reduce_only") || yes("is_close", "close"),
        of_position: false,
        tif: tif_out(text(o, "tif")),
        time: when(o, "create_time_ms", "create_time"),
    };
    // A close at the market goes again for what the book had too little for, or says what is left.
    let own = by == "ioc" && price == 0.0 && order.reduce_only;
    let why = if open || own { None } else { ended(by, false).map(Into::into) };
    let status = if open || by.is_empty() { text(o, "status") } else { by };
    let over = or(num(o, "finish_time_ms"), or(num(o, "update_time"), or(num(o, "finish_time"), num(o, "create_time"))) * 1000.0).trunc();
    Told { id: number(o).into(), open, past: Past { status: status.into(), at: over, order }, why, avg: num(o, "fill_price") }
}

/// A spot order's: pushed with what happened to it (`event`), listed with how it stands (`status`).
fn told_spot(o: &Json, m: &Market) -> Told {
    let (cid, event, by) = (text(o, "text"), text(o, "event"), text(o, "finish_as"));
    let open = if event.is_empty() { text(o, "status") == "open" } else { event != "finish" };
    let time = when(o, "create_time_ms", "create_time");
    let order = Order {
        coin: m.coin.clone(),
        oid: 0,
        cloid: Some(cid).filter(|c| !c.is_empty()).map(Into::into),
        buy: text(o, "side") == "buy",
        price: or(num(o, "price"), num(o, "avg_deal_price")),
        size: num(o, "left"),
        whole: num(o, "amount"),
        kind: if text(o, "type").starts_with("market") || is_market_id(cid) { "Market" } else { "Limit" },
        trigger: None,
        condition: String::new(),
        reduce_only: false,
        of_position: false,
        tif: tif_out(text(o, "time_in_force")),
        time,
    };
    let status = if by.is_empty() || by == "open" { text(o, "status") } else { by };
    let why = if open { None } else { ended(by, true).map(Into::into) };
    Told { id: format!("s{}", text(o, "id")).into(), open, past: Past { status: status.into(), at: or(when(o, "update_time_ms", "update_time"), time), order }, why, avg: num(o, "avg_deal_price") }
}

fn fill(f: &Json, m: &Market) -> Fill {
    let (spot, price, size) = (m.spot(), num(f, "price"), num(f, "size"));
    let buy = if spot { text(f, "side") == "buy" } else { size > 0.0 };
    // Spot's fee is in the coin bought, in USD here at the fill's price. One paid in GT or points is not counted.
    let worth = match text(f, "fee_currency") {
        _ if !spot => 1.0,
        "" | "USDT" => 1.0,
        coin if coin == base_of(&m.coin) => price,
        _ => 0.0,
    };
    Fill {
        coin: m.coin.clone(),
        price,
        size: if spot { num(f, "amount") } else { coins(m, size.abs()) },
        buy,
        time: when(f, "create_time_ms", "create_time"),
        dir: dir_of(&m.coin, buy, Some(some(num(f, "close_size")))),
        pnl: 0.0,
        fee: num(f, "fee").abs() * worth,
        oid: 0,
        tid: 0,
        xid: text(f, "id").into(),
        crossed: text(f, "role") == "taker",
        cloid: Some(text(f, "text")).filter(|c| !c.is_empty()).map(Into::into),
        order: format!("{}{}", if spot { "s" } else { "" }, text(f, "order_id")).into(),
    }
}

/// Contracts that a fill closed.
fn closed(f: &Json) -> f64 {
    least(num(f, "close_size").abs(), num(f, "size").abs())
}

/// What each closing fill made, from the account book's `pnl` rows: a fill of Gate's says nothing of it (2026-12-27). A
/// row names its fill; one that names none of these but their order is shared among what the order closed.
fn made(list: &[Json], book: &[Json], out: &mut [Fill]) {
    let raw = |id: &str| list.iter().find(|f| text(f, "id") == id);
    let of = |b: &Json, f: &Json| text(b, "contract") == text(f, "contract");
    let named = |b: &Json| list.iter().any(|f| of(b, f) && some(closed(f)) && text(f, "id") == text(b, "trade_id"));
    let order = |b: &Json| -> String { text(b, "text").rsplit_once(':').map_or("", |(_, id)| id).into() };
    for x in out {
        let Some(f) = raw(&x.xid).filter(|f| some(closed(f))) else { continue };
        let own = |b: &&Json| of(b, f) && text(b, "trade_id") == text(f, "id");
        x.pnl = if book.iter().any(|b| own(&b)) {
            book.iter().filter(own).fold(0.0, |s, b| s + num(b, "change"))
        } else {
            let id = text(f, "order_id");
            let sum = book.iter().filter(|b| of(b, f) && !named(b) && order(b) == id).fold(0.0, |s, b| s + num(b, "change"));
            let all = list.iter().filter(|g| text(g, "order_id") == id && !book.iter().any(|b| of(b, g) && text(b, "trade_id") == text(g, "id"))).fold(0.0, |s, g| s + closed(g));
            sum * closed(f) / all
        };
    }
}

/// The oldest first, as the ledger takes them.
fn fills<'j>(ms: &Markets, list: impl Iterator<Item = &'j Json<'j>>, spot: bool) -> Vec<Fill> {
    let name = if spot { "currency_pair" } else { "contract" };
    let mut out: Vec<Fill> = list.filter_map(|f| Some(fill(f, ms.symbol(text(f, name), spot)?))).collect();
    tradoor_core::sort::insertion_sort_by(&mut out, |x, y| x.time < y.time);
    out
}

/// What each page holds, as rows.
fn rows<'j>(pages: &'j [Json<'j>]) -> impl Iterator<Item = &'j Json<'j>> {
    pages.iter().flat_map(|p| p.list())
}

fn parsed(pages: &[Reply], spot: bool) -> Vec<Json<'_>> {
    pages.iter().filter_map(|r| read(r, spot).ok()).collect()
}

/// A list of all there is, up to `PAGES` of them: why one did not come, or none; and those that did.
async fn listed(a: &Account, path: &str, query: Query, spot: bool) -> (No, Vec<Reply>) {
    let mut out = Vec::new();
    while out.len() < PAGES {
        // The perpetuals count rows, spot counts pages; the first asks for neither.
        let q = match (out.len(), spot) {
            (0, _) => query.clone(),
            (n, true) => query.clone().with("page", &(n + 1).to_string()),
            (n, false) => query.clone().with("offset", &(n * PAGE).to_string()),
        };
        let r = a.get(path, q.with("limit", &PAGE.to_string())).await;
        // Spot lists a hundred of each pair on a page.
        let more = match read(&r, spot) {
            Ok(m) if spot => m.list().iter().any(|p| at(p, "orders").list().len() >= PAGE),
            Ok(m) => m.list().len() >= PAGE,
            Err(no) => return (Some(no), out),
        };
        out.push(r);
        if !more {
            break;
        }
    }
    (None, out)
}

/// Waits until nothing was told since `last` for as long as a list may be behind.
async fn settled(a: &Account, last: &Cell<f64>) {
    loop {
        let still = a.now() - last.get();
        if still >= LAG_MS || a.stopped() {
            return;
        }
        a.hub.run.sleep(LAG_MS - still).await;
    }
}

/// The account book's rows of what closing made.
fn made_asked() -> Query {
    Query::default().with("type", "pnl").with("limit", "100")
}

async fn one(a: &Account, path: &str, query: Query, spot: bool) -> (No, Vec<Reply>) {
    let r = a.get(path, query).await;
    (read(&r, spot).err(), vec![r])
}

/// One that is not there because the account never opened its futures: there is none of it.
fn never(no: &No) -> bool {
    no.as_deref() == Some(NO_FUTURES)
}

impl GateDesk {
    pub fn new(slips: Slips) -> GateDesk {
        GateDesk(Rc::new(State {
            slips,
            waits: RefCell::default(),
            moving: RefCell::default(),
            waits_at: Cell::default(),
            waits_due: Cell::default(),
            named: RefCell::default(),
            rests: RefCell::default(),
            missed: RefCell::default(),
            deaf: Cell::default(),
            geared: Cell::default(),
            spotless: Cell::default(),
            spot_due: Cell::new(true),
            wallet_at: Cell::default(),
            wallet_due: Cell::default(),
            fills_due: Cell::default(),
            slots: RefCell::default(),
            halts: Cell::default(),
        }))
    }

    // ---- the account, read ----

    fn figures(&self, l: &mut Ledger, ms: &Markets, d: &Json) {
        let uid = text(d, "user");
        if !uid.is_empty() {
            l.uid = Some(uid.into());
        }
        let mode = text(d, "position_mode");
        l.set_hedge(if mode.is_empty() { at(d, "in_dual_mode").yes() } else { mode == "dual" });
        // Gate's newer cross margin tells what is held in fields of its own, and leaves the older two at 0.
        let used = most(num(d, "position_margin") + num(d, "order_margin"), num(d, "cross_initial_margin") + num(d, "cross_order_margin") + num(d, "isolated_position_margin"));
        l.balance(ms, num(d, "total") + num(d, "unrealised_pnl"), used, num(d, "available"), None);
    }

    /// A position as listed; or as pushed, which leaves out what it is worth and what is behind it.
    fn held(&self, l: &Ledger, ms: &Markets, p: &Json, pushed: bool) -> Option<(Name, Held)> {
        let m = ms.symbol(text(p, "contract"), false)?;
        let mode = text(p, "mode");
        if mode.is_empty() || p.get("size").is_none() {
            return None;
        }
        let key: Name = format!("{}:{mode}", m.symbol).into();
        let was = l.positions.get(&key);
        // Pushed in whole contracts: the fraction last listed stays while the rest is the same.
        let had = was.map_or(0.0, |w| w.size / m.grid.lot);
        let n = num(p, "size");
        let n = if pushed && some(n) && n == (had + if had < 0.0 { -1e-9 } else { 1e-9 }).trunc() { had } else { n };
        let (size, entry) = (n * m.grid.lot, or(num(p, "entry_price"), was.map_or(0.0, |w| w.entry)));
        let now = or(num(p, "mark_price"), or(ms.price(&m.coin), entry));
        let value = or(num(p, "value").abs(), size.abs() * now);
        let cross = if p.get("leverage").is_some() { num(p, "leverage") == 0.0 } else { was.is_none_or(|w| w.cross) };
        let leverage = or(num(p, if cross { "cross_leverage_limit" } else { "leverage" }), was.map_or(0.0, |w| w.leverage));
        let pnl = if p.get("unrealised_pnl").is_some() { num(p, "unrealised_pnl") } else { size * (now - entry) };
        // A cross position may come with no margin of its own: what its value takes at its leverage, then.
        let margin = or(num(p, "margin"), or(num(p, "initial_margin"), if cross && leverage > 0.0 { value / leverage } else { 0.0 }));
        let maint = if pushed { 0.0 } else { or(num(p, "maintenance_margin") / value, or(num(p, "average_maintenance_rate"), num(p, "maintenance_rate"))) };
        let held = Held {
            coin: m.coin.clone(),
            size,
            entry,
            value,
            pnl,
            roe: if margin > 0.0 { pnl / margin } else { 0.0 },
            liquidation: Some(num(p, "liq_price")).filter(|v| *v > 0.0),
            leverage,
            cross,
            margin,
            funding: if p.get("pnl_fund").is_some() { num(p, "pnl_fund") } else { was.map_or(0.0, |w| w.funding) },
            maint: Some(maint).filter(|v| *v > 0.0),
            ratio: None,
        };
        Some((key, held))
    }

    fn take_held(&self, l: &mut Ledger, ms: &Markets, list: &[Json], asked: u64) {
        let now: Vec<(Name, Held)> = list.iter().filter_map(|p| self.held(l, ms, p, false)).filter(|(_, p)| some(p.size)).collect();
        l.hold(ms, now, Some(asked));
    }

    fn take_waits(&self, l: &mut Ledger, ms: &Markets, pages: &[Reply], asked: u64) {
        let mut waits = self.0.waits.borrow_mut();
        let pages = parsed(pages, false);
        let list: Vec<(Name, Wait, &Json)> = rows(&pages)
            .filter(|t| text(t, "status") == "open")
            .filter_map(|t| Some((format!("p{}", number(t)).into(), Wait::read(ms.symbol(text(at(t, "initial"), "contract"), false)?, t), t)))
            .collect();
        let mut told: Vec<Told> = list.iter().map(|(id, w, t)| w.told(id, text(at(t, "initial"), "text"), num(t, "create_time") * 1000.0, &l.positions)).collect();
        let now = l.now;
        for (id, until) in self.0.moving.borrow().iter().filter(|(id, until)| **until > now && !list.iter().any(|t| t.0 == **id)) {
            let (Some(w), Some(o)) = (waits.get(id).cloned(), l.open.get(id)) else { continue };
            if list.iter().any(|(new, is, _)| is.stands_for(&w) && !l.open.has(new) && !l.is_over(new)) {
                l.forget(id);
                waits.take(id);
            } else if *until == f64::INFINITY {
                // Off already, and the new one not in: it is on its way.
                told.push(w.told(id, o.cloid.as_deref().unwrap_or(""), o.time, &l.positions));
            }
        }
        for (id, w, _) in list {
            // Moved since the list was asked for: it is where it was moved to.
            if !(waits.has(&id) && l.newer(&id, asked)) {
                waits.set(&id, w);
            }
        }
        l.tell(told, Some(Whole { of: &|o| o.trigger.is_some(), asked }));
        let over: Vec<Name> = waits.iter().map(|(id, _)| id).filter(|id| !l.open.has(id)).cloned().collect();
        over.iter().for_each(|id| drop(waits.take(id)));
    }

    async fn read_waits(&self, a: &Account) -> No {
        let asked = a.keep(|l, _| l.asking());
        let (no, pages) = listed(a, &format!("{PERPS}/price_orders"), Query::default().with("status", "open"), false).await;
        if no.is_none() {
            a.keep(|l, ms| self.take_waits(l, ms, &pages, asked));
        }
        no
    }

    /// The TP / SL and stops read again, in a moment and once their list has caught up: its stream says that one
    /// changed, not how it is now.
    fn waits_soon(&self, a: &Account) {
        self.0.waits_at.set(a.now());
        if self.0.waits_due.replace(true) {
            return;
        }
        let me = self.clone();
        a.go(|a| async move {
            a.hub.run.sleep(WAITS_MS).await;
            let mut no = me.read_waits(&a).await;
            settled(&a, &me.0.waits_at).await;
            me.0.waits_due.set(false);
            if !a.stopped() {
                no = me.read_waits(&a).await.and(no);
            }
            if no.is_some_and(|no| not_now(&no)) {
                a.unread();
            }
        });
    }

    /// The fills as listed, which put right those pushed. `book`: what closing made.
    fn take_fills(l: &mut Ledger, ms: &Markets, list: &[Json], book: &[Json]) {
        let mut all = fills(ms, list.iter(), false);
        made(list, book, &mut all);
        l.corrected(&all);
        l.filled(all);
    }

    /// The fills pushed: in whole contracts, and without what a close made. It is worked out from what the position was
    /// held at until the account book says it, a moment later.
    fn hear_fills(&self, a: &Account, list: &[Json]) {
        a.keep(|l, ms| {
            // Less than a contract is cut to none: the list tells of it.
            let mut all = fills(ms, list.iter().filter(|f| some(num(f, "size"))), false);
            for x in &mut all {
                let part = list.iter().find(|f| text(f, "id") == &*x.xid).map_or(0.0, |f| closed(f) / num(f, "size").abs());
                let entry = l.positions.values().find(|p| p.coin == x.coin && (p.size < 0.0) == x.buy).map_or(0.0, |p| p.entry);
                if entry > 0.0 && part > 0.0 {
                    x.pnl = (x.price - entry) * x.size * part * if x.buy { -1.0 } else { 1.0 };
                }
            }
            l.filled(all);
        });
        if self.0.fills_due.replace(true) {
            return;
        }
        let me = self.clone();
        a.go(|a| async move {
            a.hub.run.sleep(LAG_MS).await;
            me.0.fills_due.set(false);
            if a.stopped() {
                return;
            }
            let (trades, book) = (format!("{PERPS}/my_trades"), format!("{PERPS}/account_book"));
            let got = all(vec![Box::pin(a.get(&trades, Query::default().with("limit", "100"))) as Soon<Reply>, Box::pin(a.get(&book, made_asked()))]).await;
            let (f, b) = (read(&got[0], false), read(&got[1], false));
            if let Ok(f) = &f {
                a.keep(|l, ms| Self::take_fills(l, ms, f.list(), b.as_ref().map_or(&[], |b| b.list())));
            }
            if [f.err(), b.err()].into_iter().flatten().any(|no| not_now(&no)) {
                a.unread();
            }
        });
    }

    fn take_wallet(&self, l: &mut Ledger, ms: &Markets, list: &[Json], whole: Option<u64>) {
        let one = |b: &Json| {
            let free = num(b, "available");
            Holding { asset: text(b, "currency").into(), amount: free + num(b, if whole.is_some() { "locked" } else { "freeze" }), available: free, value: 0.0 }
        };
        l.own(ms, list.iter().map(one).collect(), whole);
    }

    async fn read_wallet(&self, a: &Account) -> No {
        let asked = a.keep(|l, _| l.asking());
        let r = a.get(&format!("{SPOT}/accounts"), Query::default()).await;
        match read(&r, true) {
            Ok(m) => a.keep(|l, ms| self.take_wallet(l, ms, m.list(), Some(asked))),
            Err(no) => return Some(no),
        }
        None
    }

    /// The balances read once they have been still for as long as their list may be behind: one of before would undo
    /// what was pushed.
    fn wallet_soon(&self, a: &Account) {
        self.0.wallet_at.set(a.now());
        if self.0.wallet_due.replace(true) {
            return;
        }
        let me = self.clone();
        a.go(|a| async move {
            settled(&a, &me.0.wallet_at).await;
            me.0.wallet_due.set(false);
            if !a.stopped() {
                me.read_wallet(&a).await;
            }
        });
    }

    /// There is something of spot to read: its markets are known, and the key has a right to it.
    fn has_spot(&self, a: &Account) -> bool {
        !self.0.spotless.get() && !a.hub.markets.borrow().spot_by_symbol.is_empty()
    }

    /// Spot whole: what is owned, the open orders, the latest fills.
    async fn read_spot(&self, a: &Account) -> No {
        let asked = a.keep(|l, _| l.asking());
        self.0.spot_due.set(false);
        let path = |of: &str| format!("{SPOT}/{of}");
        let (wallet, orders, trades) = (path("accounts"), path("open_orders"), path("my_trades"));
        let works: Vec<Soon<(No, Vec<Reply>)>> = vec![
            Box::pin(one(a, &wallet, Query::default(), true)),
            Box::pin(listed(a, &orders, Query::default(), true)),
            Box::pin(one(a, &trades, Query::default().with("limit", "100"), true)),
        ];
        let (no, pages): (Vec<No>, Vec<Vec<Reply>>) = all(works).await.into_iter().unzip();
        // A key with no right to spot is an account of perpetuals alone: its spot orders are answered by Gate, in words.
        if no[0].as_deref().is_some_and(no_spot) {
            self.0.spotless.set(true);
            a.keep(|l, _| l.spot_known = true);
            return None;
        }
        a.keep(|l, ms| {
            if no[1].is_none() {
                let pages = parsed(&pages[1], true);
                let list = rows(&pages).flat_map(|p| at(p, "orders").list()).filter_map(|o| Some(told_spot(o, ms.symbol(text(o, "currency_pair"), true)?))).collect();
                l.tell(list, Some(Whole { of: &|o| is_spot(&o.coin), asked }));
                if l.once_more() {
                    self.0.spot_due.set(true);
                }
                l.spot_known = true;
            }
            if let (None, Some(m)) = (&no[0], pages[0].first().and_then(|r| read(r, true).ok())) {
                self.take_wallet(l, ms, m.list(), Some(asked));
            }
            if no[2].is_none() {
                l.filled(fills(ms, rows(&parsed(&pages[2], true)), true));
            }
        });
        let no = no.into_iter().flatten().next();
        // Its line may have come back meanwhile, and ask for it once more by itself.
        if no.is_some() {
            self.0.spot_due.set(true);
        }
        no
    }

    // ---- orders ----

    /// Spot's turn to order or to move. False when the kill switch was pressed meanwhile, or a ladder still waiting would
    /// go in after it.
    async fn turn(&self, a: &Account) -> bool {
        let s = &self.0;
        let halts = s.halts.get();
        let at = {
            let mut slots = s.slots.borrow_mut();
            let before = slots.len().checked_sub(TURN).map_or(0.0, |i| slots[i] + TURN_MS);
            let at = most(a.now(), before);
            slots.push(at);
            if slots.len() > TURN {
                slots.remove(0);
            }
            at
        };
        while a.now() < at && halts == s.halts.get() {
            a.hub.run.sleep(least(TURN_LOOK_MS, at - a.now())).await;
        }
        halts == s.halts.get()
    }

    /// One order asked for, moved or cancelled: over its line if that is there or is within a moment, else over REST.
    /// `halts`: of what opens a position, as it was asked for (`Account::opening`).
    async fn request(&self, a: &Account, m: &Market, op: Op<'_>, body: Row, halts: Option<u32>) -> Result<Took, String> {
        let spot = m.spot();
        if spot && !matches!(op, Op::Cancel(_)) && !self.turn(a).await {
            return Err(HALTED.into());
        }
        let line = if spot { SPOT_LINE } else { PERP_LINE };
        let up = !(spot && self.0.spotless.get()) && a.ready(line).await;
        if a.halted(halts) {
            return Err(HALTED.into());
        }
        let said = if up {
            let (what, id) = match op {
                Op::Place => ("place", None),
                Op::Amend(id) => ("amend", Some(id)),
                Op::Cancel(id) => ("cancel", Some(id)),
            };
            let named = match id {
                None => row(),
                Some(id) if spot => row().text("order_id", id).text("currency_pair", &m.symbol),
                Some(id) => row().text("order_id", id),
            };
            let r = a.asked(line, format!("{}.order_{what}", if spot { "spot" } else { "futures" }), named.with(body).end()).await;
            match Json::read(&r.text).filter(|_| r.ok) {
                Some(j) => words::told(&j, spot).map(|o| took(o, spot)),
                None => Err(r.text),
            }
        } else {
            let at = format!("{}/orders", if spot { SPOT } else { PERPS });
            // Spot wants the pair beside the id.
            let q = if spot { of(m) } else { Query::default() };
            let r = match op {
                Op::Place => a.post(&at, body).await,
                Op::Amend(id) => a.rest(if spot { Method::Patch } else { Method::Put }, &format!("{at}/{id}"), q, body.end()).await,
                Op::Cancel(id) => a.rest(Method::Delete, &format!("{at}/{id}"), q, String::new()).await,
            };
            read(&r, spot).map(|o| took(&o, spot))
        };
        if spot {
            self.wallet_soon(a);
        }
        said
    }

    async fn place(&self, a: &Account, k: &Ask) -> No {
        let (m, s) = (&k.m, &self.0);
        let body = |slip: Option<f64>| {
            let r = row().text("text", &k.id);
            if m.spot() {
                return r.text("currency_pair", &m.symbol).text("type", "limit").text("side", side(k.buy)).text("amount", &m.grid.qty(k.size)).text("price", &m.grid.px(k.price)).text("time_in_force", tif_in(k.tif));
            }
            // A person's at the market is Gate's own market order, held to the slippage; an algo's is a limit.
            let price = if slip.is_some() { "0".into() } else { m.grid.px(k.price) };
            let r = r.text("contract", &m.symbol);
            // Not whole contracts: all of a position that is not, closed as a whole, or the fraction would stay behind.
            let n = k.size / m.grid.lot;
            let all = k.reduce_only && slip.is_some() && (n - (n + 0.5).floor()).abs() > 1e-6;
            let r = match (all, a.ledger.borrow().hedge) {
                (false, _) => r.num("size", contracts(m, k.size, k.buy)),
                (_, false) => r.num("size", 0.0).yes("close", true),
                _ => r.num("size", 0.0).text("auto_size", if k.buy { "close_short" } else { "close_long" }),
            };
            let r = r.text("price", &price).text("tif", tif_in(k.tif));
            let r = if k.reduce_only { r.yes("reduce_only", true) } else { r };
            if let Some(slip) = slip { r.text("market_order_slip_ratio", &print(slip)) } else { r }
        };
        let limit = s.slips.borrow().get(&m.symbol).copied().unwrap_or(super::SLIP);
        let slip = k.slip.filter(|_| !m.spot()).map(|slip| least(limit, least(0.05, most(0.001, slip))));
        let halts = a.opening(!k.reduce_only);
        let mut said = self.request(a, m, Op::Place, body(slip), halts).await;
        // The market's limit is lower than was read: refused, nothing was placed, and it goes once more with what Gate takes.
        if let (Err(no), Some(asked)) = (&said, slip) {
            if let Some(takes) = slip_limit(no).filter(|takes| *takes < asked) {
                s.slips.borrow_mut().set(&m.symbol, takes);
                said = self.request(a, m, Op::Place, body(Some(takes)), halts).await;
            }
        }
        let took = match said {
            Ok(took) => took,
            Err(no) => return Some(no),
        };
        if let Some(id) = took.id {
            let mut named = s.named.borrow_mut();
            named.set(&k.id, id);
            named.keep(NAMED);
        }
        if let Some(left) = took.left.filter(|_| slip.is_some()) {
            s.rests.borrow_mut().set(&beside(&m.coin, k.buy), coins(m, left));
        }
        None
    }

    /// Gate's id of an order. One of the perpetuals that it was not told of yet is asked for by tradoor's name; spot takes
    /// either while it is open.
    async fn known(&self, a: &Account, r: &Ref) -> Result<Name, String> {
        if let Some(id) = &r.id {
            return Ok(id.clone());
        }
        let cid = r.cid.clone().unwrap_or_else(|| "".into());
        if let Some(id) = self.by_name(a, &cid) {
            return Ok(id);
        }
        if r.m.spot() {
            return Ok(cid);
        }
        let asked = a.keep(|l, _| l.asking());
        let found = self.look_up(a, r.m.clone(), cid).await?;
        let Some(t) = found else { return Err(NO_ORDER.into()) };
        let (id, open) = (t.id.clone(), t.open);
        a.keep(|l, _| l.tell(vec![t], Some(Whole { of: &|_| false, asked })));
        if open { Ok(id) } else { Err(NO_ORDER.into()) }
    }

    fn by_name(&self, a: &Account, cid: &str) -> Option<Name> {
        let by_answer = self.0.named.borrow().get(cid).cloned();
        by_answer.or_else(|| a.ledger.borrow().cids.iter().find(|(_, c)| ***c == *cid).map(|(id, _)| id.clone()))
    }

    /// An answer says that it was done: where the stream was not there for all of it since `from`, the lists say what
    /// became of it.
    fn see(&self, a: &Account, spot: bool, from: f64) {
        if a.line(if spot { SPOT_LINE } else { PERP_LINE }) && a.up_at.get() < from {
            return;
        }
        if spot {
            self.0.spot_due.set(true);
        }
        a.catch_up();
    }

    // ---- TP / SL and stops ----

    /// One placed: known here at once, as its stream does not say how it is. `old`: the one it is there in place of.
    async fn put(&self, a: &Account, w: Wait, old: Option<&Name>) -> No {
        let cid = a.client_id(false);
        let r = a.post(&format!("{PERPS}/price_orders"), w.body(&cid)).await;
        match read(&r, false) {
            Err(no) => return Some(no),
            Ok(m) if !number(&m).is_empty() => self.stands(a, format!("p{}", number(&m)).into(), w, Some(&cid), old),
            Ok(_) => {}
        }
        self.waits_soon(a);
        None
    }

    /// The old one goes as the new one comes: never both on the page, nor neither.
    fn stands(&self, a: &Account, id: Name, w: Wait, cid: Option<&str>, old: Option<&Name>) {
        a.keep(|l, _| {
            let was = l.open.get(&id).or_else(|| l.open.get(old?)).map(|o| (o.cloid.clone(), o.time));
            let (had, time) = was.unwrap_or((None, l.now));
            let told = w.told(&id, cid.or(had.as_deref()).unwrap_or(""), time, &l.positions);
            if let Some(old) = old.filter(|old| **old != id) {
                l.forget(old);
                self.0.waits.borrow_mut().take(old);
            }
            l.tell(vec![told], None);
        });
        self.0.waits.borrow_mut().set(&id, w);
    }

    /// Taken off at Gate, and still on the page: for another to come in its place.
    async fn off(&self, a: &Account, id: &Name) -> No {
        let r = a.rest(Method::Delete, &format!("{PERPS}/price_orders/{}", bare(id)), Query::default(), String::new()).await;
        read(&r, false).err()
    }

    /// One taken off, or found gone.
    async fn pull(&self, a: &Account, id: &Name) -> No {
        let no = self.off(a, id).await;
        if no.as_deref().is_none_or(gone) {
            self.over(a, id);
        }
        no
    }

    fn over(&self, a: &Account, id: &Name) {
        a.keep(|l, _| l.forget(id));
        self.0.waits.borrow_mut().take(id);
    }

    /// The whole position's TP or SL moved to another price, its line on the page all the while.
    async fn shift(&self, a: &Account, id: &Name, w: &Wait, to: f64) -> No {
        let until = |ms: f64| {
            let mut moving = self.0.moving.borrow_mut();
            moving.set(id, ms);
            moving.keep(NAMED);
        };
        until(f64::INFINITY);
        let no = self.shifted(a, id, w, to).await;
        until(a.now() + MOVED_MS);
        // What was said of it on the way was held back: the list says how it is.
        self.waits_soon(a);
        no
    }

    /// Moved where it stands: Gate keeps one of each a side and refuses a second (2026-12-27), so the new cannot go in
    /// before the old is off. Should Gate not move it, the old is taken off, the new placed, and the old put back if the
    /// new is refused.
    async fn shifted(&self, a: &Account, id: &Name, w: &Wait, to: f64) -> No {
        let (from, hedge) = (print(w.trigger), a.ledger.borrow().hedge);
        let next = w.moved(to, hedge);
        let r = a.rest(Method::Put, &format!("{PERPS}/price_orders/amend/{}", bare(id)), Query::default(), next.change(bare(id)).end()).await;
        let not = match read(&r, false) {
            Err(not) => not,
            Ok(m) => {
                let now: Name = if number(&m).is_empty() { id.clone() } else { format!("p{}", number(&m)).into() };
                // Its list was sooner than the answer, and has it under the number it goes on with: it stands there.
                if now != *id || a.ledger.borrow().open.has(id) {
                    self.stands(a, now, next, None, Some(id));
                }
                return None;
            }
        };
        if unanswered(&not) {
            return Some(not);
        }
        let lost = no_such(&not);
        let stays = |no: String| {
            if lost {
                self.over(a, id);
                return Some(no);
            }
            Some(format!("{no} (the one at {from} stays)"))
        };
        // A price refused here is refused again, for nothing; an order's own TP / SL can only be moved.
        if not_now(&not) || of_price(&not) || w.of_order() {
            return stays(not);
        }
        let off = self.off(a, id).await;
        let was_gone = off.as_deref().is_some_and(no_such);
        if off.is_some() && !was_gone {
            return stays(not);
        }
        let no = self.put(a, next, Some(id)).await?;
        if unanswered(&no) || was_gone {
            self.over(a, id);
            return Some(no);
        }
        match self.put(a, w.moved(w.trigger, hedge), Some(id)).await {
            Some(lost) => {
                self.over(a, id);
                Some(format!("{no}. The one at {from} went with it and could not be placed again: set it again. {lost}"))
            }
            None => stays(no),
        }
    }

    /// The whole position's TP or SL: the one there moved, or a new one where there is none.
    async fn leg(&self, a: &Account, m: &Rc<Market>, p: &Held, tp: bool, to: f64, there: Option<Leg>) -> No {
        let (old, part) = match there {
            Some(l) if l.order.of_position => (Some(l), None),
            part => (None, part),
        };
        let mut old = old;
        if old.is_none() {
            let hedge = a.ledger.borrow().hedge;
            match self.put(a, Wait::exit(m, p.size > 0.0, hedge, tp, to, None), None).await {
                // A part that had come to be all of it goes.
                None => return a.stand_in(m, part.into_iter().collect()).await,
                // Gate has one tradoor was not told of yet: read, and moved.
                Some(no) if no == THERE && self.read_waits(a).await.is_none() => {
                    let there = a.whole_legs(p);
                    old = if tp { there.tp } else { there.sl }.filter(|l| l.order.of_position);
                    if old.is_none() {
                        return Some(no);
                    }
                }
                Some(no) => return Some(no),
            }
        }
        let l = old?;
        let w = self.0.waits.borrow().get(&l.id).cloned()?;
        if m.grid.px(w.trigger) == m.grid.px(to) { None } else { self.shift(a, &l.id, &w, to).await }
    }
}

impl Desk for GateDesk {
    fn begins(&self, l: &mut Ledger) {
        l.lag = LAG_MS;
        // Gate gives no worth with a balance, and lists the leverage of open positions alone.
        l.unpriced = true;
        l.set_up_unsaid = true;
    }

    // ---- its lines ----

    fn streaming(&self, a: &Account) -> bool {
        a.line(PERP_LINE) && !self.0.deaf.get() && (a.line(SPOT_LINE) || !self.has_spot(a))
    }

    /// The host has asked for what it follows as it logged in: each of those is signed.
    fn up(&self, a: &Account, line: usize) {
        a.up_at.set(a.now());
        if line == SPOT_LINE {
            self.0.spot_due.set(true);
        } else {
            a.down_every.set(1);
            self.0.deaf.set(false);
            // It may have been set on Gate itself meanwhile.
            a.keep(|l, _| l.ask_set_up(""));
        }
        a.catch_up();
    }

    fn down(&self, a: &Account, line: usize, why: &str, first: bool) {
        if line == SPOT_LINE {
            // Its own reads say it, where it is the key.
            return self.0.spot_due.set(true);
        }
        a.down_every.set(if says(why, &["does not know this api key", "wrong secret"]) { 12 } else { 1 });
        if first {
            a.complain(why, f64::INFINITY);
        }
        a.snapshot();
    }

    fn heard(&self, a: &Account, _line: usize, m: &Json) {
        let (channel, r) = (text(m, "channel"), at(m, "result"));
        if text(m, "event") == "subscribe" && at(m, "error") != &Json::Null {
            self.0.deaf.set(true);
            return a.complain(&format!("Gate does not tell of the account as it changes: {}", text(at(m, "error"), "message")), f64::INFINITY);
        }
        if text(m, "event") != "update" {
            return;
        }
        let list = if let Json::List(l) = r { l.as_slice() } else { std::slice::from_ref(r) };
        match channel {
            "futures.orders" => a.keep(|l, ms| l.tell(list.iter().filter_map(|o| Some(told(o, ms.symbol(text(o, "contract"), false)?))).collect(), None)),
            "futures.usertrades" => self.hear_fills(a, list),
            "futures.positions" => a.keep(|l, ms| {
                let now = list.iter().filter_map(|p| self.held(l, ms, p, true)).collect();
                l.hold(ms, now, None);
            }),
            "futures.autoorders" => {
                // One that is over is gone from here on; any other, and one being moved, is as its list has it.
                for t in list.iter().filter(|t| !matches!(text(t, "status"), "" | "open" | "inactive")) {
                    let id: Name = format!("p{}", number(t)).into();
                    if self.0.moving.borrow().get(&id).is_none_or(|until| *until <= a.now()) {
                        self.over(a, &id);
                    }
                }
                self.waits_soon(a);
            }
            "spot.orders" => a.keep(|l, ms| l.tell(list.iter().filter_map(|o| Some(told_spot(o, ms.symbol(text(o, "currency_pair"), true)?))).collect(), None)),
            "spot.usertrades" => {
                a.keep(|l, ms| l.filled(fills(ms, list.iter(), true)));
                self.wallet_soon(a);
            }
            "spot.balances" => a.keep(|l, ms| self.take_wallet(l, ms, list, None)),
            _ => {}
        }
        // These say what changed, not the figures.
        if matches!(channel, "futures.positions" | "futures.balances" | "futures.usertrades") {
            a.refresh();
        }
    }

    // ---- read ----

    /// A coin's leverage with no position open, as the next one opens at it: an order says none, so what is shown must
    /// be Gate's own. Hedge mode has its own route, with both sides.
    fn read_set_up(&self, a: &Account, m: Rc<Market>) {
        let me = self.clone();
        a.go(|a| async move {
            let path = format!("{PERPS}{}/positions/{}", if a.ledger.borrow().hedge { "/dual_comp" } else { "" }, m.symbol);
            let from = me.0.geared.get();
            let r = a.get(&path, Query::default()).await;
            let got = read(&r, false);
            let set = got.as_ref().ok().and_then(|d| if let Json::List(l) = d { l.iter() } else { std::slice::from_ref(d).iter() }.map(gear).find(|(l, _)| *l > 0.0));
            let no = got.err();
            // Not told, or set while this was on its way.
            if no.is_some() || from != me.0.geared.get() {
                let ms = if no.is_none_or(|no| not_now(&no)) { GEAR_MS } else { GEAR_LATE_MS };
                return a.later(ms, move |a| a.keep(|l, _| l.ask_set_up(&m.coin)));
            }
            let Some((leverage, cross)) = set else { return };
            a.keep(|l, ms| {
                l.set_to(&m, leverage, cross);
                l.room(ms, true);
            });
            a.changed();
        });
    }

    fn read_all<'a>(&'a self, a: &'a Account) -> Soon<'a, bool> {
        Box::pin(async move {
            let asked = a.keep(|l, _| l.asking());
            let path = |of: &str| format!("{PERPS}/{of}");
            let (accounts, positions, orders, waits, trades, book) = (path("accounts"), path("positions"), path("orders"), path("price_orders"), path("my_trades"), path("account_book"));
            let open = Query::default().with("status", "open");
            let spot = self.has_spot(a) && (self.0.spot_due.get() || !a.line(SPOT_LINE));
            let works: Vec<Soon<(No, Vec<Reply>)>> = vec![
                Box::pin(one(a, &accounts, Query::default(), false)),
                Box::pin(one(a, &positions, Query::default().with("holding", "true"), false)),
                Box::pin(listed(a, &orders, open.clone(), false)),
                Box::pin(listed(a, &waits, open, false)),
                Box::pin(one(a, &trades, Query::default().with("limit", "100"), false)),
                Box::pin(one(a, &book, made_asked(), false)),
                Box::pin(async move { (if spot { self.read_spot(a).await } else { None }, Vec::new()) }),
            ];
            let (no, pages): (Vec<No>, Vec<Vec<Reply>>) = all(works).await.into_iter().unzip();
            if let Some(why) = no[1].as_ref().or(no[2].as_ref()) {
                a.complain(why, f64::INFINITY);
            }
            a.keep(|l, ms| {
                let first = |i: usize| pages[i].first().filter(|_| no[i].is_none()).and_then(|r| read(r, false).ok());
                // The positions first: the equity is told with theirs in it, and a TP / SL by the one it closes.
                if let Some(p) = first(1) {
                    self.take_held(l, ms, p.list(), asked);
                }
                if let Some(d) = first(0) {
                    self.figures(l, ms, &d);
                }
                if no[2].is_none() {
                    let list = rows(&parsed(&pages[2], false)).filter_map(|o| Some(told(o, ms.symbol(text(o, "contract"), false)?))).collect();
                    l.tell(list, Some(Whole { of: &|o| o.trigger.is_none() && !is_spot(&o.coin), asked }));
                }
                if no[3].is_none() {
                    self.take_waits(l, ms, &pages[3], asked);
                }
                if let Some(f) = first(4) {
                    let book = first(5);
                    Self::take_fills(l, ms, f.list(), book.as_ref().map_or(&[], |b| b.list()));
                }
            });
            if no.iter().flatten().any(|no| not_now(no)) {
                a.unread();
            }
            [&no[1], &no[2]].into_iter().all(|no| no.is_none() || never(no))
        })
    }

    fn read_account<'a>(&'a self, a: &'a Account) -> Soon<'a, bool> {
        Box::pin(async {
            let asked = a.keep(|l, _| l.asking());
            let (accounts, positions) = (format!("{PERPS}/accounts"), format!("{PERPS}/positions"));
            let works: Vec<Soon<Reply>> = vec![Box::pin(a.get(&accounts, Query::default())), Box::pin(a.get(&positions, Query::default().with("holding", "true")))];
            let got = all(works).await;
            let (d, p) = (read(&got[0], false), read(&got[1], false));
            a.keep(|l, ms| {
                if let Ok(p) = &p {
                    self.take_held(l, ms, p.list(), asked);
                }
                if let Ok(d) = &d {
                    self.figures(l, ms, d);
                }
            });
            d.is_ok() && p.is_ok()
        })
    }

    fn spot_whole<'a>(&'a self, a: &'a Account) -> Soon<'a, bool> {
        Box::pin(async { !self.has_spot(a) || self.read_spot(a).await.is_none() })
    }

    // ---- orders ----

    fn send<'a>(&'a self, a: &'a Account, asks: &'a [Ask]) -> Soon<'a, Vec<No>> {
        Box::pin(async move {
            let from = a.now();
            // Gate takes a hundred a second of the perpetuals', the lot at once; spot's wait their turn.
            let no = all(asks.iter().map(|k| Box::pin(self.place(a, k)) as Soon<No>).collect()).await;
            self.see(a, asks.first().is_some_and(|k| k.m.spot()), from);
            no
        })
    }

    fn send_stop<'a>(&'a self, a: &'a Account, ask: StopAsk) -> Soon<'a, No> {
        Box::pin(async move { self.put(a, Wait::stop(&ask), None).await })
    }

    /// The price alone: the order keeps its size, which Gate counts with what has filled.
    fn amend<'a>(&'a self, a: &'a Account, r: Ref, price: f64, _size: f64, _buy: bool) -> Soon<'a, No> {
        Box::pin(async move {
            let from = a.now();
            let id = match self.known(a, &r).await {
                Ok(id) => id,
                Err(no) => return Some(if not_now(&no) && no != NOT_YET { no } else { NOT_OPEN.into() }),
            };
            let no = self.request(a, &r.m, Op::Amend(bare(&id)), row().text("price", &r.m.grid.px(price)), None).await.err();
            // Over, and still shown open: its end was told while the line was down.
            if no.as_deref().is_some_and(gone) && a.ledger.borrow().open.has(&id) {
                a.snapshot();
            }
            self.see(a, r.m.spot(), from);
            no
        })
    }

    fn take_off<'a>(&'a self, a: &'a Account, refs: &'a [Ref]) -> Soon<'a, Vec<No>> {
        Box::pin(async move {
            let from = a.now();
            let no = pooled(refs.len(), AT_ONCE, |i| {
                let r = &refs[i];
                Box::pin(async move {
                    if let Some(id) = r.id.as_ref().filter(|_| is_wait(&r.id)) {
                        return self.pull(a, id).await;
                    }
                    match self.known(a, r).await {
                        Ok(id) => self.request(a, &r.m, Op::Cancel(bare(&id)), row(), None).await.err(),
                        Err(no) => Some(no),
                    }
                })
            })
            .await;
            if refs.iter().any(|r| is_wait(&r.id)) {
                self.waits_soon(a);
            }
            for spot in [false, true] {
                if refs.iter().any(|r| r.m.spot() == spot && !is_wait(&r.id)) {
                    self.see(a, spot, from);
                }
            }
            no
        })
    }

    fn move_trigger<'a>(&'a self, a: &'a Account, r: Ref, trigger: f64) -> Soon<'a, No> {
        Box::pin(async move {
            let (id, o) = (r.id.as_ref()?, r.order.as_ref()?);
            let w = self.0.waits.borrow().get(id).cloned();
            let Some(w) = w else { return Some(format!("No such {} order", o.coin)) };
            if w.whole() {
                return self.shift(a, id, &w, trigger).await;
            }
            // Any other is placed again at the new price, then the old one cancelled: never a moment without one.
            let hedge = a.ledger.borrow().hedge;
            if let Some(no) = self.put(a, w.moved(trigger, hedge), None).await {
                return Some(no);
            }
            let no = self.pull(a, id).await.filter(|no| !no_such(no))?;
            Some(format!("Placed at {}, but the old one stays: {no}", print(trigger)))
        })
    }

    fn set_exits<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, tp: Option<f64>, sl: Option<f64>, there: Legs) -> Soon<'a, No> {
        Box::pin(async move {
            let (m, p) = (&m, &p);
            let set = |is_tp: bool, to: Option<f64>, there: Option<Leg>| -> Soon<'_, No> {
                Box::pin(async move {
                    let no = self.leg(a, m, p, is_tp, to?, there).await?;
                    Some(format!("{}: {no}", if is_tp { "TP" } else { "SL" }))
                })
            };
            let no: Vec<String> = all(vec![set(true, tp, there.tp), set(false, sl, there.sl)]).await.into_iter().flatten().collect();
            (!no.is_empty()).then(|| no.join("; "))
        })
    }

    fn add_exit<'a>(&'a self, a: &'a Account, m: Rc<Market>, p: Held, tp: bool, price: f64, size: f64) -> Soon<'a, No> {
        Box::pin(async move {
            let hedge = a.ledger.borrow().hedge;
            self.put(a, Wait::exit(&m, p.size > 0.0, hedge, tp, price, Some(size)), None).await
        })
    }

    /// Cross is a leverage of 0 with a limit of its own; isolated, the leverage itself. Hedge mode has its own route.
    fn set_leverage<'a>(&'a self, a: &'a Account, m: Rc<Market>, leverage: f64, cross: bool) -> Soon<'a, No> {
        Box::pin(async move {
            let path = format!("{PERPS}{}/positions/{}/leverage", if a.ledger.borrow().hedge { "/dual_comp" } else { "" }, m.symbol);
            let l = print(leverage);
            let q = if cross { Query::default().with("leverage", "0").with("cross_leverage_limit", &l) } else { Query::default().with("leverage", &l) };
            self.0.geared.set(self.0.geared.get() + 1);
            let no = read(&a.rest(Method::Post, &path, q, String::new()).await, false).err();
            self.0.geared.set(self.0.geared.get() + 1);
            no
        })
    }

    fn add_margin<'a>(&'a self, _a: &'a Account, _m: Rc<Market>, _p: Held, _usd: f64) -> Soon<'a, No> {
        Box::pin(async { Some(NO_MARGIN.into()) })
    }

    fn cannot(&self, req: &Request) -> No {
        ((some(req.tp) || some(req.sl)) && req.kind != Kind::Market).then(|| ON_POSITION.into())
    }

    fn exits_after(&self) -> bool {
        true
    }

    fn closes_all(&self) -> bool {
        true
    }

    fn rest(&self, coin: &str, buy: bool) -> Option<f64> {
        self.0.rests.borrow_mut().take(&beside(coin, buy))
    }

    fn halt(&self, a: &Account) {
        self.0.halts.set(self.0.halts.get() + 1);
        self.0.slots.borrow_mut().retain(|at| *at <= a.now());
    }

    // ---- what is over ----

    /// Gate finds an order by its name only while it is open (one of the perpetuals for a minute after too), by its own
    /// id for longer: one not found is looked for among those that are over, and is taken as never there once it was in
    /// neither twice. Only what names the order and says how it stands is an answer.
    fn look_up<'a>(&'a self, a: &'a Account, m: Rc<Market>, cid: Name) -> Soon<'a, Result<Option<Told>, String>> {
        Box::pin(async move {
            let spot = m.spot();
            let stands = |o: &Json| if *text(o, "text") == *cid && !text(o, "status").is_empty() { Ok(Some(if spot { told_spot(o, &m) } else { told(o, &m) })) } else { Err(NO_WORD.into()) };
            let base = format!("{}/orders", if spot { SPOT } else { PERPS });
            let by = self.by_name(a, &cid).unwrap_or_else(|| cid.clone());
            let r = a.get(&format!("{base}/{}", bare(&by)), if spot { of(&m) } else { Query::default() }).await;
            match read(&r, spot) {
                Ok(o) => return stands(&o),
                Err(no) if !no_such(&no) => return Err(no),
                Err(_) => {}
            }
            let r = a.get(&base, Query::default().with("status", "finished").with("limit", "100").with(if spot { "currency_pair" } else { "contract" }, &m.symbol)).await;
            let over = read(&r, spot)?;
            let Json::List(list) = &over else { return Err(NO_WORD.into()) };
            if let Some(o) = list.iter().find(|o| *text(o, "text") == *cid) {
                return stands(o);
            }
            let mut missed = self.0.missed.borrow_mut();
            let since = missed.get(&cid).copied().unwrap_or(a.now());
            missed.set(&cid, since);
            missed.keep(NAMED);
            if a.now() - since >= SURE_MS { Ok(None) } else { Err(NOT_YET.into()) }
        })
    }

    fn past<'a>(&'a self, a: &'a Account) -> Soon<'a, Vec<Past>> {
        Box::pin(async move {
            let kinds = if self.has_spot(a) { &[false, true][..] } else { &[false][..] };
            let over = || Query::default().with("status", "finished").with("limit", "100");
            let got = pooled(kinds.len(), kinds.len(), |i| Box::pin(async move { a.get(if kinds[i] { "/api/v4/spot/orders" } else { "/api/v4/futures/usdt/orders" }, over()).await })).await;
            a.keep(|l, ms| {
                let mut out = Vec::new();
                for (r, &spot) in got.iter().zip(kinds) {
                    let Ok(m) = read(r, spot) else { continue };
                    for o in m.list() {
                        let Some(on) = ms.symbol(text(o, if spot { "currency_pair" } else { "contract" }), spot) else { continue };
                        let mut t = if spot { told_spot(o, on) } else { told(o, on) };
                        t.past.order.oid = l.id_of(&t.id);
                        out.push(t.past);
                    }
                }
                out
            })
        })
    }

    /// The account book's entries: the change to the balance, paid below zero. Gate gives no rate there.
    fn funding<'a>(&'a self, a: &'a Account, since: f64) -> Soon<'a, Result<Vec<Paid>, String>> {
        Box::pin(async move {
            let q = Query::default().with("type", "fund").with("limit", "1000").with("from", &print((since / 1000.0).floor()));
            let r = a.get(&format!("{PERPS}/account_book"), q).await;
            let m = read(&r, false)?;
            let ms = a.hub.markets.borrow();
            let mut out: Vec<Paid> = m.list().iter().filter_map(|f| Some(Paid { coin: ms.symbol(text(f, "contract"), false)?.coin.clone(), time: (num(f, "time") * 1000.0).trunc(), amount: num(f, "change"), rate: f64::NAN, size: 0.0 })).collect();
            tradoor_core::sort::insertion_sort_by(&mut out, |x, y| x.time > y.time);
            Ok(out)
        })
    }

    #[cfg(feature = "checks")]
    fn poke(&self, a: &Account, what: &str, v: &Json) {
        match what {
            // The most slippage a market takes.
            "slip" => self.0.slips.borrow_mut().set(&text(v, "symbol").into(), num(v, "at")),
            "spotless" => self.0.spotless.set(v.yes()),
            // Its TP / SL and stops, as if listed now.
            "waits" => {
                let mut list = String::new();
                v.write(&mut list);
                a.keep(|l, ms| {
                    let asked = l.asking();
                    self.take_waits(l, ms, &[Reply { ok: true, status: 200, text: list }], asked);
                });
            }
            _ => {}
        }
    }
}
