// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Placed in one go, then done: a scale, orders across a range bunched towards one end on request, their sizes likewise;
//! and a swarm, one size as so many slices at the market, over once each is answered for.

use crate::cell::Cell;
use std::rc::Rc;

use tradoor_core::sort::insertion_sort_by;

use super::spec::sure;
use super::*;
use crate::figures::{fixed, round};
use crate::json::{at, Json};

/// So many go together; on spot Gate takes ten a second, and a stop pressed meanwhile is heard between tens.
const TOGETHER: usize = 40;
const ON_SPOT: usize = 10;

pub(super) struct Scale {
    pub from: f64,
    pub to: f64,
    count: f64,
    /// −1 bunches the orders towards `from`, +1 towards `to`; the same for their sizes.
    price_skew: f64,
    size_skew: f64,
    post_only: bool,
    refused: RefCell<No>,
}

pub(super) struct Swarm {
    lots: f64,
    irregular: f64,
    sent: Cell<bool>,
    /// Why some of them were refused.
    refused: RefCell<No>,
}

impl Scale {
    pub fn read(j: &Json) -> Option<Scale> {
        Some(Scale { from: sure(j, "from")?, to: sure(j, "to")?, count: sure(j, "count")?, price_skew: sure(j, "priceSkew")?, size_skew: sure(j, "sizeSkew")?, post_only: at(j, "postOnly").yes(), refused: RefCell::default() })
    }

    /// Its dearest price: what the limits count it at.
    pub fn top(&self) -> f64 {
        self.from.max(self.to)
    }
}

impl Swarm {
    pub fn read(j: &Json) -> Option<Swarm> {
        Some(Swarm { lots: sure(j, "lots")?, irregular: sure(j, "irregular")?, sent: Cell::default(), refused: RefCell::default() })
    }
}

/// A size cut into parts by weight, each on the market's step, the parts adding up to the size: each rounded down alone,
/// ten parts of 20 SOL came to 19.94. The steps left over go to the parts cut most short.
pub(super) fn split(total: f64, weights: &[f64], decimals: i32) -> Vec<f64> {
    let unit = 10f64.powi(decimals);
    let units = (total * unit + 1e-9).floor();
    let sum: f64 = weights.iter().sum();
    if !(sum > 0.0) {
        return vec![0.0; weights.len()];
    }
    let raw = || weights.iter().map(|w| units * w / sum);
    let mut out: Vec<f64> = raw().map(|r| (r + 1e-9).floor()).collect();
    let mut left = units - out.iter().sum::<f64>();
    let mut short: Vec<(f64, usize)> = raw().zip(&out).enumerate().map(|(i, (r, o))| (r - o, i)).collect();
    insertion_sort_by(&mut short, |a, b| a.0 > b.0);
    for (_, i) in short {
        if left > 0.0 {
            out[i] += 1.0;
            left -= 1.0;
        }
    }
    out.iter().map(|u| round_to(u / unit, decimals)).collect()
}

impl Algo {
    pub(super) async fn shot(self: &Rc<Self>, a: &Rc<Account>) {
        if let Way::Swarm(w) = &self.s.way
            && w.sent.get()
        {
            return self.answered(w);
        }
        let Some((_, far)) = self.sides() else { return self.says(NO_PRICE) };
        let Some(m) = self.market() else { return };
        let list = match &self.s.way {
            Way::Scale(s) => self.across(a, &m, s),
            Way::Swarm(w) => self.at_once(a, &m, w, far),
            _ => return,
        };
        let list = match list {
            Ok(list) => list,
            Err(no) => return self.finish(Status::Failed, no),
        };
        if m.spot()
            && let Some(no) = spot_short(a, &self.s.coin, self.s.buy, self.s.size, list.iter().map(|c| c.size * c.price).sum())
        {
            return self.finish(Status::Failed, no);
        }
        for some in list.chunks(if m.spot() { ON_SPOT } else { TOGETHER }) {
            if !self.live() {
                return self.off().await;
            }
            let no = a.child_place(some.to_vec(), None).await;
            some.iter().for_each(|c| self.keep(c.clone()));
            let Some(no) = no else { continue };
            match &self.s.way {
                // The slices that were taken may have filled: over once each is answered for.
                Way::Swarm(w) => {
                    w.sent.set(true);
                    w.refused.replace(Some(no.clone()));
                    return self.says(no);
                }
                // All or none: a scale cut short by a refusal, the most open orders there may be or its margin, takes back
                // what it placed.
                Way::Scale(s) => {
                    s.refused.replace(Some(no.clone()));
                    self.off().await;
                    return self.finish(Status::Failed, format!("{no}: none of its orders were left"));
                }
                _ => return,
            }
        }
        if !self.live() {
            return self.off().await;
        }
        let n = list.len();
        {
            let is = &mut *self.is.borrow_mut();
            (is.lots_done, is.lots_total) = (n as f64, n as f64);
        }
        if let Way::Swarm(w) = &self.s.way {
            w.sent.set(true);
            return self.says(format!("{n} slices sent"));
        }
        self.kids.take();
        self.finish(Status::Done, format!("{n} orders placed from {} to {}", full(list[0].price), full(list[n - 1].price)));
    }

