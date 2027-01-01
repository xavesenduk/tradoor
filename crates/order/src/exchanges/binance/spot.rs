// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! An account's spot wallet on Binance: an exchange apart there, with the same
//! key, on a line of its own. Everything goes over that one line, orders, what
//! is read and what happens to the account, since Binance lets no page sign
//! for its spot REST API.
//!
//! It takes market and limit orders, and the algos' own. Binance changes no
//! spot order's price: a moved one is cancelled and placed again in one
//! request, under a new name, and here it stays the same order.

use crate::cell::{Cell, RefCell};

use super::api::{is_open, side, spot, status_of, tif_out, Got, Said, SPOT};
use super::desk::BinanceDesk;
use super::words::{ended, refused, NAME, NO_ORDER};
use crate::account::Account;
use crate::apart::Apart;
use crate::hub::Markets;
use crate::json::{at, num, quote, Json, Row};
use crate::kinds::{is_market_id, is_spot, waits, Ask, Fill, Holding, Market, Name, No, Order, Past, Ref, Tif, Told};
use crate::ledger::{dir_of, left, Ledger, Whole};
use crate::map::Map;
use crate::moved::{off_on, too_small, unmoved, Moved};
use crate::run::{all, pooled, Act, Soon};
use crate::words::{gone, has, unanswered};

/// How many orders' names are remembered.
const NAMES: usize = 1000;

#[derive(Default)]
pub struct Wallet {
    pub apart: Apart,
    /// The key is not for spot: it has nothing there.
    barred: Cell<bool>,
    /// What one of each coin owned is worth.
    values: RefCell<Map<f64>>,
    /// The name Binance has an order under, by its id: a moved one has another than here.
    names: RefCell<Map<Name>>,
    /// Orders on their way to another price: the old one's end is kept to itself until the new one is in.
    moving: RefCell<Map<Option<Told>>>,
}

/// An order by what its stream and its list both say of it.
struct Seen<'a> {
    symbol: &'a str,
    id: &'a str,
    /// Its name there.
    name: &'a str,
    buy: bool,
    kind: &'a str,
    tif: &'a str,
    size: f64,
    filled: f64,
    price: f64,
    stop: f64,
    status: &'a str,
    made: f64,
    at: f64,
}

fn listed<'a>(o: &'a Json) -> Seen<'a> {
    let text = |k: &str| at(o, k).text();
    Seen { symbol: text("symbol"), id: text("orderId"), name: text("clientOrderId"), buy: text("side") == "BUY", kind: text("type"), tif: text("timeInForce"), size: num(o, "origQty"), filled: num(o, "executedQty"), price: num(o, "price"), stop: num(o, "stopPrice"), status: text("status"), made: num(o, "time"), at: num(o, "updateTime") }
}

