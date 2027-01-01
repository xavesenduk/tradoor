// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! TP / SL and stops on OKX: its algo orders, over REST. A take profit and a
//! stop set together are one order there and two here, each by an id of its
//! own: `a{id}:tp`, `a{id}:sl`; a stop that may open is `a{id}:t`.

use std::rc::Rc;

use super::desk::{closes, coins, market, post, row, Mode, OkxDesk};
use super::words::refusal;
use crate::account::{Account, Desk};
use crate::figures::{most, or};
use crate::hub::Markets;
use crate::json::{at, num, Json, Row};
use crate::kinds::{waits, Held, Leg, Legs, Market, Name, No, Order, Past, Ref, StopAsk, Told};
use crate::ledger::Ledger;
use crate::words::unanswered;

/// Which of an algo order's legs an id names.
#[derive(Clone, Copy, PartialEq)]
pub enum Part {
    Tp,
    Sl,
    /// A trigger order's one.
    Trigger,
}

impl Part {
    fn word(self) -> &'static str {
        match self {
            Part::Tp => "tp",
            Part::Sl => "sl",
            Part::Trigger => "t",
        }
    }

    /// Its trigger and its price in a request to change it.
    fn names(self) -> (&'static str, &'static str) {
        match self {
            Part::Tp => ("newTpTriggerPx", "newTpOrdPx"),
            Part::Sl => ("newSlTriggerPx", "newSlOrdPx"),
            Part::Trigger => ("newTriggerPx", "newOrdPx"),
        }
    }

    /// Moved, at the market or (`limit`) at a price.
    fn to(self, m: &Market, trigger: f64, limit: f64) -> Row {
        let (at, price) = self.names();
        row().text(at, &m.grid.px(trigger)).text(price, &price_of(m, limit))
    }

    /// Taken off its order.
    pub fn none(self) -> Row {
        let (at, price) = self.names();
        row().text(at, "0").text(price, "0")
    }
}

/// A limit's price, or OKX's word for the market.
fn price_of(m: &Market, limit: f64) -> String {
    if limit > 0.0 { m.grid.px(limit) } else { "-1".into() }
}

/// OKX's id of an algo order, and which leg of it; none for an order of the book.
pub fn algo_of(id: &str) -> Option<(&str, Part)> {
    let (algo, part) = id.strip_prefix('a')?.split_once(':')?;
    Some((algo, [Part::Tp, Part::Sl, Part::Trigger].into_iter().find(|p| p.word() == part)?))
}

fn name_of(algo: &str, part: Part) -> Name {
    format!("a{algo}:{}", part.word()).into()
}

/// The other leg of the same order, there or not.
pub fn twin(id: &str) -> Option<Name> {
    match algo_of(id)? {
        (algo, Part::Tp) => Some(name_of(algo, Part::Sl)),
        (algo, Part::Sl) => Some(name_of(algo, Part::Tp)),
        _ => None,
    }
}

/// A TP or SL leg of a new order: at the mark, or as `by` says, then at the market or at `limit`.
fn leg(m: &Market, tp: bool, trigger: f64, limit: f64, by: &str) -> Row {
    let [at, price, kind] = if tp { ["tpTriggerPx", "tpOrdPx", "tpTriggerPxType"] } else { ["slTriggerPx", "slOrdPx", "slTriggerPxType"] };
    row().text(at, &m.grid.px(trigger)).text(price, &price_of(m, limit)).text(kind, by)
}

