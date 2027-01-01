// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! An order moved. BingX changes none: the old one is cancelled and a new one
//! placed in one request, and here it stays the same order, whatever it is
//! called there. The end of the old one is kept to itself until the new one is
//! in, and neither is ever shown beside the other.

use super::api::{id_in, query, yes, Got, Op, Params};
use super::desk::BingxDesk;
use super::words::{refusal, GONE};
use crate::account::Account;
use crate::json::{at, num, Json};
use crate::kinds::{Name, No, Ref, Tif};
use crate::moved::{off_on, too_small, unmoved, Moved};
use crate::words::{key_refused, not_now, own_fault, says, unanswered};

/// A move's answer, in either of the two shapes BingX's own pages show it in.
pub fn moved_of(now: f64, no: &No, d: &Json) -> Moved {
    let pick = |names: &[&str]| names.iter().map(|k| at(d, k)).find(|v| **v != Json::Null).unwrap_or(&Json::Null);
    let good = |v: &Json| {
        let v = if let Json::Map(_) = v { at(v, "result") } else { v };
        yes(v) || says(v.text(), &["true", "success"])
    };
    let (next, old) = (pick(&["newOrderResponse", "orderOpenResponse"]), pick(&["cancelResponse", "orderCancelResponse"]));
    let (offs, ons) = (pick(&["cancelResult"]), pick(&["replaceResult", "newOrderResult", "openResult"]));
    let placed = !id_in(next).is_empty() || !matches!(at(d, "newOrderId").text(), "" | "0");
    let off = good(offs);
    let on = off && (good(ons) || (*ons == Json::Null && placed));
    if on {
        return Moved { off, on, ..Moved::default() };
    }
    let words = |v: &Json, msg: &str, other: &Json| {
        let msg = [msg, at(other, "msg").text(), at(v, "msg").text()].into_iter().find(|t| !t.is_empty()).unwrap_or("");
        let code = at(v, "code").text();
        (!msg.is_empty() || !matches!(code, "" | "0")).then(|| refusal(now, code, msg))
    };
    let why = if off {
        words(ons, at(d, "replaceMsg").text(), next).or_else(|| no.clone())
    } else if *offs == Json::Null {
        // Neither half said: an answer that says nothing of the order leaves it open where it is.
        no.clone().or_else(|| Some(own_fault("BingX")))
    } else {
        words(offs, at(d, "cancelMsg").text(), old).or_else(|| no.clone())
    };
    Moved { off, on, why: Some(why.unwrap_or("BingX did not say why".into())), had: 0.0 }
}

/// What an order had filled, as its cancel says.
fn had_of(c: Got) -> (No, f64) {
    let d = c.data();
    let had = num(if let Json::Map(_) = at(&d, "order") { at(&d, "order") } else { &d }, "executedQty");
    (c.no.clone(), had)
}

/// An order's two names there: BingX's own, and the client id it is under now.
type Named = (Option<Name>, Option<Name>);

/// The one it is asked for by, as `id` or as `cid`.
pub fn by(p: &mut Params, (from, wire): &Named, id: &'static str, cid: &'static str) {
    match (from, wire) {
        (Some(from), _) => p.push((id, from.to_string())),
        (None, Some(wire)) => p.push((cid, wire.to_string())),
        (None, None) => {}
    }
}

impl BingxDesk {
    pub fn named(&self, a: &Account, r: &Ref) -> Named {
        // A spot order's id has an s before it here.
        let from = r.id.as_ref().map(|id| if r.m.spot() { id.strip_prefix('s').unwrap_or(id).into() } else { id.clone() });
        let cid = r.cid.clone().or_else(|| r.order.as_ref()?.cloid.clone());
        (from, cid.map(|c| a.ledger.borrow().latest(&c)))
    }

