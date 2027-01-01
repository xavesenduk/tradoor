// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Orders on an account: placed, moved, cancelled, its TP / SL and leverage,
//! and an algo's own. Each is held to the limits here, before the exchange's
//! own words come into it.

use std::rc::Rc;

use crate::account::{Account, JUST_UP_MS};
use crate::figures::{fixed, least, most, print, round, some};
use crate::hub::Afresh;
use crate::kinds::{is_spot, Ask, Child, ChildNow, Held, Leg, Legs, Look, Market, Name, No, Order, Paid, Past, Ref, Request, StopAsk, Tif, Told};
use crate::ledger::Whole;
use crate::limits::{guard, is_partial, market_bound, partial_size, spot_refusal, tpsl_of, Exit, Floor, Kind, SPOT_REDUCE};
use crate::run::{all, Over, Soon};
use crate::words::{gone, no_such, not_now, unanswered, HALTED};

/// An entry's position is shown by the account's stream within this, and looked for so often.
const FILLED_MS: f64 = 1_000.0;
const LOOK_MS: f64 = 50.0;

/// Why it may not go: it is for another market, or for none.
type Checked<T> = Result<T, String>;

impl Account {
    fn not_here(&self, coin: &str) -> String {
        format!("{coin} is not traded on {}", self.hub.name())
    }

    /// A market order's price: the slippage guard past the best, inside what the exchange lets a limit be from the mark.
    fn within(&self, m: &Market, buy: bool, bound: f64) -> f64 {
        let mark = self.hub.markets.borrow().price(&m.coin);
        // A little inside the band: the mark moves while the order is on its way.
        let edge = if m.band > 0.0 && mark > 0.0 { mark * (1.0 + if buy { 1.0 } else { -1.0 } * m.band * 0.9) } else { bound };
        m.grid.px_within(if buy { least(bound, edge) } else { most(bound, edge) }, buy)
    }

    /// The first refusal said. Any refused for the position mode was not taken, and goes once more in the other.
    async fn send_all(&self, asks: Vec<Ask>) -> No {
        let on = asks.iter().map(|a| (a.id.clone(), a.m.clone())).collect();
        let halts = self.opening(asks.iter().any(|a| !a.reduce_only));
        self.away(on, Box::pin(async {
            let no = self.sent(&asks).await;
            let wrong = |no: &No| no.as_deref().is_some_and(|x| self.desk.wrong_mode(x));
            let mut again: Vec<Ask> = asks.iter().zip(&no).filter(|(_, no)| wrong(no)).map(|(a, _)| a.clone()).collect();
            if again.is_empty() {
                self.untaken(&asks, &no);
                return no.into_iter().flatten().next();
            }
            self.desk.other_mode(self, &mut again);
            let on = again.iter().map(|a| (a.id.clone(), a.m.clone())).collect();
            let then = if self.halted(halts) { vec![Some(HALTED.into()); again.len()] } else { self.away(on, Box::pin(self.sent(&again))).await };
            let no: Vec<No> = no.into_iter().map(|x| if wrong(&x) { None } else { x }).collect();
            self.untaken(&asks, &no);
            self.untaken(&again, &then);
            no.into_iter().chain(then).flatten().next()
        }))
        .await
    }

    async fn sent(&self, asks: &[Ask]) -> Vec<No> {
        let no = self.desk.send(self, asks).await;
        #[cfg(feature = "checks")]
        asks.iter().zip(&no).for_each(|(a, no)| self.hub.run.act(crate::run::Act::Sent { id: a.id.clone(), no: no.clone() }));
        no
    }

    /// An algo's order the exchange refused is known never to have been.
    fn untaken(&self, asks: &[Ask], no: &[No]) {
        let l = &mut *self.ledger.borrow_mut();
        for (a, why) in asks.iter().zip(no) {
            if why.as_deref().is_some_and(|w| !unanswered(w)) && l.kids.has(&a.id) {
                l.untaken.set(&a.id, ());
            }
        }
    }

