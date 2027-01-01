// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! A take profit and a stop are one order on Bitunix, with two legs. Here each
//! is an order of its own, as on every other exchange: `p{id}:tp`, `p{id}:sl`.

use std::rc::Rc;

use super::api::Op;
use super::desk::{ended, or_text, plain, when, BitunixDesk, Soonest};
use super::words::{GONE, NO_POSITION};
use crate::account::Account;
use crate::digits::read;
use crate::figures::or;
use crate::grid::Grid;
use crate::hub::Markets;
use crate::json::{at, num, Json, Row};
use crate::kinds::{waits, Held, Leg, Market, Name, No, Order, Past, Ref, Told};
use crate::ledger::Ledger;
use crate::words::unanswered;

pub const TP: usize = 0;
pub const SL: usize = 1;
/// What a leg says of itself, in its own words as they came; what it says nothing of is empty. A leg is there when it
/// has a price.
type Said = [String; 5];
const LIMIT: usize = 0;
const KIND: usize = 1;
const PRICE: usize = 2;
pub const SIZE: usize = 3;
const BY: usize = 4;
/// The take profit's and the stop's.
pub type Legs = [Said; 2];

const FIELDS: [[&str; 5]; 2] = [["tpOrderPrice", "tpOrderType", "tpPrice", "tpQty", "tpStopType"], ["slOrderPrice", "slOrderType", "slPrice", "slQty", "slStopType"]];
const NAMES: [&str; 2] = ["tp", "sl"];

/// What a row says of its legs.
pub fn legs_of(row: &Json) -> Legs {
    FIELDS.map(|names| if num(row, names[PRICE]) > 0.0 { names.map(|k| at(row, k).text().to_string()) } else { Said::default() })
}

pub fn there(leg: &Said) -> bool {
    !leg[PRICE].is_empty()
}

fn number(leg: &Said, i: usize) -> f64 {
    read(&leg[i]).unwrap_or(0.0)
}

/// Whether a leg closes all of its position, whatever its size is by then: it says no size of its own.
fn whole(leg: &Said) -> bool {
    !(number(leg, SIZE) > 0.0)
}

/// Its legs with no size.
pub fn unsized_of(mut legs: Legs) -> Legs {
    legs.iter_mut().for_each(|leg| leg[SIZE].clear());
    legs
}

/// A TP or SL that goes with its entry, or stands on a position: at the mark price, at the market.
pub fn leg_at(g: &Grid, at: f64) -> Said {
    [String::new(), "MARKET".into(), g.px(at), String::new(), "MARK_PRICE".into()]
}

/// The leg at a price of the side it is on, and nothing on the other.
pub fn one(side: usize, leg: Said) -> Legs {
    let mut legs = Legs::default();
    legs[side] = leg;
    legs
}

/// The market (or none) and the legs, after what comes before them by its name; `all` they say, or their price alone and
/// what it is held against.
pub fn worded(mut row: Row, symbol: &str, legs: &Legs, all: bool) -> Row {
    for side in [SL, TP] {
        for (i, k) in FIELDS[side].iter().enumerate().filter(|(i, _)| all || matches!(*i, PRICE | BY)) {
            if !legs[side][i].is_empty() {
                row = row.text(k, &legs[side][i]);
            }
        }
        if side == SL && !symbol.is_empty() {
            row = row.text("symbol", symbol);
        }
    }
    row
}

/// A TP / SL as Bitunix keeps it: one order, one leg or both.
#[derive(Clone)]
pub struct Exit {
    pub id: Name,
    pub pid: Name,
    pub symbol: Name,
    pub legs: Legs,
    pub at: f64,
}

pub fn exit_of(x: &Json) -> Exit {
    let text = |k: &str| at(x, k).text();
    Exit { id: or_text(x, "id", "orderId").into(), pid: text("positionId").into(), symbol: text("symbol").into(), legs: legs_of(x), at: when(at(x, "ctime")) }
}

/// A leg's order by its id here: the order there, and which of its legs.
pub fn parts(id: &str) -> Option<(&str, usize)> {
    let (id, leg) = id.strip_prefix('p')?.split_once(':')?;
    Some((id, usize::from(leg == NAMES[SL])))
}