impl OkxDesk {
    /// One algo order as the orders it stands for: its take profit and its stop apart, though OKX keeps the two as one.
    pub fn told_algo(&self, l: &Ledger, ms: &Markets, o: &Json) -> Vec<Told> {
        let Some(m) = market(ms, o) else { return Vec::new() };
        let text = |k: &str| at(o, k).text();
        let (buy, kind, state) = (text("side") == "buy", text("ordType"), text("state"));
        let open = matches!(state, "live" | "pause" | "partially_effective");
        let whole = num(o, "closeFraction") == 1.0;
        let size = most(0.0, coins(m, num(o, "sz")));
        let pair = matches!(kind, "conditional" | "oco");
        let trails = kind == "move_order_stop";
        // Against a position held one way, a TP / SL is that position's, whatever flag it was placed with.
        let against = || pair && !l.hedge && l.positions.values().any(|p| p.coin == m.coin && (p.size < 0.0) == buy);
        let reduces = !m.spot() && (whole || closes(o) || against());
        // A trigger order fires as the price crosses it, from wherever it was: so while it waits, from where the price is
        // now. OKX says where it was as the order was placed, which may be on the other side of one moved since.
        let now = or(if open { ms.price(&m.coin) } else { 0.0 }, num(o, "last"));
        let legs: &[(Part, &str, &str)] = if pair { &[(Part::Tp, "tpTriggerPx", "tpOrdPx"), (Part::Sl, "slTriggerPx", "slOrdPx")] } else { &[(Part::Trigger, "triggerPx", "ordPx")] };
        let one = |&(part, trigger, price): &(Part, &str, &str)| {
            let (id, tp, trigger, price) = (name_of(text("algoId"), part), part == Part::Tp, num(o, trigger), num(o, price));
            // A leg taken off is no more, though the order stands.
            let (was, there) = (l.open.get(&id), trigger > 0.0 || trails);
            if !there && was.is_none() {
                return None;
            }
            let trigger = if there { trigger } else { was.and_then(|w| w.trigger).unwrap_or(0.0) };
            let rises = match was {
                _ if pair => tp != buy,
                Some(was) if !open => was.condition.starts_with('≥'),
                _ => trigger > now,
            };
            let profit = if pair { tp } else { now > 0.0 && rises != buy };
            let side = text("actualSide");
            let fired = state == "effective" && (!pair || side.is_empty() || side == part.word());
            let order = Order {
                coin: m.coin.clone(),
                oid: 0,
                cloid: Some(text("algoClOrdId")).filter(|c| !c.is_empty()).map(Into::into),
                buy,
                price: most(0.0, price),
                size,
                whole: size,
                kind: match (trails, profit, price > 0.0) {
                    (true, ..) => "Trailing Stop",
                    (_, true, true) => "Take Profit Limit",
                    (_, true, false) => "Take Profit Market",
                    (_, false, true) => "Stop Limit",
                    (_, false, false) => "Stop Market",
                },
                trigger: Some(trigger),
                condition: if pair || now > 0.0 { waits(rises, trigger) } else { String::new() },
                reduce_only: reduces,
                of_position: whole,
                tif: None,
                time: num(o, "cTime"),
            };
            let why = state.ends_with("failed").then(|| {
                let code = text("failCode");
                format!("it did not go through when its trigger was reached: {}", if code.is_empty() { "OKX did not say why".into() } else { refusal(code, "") })
            });
            Some(Told { id, open: open && there, past: Past { order, status: if fired { "triggered" } else { "canceled" }.into(), at: or(num(o, "uTime"), l.now) }, why, avg: 0.0 })
        };
        legs.iter().filter_map(one).collect()
    }

    /// Both legs, or the one there is; none where neither is asked for.
    pub fn legs(&self, m: &Market, tp: Option<f64>, sl: Option<f64>) -> Option<Row> {
        let of = |tp: bool, at: Option<f64>| at.map(|at| leg(m, tp, at, 0.0, "mark"));
        match (of(true, tp), of(false, sl)) {
            (Some(tp), Some(sl)) => Some(tp.with(sl)),
            (tp, sl) => tp.or(sl),
        }
    }

    async fn algo(&self, a: &Account, m: &Market, set: Row) -> No {
        if let Some(no) = self.shut(m) {
            return Some(no);
        }
        let no = post(a, "/api/v5/trade/order-algo", row().text("instId", &m.symbol).text("algoClOrdId", &a.client_id(false)).with(set).end()).await.no();
        self.see(a);
        no
    }

    pub async fn change(&self, a: &Account, m: &Market, id: &str, set: Row) -> No {
        post(a, "/api/v5/trade/amend-algos", row().text("instId", &m.symbol).text("algoId", id).with(set).end()).await.no()
    }

    /// What closes: it goes with its position, or one left behind would close what is opened after it. Portfolio margin
    /// takes no such word.
    fn tied(&self, a: &Account, m: &Market, buy: bool) -> Row {
        let set = self.side(a, m, buy, true);
        if self.mode() == Mode::Portfolio {
            return set;
        }
        // One-way, its side says already that it only reduces.
        let set = if a.ledger.borrow().hedge { set.yes("reduceOnly", true) } else { set };
        set.yes("cxlOnClosePos", true)
    }

    /// One that only reduces is a TP / SL to OKX; one that may open is a trigger order.
    pub async fn stop(&self, a: &Account, k: StopAsk) -> No {
        let (g, limit) = (&k.m.grid, if k.limit { k.price } else { 0.0 });
        let set = if k.reduce_only {
            self.tied(a, &k.m, k.buy).text("ordType", "conditional").text("sz", &g.qty(k.size)).with(leg(&k.m, k.tp, k.trigger, limit, "last"))
        } else {
            self.side(a, &k.m, k.buy, false).text("ordType", "trigger").text("sz", &g.qty(k.size)).text("triggerPx", &g.px(k.trigger)).text("triggerPxType", "last").text("orderPx", &price_of(&k.m, limit))
        };
        self.algo(a, &k.m, set).await
    }