    /// A swarm's slices filled or not: done when none is left unanswered, with what they filled.
    fn answered(self: &Rc<Self>, w: &Swarm) {
        self.count();
        if !self.kids.borrow().is_empty() {
            return;
        }
        let (filled, avg, lots) = {
            let is = self.is.borrow();
            (is.filled, is.avg, is.lots_total)
        };
        let got = format!("{} filled{}", amt(filled), if filled > 0.0 { format!(" at {}", six_text(avg)) } else { String::new() });
        match &*w.refused.borrow() {
            None => self.finish(Status::Done, format!("{} slices: {got}", print(lots))),
            Some(no) if filled > 0.0 => self.finish(Status::Failed, format!("{no}: {got}")),
            Some(no) => self.finish(Status::Failed, no.as_str()),
        }
    }

    /// A scale taken back that filled in part before it was off: that is said.
    pub(super) fn settled(&self) {
        let is = &mut *self.is.borrow_mut();
        if let Way::Scale(s) = &self.s.way
            && is.filled > 0.0
            && let Some(no) = &*s.refused.borrow()
        {
            is.detail = format!("{no}: {} filled before the rest was taken back", amt(is.filled));
        }
    }

    fn across(&self, a: &Account, m: &Market, s: &Scale) -> Result<Vec<Child>, String> {
        let n = round(s.count).clamp(2.0, 100.0) as usize;
        // Even spacing bent towards one end: t^e with e = 3^skew.
        let e = (-s.price_skew * 3f64.ln()).exp();
        let bent = |t: f64| if t > 0.0 && e != 1.0 { (t.ln() * e).exp() } else { t };
        let at = |i: usize| i as f64 / (n - 1) as f64;
        let weights: Vec<f64> = (0..n).map(|i| (s.size_skew * 2.0 * (at(i) - 0.5)).exp()).collect();
        let tif = if s.post_only { Tif::Alo } else { Tif::Gtc };
        let list: Vec<Child> = split(self.s.size, &weights, m.grid.sz_decimals).into_iter().enumerate().map(|(i, size)| self.child(a, size, self.on_grid(s.from + (s.to - s.from) * bent(at(i))), tif)).collect();
        match list.iter().find(|c| self.small(c.size, c.price)) {
            Some(c) => Err(format!("The smallest of the {n} orders comes to ${}, under the smallest order, {}: fewer orders, or a larger size", fixed(c.size * c.price, 2), least_text(m, c.price))),
            None => Ok(list),
        }
    }

    fn at_once(&self, a: &Account, m: &Market, w: &Swarm, far: f64) -> Result<Vec<Child>, String> {
        let n = round(w.lots).clamp(2.0, 50.0);
        let least = least_worth(m, far) * 1.01;
        let avg = self.s.size * far / n;
        let few = |each: &str| Err(format!("{} slices{each} are under the smallest order, {}: fewer slices, or a larger size", print(n), least_text(m, far)));
        if avg < least {
            return few(&format!(" of ${}", fixed(avg, 2)));
        }
        // Uneven, but never so uneven that a slice falls under the smallest order.
        let irregular = w.irregular.min((avg - least) / (avg + least));
        let weights: Vec<f64> = (0..n as usize).map(|_| 1.0 + irregular * self.stray()).collect();
        let price = self.at_worst(far);
        let list: Vec<Child> = split(self.s.size, &weights, m.grid.sz_decimals).into_iter().map(|size| self.child(a, size, price, Tif::Ioc)).collect();
        if list.iter().any(|c| self.small(c.size, far)) { few("") } else { Ok(list) }
    }
}

/// The smallest order at a price, in USD: the exchange's least worth, or one lot (0.001 BTC is $47), the larger.
fn least_worth(m: &Market, price: f64) -> f64 {
    m.grid.min_usd.max(lot(m) * price)
}

/// `$5`, or `$46.68 (0.001 BTC)` where one lot is worth more.
fn least_text(m: &Market, price: f64) -> String {
    if lot(m) * price > m.grid.min_usd { format!("${} ({} {})", fixed(lot(m) * price, 2), print(lot(m)), base_of(&m.coin)) } else { format!("${}", print(m.grid.min_usd)) }
}
