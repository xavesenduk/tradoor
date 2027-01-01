// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! An account's spot wallet on BingX: apart from its perpetuals there, with the
//! same key, a stream of its own, and market and limit orders. The demo has
//! none, and a key may be for the perpetuals alone.

use crate::cell::Cell;

use super::api::{query, Got, Op, Params};
use super::desk::{BingxDesk, Seen, Soonest, SPOT};
use super::moves::by;
use super::demo;
use super::words::GONE;
use crate::account::Account;
use crate::apart::Apart;
use crate::figures::or;
use crate::hub::Markets;
use crate::json::{at, num, Json, Query};
use crate::kinds::{is_spot, Ask, Fill, Holding, Name, No, Ref};
use crate::ledger::{dir_of, Ledger, Whole};
use crate::run::{all, pooled, Act, Soon};
use crate::words::{has, key_refused};

#[derive(Default)]
pub struct Wallet {
    pub apart: Apart,
    /// The key is not for spot.
    refused: Cell<bool>,
    beats: Cell<u32>,
}

/// A pair's fill, by the names a list or the stream has for its parts.
fn fill_of(l: &Ledger, ms: &Markets, f: &Json, names: [&str; 8], buy: bool, maker: bool, cid: &str) -> Option<Fill> {
    let [symbol, id, order, price, size, fee, asset, time] = names.map(|k| at(f, k));
    let m = ms.symbol(symbol.text(), true)?;
    let price = price.num();
    Some(Fill {
        coin: m.coin.clone(),
        price,
        size: size.num(),
        buy,
        time: time.num(),
        dir: dir_of(&m.coin, buy, None),
        pnl: 0.0,
        // A fee is told as what it took from the wallet, below zero, on the stream and in the list alike.
        fee: -fee.num() * l.usd_of(ms, asset.text(), &m.coin, price),
        oid: 0,
        tid: 0,
        xid: format!("s{}:{}", m.symbol, id.text()).into(),
        crossed: !maker,
        cloid: Some(cid).filter(|c| !c.is_empty()).map(Into::into),
        order: format!("s{}", order.text()).into(),
    })
}

impl BingxDesk {
    fn has_spot(&self, a: &Account) -> bool {
        !demo(&a.hub) && !a.hub.markets.borrow().spot_by_symbol.is_empty()
    }

    // ---- its stream ----

    pub fn up_spot(&self, a: &Account) {
        self.0.wallet.apart.up();
        self.read_spot(a);
    }

    /// With its stream down nothing else tells what happens here: the perpetuals' own may well be up. A key that is not for
    /// spot is asked about once a minute.
    pub fn beat_spot(&self, a: &Account) {
        let w = &self.0.wallet;
        let n = w.beats.replace(w.beats.get() + 1) + 1;
        if n.is_multiple_of(if w.refused.get() { 12 } else { 2 }) && !a.line(SPOT) {
            self.read_spot(a);
        }
    }

    pub fn heard_spot(&self, a: &Account, m: &Json) {
        let e = if *at(m, "data") == Json::Null { m } else { at(m, "data") };
        match at(e, "e").text() {
            "executionReport" => {
                self.0.halves[1].heard.set(a.now());
                self.heard_pair(a, e);
            }
            "ACCOUNT_UPDATE" => self.soon(a, Soonest::Balances),
            what => {
                if what == "listenKeyExpired" || has(at(e, "dataType").text(), "listenKeyExpired") {
                    a.hub.run.act(Act::Reopen { account: a.id.clone(), line: SPOT });
                }
            }
        }
    }

    fn heard_pair(&self, a: &Account, e: &Json) {
        let text = |k: &str| at(e, k).text();
        let cid = if text("C").is_empty() { text("c") } else { text("C") };
        self.0.wallet.apart.touch(&text("s").into());
        let row = Seen {
            spot: true,
            symbol: text("s"),
            id: text("i"),
            cid,
            buy: text("S") == "BUY",
            side: "",
            kind: text("o"),
            size: num(e, "q"),
            filled: num(e, "z"),
            price: num(e, "p"),
            trigger: if *at(e, "P") == Json::Null { num(e, "sp") } else { num(e, "P") },
            status: text("X"),
            made: num(e, "O"),
            at: or(num(e, "T"), num(e, "E")),
            ..Seen::default()
        };
        a.keep(|l, ms| {
            if text("x") == "TRADE" && num(e, "l") > 0.0 {
                l.filled(fill_of(l, ms, e, ["s", "t", "i", "L", "l", "n", "N", "T"], row.buy, at(e, "m").yes(), cid).into_iter().collect());
            }
            if !self.0.replaced.borrow().has(&row.id()) {
                self.land(a, l, ms, &row);
            }
        });
        self.soon(a, Soonest::Balances);
    }

    // ---- read, over REST ----

    pub fn read_spot(&self, a: &Account) {
        let me = self.clone();
        a.go(|a| async move { me.read_wallet(&a).await; });
    }

    /// Whole, one read at a time: asked for during one, it is read once more, and both who asked wait for that. False: it
    /// could not be.
    pub async fn read_wallet(&self, a: &Account) -> bool {
        // The orders' names come with the list of pairs: read again once it is there.
        if !self.has_spot(a) {
            return false;
        }
        let known = self.0.wallet.apart.one_read(|| !a.stopped(), || Box::pin(self.read_pairs(a))).await;
        if !known {
            a.unread();
        }
        known
    }