/// A fill, by the names the stream or a list has for its parts: its id, its order, price, size, fee, what that is in, and
/// its time.
type Parts = [&'static str; 7];
const PUSHED: Parts = ["t", "i", "L", "l", "n", "N", "T"];
const LISTED: Parts = ["id", "orderId", "price", "qty", "commission", "commissionAsset", "time"];

fn holding(worth: &Map<f64>, asset: &str, free: f64, locked: f64) -> Holding {
    let one = if asset == "USDT" { 1.0 } else { worth.get(asset).copied().unwrap_or(0.0) };
    Holding { asset: asset.into(), amount: free + locked, available: free, value: (free + locked) * one }
}

/// Post only is a type of its own on spot, with no time in force.
fn limit(m: &Market, buy: bool, size: f64, price: f64, tif: Tif, name: &str) -> Row {
    let row = Row::default().text("symbol", &m.symbol).text("side", side(buy)).text("quantity", &m.grid.qty(size)).text("price", &m.grid.px(price)).text("newClientOrderId", name);
    match tif {
        Tif::Alo => row.text("type", "LIMIT_MAKER"),
        tif => row.text("type", "LIMIT").text("timeInForce", super::api::tif_in(tif)),
    }
}

/// How far a move came: Binance says it beside its refusal.
fn moved_of(r: &Said) -> Moved {
    let how = |k: &str| at(r.beside(), k);
    let why = |k: &str| Some(refused(how(k), true));
    match (&r.no, how("cancelResult").text()) {
        (None, _) => Moved { off: true, on: true, ..Moved::default() },
        (_, "SUCCESS") => Moved { off: true, why: why("newOrderResponse"), ..Moved::default() },
        (_, "FAILURE") => Moved { why: why("cancelResponse"), ..Moved::default() },
        (no, _) => Moved { why: no.clone(), ..Moved::default() },
    }
}

fn cid_of(r: &Ref) -> Option<Name> {
    r.cid.clone().or_else(|| r.order.as_ref()?.cloid.clone())
}

fn cancel(m: &Market, name: &str) -> Row {
    Row::default().text("symbol", &m.symbol).text("origClientOrderId", name)
}

impl BinanceDesk {
    fn no_pairs(&self, a: &Account) -> bool {
        a.hub.markets.borrow().spot_by_symbol.is_empty()
    }

    // ---- its line ----

    pub fn up_spot(&self, a: &Account) {
        let w = &self.0.wallet;
        w.barred.set(false);
        w.apart.up();
        self.read_spot(a);
    }

    pub fn down_spot(&self, a: &Account, why: &str, first: bool) {
        if first {
            a.complain(&format!("Spot: {why}"), f64::INFINITY);
        }
        // A key Binance refuses for spot has no spot orders tradoor could cancel.
        self.0.wallet.barred.set(has(&why, "for spot"));
        if self.0.wallet.barred.get() {
            a.ledger.borrow_mut().spot_known = true;
            a.changed();
        }
    }

    pub fn heard_spot(&self, a: &Account, e: &Json) {
        match at(e, "e").text() {
            "executionReport" => self.heard_pair(a, e),
            "outboundAccountPosition" => {
                let rows = at(e, "B").list();
                let new = {
                    let (ms, worth) = (a.hub.markets.borrow(), self.0.wallet.values.borrow());
                    rows.iter().any(|b| {
                        let asset = at(b, "a").text();
                        num(b, "f") + num(b, "l") > 0.0 && asset != "USDT" && !worth.has(asset) && ms.spot_by_symbol.has(&format!("{asset}USDT"))
                    })
                };
                let list = rows.iter().map(|b| holding(&self.0.wallet.values.borrow(), at(b, "a").text(), num(b, "f"), num(b, "l"))).collect();
                a.keep(|l, ms| l.own(ms, list, None));
                // A coin just bought has no price here yet.
                if new {
                    self.read_spot(a);
                }
            }
            "eventStreamTerminated" => a.hub.run.act(Act::Reopen { account: a.id.clone(), line: SPOT }),
            _ => {}
        }
    }

    fn heard_pair(&self, a: &Account, e: &Json) {
        let (w, text) = (&self.0.wallet, |k: &str| at(e, k).text());
        // A cancel comes under a name of its own, the order's beside it.
        let name = if text("C").is_empty() { text("c") } else { text("C") };
        let row = Seen { symbol: text("s"), id: text("i"), name, buy: text("S") == "BUY", kind: text("o"), tif: text("f"), size: num(e, "q"), filled: num(e, "z"), price: num(e, "p"), stop: num(e, "P"), status: text("X"), made: num(e, "O"), at: num(e, "T") };
        w.apart.touch(&row.symbol.into());
        a.keep(|l, ms| {
            if text("x") == "TRADE" {
                let fills = self.fill(l, ms, e, row.symbol, PUSHED, row.buy, at(e, "m").yes(), name).into_iter().collect();
                l.filled(fills);
            }
            let Some(mut t) = self.pair_told(l, ms, &row) else { return };
            t.why = ended(row.status, text("eR"), text("r")).map(Into::into);
            if !t.open && let Some(kept) = w.moving.borrow_mut().get_mut(&t.id) {
                *kept = Some(t);
                return;
            }
            l.tell(vec![t], None);
        });
    }

    // ---- read ----

    /// Read again, with the line up: beside what it pushes.
    pub fn read_spot(&self, a: &Account) {
        if a.line(SPOT) {
            let me = self.clone();
            a.go(|a| async move { me.read_wallet(&a).await; });
        }
    }

    /// Read whole, for one who waits for it: false, it could not be. A key that is not for spot has nothing there.
    pub async fn whole_wallet(&self, a: &Account) -> bool {
        self.0.wallet.barred.get() || self.no_pairs(a) || (a.ready(SPOT).await && self.read_wallet(a).await)
    }

    async fn read_wallet(&self, a: &Account) -> bool {
        // The orders' names come with the list of pairs: read again once it is there.
        if self.no_pairs(a) {
            return false;
        }
        let known = self.0.wallet.apart.one_read(|| a.line(SPOT), || Box::pin(self.read_pairs(a))).await;
        // With the line down, it is read as soon as that is up.
        if !known && a.line(SPOT) {
            a.unread();
        }
        known
    }

    async fn read_pairs(&self, a: &Account) -> bool {
        let apart = &self.0.wallet.apart;
        let asked = a.keep(|l, _| l.asking());
        let got = all(vec![Box::pin(spot(a, "account.status", Row::default().text("omitZeroBalances", "true"), None)) as Soon<Got>, Box::pin(spot(a, "openOrders.status", Row::default(), None))]).await;
        let (own, open) = (got[0].read(), got[1].read());
        let balances = at(own.result(), "balances").list();
        let pairs: Vec<Name> = {
            let ms = a.hub.markets.borrow();
            balances.iter().map(|b| format!("{}USDT", at(b, "asset").text()).into()).filter(|s: &Name| ms.spot_by_symbol.has(s)).collect()
        };
        let known = own.no.is_none();
        // What filled is told before the orders that are gone for it.
        if known {
            self.price(a, &pairs).await;
        }
        let read = apart.fills_read() || (known && self.read_trades(a, &pairs).await);
        if let Some(rows) = open.rows() {
            a.keep(|l, ms| {
                let list = rows
                    .iter()
                    .filter_map(|o| {
                        apart.ordered(&at(o, "symbol").text().into());
                        self.pair_told(l, ms, &listed(o))
                    })
                    .collect();
                l.tell(list, Some(Whole { of: &|o| is_spot(&o.coin), asked }));
                l.spot_known = true;
            });
        }
        if known {
            let list = balances.iter().map(|b| holding(&self.0.wallet.values.borrow(), at(b, "asset").text(), num(b, "free"), num(b, "locked"))).collect();
            a.keep(|l, ms| l.own(ms, list, Some(asked)));
        }
        known && open.rows().is_some() && read
    }

    /// What one of each coin owned is worth, for those with a market.
    async fn price(&self, a: &Account, pairs: &[Name]) {
        if pairs.is_empty() {
            return;
        }
        let mut list = String::new();
        for symbol in pairs {
            list.push(if list.is_empty() { '[' } else { ',' });
            quote(&mut list, symbol);
        }
        list.push(']');
        let got = spot(a, "ticker.price", Row::default().raw("symbols", &list), None).await;
        let mut worth = self.0.wallet.values.borrow_mut();
        for t in got.read().list() {
            if let Some(asset) = at(t, "symbol").text().strip_suffix("USDT") {
                worth.set(&asset.into(), num(t, "price"));
            }
        }
    }

    /// The latest fills of the coins owned or on order, and of those on order again after the line was down: Binance
    /// lists them a pair at a time.
    async fn read_trades(&self, a: &Account, pairs: &[Name]) -> bool {
        let apart = &self.0.wallet.apart;
        let symbols = apart.unread(pairs.iter().cloned());
        let got = pooled(symbols.len(), 3, |i| Box::pin(spot(a, "myTrades", Row::default().text("symbol", &symbols[i]).num("limit", 50.0), None))).await;
        let read: Vec<Said> = got.iter().map(Got::read).collect();
        a.keep(|l, ms| {
            let of = |f: &Json| self.fill(l, ms, f, at(f, "symbol").text(), LISTED, at(f, "isBuyer").yes(), at(f, "isMaker").yes(), "");
            let mut fills: Vec<Fill> = read.iter().flat_map(|r| r.list()).filter_map(of).collect();
            tradoor_core::sort::insertion_sort_by(&mut fills, |x, y| x.time < y.time);
            l.filled(fills);
        });
        let all = read.iter().all(|r| r.no.is_none());
        if all {
            apart.fills_came();
        }
        all
    }

    #[allow(clippy::too_many_arguments)]
    fn fill(&self, l: &Ledger, ms: &Markets, f: &Json, symbol: &str, parts: Parts, buy: bool, maker: bool, name: &str) -> Option<Fill> {
        let m = ms.symbol(symbol, true)?;
        let [id, order, price, size, fee, asset, time] = parts.map(|k| at(f, k));
        let (price, asset) = (price.num(), asset.text());
        let one = self.0.wallet.values.borrow().get(asset).copied().unwrap_or_else(|| l.usd_of(ms, asset, &m.coin, price));
        Some(Fill {
            coin: m.coin.clone(),
            price,
            size: size.num(),
            buy,
            time: time.num(),
            dir: dir_of(&m.coin, buy, None),
            pnl: 0.0,
            fee: fee.num() * one,
            oid: 0,
            tid: 0,
            xid: format!("s{symbol}:{}", id.text()).into(),
            crossed: !maker,
            cloid: Some(name).filter(|c| !c.is_empty()).map(Into::into),
            order: format!("s{}", order.text()).into(),
        })
    }

    /// An order as Binance tells of it, under the name it has here; the one it has there is kept.
    fn pair_told(&self, l: &Ledger, ms: &Markets, o: &Seen) -> Option<Told> {
        let m = ms.symbol(o.symbol, true)?;
        let (id, name): (Name, Name) = (format!("s{}", o.id).into(), o.name.into());
        let open = is_open(o.status);
        let mut names = self.0.wallet.names.borrow_mut();
        if open {
            names.set(&id, name.clone());
            names.keep(NAMES);
        } else {
            names.take(&id);
        }
        let cloid = l.known_as(Some(name));
        let market = o.kind == "MARKET" || cloid.as_deref().is_some_and(is_market_id);
        // A stop placed on Binance itself: listed, and cancelled like any other.
        let has = |w: &str| has(o.kind, w);
        let tp = has("TAKE_PROFIT");
        let stop = o.stop > 0.0 && (tp || has("STOP_LOSS"));
        let order = Order {
            coin: m.coin.clone(),
            oid: 0,
            cloid,
            buy: o.buy,
            price: if market { 0.0 } else { o.price },
            size: left(o.size, o.filled, m.grid.sz_decimals),
            whole: o.size,
            kind: match (stop, tp, has("LIMIT")) {
                (true, true, true) => "Take Profit Limit",
                (true, true, false) => "Take Profit Market",
                (true, false, true) => "Stop Limit",
                (true, false, false) => "Stop Market",
                _ if market => "Market",
                _ => "Limit",
            },
            trigger: stop.then_some(o.stop),
            condition: if stop { waits(tp != o.buy, o.stop) } else { String::new() },
            reduce_only: false,
            of_position: false,
            tif: if market { None } else if o.kind == "LIMIT_MAKER" { Some(Tif::Alo) } else { tif_out(o.tif) },
            time: if o.made > 0.0 { o.made } else { o.at },
        };
        Some(Told { id, open, past: Past { order, status: status_of(o.status), at: o.at }, why: None, avg: 0.0 })
    }

    // ---- orders ----

    pub async fn place_spot(&self, a: &Account, k: &Ask, halts: u32) -> No {
        self.0.wallet.apart.touch(&k.m.symbol);
        spot(a, "order.place", limit(&k.m, k.buy, k.size, k.price, k.tif, &k.id).text("newOrderRespType", "RESULT"), Some(halts)).await.no()
    }

    /// The names Binance may have an order under, the likeliest first: the one it was told of under; or, not told of yet or
    /// its move never answered, those it was sent under.
    fn names(&self, a: &Account, r: &Ref) -> Vec<Name> {
        let mut out: Vec<Name> = r.id.as_ref().and_then(|id| self.0.wallet.names.borrow().get(id).cloned()).into_iter().collect();
        for name in cid_of(r).map_or(Vec::new(), |cid| a.ledger.borrow().names_of(&cid)).into_iter().rev() {
            if !out.contains(&name) {
                out.push(name);
            }
        }
        out
    }

    pub async fn cancel_spot(&self, a: &Account, r: &Ref) -> No {
        let mut no = Some(NO_ORDER.into());
        for name in self.names(a, r) {
            no = spot(a, "order.cancel", cancel(&r.m, &name), None).await.no();
            if !no.as_deref().is_some_and(gone) {
                break;
            }
        }
        no
    }

    /// `size`: the order's whole size, where it is not there to say what is left of it.
    pub async fn move_spot(&self, a: &Account, r: &Ref, price: f64, size: f64, buy: bool) -> No {
        let (m, w, halts) = (&r.m, &self.0.wallet, a.halts.get());
        let (Some(cid), Some(was)) = (cid_of(r), self.names(a, r).into_iter().next()) else { return Some(NO_ORDER.into()) };
        // What has filled stays filled: the new order is for the rest.
        let left = r.order.as_ref().map_or(size, |o| o.size);
        if left < m.grid.min_qty || left * price < m.grid.min_usd {
            return Some(format!("{}: it stays where it is", too_small(NAME)));
        }
        let tif = r.order.as_ref().and_then(|o| o.tif).unwrap_or(Tif::Gtc);
        let id = a.id_for(true, false);
        a.keep(|l, _| l.goes_as(&cid, &id));
        if let Some(from) = &r.id {
            w.moving.borrow_mut().set(from, None);
        }
        let done = if r.order.as_ref().is_some_and(|o| o.size < o.whole) {
            // One filling already may fill more on the way: off first, and what its cancel says is left goes on.
            let off = async {
                let got = spot(a, "order.cancel", cancel(m, &was), None).await;
                let r = got.read();
                (r.no.clone(), num(r.result(), "executedQty"))
            };
            let on = |rest: f64| spot(a, "order.place", limit(m, buy, rest, price, tif, &id).text("newOrderRespType", "RESULT"), Some(halts));
            off_on(NAME, r, price, Box::pin(off), |rest| Box::pin(async move { on(rest).await.no() })).await
        } else {
            let row = limit(m, buy, left, price, tif, &id).text("cancelReplaceMode", "STOP_ON_FAILURE");
            // Filled in part on the way, it is left alone: the size asked for would be more than the rest.
            let row = row.text("cancelRestrictions", "ONLY_NEW").text("cancelOrigClientOrderId", &was);
            moved_of(&spot(a, "order.cancelReplace", row, Some(halts)).await.read())
        };
        let kept = r.id.as_ref().and_then(|from| w.moving.borrow_mut().take(from)).flatten();
        a.keep(|l, _| {
            if done.on {
                if let Some(from) = &r.id {
                    l.forget(from);
                }
                return l.renamed(&cid, &id, r.id.as_ref(), Some(done.had));
            }
            if !done.why.as_deref().is_some_and(unanswered) {
                l.not_as(&cid, &id);
            }
            if let Some(t) = kept {
                l.tell(vec![t], None);
            }
        });
        if done.on { None } else { Some(unmoved(done)) }
    }

    // ---- what is over ----

    pub async fn look_spot(&self, a: &Account, m: &Market, name: &str) -> Result<Option<Told>, String> {
        let got = spot(a, "order.status", cancel(m, name), None).await;
        let r = got.read();
        if let Some(no) = r.no {
            return Err(no);
        }
        let (o, filled) = (r.result(), num(r.result(), "executedQty"));
        let avg = if filled > 0.0 { num(o, "cummulativeQuoteQty") / filled } else { 0.0 };
        Ok(self.pair_told(&a.ledger.borrow(), &a.hub.markets.borrow(), &listed(o)).map(|t| Told { avg, ..t }))
    }

    pub async fn past_spot(&self, a: &Account) -> Vec<Told> {
        if !a.line(SPOT) {
            return Vec::new();
        }
        let symbols = self.0.wallet.apart.last(10);
        let got = pooled(symbols.len(), 3, |i| Box::pin(spot(a, "allOrders", Row::default().text("symbol", &symbols[i]).num("limit", 50.0), None))).await;
        let (l, ms) = (a.ledger.borrow(), a.hub.markets.borrow());
        let mut out = Vec::new();
        for got in &got {
            out.extend(got.read().list().iter().filter_map(|o| self.pair_told(&l, &ms, &listed(o))));
        }
        out
    }
}