fn name_of(id: &str, side: usize) -> Name {
    format!("p{id}:{}", NAMES[side]).into()
}

/// The orders there that TP / SL here are legs of, each once.
pub fn exits_in(refs: &[&Ref]) -> Vec<Name> {
    let mut ids: Vec<Name> = Vec::new();
    for (id, _) in refs.iter().filter_map(|r| parts(r.id.as_deref()?)) {
        if !ids.iter().any(|have| **have == *id) {
            ids.push(id.into());
        }
    }
    ids
}

const KINDS: [[&str; 2]; 2] = [["Take Profit Market", "Take Profit Limit"], ["Stop Market", "Stop Limit"]];

impl BitunixDesk {
    /// A TP / SL order's legs, each an order here; nothing of one whose position is not known.
    pub fn told_exit(&self, l: &Ledger, ms: &Markets, e: &Exit, status: &str) -> Vec<Told> {
        let Some(m) = ms.symbol(&e.symbol, false) else { return Vec::new() };
        let p = self.held_as(l, &e.pid);
        let now = ms.marks.get(&m.coin).copied().unwrap_or(0.0);
        let away = |side: usize| if there(&e.legs[side]) { (number(&e.legs[side], PRICE) - now).abs() } else { f64::INFINITY };
        // Fired, the two go together: the one nearer the price is the one that did.
        let fired = usize::from(away(SL) < away(TP));
        let mut out = Vec::new();
        for (side, leg) in e.legs.iter().enumerate().filter(|(_, leg)| there(leg)) {
            let id = name_of(&e.id, side);
            let was = l.open.get(&id);
            let (buy, held) = match (p, was) {
                (Some(p), _) => (p.size < 0.0, p.size.abs()),
                (None, Some(was)) => (was.buy, was.size),
                (None, None) => continue,
            };
            let (trigger, limit, whole) = (number(leg, PRICE), leg[KIND] == "LIMIT", whole(leg));
            let size = if whole { held } else { number(leg, SIZE) };
            let end = match status {
                "FILLED" if side == fired => "triggered".into(),
                "FILLED" => "canceled".into(),
                other => ended(other),
            };
            let order = Order {
                coin: m.coin.clone(),
                oid: 0,
                cloid: None,
                buy,
                price: if limit { number(leg, LIMIT) } else { 0.0 },
                size,
                whole: size,
                kind: KINDS[side][usize::from(limit)],
                trigger: Some(trigger),
                condition: waits((side == TP) != buy, trigger),
                reduce_only: true,
                of_position: whole,
                tif: None,
                time: or(or(e.at, was.map_or(0.0, |w| w.time)), l.now),
            };
            out.push(Told { id, open: status == "NEW", past: Past { order, status: end, at: l.now }, why: None, avg: 0.0 });
        }
        out
    }

    pub fn heard_exit(&self, a: &Account, d: &Json) {
        let s = &*self.0;
        let (e, status) = (exit_of(d), plain(at(d, "status")).to_string());
        let on = at(d, "event").text() != "CLOSE" && status == "NEW";
        s.heard_exits.borrow_mut().set(&e.id, (a.now(), on.then(|| e.clone())));
        let mut unknown = false;
        a.keep(|l, ms| {
            let mut rows = s.exits.borrow_mut();
            let before = rows.get(&e.id).cloned();
            if !on {
                rows.take(&e.id);
                return l.tell(self.told_exit(l, ms, before.as_ref().unwrap_or(&e), &status), None);
            }
            rows.set(&e.id, e.clone());
            // Without its position it cannot be said which way it closes: the lists say both.
            unknown = self.held_as(l, &e.pid).is_none();
            if unknown {
                return;
            }
            let mut told = self.told_exit(l, ms, &e, "NEW");
            if let Some(before) = before {
                let gone = |t: &Told| parts(&t.id).is_some_and(|(_, side)| !there(&e.legs[side]));
                told.extend(self.told_exit(l, ms, &before, "CANCELED").into_iter().filter(gone));
            }
            l.tell(told, None);
        });
        if unknown {
            a.refresh();
        }
    }