    /// Orders on their way until `sent` ends.
    async fn away<T>(&self, on: Vec<(Name, Rc<Market>)>, sent: Soon<'_, T>) -> T {
        let (over, from) = (Over::default(), self.now());
        for (id, m) in &on {
            self.sending.borrow_mut().set(id, (m.clone(), over.clone()));
        }
        let came = sent.await;
        for (id, _) in &on {
            self.sending.borrow_mut().take(id);
        }
        // Taken as the stream was only just asked for, or before it was: it may not tell of them, and the lists were read before them.
        let up = self.up_at.get();
        if (self.now() - up < JUST_UP_MS || up >= from) && !self.stopped() {
            self.catch_up();
        }
        over.set();
        came
    }

    pub async fn place(&self, req: Request) -> No {
        let Some(m) = self.market(&req.coin) else { return Some(self.not_here(&req.coin)) };
        if !self.trades() {
            return Some(crate::words::WATCHING.into());
        }
        let [price, trigger, tp, sl] = [req.price, req.trigger, req.tp, req.sl].map(|p| m.grid.near(p));
        let req = Request { price, trigger, tp, sl, ..req };
        match self.checked(&m, &req).await {
            Err(no) => return Some(no),
            Ok((what, work)) => {
                if let Some(no) = self.noted(Some(what), work).await {
                    return Some(no);
                }
            }
        }
        let exits = !m.spot() && req.kind == Kind::Market && (some(req.tp) || some(req.sl)) && self.desk.exits_after();
        if exits { self.exits_now(&m, &req).await } else { None }
    }

    /// The TP / SL of an entry that has just filled, put on the position it made.
    async fn exits_now(&self, m: &Rc<Market>, req: &Request) -> No {
        let there = || self.ledger.borrow().positions.values().any(|p| p.coin == m.coin && some(p.size) && (p.size > 0.0) == req.buy);
        let mut waited = 0.0;
        while !there() && waited < FILLED_MS {
            self.hub.run.sleep(LOOK_MS).await;
            waited += LOOK_MS;
        }
        let read = there() || self.desk.read_account(self).await;
        let no = if there() {
            self.exits(&m.coin, Some(req.tp).filter(|v| some(*v)), Some(req.sl).filter(|v| some(*v)), 1.0).await?
        } else if read {
            format!("There is no {} position on that side for it to guard", m.coin)
        } else {
            format!("The account could not be read after: check it on {}", self.hub.name())
        };
        Some(format!("The entry filled, its TP / SL did not go on. {no}"))
    }

