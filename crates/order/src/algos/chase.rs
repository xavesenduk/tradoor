// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! A post-only order at the best price, moved as the price moves: joined, a tick inside the spread, so many ticks back, or
//! a distance away that it keeps or only closes. It stops at a limit away from where it began, or after a time, and is
//! then cancelled, left resting, or finished at the market.

use crate::cell::{Cell, RefCell};
use std::rc::Rc;

use super::spec::{sure, there};
use super::*;
use crate::json::{at, Json};

const MIN_MOVE_MS: f64 = 400.0;
/// After an order refused, most often a post-only one that would have taken: the next price is tried.
const RETRY_MS: f64 = 300.0;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum End {
    Cancel,
    Keep,
    Market,
}

pub(super) struct Chase {
    /// On the other side of the spread, a tick inside it: still a maker, as near as can be.
    aggressive: bool,
    /// Ticks back from the best price.
    offset: f64,
    /// Or so far from it, a fraction; and whether it only ever closes that.
    stalk: Option<(f64, bool)>,
    /// How far it may follow the price away from where it began, a fraction; 0 until filled.
    chase_to: f64,
    /// Minutes it may take; 0 for as long as it takes.
    minutes: f64,
    end: End,

    /// The best price it began at, and the last one it trailed to.
    start: Cell<f64>,
    trailed: Cell<f64>,
    moved: Cell<f64>,
    retry: Cell<f64>,
    /// Why it ends, once it does; when its order was last cancelled for it; and that the rest went to the market.
    ending: RefCell<Option<&'static str>>,
    off: Cell<f64>,
    last: Cell<bool>,
}

impl Chase {
    pub fn read(j: &Json) -> Option<Chase> {
        let stalk = match there(j, "stalk") {
            None => None,
            Some(s) => Some((sure(s, "distance")?, match at(s, "mode").text() {
                "trail" => true,
                "maintain" => false,
                _ => return None,
            })),
        };
        let end = match at(j, "onEnd").text() {
            "cancel" => End::Cancel,
            "keep" => End::Keep,
            "market" => End::Market,
            _ => return None,
        };
        Some(Chase { aggressive: at(j, "aggressive").yes(), offset: sure(j, "offset")?, stalk, chase_to: sure(j, "chaseTo")?, ..Chase::of(sure(j, "minutes")?, end) })
    }

    /// One that joins the best price for so many minutes.
    pub fn of(minutes: f64, end: End) -> Chase {
        Chase { aggressive: false, offset: 0.0, stalk: None, chase_to: 0.0, minutes, end, start: Cell::default(), trailed: Cell::default(), moved: Cell::default(), retry: Cell::default(), ending: RefCell::default(), off: Cell::new(f64::NEG_INFINITY), last: Cell::default() }
    }
}

impl Algo {
    /// Where the order should be now, and whether that is as far as it may go.
    fn target(&self, c: &Chase, (near, far): Sides) -> (f64, bool) {
        let (up, t) = (if self.s.buy { 1.0 } else { -1.0 }, self.tick(near));
        // The nearer of two to the market, on its side.
        let nearer = |a: f64, b: f64| if self.s.buy { a.max(b) } else { a.min(b) };
        let p = if let Some((distance, trail)) = c.stalk {
            let away = near * (1.0 - up * distance);
            let p = if trail && c.trailed.get() != 0.0 { nearer(c.trailed.get(), away) } else { away };
            c.trailed.set(p);
            p
        } else if c.aggressive {
            // A tick inside the spread, or the best price where the spread is a tick.
            nearer(near, far - up * t)
        } else {
            near - up * c.offset * t
        };
        let limit = c.start.get() * (1.0 + up * c.chase_to);
        let past = c.chase_to > 0.0 && c.start.get() > 0.0 && if self.s.buy { p > limit } else { p < limit };
        (self.on_grid(if past { limit } else { p }), past)
    }

