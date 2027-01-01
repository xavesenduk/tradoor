// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Slices spread over a time, their times and sizes made uneven on request, each at the market or chased first; and what
//! the price leaving its bounds does to it: a pause, an end, all the rest at once, or the position closed.

use crate::cell::Cell;
use std::rc::Rc;

use super::chase::{Chase, End};
use super::spec::{sure, there};
use super::*;
use crate::figures::round;
use crate::json::{at, Json};
use crate::words::LEFT;

#[derive(Clone, Copy, PartialEq)]
enum Outside {
    Pause,
    Abort,
    Finish,
    Close,
}

struct Bounds {
    low: f64,
    high: f64,
    outside: Outside,
}

pub(super) struct Twap {
    pub minutes: f64,
    pub lots: f64,
    /// How far each slice's time may stray from even spacing, a fraction of the interval; and its size from even.
    jitter: f64,
    irregular: f64,
    bounds: Option<Bounds>,
    /// Each slice chased first, for this part of its interval; what is left of it then goes to the market, or to the next.
    chased: Option<(f64, End)>,

    /// When the next slice is due, how many went, and how often the one now due was refused or not answered.
    next: Cell<f64>,
    lot: Cell<f64>,
    misses: Cell<u32>,
    /// Time spent paused outside its bounds, which moves the slices after it on; and since when it is.
    shift: Cell<f64>,
    paused: Cell<f64>,
}

impl Twap {
    pub fn read(j: &Json) -> Option<Twap> {
        let bounds = match there(j, "bounds") {
            None => None,
            Some(b) => Some(Bounds { low: sure(b, "low")?, high: sure(b, "high")?, outside: match at(b, "action").text() {
                "pause" => Outside::Pause,
                "abort" => Outside::Abort,
                "finish" => Outside::Finish,
                "close" => Outside::Close,
                _ => return None,
            } }),
        };
        let chased = match (at(j, "slice").text(), at(j, "onTimeout").text()) {
            ("market", _) => None,
            ("chase", "market") => Some((sure(j, "timeout")?, End::Market)),
            ("chase", "next") => Some((sure(j, "timeout")?, End::Cancel)),
            _ => return None,
        };
        Some(Twap { minutes: sure(j, "minutes")?, lots: sure(j, "lots")?, jitter: sure(j, "jitter")?, irregular: sure(j, "irregular")?, bounds, chased, next: Cell::default(), lot: Cell::default(), misses: Cell::default(), shift: Cell::default(), paused: Cell::default() })
    }

    pub fn closes(&self) -> bool {
        self.bounds.as_ref().is_some_and(|b| b.outside == Outside::Close)
    }

    fn interval(&self) -> f64 {
        self.minutes * 60_000.0 / self.lots
    }
}

impl Algo {
    /// When a slice is due by the schedule.
    fn due(&self, t: &Twap) -> f64 {
        self.started + t.shift.get() + t.lot.get() * t.interval()
    }