    /// `size`: the order's whole size, where it is not there to say what is left of it.
    pub async fn moved(&self, a: &Account, r: &Ref, price: f64, size: f64, buy: bool) -> No {
        let (s, spot, m, halts) = (&*self.0, r.m.spot(), &r.m, a.halts.get());
        let named = self.named(a, r);
        if named == (None, None) {
            return Some(GONE.into());
        }
        // What has filled stays filled: the new order is for the rest.
        let left = r.order.as_ref().map_or(size, |o| o.size);
        if left < m.grid.min_qty || left * price < m.grid.min_usd {
            return Some(format!("{}: it stays where it is", too_small("BingX")));
        }
        let sent = named.1.as_ref().and_then(|w| s.sent.borrow().get(w).copied());
        let tif = sent.map(|s| s.tif).or(r.order.as_ref().and_then(|o| o.tif)).unwrap_or(Tif::Gtc);
        let reduce = sent.map_or(r.order.as_ref().is_some_and(|o| o.reduce_only), |s| s.reduce);
        let halts = (!reduce).then_some(halts);
        let cid = r.cid.clone().or_else(|| r.order.as_ref()?.cloid.clone());
        let (id, since) = (a.client_id(false), a.now());
        if let Some(cid) = &cid {
            a.keep(|l, _| l.goes_as(cid, &id));
        }
        if let Some(from) = &r.id {
            s.moving.borrow_mut().set(from, None);
            s.mark(&s.asked, from);
            s.instead.borrow_mut().set(&id, from.clone());
        }
        let new = |size: f64| self.limit(a, m, buy, size, price, tif, reduce, &id);
        let (one, off, on) = if spot { (Op::SpotMove, Op::SpotCancel, Op::SpotOrder) } else { (Op::Move, Op::Cancel, Op::Order) };
        // Filled in part on the way, it is left alone: the size asked for would be more than the rest.
        let only = async |as_new: bool| {
            let mut p = new(left);
            p.push(("cancelReplaceMode", "STOP_ON_FAILURE".into()));
            by(&mut p, &named, "cancelOrderId", "cancelClientOrderId");
            let state = if as_new { "ONLY_NEW" } else { "ONLY_PENDING" };
            p.push(("cancelRestrictions", if spot { state.strip_prefix("ONLY_").unwrap_or(state) } else { state }.into()));
            let got = self.enter(a, one, query(&p), halts).await;
            moved_of(a.now(), &got.no, &got.data())
        };
        let done = if r.order.as_ref().is_some_and(|o| o.size < o.whole) {
            // One filling already may fill more on the way: off first, and what its cancel says is left goes on.
            let mut p = vec![("symbol", m.symbol.to_string())];
            by(&mut p, &named, "orderId", "clientOrderId");
            off_on("BingX", r, price, Box::pin(async { had_of(self.ask(a, off, query(&p)).await) }), |rest| Box::pin(async move { self.enter(a, on, query(&new(rest)), halts).await.no })).await
        } else {
            let rests = &s.halves[usize::from(spot)].as_new;
            let done = only(rests.get()).await;
            let why = done.why.as_deref().unwrap_or("");
            if done.off || why == GONE || not_now(why) || key_refused(why) {
                done
            } else {
                // The status an order at rest has there goes by two names, and it is moved by the right one alone.
                let again = only(!rests.get()).await;
                if again.off {
                    rests.set(!rests.get());
                }
                again
            }
        };
        let ended = r.id.as_ref().and_then(|from| s.moving.borrow_mut().take(from)).flatten();
        if !done.on {
            s.instead.borrow_mut().take(&id);
            let open = done.why.as_deref().is_some_and(unanswered);
            a.keep(|l, _| {
                if let Some(cid) = cid.as_ref().filter(|_| !open) {
                    l.not_as(cid, &id);
                }
                if let Some(t) = ended {
                    l.tell(vec![t], None);
                }
            });
            self.see(a, spot);
            return Some(unmoved(done));
        }
        if let Some(from) = &r.id {
            s.mark(&s.replaced, from);
        }
        a.keep(|l, _| {
            if let Some(from) = &r.id {
                l.forget(from);
            }
            if let Some(cid) = &cid {
                l.renamed(cid, &id, r.id.as_ref(), Some(done.had));
            }
        });
        self.see(a, spot);
        self.due(a, spot, since, &[None]);
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(text: &str) -> Moved {
        moved_of(0.0, &None, &Json::read(text).unwrap())
    }

    #[test]
    fn either_of_the_two_shapes_a_moves_answer_comes_in_is_read() {
        assert!(of(r#"{"cancelResult":{"code":0,"msg":"","result":true},"openResult":{"code":0,"msg":"","result":true},"orderOpenResponse":{"orderId":"9"}}"#).on);
        assert!(of(r#"{"cancelResult":"true","replaceResult":"true","newOrderResponse":{"orderId":"9"}}"#).on);
        assert!(of(r#"{"cancelResult":"true","newOrderResponse":{"orderId":9}}"#).on);
        let none = of("{}");
        assert!(!none.off && !none.on && unanswered(&none.why.unwrap()));
        let poor = of(r#"{"cancelResult":"true","replaceResult":"false","replaceMsg":"Insufficient margin","cancelResponse":{"orderId":"1"},"newOrderResponse":null}"#);
        assert_eq!((poor.off, poor.on, poor.why.as_deref()), (true, false, Some("Insufficient margin")));
        assert_eq!(unmoved(poor), "Insufficient margin. The order was cancelled to move it, and is not at its old price any more");
        let state = of(r#"{"cancelResult":{"code":0,"msg":"order status not match","result":false},"openResult":{"code":0,"msg":"","result":false}}"#);
        assert_eq!((state.off, state.why.as_deref()), (false, Some("order status not match (0)")));
        let gone = moved_of(0.0, &Some("gone".into()), &Json::Null);
        assert_eq!((gone.off, unmoved(gone)), (false, "gone".into()));
    }
}