    pub async fn move_algo(&self, a: &Account, r: Ref, trigger: f64) -> No {
        let (o, m) = (r.order.as_ref()?, &r.m);
        if o.kind == "Trailing Stop" {
            return Some("A trailing stop follows the price by itself: tradoor does not move it".into());
        }
        let (id, part) = algo_of(r.id.as_deref()?)?;
        let limit = if o.price > 0.0 { o.price + (trigger - o.trigger.unwrap_or(trigger)) } else { 0.0 };
        self.change(a, m, id, part.to(m, trigger, limit)).await
    }

    /// The whole position's on: OKX closes all of it by a fraction, whatever its size is by then; portfolio margin takes
    /// only a size.
    async fn on(&self, a: &Account, m: &Market, p: &Held, tp: Option<f64>, sl: Option<f64>) -> No {
        let legs = self.legs(m, tp, sl)?;
        let set = self.side(a, m, p.size < 0.0, true).text("ordType", if tp.is_some() && sl.is_some() { "oco" } else { "conditional" });
        let set = if self.mode() == Mode::Portfolio { set.text("sz", &m.grid.qty(p.size.abs())) } else { set.text("closeFraction", "1") };
        self.algo(a, m, set.with(legs)).await
    }

    pub async fn exits(&self, a: &Account, m: Rc<Market>, p: Held, tp: Option<f64>, sl: Option<f64>, there: Legs) -> No {
        let old: Vec<Leg> = [&there.tp, &there.sl].into_iter().flatten().cloned().collect();
        if old.is_empty() {
            return self.on(a, &m, &p, tp, sl).await;
        }
        let was = |l: &Option<Leg>| l.as_ref().and_then(|l| l.order.trigger);
        let (was_tp, was_sl) = (was(&there.tp), was(&there.sl));
        let own = |l: &Leg| l.order.of_position || self.mode() == Mode::Portfolio;
        let any = old.iter().any(own);
        // An entry's own, as large as the position is now but no larger once it grows: the whole position's goes on beside
        // it, and it goes. Where OKX takes no two, it is changed where it is, as below.
        if !any {
            let no = self.on(a, &m, &p, tp.or(was_tp), sl.or(was_sl)).await;
            match no {
                None => return a.stand_in(&m, old).await,
                Some(no) if unanswered(&no) => return Some(no),
                _ => {}
            }
        }
        // One order for a whole position: a leg that is there moves where it is.
        let stays = |at: Option<f64>, l: &Option<Leg>| at.is_none() || l.as_ref().is_some_and(|l| own(l) || !any);
        if stays(tp, &there.tp) && stays(sl, &there.sl) {
            let mut sets: Vec<(&str, Row)> = Vec::new();
            for (to, l) in [(tp, &there.tp), (sl, &there.sl)] {
                let (Some(to), Some((id, part))) = (to, l.as_ref().and_then(|l| algo_of(&l.id))) else { continue };
                let row = part.to(&m, to, 0.0);
                match sets.iter_mut().find(|s| s.0 == id) {
                    Some(s) => s.1 = s.1.clone().with(row),
                    None => sets.push((id, row)),
                }
            }
            let no = crate::run::all(sets.into_iter().map(|(id, set)| Box::pin(self.change(a, &m, id, set)) as _).collect()).await;
            return no.into_iter().flatten().next();
        }
        // A leg to add: the one order makes way for another with both.
        let refs: Vec<Ref> = old.into_iter().map(|l| Ref { m: m.clone(), id: Some(l.id), cid: None, order: Some(l.order) }).collect();
        let off = Box::pin(async { self.take_off(a, &refs).await.into_iter().flatten().next() });
        a.swap(off, Box::pin(self.on(a, &m, &p, tp.or(was_tp), sl.or(was_sl))), Box::pin(self.on(a, &m, &p, was_tp, was_sl))).await
    }

    /// A part of the position's, beside the others.
    pub async fn part(&self, a: &Account, m: Rc<Market>, p: Held, tp: bool, at: f64, size: f64) -> No {
        let set = self.tied(a, &m, p.size < 0.0).text("ordType", "conditional").text("sz", &m.grid.qty(size)).with(leg(&m, tp, at, 0.0, "mark"));
        self.algo(a, &m, set).await
    }
}