    pub(super) async fn twap(self: &Rc<Self>, a: &Rc<Account>, t: &Twap) {
        // A slice being chased: it goes on, and what it filled is counted when it ends.
        let slice = self.slice.borrow().clone();
        if let Some(c) = slice {
            let work: Soon<()> = if c.live() { Box::pin(c.step()) } else { c.settle_soon() };
            work.await;
            // Stopped meanwhile: no slice goes after that.
            if !self.live() {
                return;
            }
            self.absorb();
            if self.slice.borrow().is_some() {
                return self.count();
            }
        }
        self.count();
        // A slice not yet answered for: what it fills is not counted yet, so the next would buy it again.
        if !self.kids.borrow().is_empty() {
            return;
        }
        let Some((near, far)) = self.sides() else { return self.says(NO_PRICE) };
        let left = self.remaining();
        if t.lot.get() >= t.lots || self.small(left, near) {
            return self.finish(Status::Done, self.filled());
        }
        if self.now() < t.next.get() {
            return;
        }
        if let Some(b) = &t.bounds {
            let mid = (near + far) / 2.0;
            if mid < b.low || mid > b.high {
                return self.outside(a, t, b, left, far).await;
            }
            // Said before its slice goes, whose answer may take its time.
            if self.is.borrow().status == Status::Paused {
                self.is.borrow_mut().status = Status::Running;
                self.says("Back inside its bounds");
                self.changed();
            }
            // Back in its bounds: the time paused is added to the schedule, or every slice it missed went at once.
            if t.paused.get() > 0.0 {
                t.shift.set(t.shift.get() + self.now() - t.paused.replace(0.0));
                t.next.set(self.due(t));
                if self.now() < t.next.get() {
                    return;
                }
            }
        }
        let still = t.lots - t.lot.get();
        let size = if still == 1.0 { left } else { left.min(left / still * (1.0 + t.irregular * self.stray())) };
        let no = if self.small(size, near) {
            None
        } else if let Some((part, end)) = t.chased {
            self.chase_slice(t, size, part, end).await;
            None
        } else {
            self.send(a, self.child(a, size, self.at_worst(far), Tif::Ioc)).await
        };
        // A slice refused or not answered is tried again, its size read afresh once what it may have filled is known,
        // twice before the schedule moves on: a last slice lost as the server started again left it "done" short.
        if let Some(no) = &no {
            t.misses.set(t.misses.get() + 1);
            if t.misses.get() < 3 {
                let wait = (2_000.0 * f64::from(t.misses.get())).min(t.interval().max(500.0));
                t.next.set(self.now() + wait);
                return self.says(format!("{no}: trying again in {} s", print((wait / 1000.0).ceil())));
            }
        }
        t.misses.set(0);
        let (lot, now) = (t.lot.get() + 1.0, self.now());
        t.lot.set(lot);
        t.next.set(self.due(t) + t.jitter * t.interval() * self.stray());
        let more = lot < t.lots;
        {
            let is = &mut *self.is.borrow_mut();
            (is.lots_done, is.slice_at, is.next_at) = (lot, now, if more { t.next.get().max(now) } else { 0.0 });
        }
        self.says(match no {
            Some(no) => format!("{no}: slice {} skipped", print(lot)),
            None => format!("Slice {} of {}{}", print(lot), print(t.lots), if more { format!(", next in {} s", print(round((t.next.get() - now) / 1000.0).max(0.0))) } else { String::new() }),
        });
    }

    async fn chase_slice(self: &Rc<Self>, t: &Twap, size: f64, part: f64, end: End) {
        let s = &self.s;
        let way = Way::Chase(Chase::of(t.interval() * part / 60_000.0, end));
        let c = Algo::new(&self.hub, "".into(), Spec { account: s.account.clone(), coin: s.coin.clone(), buy: s.buy, size, reduce_only: s.reduce_only, text: String::new(), way }, self.guards);
        self.slice.replace(Some(c.clone()));
        let first: Soon<()> = Box::pin(c.step());
        first.await;
    }

    async fn outside(self: &Rc<Self>, a: &Rc<Account>, t: &Twap, b: &Bounds, left: f64, far: f64) {
        match b.outside {
            Outside::Pause => {
                if t.paused.get() == 0.0 {
                    t.paused.set(self.now());
                }
                self.is.borrow_mut().status = Status::Paused;
                self.says(format!("Paused: the price is outside {}–{}", print(b.low), print(b.high)));
                t.next.set(self.now() + 1_000.0);
            }
            Outside::Abort => self.finish(Status::Stopped, "The price left its bounds"),
            Outside::Close => {
                // Held both ways: the side it trades alone.
                let both = a.ledger.borrow().positions.values().filter(|p| p.coin == self.s.coin && p.size != 0.0).count() > 1;
                match a.flatten(Some(&self.s.coin), self.guards, both.then_some(self.s.buy != self.s.reduce_only)).await {
                    None => self.finish(Status::Stopped, "The price left its bounds: the position was closed"),
                    Some(no) if no.starts_with(LEFT) => self.finish(Status::Stopped, format!("The price left its bounds. {no}")),
                    Some(no) => self.finish(Status::Failed, format!("The price left its bounds, but the position was not closed: {no}")),
                }
            }
            // What is left, all at once.
            Outside::Finish => {
                self.send(a, self.child(a, left, self.at_worst(far), Tif::Ioc)).await;
                t.lot.set(t.lots);
            }
        }
    }
}