    // ---- asked for ----

    /// The TP / SL of a position as Bitunix takes it, one leg or two, on the whole of it or a part: `id`, the one there
    /// already.
    async fn set(&self, a: &Account, id: Option<&Name>, pid: &str, symbol: &str, legs: &Legs) -> No {
        let part = legs.iter().any(|leg| !whole(leg));
        if let Some(id) = id.filter(|_| part) {
            return self.post(a, Op::MoveExit, worded(Row::default().text("orderId", id), "", legs, true)).await;
        }
        let op = match (part, id.is_some()) {
            (true, _) => Op::Exit,
            (false, true) => Op::MoveWhole,
            (false, false) => Op::Whole,
        };
        self.post(a, op, worded(Row::default().text("positionId", pid), symbol, legs, part)).await
    }

    async fn drop_exit(&self, a: &Account, symbol: &str, id: &str) -> No {
        self.post(a, Op::DropExit, Row::default().text("orderId", id).text("symbol", symbol)).await
    }

    /// One leg of a TP / SL taken off, the other `left`: changed in place; or, where that leaves both, off and on again
    /// with the one.
    async fn without(&self, a: &Account, row: &Exit, left: Legs) -> No {
        let no = self.set(a, Some(&row.id), &row.pid, &row.symbol, &left).await;
        if no.as_deref().is_some_and(unanswered) {
            return no;
        }
        self.read_open(a).await;
        // Gone altogether, with its position or by another hand.
        let Some(now) = self.0.exits.borrow().get(&row.id).cloned() else { return Some(GONE.into()) };
        let is = now.legs.iter().flatten().zip(left.iter().flatten()).all(|(now, left)| now.is_empty() || !left.is_empty());
        if no.is_none() && is {
            // Read as gone: a list from a moment before does not bring it back.
            a.keep(|l, _| (0..2).filter(|side| !there(&left[*side])).for_each(|side| l.forget(&name_of(&row.id, side))));
            return None;
        }
        let on = |legs| self.set(a, None, &row.pid, &row.symbol, legs);
        a.swap(Box::pin(self.drop_exit(a, &row.symbol, &row.id)), Box::pin(on(&left)), Box::pin(on(&row.legs))).await
    }

    /// Those of a TP / SL order's legs that are cancelled go together, where both are to go; one alone leaves the other.
    pub async fn off(&self, a: &Account, id: &Name, refs: &[&Ref]) -> No {
        let row = self.0.exits.borrow().get(id).cloned();
        let goes = |side: usize| refs.iter().any(|r| r.id.as_deref().and_then(parts) == Some((&**id, side)));
        let stays = |row: &Exit| (0..2).find(|side| there(&row.legs[*side]) && !goes(*side));
        match row.as_ref().and_then(|row| Some((row, stays(row)?))) {
            Some((row, side)) => self.without(a, row, one(side, row.legs[side].clone())).await,
            None => self.drop_exit(a, &refs[0].m.symbol, id).await,
        }
    }

    /// A trigger moved in place, the other leg of its order as it was.
    pub async fn trigger_to(&self, a: &Account, r: &Ref, trigger: f64) -> No {
        let there = r.id.as_deref().and_then(parts).and_then(|(id, side)| Some((self.0.exits.borrow().get(id).cloned()?, side)));
        let (Some((mut row, side)), Some(was)) = (there, r.order.as_ref().and_then(|o| o.trigger)) else { return Some(GONE.into()) };
        let leg = &mut row.legs[side];
        let limit = number(leg, LIMIT);
        leg[PRICE] = r.m.grid.px(trigger);
        if limit > 0.0 && leg[KIND] == "LIMIT" {
            leg[LIMIT] = r.m.grid.px(limit + (trigger - was));
        }
        let no = self.set(a, Some(&row.id), &row.pid, &row.symbol, &row.legs).await;
        self.soon(a, Soonest::Open);
        no
    }

