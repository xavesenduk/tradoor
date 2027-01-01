// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! An algo's own orders: placed, watched until it is known how each ended, and what they filled counted.

use std::rc::Rc;

use super::{Algo, HALTED};
use crate::account::Account;
use crate::figures::{most, or};
use crate::kinds::{Child, ChildNow, Look, No, Tif};
use crate::words::unanswered;

/// How long an order just placed may be not shown before the exchange having none by its name is believed.
const PENDING_MS: f64 = 5_000.0;
/// How long the account's own stream has to say it, before the exchange is asked.
const ASK_MS: f64 = 700.0;

/// An order of its own, until it is known how that ended.
pub(super) struct Kid {
    pub c: Child,
    /// When it was first looked for, and its size as it went out.
    at: f64,
    whole: f64,
    /// Shown resting; and when it was shown no more.
    seen: bool,
    lost: f64,
    /// The exchange asked what became of it: under way, when next, how often, how often refused.
    asking: bool,
    next: f64,
    tries: i32,
    refused: u32,
    /// The exchange never had it.
    absent: bool,
}

impl Kid {
    /// Since when nobody has said how it stands.
    fn since(&self) -> f64 {
        if self.seen { self.lost } else { self.at }
    }
}

impl Algo {
    /// An order of its own sent. Its refusal; one that may have been taken all the same is kept, and looked for.
    pub(super) async fn send(&self, a: &Account, c: Child) -> No {
        // What it waited for before this may have been long: stopped since, it sends nothing.
        if !self.live() {
            return Some(HALTED.into());
        }
        let no = a.child_place(vec![c.clone()], None).await;
        if no.as_deref().is_none_or(unanswered) {
            self.keep(c);
        }
        no
    }

    pub(super) fn keep(&self, c: Child) {
        let whole = c.size;
        self.kids.borrow_mut().push(Kid { c, at: 0.0, whole, seen: false, lost: 0.0, asking: false, next: 0.0, tries: 0, refused: 0, absent: false });
    }

    /// An order as the exchange has it. One whose end is not known counts as resting, and `true`, until it is: read as
    /// gone, what it filled unheard of was bought again. The exchange is asked, as its line may have been down as the
    /// order filled.
    fn stands(self: &Rc<Self>, a: &Rc<Account>, k: &mut Kid) -> (ChildNow, bool) {
        let (st, now) = (a.child_state(&k.c.id), self.now());
        if k.at == 0.0 {
            k.at = now;
        }
        if st.open {
            (k.seen, k.lost, k.absent) = (true, 0.0, false);
        }
        if st.open || st.sure || k.absent {
            return (st, false);
        }
        if k.lost == 0.0 {
            k.lost = now;
        }
        if !k.asking && now >= k.next && now - k.since() >= ASK_MS {
            k.asking = true;
            let (me, a, c, from) = (self.clone(), a.clone(), k.c.clone(), k.since());
            self.hub.run.spawn(async move {
                let id = c.id.clone();
                let said = a.child_look(c).await;
                let (now, kids) = (me.now(), &mut *me.kids.borrow_mut());
                let Some(k) = kids.iter_mut().find(|k| k.c.id == id) else { return };
                k.asking = false;
                // Too soon after it was sent, not there may be not there yet; and shown resting since it was asked about,
                // it was there: believed all the same, what it filled after was bought again.
                if said == Look::Absent && from == k.since() && now - from >= PENDING_MS {
                    k.absent = true;
                } else if said == Look::Refused {
                    k.refused += 1;
                }
                k.next = now + (500.0 * 2f64.powi(k.tries)).min(5_000.0);
                k.tries += 1;
            });
        }
        (ChildNow { open: true, remaining: most(0.0, k.whole - st.filled), ..st }, true)
    }

    /// The first of its orders, how it stands, and whether that is only taken so.
    pub(super) fn first(self: &Rc<Self>, a: &Rc<Account>) -> Option<(Child, ChildNow, bool)> {
        let k = &mut *self.kids.borrow_mut();
        let k = k.first_mut()?;
        let (st, unsure) = self.stands(a, k);
        Some((k.c.clone(), st, unsure))
    }

    /// Orders that are over are counted and let go; what open ones filled is counted as it goes, and a chased slice's.
    pub(super) fn count(self: &Rc<Self>) {
        let Some(a) = self.account() else { return };
        let (mut size, mut worth) = self.done.get();
        let mut open = (0.0, 0.0);
        self.kids.borrow_mut().retain_mut(|k| {
            let (st, _) = self.stands(&a, k);
            let value = st.filled * or(st.avg, k.c.price);
            if st.open {
                open = (open.0 + st.filled, open.1 + value);
            } else {
                (size, worth) = (size + st.filled, worth + value);
            }
            st.open
        });
        self.done.set((size, worth));
        if let Some(c) = &*self.slice.borrow() {
            let c = c.is.borrow();
            open = (open.0 + c.filled, open.1 + c.filled * c.avg);
        }
        let is = &mut *self.is.borrow_mut();
        is.filled = size + open.0;
        is.avg = if is.filled > 0.0 { (worth + open.1) / is.filled } else { 0.0 };
    }

    /// An order the exchange will not say the end of: nothing is sent after it, as it may have filled.
    pub(super) fn lost(&self) -> bool {
        self.kids.borrow().iter().any(|k| k.refused > 5) || self.slice.borrow().as_ref().is_some_and(|c| c.lost())
    }

    /// Its orders that may rest cancelled.
    pub(super) async fn off(self: &Rc<Self>) {
        let Some(a) = self.account() else { return };
        let open: Vec<Child> = self.kids.borrow_mut().iter_mut().filter(|k| k.c.tif != Tif::Ioc).filter_map(|k| self.stands(&a, k).0.open.then(|| k.c.clone())).collect();
        if !open.is_empty() {
            self.last_off.set(self.now());
            a.child_cancel(&open, None).await;
        }
    }

    /// A slice that was chased, once it is over and what it filled is known: counted, and let go.
    pub(super) fn absorb(&self) {
        let over = self.slice.borrow().as_ref().is_some_and(|c| !c.live() && !c.settling());
        if let Some(c) = over.then(|| self.slice.take()).flatten() {
            let (c, (size, worth)) = (c.is.borrow(), self.done.get());
            self.done.set((size + c.filled, worth + c.filled * c.avg));
        }
    }
}