    async fn read_pairs(&self, a: &Account) -> bool {
        let w = &self.0.wallet;
        let asked = a.keep(|l, _| l.asking());
        let (orders, assets) = (Cell::new(Got::default()), Cell::new(None));
        all(vec![
            Box::pin(async { orders.set(self.ask(a, Op::SpotOpen, Query::default()).await) }) as Soon<()>,
            Box::pin(async { assets.set(self.read_balances(a).await) }),
        ])
        .await;
        let (orders, assets) = (orders.take(), assets.take());
        // A key that is not for spot: there is nothing of it to read.
        w.refused.set(orders.no.as_deref().is_some_and(key_refused));
        if w.refused.get() {
            a.keep(|l, _| l.spot_known = true);
            return true;
        }
        // What filled is told before the orders that are gone for it: with the stream down nothing else tells it.
        let read = if w.apart.fills_read() && a.line(SPOT) {
            true
        } else if let Some(assets) = &assets {
            self.read_trades(a, assets).await
        } else {
            false
        };
        if orders.no.is_none() {
            let d = orders.data();
            a.keep(|l, ms| {
                let list = self.open_in(l, ms, &d, true);
                for t in &list {
                    if let Some(m) = ms.by_coin.get(&t.past.order.coin) {
                        w.apart.ordered(&m.symbol);
                    }
                }
                l.tell(list, Some(Whole { of: &|o| is_spot(&o.coin), asked }));
                l.spot_known = true;
            });
        }
        orders.no.is_none() && assets.is_some() && read
    }

    /// What the wallet holds, and which coins: the stream says that it changed, the list by how much.
    pub async fn read_balances(&self, a: &Account) -> Option<Vec<Name>> {
        let asked = a.keep(|l, _| l.asking());
        let got = Cell::new(Got::default());
        all(vec![Box::pin(async { got.set(self.ask(a, Op::SpotBalance, Query::default()).await) }) as Soon<()>, Box::pin(self.0.own.price(&a.hub))]).await;
        let got = got.take();
        if got.no.is_some() {
            return None;
        }
        let d = got.data();
        let list: Vec<Holding> = {
            let worth = self.0.own.0.of.borrow();
            at(&d, "balances")
                .list()
                .iter()
                .map(|x| {
                    let (asset, free) = (at(x, "asset").text(), num(x, "free"));
                    let amount = free + num(x, "locked");
                    Holding { asset: asset.into(), amount, available: free, value: amount * if asset == "USDT" { 1.0 } else { worth.get(asset).copied().unwrap_or(0.0) } }
                })
                .filter(|h| h.amount > 0.0)
                .collect()
        };
        let assets = list.iter().map(|h| h.asset.clone()).collect();
        a.keep(|l, ms| l.own(ms, list, Some(asked)));
        Some(assets)
    }

    /// The latest fills of the coins owned or on order; after that, of those on order.
    async fn read_trades(&self, a: &Account, assets: &[Name]) -> bool {
        let w = &self.0.wallet;
        let symbols = {
            let ms = a.hub.markets.borrow();
            w.apart.unread(assets.iter().map(|x| format!("{x}-USDT").into()).filter(|s: &Name| ms.spot_by_symbol.has(s)))
        };
        let lists = pooled(symbols.len(), 3, |i| Box::pin(self.ask(a, Op::SpotFills, Query::default().with("symbol", &symbols[i]).with("limit", "50")))).await;
        a.keep(|l, ms| {
            let mut fills: Vec<Fill> = Vec::new();
            for got in lists.iter().filter(|g| g.no.is_none()) {
                let d = got.data();
                let names = ["symbol", "id", "orderId", "price", "qty", "commission", "commissionAsset", "time"];
                fills.extend(at(&d, "fills").list().iter().filter_map(|f| fill_of(l, ms, f, names, at(f, "isBuyer").yes(), at(f, "isMaker").yes(), "")));
            }
            tradoor_core::sort::insertion_sort_by(&mut fills, |x, y| x.time < y.time);
            l.filled(fills);
        });
        let read = lists.iter().all(|g| g.no.is_none());
        if read {
            w.apart.fills_came();
        }
        read
    }

    // ---- orders ----

    pub async fn place_spot(&self, a: &Account, k: &Ask, halts: u32) -> No {
        self.0.wallet.apart.touch(&k.m.symbol);
        let since = a.now();
        let no = self.enter(a, Op::SpotOrder, query(&self.limit(a, &k.m, k.buy, k.size, k.price, k.tif, false, &k.id)), Some(halts)).await.no;
        self.see(a, true);
        self.due(a, true, since, std::slice::from_ref(&no));
        no
    }

    pub async fn cancel_spot(&self, a: &Account, r: &Ref) -> No {
        let named = self.named(a, r);
        if named == (None, None) {
            return Some(GONE.into());
        }
        let since = a.now();
        let mut p: Params = vec![("symbol", r.m.symbol.to_string())];
        by(&mut p, &named, "orderId", "clientOrderId");
        let no = self.ask(a, Op::SpotCancel, query(&p)).await.no;
        self.see(a, true);
        self.due(a, true, since, std::slice::from_ref(&no));
        no
    }
}