    pub(super) async fn chase(self: &Rc<Self>, a: &Rc<Account>, c: &Chase) {
        self.count();
        let ending = *c.ending.borrow();
        if let Some(why) = ending {
            return self.wind(a, c, why).await;
        }
        let Some((near, far)) = self.sides() else { return self.says(NO_PRICE) };
        if c.start.get() == 0.0 {
            c.start.set(near);
        }
        let open = self.first(a);
        let left = self.remaining();
        if open.is_none() && self.small(left, near) {
            return self.finish(Status::Done, self.filled());
        }
        if c.minutes > 0.0 && self.now() - self.started > c.minutes * 60_000.0 {
            return self.wind(a, c, "Its time ran out").await;
        }
        let (price, at_limit) = self.target(c, (near, far));
        let t = self.tick(price);
        let Some((open, st, unsure)) = open else {
            if self.now() < c.retry.get() {
                return;
            }
            let no = self.send(a, self.child(a, left, price, Tif::Alo)).await;
            if let Some(no) = no.filter(|no| !unanswered(no)) {
                c.retry.set(self.now() + RETRY_MS);
                return self.says(no);
            }
            // Stopped while it was on its way: what stopping cancelled did not have it yet.
            if !self.live() {
                return self.off().await;
            }
            c.moved.set(self.now());
            return self.says(format!("Resting at {}", full(price)));
        };
        if at_limit && (open.price - price).abs() < t / 2.0 && if self.s.buy { near > price } else { near < price } {
            return self.wind(a, c, "The price went past its limit").await;
        }
        if unsure {
            return self.says("Asking the exchange what became of its order");
        }
        if (open.price - price).abs() < t * 0.999 || self.now() - c.moved.get() < MIN_MOVE_MS {
            return;
        }
        // A move there could add what filled on the way: it is taken off, and another goes in its place.
        if a.desk.anew() {
            c.moved.set(self.now());
            self.says(format!("Following at {}", full(price)));
            return self.off().await;
        }
        let to = Child { price, size: or(st.remaining, open.size), ..open };
        let no = a.child_move(to.clone(), None).await;
        c.moved.set(self.now());
        // Gone in the meantime, or it would take: it is found again.
        if let Some(no) = no {
            return self.says(no);
        }
        if let Some(k) = self.kids.borrow_mut().iter_mut().find(|k| k.c.id == to.id) {
            k.c = to;
        }
        self.says(format!("Following at {}", full(price)));
    }

    /// Its end, as asked. A step at a time: its order off, and only once that is over and what it filled is known, the rest
    /// at the market; and done only once that is known as well. Counted sooner, what filled last was bought again.
    async fn wind(self: &Rc<Self>, a: &Rc<Account>, c: &Chase, why: &'static str) {
        c.ending.replace(Some(why));
        let any = || !self.kids.borrow().is_empty();
        if c.end == End::Keep {
            let at = self.kids.take().first().map_or("—".into(), |k| full(k.c.price));
            return self.finish(Status::Done, format!("{why}: left resting at {at}"));
        }
        if any() && !c.last.get() && self.now() - c.off.get() >= AGAIN_MS {
            c.off.set(self.now());
            self.off().await;
            if !self.live() {
                return;
            }
            self.count();
        }
        if any() {
            return self.says(format!("{why}: {}", if c.last.get() { "the rest is at the market" } else { "cancelling its order" }));
        }
        let left = self.remaining();
        if c.end == End::Market
            && left > 0.0
            && !c.last.get()
            && let Some((_, far)) = self.sides().filter(|(_, far)| !self.small(left, *far))
        {
            if let Some(no) = self.send(a, self.child(a, left, self.at_worst(far), Tif::Ioc)).await.filter(|no| !unanswered(no)) {
                return self.finish(Status::Failed, format!("{why}, and the rest was refused at the market: {no}"));
            }
            c.last.set(true);
            self.count();
            if any() {
                return;
            }
        }
        let filled = self.is.borrow().filled;
        let rest = if c.last.get() { "the rest at the market".into() } else if filled > 0.0 { format!("{} filled, the rest cancelled", amt(filled)) } else { "cancelled".into() };
        self.finish(Status::Done, format!("{why}: {rest}"));
    }
}