    /// An order held to the limits: what it is in words, and its way to the exchange, not yet begun.
    async fn checked<'a>(&'a self, m: &Rc<Market>, req: &Request) -> Checked<(String, Soon<'a, No>)> {
        let cannot = if m.spot() {
            spot_refusal(req.kind, req.tp, req.sl, req.reduce_only).map(String::from)
        } else {
            self.desk.cannot(req)
        };
        if let Some(no) = cannot {
            return Err(no);
        }
        let halts = self.halts.get();
        let book = match self.hub.best(&req.coin).await {
            Ok(b) => Some(b),
            Err(_) => self.hub.markets.borrow().best(&req.coin),
        };
        if self.halts.get() != halts {
            return Err(HALTED.into());
        }
        // No more than there is to reduce: an exchange may refuse the whole order for it.
        let any = req.reduce_only && self.desk.reduces_any();
        let held = if req.reduce_only && !any { self.ledger.borrow().positions.values().filter(|p| p.coin == req.coin && (p.size < 0.0) == req.buy).fold(0.0, |s, p| s + p.size.abs()) } else { 0.0 };
        let size = m.grid.on_step(if held > 0.0 { least(req.size, held) } else { req.size });
        // Off the grid, and all of it asked for: closed whole, where the exchange has a word for that.
        let whole = held > 0.0 && req.kind == Kind::Market && self.desk.closes_all() && some(req.size) && req.size >= m.grid.on_step(held) && held - m.grid.on_step(held) > m.grid.step * 1e-6;
        let size = if whole { held } else { size };
        if !(size > 0.0) || (size < m.grid.min_qty && !any && !whole) {
            return Err(format!("Below {}'s smallest size on {}, {}", m.coin, self.hub.name(), print(most(m.grid.min_qty, m.grid.step))));
        }
        let floor = Floor { coin: &m.coin, sz_decimals: m.grid.sz_decimals, min_usd: m.grid.min_usd };
        let side = if req.buy { "Buy" } else { "Sell" };
        let market = req.kind == Kind::Market;
        let id = self.id_for(m.spot(), market);
        if matches!(req.kind, Kind::Stop | Kind::StopLimit) {
            if !(req.trigger > 0.0) {
                return Err("A stop needs its trigger price".into());
            }
            let limit = req.kind == Kind::StopLimit;
            // Held to the most an order may be worth; not to the price guard, as it waits away from the price by design.
            if let Some(no) = guard(&floor, None, req.buy, size, if limit { req.price } else { req.trigger }, &req.guards, req.reduce_only) {
                return Err(no);
            }
            // A buy stop waits for the price to rise to it, a sell stop for it to fall; on the other side it is a take profit.
            let tp = tpsl_of(req.buy, req.trigger, book) == Exit::Tp;
            let what = format!("{side} {} {} stop @ {}{}", print(size), m.coin, print(req.trigger), if limit { format!(", limit {}", print(req.price)) } else { String::new() });
            let ask = StopAsk { m: m.clone(), buy: req.buy, size, trigger: req.trigger, rise: tp != req.buy, tp, limit, price: req.price, reduce_only: req.reduce_only, id: id.clone() };
            return Ok((what, Box::pin(self.away(vec![(id, m.clone())], self.desk.send_stop(self, ask)))));
        }
        let best = book.map_or(0.0, |b| if req.buy { b.ask } else { b.bid });
        if let Some(no) = guard(&floor, book, req.buy, size, if market { best } else { req.price }, &req.guards, req.reduce_only) {
            return Err(no);
        }
        let price = if market { self.within(m, req.buy, market_bound(req.buy, req.guards.slippage, best)) } else { req.price };
        let tif = if market { Tif::Ioc } else { req.tif.unwrap_or(Tif::Gtc) };
        let slip = market.then_some(req.guards.slippage);
        // On an exchange that keeps them on the position alone, they follow the entry.
        let (tp, sl) = if self.desk.exits_after() { (0.0, 0.0) } else { (req.tp, req.sl) };
        let ask = Ask { m: m.clone(), buy: req.buy, size, price, tif, reduce_only: req.reduce_only, id, market, slip, tp, sl };
        let mut what = format!("{side} {} {} {}", print(size), m.coin, if market { "at market".into() } else { format!("@ {}", print(req.price)) });
        for (name, at) in [("TP", tp), ("SL", sl)] {
            if some(at) {
                what.push_str(&format!(", {name} {}", print(at)));
            }
        }
        Ok((what, Box::pin(self.send_all(vec![ask]))))
    }

    /// A client order id of tradoor's own: letters and digits, 32 at most. A market order's has an x after the mark: it
    /// goes as a limit, and the exchange calls it a limit; this is how tradoor knows it again, after a refresh too.
    pub fn client_id(&self, market: bool) -> Name {
        self.id_for(false, market)
    }

    /// The same with the partner's code of that kind of market before it, where the exchange has one there.
    pub fn id_for(&self, spot: bool, market: bool) -> Name {
        if let Some(id) = self.hub.own.own_id(&self.hub.run, market) {
            return id;
        }
        let mut id = format!("{}{}{}", self.hub.codes.borrow()[usize::from(spot)], self.hub.own.prefix(), if market { "tdx" } else { "td" });
        base36(&mut id, self.now().max(0.0) as u64);
        base36(&mut id, self.hub.run.chance().into());
        id.into()
    }

    // ---- an order there already ----

    /// What is under way with an order that could give it another id, or bring it there after it was cancelled.
    fn under_way(&self, r: &Ref) -> Option<Over> {
        let name = name_of(r);
        self.shifting.borrow().get(&name).cloned().or_else(|| self.sending.borrow().get(&name).filter(|_| r.order.is_none()).map(|s| s.1.clone()))
    }

    /// Whether it is on its way to another price.
    pub(crate) fn moving(&self, r: &Ref) -> bool {
        self.shifting.borrow().has(&name_of(r))
    }

    /// An order as it is by now: moved, some exchanges have it under another id.
    pub(crate) fn now_of(&self, r: Ref) -> Ref {
        let l = self.ledger.borrow();
        if let Some(o) = r.id.as_ref().and_then(|id| l.open.get(id)) {
            return Ref { order: Some(o.clone()), ..r };
        }
        let Some(cid) = r.cid.clone().or_else(|| r.order.as_ref()?.cloid.clone()) else { return r };
        match l.by_cid(&cid) {
            Some((id, o)) => Ref { id: Some(id.clone()), cid: Some(cid), order: Some(o.clone()), m: r.m },
            None => Ref { id: None, cid: Some(cid), ..r },
        }
    }

    /// One order's moves go one after another: each may be known by an id the last one gave it, or be a new order in its place.
    pub(crate) async fn shift<'a>(&'a self, r: Ref, run: impl FnOnce(Ref) -> Soon<'a, No> + 'a) -> No {
        let (name, over) = (name_of(&r), Over::default());
        let before = self.under_way(&r);
        self.shifting.borrow_mut().set(&name, over.clone());
        let r = match before {
            Some(b) => {
                b.came().await;
                self.now_of(r)
            }
            None => r,
        };
        let no = run(r).await;
        let mut shifting = self.shifting.borrow_mut();
        if shifting.get(&name).is_some_and(|o| o.same(&over)) {
            shifting.take(&name);
        }
        drop(shifting);
        over.set();
        no
    }

    async fn guarded(&self, work: Soon<'_, No>) -> No {
        let over = Over::default();
        self.guarding.borrow_mut().push(over.clone());
        let no = work.await;
        self.guarding.borrow_mut().retain(|o| !o.same(&over));
        over.set();
        no
    }

    fn ref_of(&self, oid: u32, coin: &str) -> Option<Ref> {
        let m = self.market(coin)?;
        let (id, order, cid) = {
            let l = self.ledger.borrow();
            let id = l.named(oid)?.clone();
            let order = l.open.get(&id).cloned();
            let cid = if order.is_some() { None } else { l.cids.get(&id).cloned() };
            (id, order, cid)
        };
        // Gone from the list as it was clicked: moved, it is there under another id.
        if cid.is_some() {
            let now = self.now_of(Ref { m: m.clone(), id: Some(id.clone()), cid, order: None });
            if now.id.is_some() {
                return Some(now);
            }
        }
        Some(Ref { m, id: Some(id), cid: None, order })
    }

    /// Orders cancelled, each kind of market and a trigger apart: one refused stops none of the others. One on its way
    /// lands after its cancel, or under another id: it goes once it is there.
    pub async fn drop_all(&self, refs: Vec<Ref>) -> Vec<No> {
        let busy: Vec<Option<Over>> = refs.iter().map(|r| self.under_way(r)).collect();
        if busy.iter().all(Option::is_none) {
            return self.drop_now(refs).await;
        }
        let mut out: Vec<No> = refs.iter().map(|_| None).collect();
        let (mut free, mut works): (Vec<(usize, Ref)>, Vec<Soon<Vec<(usize, No)>>>) = Default::default();
        for (i, (r, over)) in refs.into_iter().zip(busy).enumerate() {
            match over {
                None => free.push((i, r)),
                Some(over) => works.push(Box::pin(async move {
                    over.came().await;
                    self.drop_now(vec![self.now_of(r)]).await.into_iter().map(|no| (i, no)).collect()
                })),
            }
        }
        let (at, free): (Vec<usize>, Vec<Ref>) = free.into_iter().unzip();
        works.insert(0, Box::pin(async move { at.into_iter().zip(self.drop_now(free).await).collect() }));
        for (i, no) in all(works).await.into_iter().flatten() {
            out[i] = no;
        }
        out
    }

    async fn drop_now(&self, refs: Vec<Ref>) -> Vec<No> {
        let kind = |r: &Ref| if r.m.spot() { 2 } else { u8::from(r.order.as_ref().is_some_and(|o| o.trigger.is_some())) };
        let mut out: Vec<No> = refs.iter().map(|_| None).collect();
        for k in 0..3 {
            let (at, some): (Vec<usize>, Vec<Ref>) = refs.iter().enumerate().filter(|(_, r)| kind(r) == k).map(|(i, r)| (i, r.clone())).unzip();
            if some.is_empty() {
                continue;
            }
            let no = self.desk.take_off(self, &some).await;
            // Not there, says the exchange: what is listed all the same in a moment is read again.
            let lost: Vec<Name> = some.iter().zip(&no).filter(|(_, no)| no.as_deref().is_some_and(gone)).filter_map(|(r, _)| r.id.clone()).collect();
            if !lost.is_empty() {
                self.go(|a| async move {
                    a.hub.run.sleep(2_000.0).await;
                    if !a.stopped() && lost.iter().any(|id| a.ledger.borrow().open.has(id)) {
                        a.snapshot();
                    }
                });
            }
            at.into_iter().zip(no).for_each(|(i, no)| out[i] = no);
        }
        out
    }

    pub async fn cancel(&self, orders: &[(Name, u32)]) -> No {
        let refs: Vec<Ref> = orders.iter().filter_map(|(coin, oid)| self.ref_of(*oid, coin)).collect();
        let one = refs.first()?;
        let what = if refs.len() > 1 { format!("Cancel {} orders", refs.len()) } else { format!("Cancel {} {}", one.m.coin, one.order.as_ref().filter(|o| o.trigger.is_some()).map_or("order", |o| o.kind)) };
        self.noted(Some(what), Box::pin(async { self.drop_all(refs).await.into_iter().flatten().next() })).await
    }

    pub async fn move_to(&self, coin: &str, oid: u32, buy: bool, price: f64) -> No {
        let Some((r, o)) = self.ref_of(oid, coin).and_then(|r| r.order.clone().map(|o| (r, o))) else { return Some(format!("No such {coin} order")) };
        let price = r.m.grid.near(price);
        if o.trigger.is_none() {
            let what = format!("Move {coin} {} to {}", if buy { "buy" } else { "sell" }, print(price));
            let amend = move |r: Ref| {
                let size = r.order.as_ref().map_or(o.whole, |o| o.whole);
                self.desk.amend(self, r, price, size, o.buy)
            };
            return self.noted(Some(what), Box::pin(self.shift(r, amend))).await;
        }
        if is_spot(coin) {
            return Some(format!("tradoor does not move a spot stop: move it on {}", self.hub.name()));
        }
        let to = move |r: Ref| -> Soon<'_, No> {
            if r.id.is_some() && r.order.is_some() { self.desk.move_trigger(self, r, price) } else { Box::pin(async { Some("It was moved a moment ago: move it from where it is now".into()) }) }
        };
        self.noted(Some(format!("Move {coin} {} to {}", o.kind, print(price))), Box::pin(self.shift(r, to))).await
    }

    // ---- leverage, margin, TP / SL ----

    pub async fn leverage(&self, coin: &str, leverage: f64, cross: bool) -> No {
        let Some(m) = self.market(coin) else { return Some(self.not_here(coin)) };
        let l = least(most(1.0, round(leverage)), m.max_leverage.get());
        let what = format!("{coin} {} {}×", if cross { "cross" } else { "isolated" }, print(l));
        let no = self.noted(Some(what), self.desk.set_leverage(self, m.clone(), l, cross)).await;
        if no.is_some() {
            return no;
        }
        self.keep(|book, ms| {
            book.set_up.set(&m.symbol, (l, cross));
            let prev = book.rooms.get(&m.coin).copied().unwrap_or_default();
            book.rooms.set(&m.coin, crate::kinds::Room { leverage: l, guess: false, cross, ..prev });
            book.room(ms, true);
        });
        self.changed();
        self.refresh();
        None
    }

    pub async fn margin(&self, coin: &str, usd: f64) -> No {
        let p = self.ledger.borrow().positions.values().find(|p| *p.coin == *coin && !p.cross).cloned();
        let (Some(m), Some(p)) = (self.market(coin), p) else { return Some(format!("No isolated {coin} position")) };
        if !(usd > 0.0) {
            return Some("Margin can only be added here".into());
        }
        let no = self.noted(Some(format!("Margin +${} {coin}", fixed(usd, 2))), self.desk.add_margin(self, m, p, usd)).await;
        self.refresh();
        no
    }

    /// The TP / SL that covers all of a position: set as the whole one's, or else a part that has come to be all of it.
    pub(crate) fn whole_legs(&self, p: &Held) -> Legs {
        let mut there = Legs::default();
        for l in self.whole_exits(p) {
            let leg = if l.order.takes_profit() { &mut there.tp } else { &mut there.sl };
            if leg.as_ref().is_none_or(|was| l.order.of_position && !was.order.of_position) {
                *leg = Some(l);
            }
        }
        there
    }

    /// Every TP and SL there is for the whole of a position: more than one of a kind where the exchange takes that.
    pub(crate) fn whole_exits(&self, p: &Held) -> Vec<Leg> {
        let is = |o: &Order| o.coin == p.coin && o.trigger.is_some() && o.reduce_only && o.buy == (p.size < 0.0) && !is_partial(o.size, o.of_position, p.size);
        self.ledger.borrow().open.iter().filter(|(_, o)| is(o)).map(|(id, o)| Leg { id: id.clone(), order: o.clone() }).collect()
    }

    /// The position's TP or SL (or both): for all of it, taking the place of the one there; or, with a `share`, a part
    /// of it beside the others.
    pub async fn exits(&self, coin: &str, tp: Option<f64>, sl: Option<f64>, share: f64) -> No {
        let held: Vec<Held> = self.ledger.borrow().positions.values().filter(|p| *p.coin == *coin && some(p.size)).cloned().collect();
        // Held both ways (hedge mode): the side the price is a take profit or a stop for, by the price now.
        let now = held.first().map_or(0.0, |p| p.value / p.size.abs());
        let long = tp.map_or(sl.unwrap_or(0.0) < now, |tp| tp > now);
        let p = if held.len() > 1 { held.iter().find(|p| (p.size > 0.0) == long) } else { held.first() };
        let (Some(m), Some(p)) = (self.market(coin), p.cloned()) else { return Some(format!("No {coin} position")) };
        if held.len() > 1 && (!(now > 0.0) || (tp.is_some() && sl.is_some_and(|sl| (sl < now) != long))) {
            return Some(format!("{coin} is held long and short: set the take profit and the stop on either side of the price"));
        }
        let (tp, sl) = (tp.map(|p| m.grid.near(p)), sl.map(|p| m.grid.near(p)));
        let no = if share < 1.0 {
            let at = tp.or(sl)?;
            let is_tp = tp.is_some();
            let taken = self.ledger.borrow().open.values().filter(|o| *o.coin == *coin && o.trigger.is_some() && o.reduce_only && o.buy == (p.size < 0.0) && is_partial(o.size, o.of_position, p.size) && is_tp == o.takes_profit()).fold(0.0, |n, o| n + o.size);
            let size = partial_size(p.size, share, taken, |x| m.grid.on_step(x));
            if !(size > 0.0) {
                return Some(if is_tp { "Partial take profits already cover the whole position" } else { "Partial stops already cover the whole position" }.into());
            }
            let what = format!("{coin} {} {}% at {}", if is_tp { "TP" } else { "SL" }, print(round(share * 100.0)), print(at));
            self.noted(Some(what), Box::pin(self.guarded(self.desk.add_exit(self, m, p, is_tp, at, size)))).await
        } else {
            let legs: Vec<String> = [("TP", tp), ("SL", sl)].iter().filter_map(|(name, at)| at.map(|at| format!("{name} {}", print(at)))).collect();
            let there = self.whole_legs(&p);
            self.noted(Some(format!("{coin} {}", legs.join(", "))), Box::pin(self.guarded(self.desk.set_exits(self, m, p, tp, sl, there)))).await
        };
        self.snapshot();
        no
    }

    /// The whole position's TP or SL is on, and what it takes the place of goes: one that would not is said.
    pub async fn stand_in(&self, m: &Rc<Market>, old: Vec<Leg>) -> No {
        let refs: Vec<Ref> = old.into_iter().map(|l| Ref { m: m.clone(), id: Some(l.id), cid: None, order: Some(l.order) }).collect();
        let no = self.desk.take_off(self, &refs).await.into_iter().flatten().find(|x| !gone(x))?;
        Some(format!("It is set, but the one there before could not be cancelled: {no}"))
    }

    /// One order put in another's place, for an exchange that keeps one of its kind: the old off, the new on. Refused,
    /// the old goes back, and it is said; not answered, it may stand, and nothing is put beside it.
    pub async fn swap(&self, off: Soon<'_, No>, on: Soon<'_, No>, back: Soon<'_, No>) -> No {
        if let Some(no) = off.await {
            return Some(no);
        }
        let not = on.await?;
        if unanswered(&not) {
            return Some(not);
        }
        Some(match back.await {
            Some(lost) => format!("{not}. The one there before went with it and could not be placed again: set it again. {lost}"),
            None => format!("{not}. The one there before stays"),
        })
    }

    pub async fn history(&self) -> Vec<Past> {
        let mut list = self.ledger.borrow().closed.clone();
        if self.reads() {
            for p in self.desk.past(self).await {
                match list.iter_mut().find(|x| x.order.oid == p.order.oid) {
                    Some(x) => *x = p,
                    None => list.push(p),
                }
            }
        }
        tradoor_core::sort::insertion_sort_by(&mut list, |a, b| a.at > b.at);
        list
    }

    pub async fn funding(&self, since: f64) -> Result<Vec<Paid>, String> {
        self.desk.funding(self, since).await
    }

    // ---- an algo's own orders, by tradoor's id ----

    pub async fn child_place(&self, children: Vec<Child>, what: Option<String>) -> No {
        let markets: Option<Vec<Rc<Market>>> = children.iter().map(|c| self.market(&c.coin)).collect();
        let Some(markets) = markets else { return Some(format!("Not traded on {}", self.hub.name())) };
        if children.iter().any(|c| is_spot(&c.coin) && c.reduce_only) {
            return Some(SPOT_REDUCE.into());
        }
        if children.iter().any(|c| is_spot(&c.coin) != is_spot(&children[0].coin)) {
            return Some("Spot and perpetual orders go apart".into());
        }
        let asks = children.into_iter().zip(markets).map(|(c, m)| {
            self.ledger.borrow_mut().kids.set(&c.id, ());
            let market = c.tif == Tif::Ioc;
            let price = if market { self.within(&m, c.buy, c.price) } else { c.price };
            Ask { buy: c.buy, size: m.grid.on_step(c.size), price, tif: c.tif, reduce_only: c.reduce_only, id: c.id, market, slip: None, tp: 0.0, sl: 0.0, m }
        });
        let asks = asks.collect();
        self.noted(what, Box::pin(self.send_all(asks))).await
    }

    /// An algo's order there already: by the exchange's id once it has been shown, by tradoor's until then.
    fn kid(&self, c: &Child) -> Option<Ref> {
        let m = self.market(&c.coin)?;
        let l = self.ledger.borrow();
        let (id, order) = l.by_cid(&c.id).map(|(id, o)| (id.clone(), o.clone())).unzip();
        Some(Ref { m, id, cid: Some(c.id.clone()), order })
    }

    pub async fn child_move(&self, c: Child, what: Option<String>) -> No {
        let Some(r) = self.kid(&c) else { return Some(format!("Not traded on {}", self.hub.name())) };
        // `c.size` is what is left to fill; an exchange takes the order's whole size, or the price alone.
        let amend = move |r: Ref| {
            let size = r.order.as_ref().map_or(c.size, |o| o.whole);
            self.desk.amend(self, r, c.price, size, c.buy)
        };
        self.noted(what, Box::pin(self.shift(r, amend))).await
    }

    pub async fn child_cancel(&self, children: &[Child], what: Option<String>) -> No {
        let refs: Vec<Ref> = children.iter().filter_map(|c| self.kid(c)).collect();
        if refs.is_empty() {
            return None;
        }
        self.noted(what, Box::pin(async { self.drop_all(refs).await.into_iter().flatten().find(|x| !gone(x)) })).await
    }

    /// How an algo's order stands, by tradoor's id alone.
    pub fn child_state(&self, cid: &str) -> ChildNow {
        self.ledger.borrow().child(cid)
    }

    /// The exchange asked what became of an algo's order.
    pub async fn child_look(&self, c: Child) -> Look {
        let Some(m) = self.market(&c.coin) else { return Look::Absent };
        // Between two names, or two sizes: what it says now is not what it will be.
        let between = || self.shifting.borrow().has(&c.id);
        if between() || self.sending.borrow().has(&c.id) {
            return Look::Unanswered;
        }
        let (asked, names) = self.keep(|l, _| (l.asking(), l.names_of(&c.id)));
        let said = all(names.iter().map(|cid| self.desk.look_up(self, m.clone(), cid.clone())).collect()).await;
        // Moved on the way: the one asked about is not the one there now.
        if between() || self.ledger.borrow().names_of(&c.id) != names {
            return Look::Unanswered;
        }
        let mut found: Vec<Told> = Vec::new();
        for x in said {
            match x {
                Ok(t) => found.extend(t),
                Err(no) if no_such(&no) => {}
                Err(no) => return if not_now(&no) { Look::Unanswered } else { Look::Refused },
            }
        }
        if found.is_empty() {
            return Look::Absent;
        }
        let (open, avg) = (found.iter().any(|t| t.open), found.iter().map(|t| t.avg).find(|v| some(*v)).unwrap_or(0.0));
        self.keep(|l, _| {
            // As a list is taken in, and no more of one than of the other: its own stream may have said more since.
            l.tell(found, Some(Whole { of: &|_| false, asked }));
            if !open {
                l.looked(&c.id, avg);
            }
        });
        if open { Look::Open } else { Look::Over }
    }

    /// The clock and the way to the exchange read again.
    pub async fn afresh(&self) -> Afresh {
        self.hub.afresh().await
    }
}

/// The name an order goes by here while something is under way with it.
fn name_of(r: &Ref) -> Name {
    let cloid = || r.order.as_ref().and_then(|o: &Order| o.cloid.clone());
    r.cid.clone().or_else(cloid).or_else(|| r.id.clone()).unwrap_or_else(|| "".into())
}

fn base36(out: &mut String, n: u64) {
    if n >= 36 {
        base36(out, n / 36);
    }
    out.push(char::from_digit((n % 36) as u32, 36).unwrap_or('0'));
}