    /// The TP / SL of all of a position is one order there: one leg set, the other is said again as it stands.
    pub async fn whole_exits(&self, a: &Account, m: &Rc<Market>, p: &Held, to: [Option<f64>; 2], old: [Option<Leg>; 2]) -> No {
        let Some(pid) = self.pid_of(a, m, p.size < 0.0) else { return Some(NO_POSITION.into()) };
        let row = |least: f64| {
            let is = |e: &&Exit| e.pid == pid && e.legs.iter().any(|leg| there(leg) && (whole(leg) || number(leg, SIZE) >= least));
            self.0.exits.borrow().values().find(is).cloned()
        };
        let set = async |row: Option<&Exit>| {
            let mut legs = row.map(|e| unsized_of(e.legs.clone())).unwrap_or_default();
            for (leg, at) in legs.iter_mut().zip(to) {
                if let Some(at) = at {
                    *leg = leg_at(&m.grid, at);
                }
            }
            self.set(a, row.map(|e| &e.id), &pid, &m.symbol, &legs).await
        };
        let mut is = row(f64::INFINITY);
        let mut no = set(is.as_ref()).await;
        if no.as_deref().is_some_and(|no| !unanswered(no)) {
            // One made or gone since the list was read, or told with the position's size: read again, and asked the other way.
            self.read_open(a).await;
            let now = row(f64::INFINITY).or_else(|| row(p.size.abs() * 0.999));
            if now.as_ref().map(|e| &e.id) != is.as_ref().map(|e| &e.id) {
                is = now;
                no = set(is.as_ref()).await;
            }
        }
        if no.is_some() {
            return no;
        }
        // A part that had come to be all of the position gives way, once the new one stands.
        let other = |l: &Leg| !l.order.of_position && parts(&l.id).map(|(id, _)| id) != is.as_ref().map(|e| &*e.id);
        let old: Vec<Leg> = old.into_iter().zip(to).filter(|(_, to)| to.is_some()).filter_map(|(l, _)| l).filter(other).collect();
        if old.is_empty() { None } else { a.stand_in(m, old).await }
    }

    /// One leg on a part of a position, or all of it as it is now: `limit`, at which price it goes once it fires; `by`, the
    /// price that sets it off.
    #[allow(clippy::too_many_arguments)]
    pub async fn add_leg(&self, a: &Account, m: &Market, short: bool, tp: bool, at: f64, limit: Option<f64>, by: &str, size: f64) -> No {
        let Some(pid) = self.pid_of(a, m, short) else { return Some(NO_POSITION.into()) };
        let (g, mut leg) = (&m.grid, Said::default());
        leg[PRICE] = g.px(at);
        leg[BY] = by.into();
        leg[KIND] = if limit.is_some() { "LIMIT" } else { "MARKET" }.into();
        leg[LIMIT] = limit.map_or(String::new(), |at| g.px(at));
        leg[SIZE] = g.qty(size);
        self.set(a, None, &pid, &m.symbol, &one(if tp { TP } else { SL }, leg)).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_leg_is_there_with_a_price_and_said_again_as_it_was() {
        let row = Json::read(r#"{"id":"50","positionId":"p1","symbol":"BTCUSDT","tpPrice":"47000","tpStopType":"MARK_PRICE","tpOrderType":"MARKET","slPrice":"0","slStopType":"MARK_PRICE","ctime":"1700000000000"}"#).unwrap();
        let e = exit_of(&row);
        assert_eq!((&*e.id, &*e.pid, there(&e.legs[TP]), there(&e.legs[SL]), whole(&e.legs[TP]), e.at), ("50", "p1", true, false, true, 1_700_000_000_000.0));
        assert_eq!(worded(Row::default().text("positionId", "p1"), "BTCUSDT", &e.legs, false).end(), r#"{"positionId":"p1","symbol":"BTCUSDT","tpPrice":"47000","tpStopType":"MARK_PRICE"}"#);
        assert_eq!(worded(Row::default(), "BTCUSDT", &e.legs, true).end(), r#"{"symbol":"BTCUSDT","tpOrderType":"MARKET","tpPrice":"47000","tpStopType":"MARK_PRICE"}"#);
        assert_eq!((parts("p50:tp"), parts("p50:sl"), parts("50"), &*name_of("50", SL)), (Some(("50", TP)), Some(("50", SL)), None, "p50:sl"));
    }
}
