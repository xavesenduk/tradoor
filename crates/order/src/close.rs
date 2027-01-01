// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! The way out: one coin's position closed, or everything (the kill switch).
//! What was refused, or closed only in part, keeps its TP / SL, and what is still there after is said.

use std::rc::Rc;

use crate::account::Account;
use crate::figures::{most, print, round_to, some};
use crate::kinds::{Held, Market, Name, No, Order, Ref, Request};
use crate::limits::{Guards, Kind};
use crate::run::{pooled, Over};
use crate::words::{gone, unanswered, KEPT, LEFT, SPOT_UNREAD, UNSEEN, USDC_UNREAD};

/// Requests at once where an exchange takes them one by one.
const AT_ONCE: usize = 10;
/// How often a close goes again for what the book had too little for, where its answer says what that was.
const ROUNDS: usize = 3;
/// What filled a moment before a close is shown by then.
const LATE_MS: f64 = 1_500.0;
/// How long a close is given to be shown: the account's stream tells of one well within it, and its lists, `lag` behind, after.
const CLOSED_MS: f64 = 1_000.0;
const LOOK_MS: f64 = 50.0;
/// A close that got no answer may have gone through all the same: for so long the account is asked what became of it,
/// so often. tradoor's server is back from a restart well within it.
const LOST_MS: f64 = 30_000.0;
const ASK_MS: f64 = 1_000.0;
/// What a close may slip, at least: getting out matters more than the last cent.
const SLIP: f64 = 0.02;

impl Account {
    /// `long`: that side alone, where a coin is held both ways. No coin: all of them, and every order.
    pub async fn flatten(&self, coin: Option<&str>, g: Guards, long: Option<bool>) -> No {
        if let Some(c) = coin {
            let late = self.desk.late(self, c);
            let mut said: Vec<String> = self.flat(coin, g, long).await.into_iter().collect();
            // The second look closes what is there again, and what it says of that is the newer word.
            if late {
                self.hub.run.sleep(LATE_MS).await;
                if !self.desk.read_account(self).await {
                    said.push(USDC_UNREAD.into());
                } else if self.still_held().iter().any(|p| *p.coin == *c && long.is_none_or(|long| (p.size > 0.0) == long)) {
                    said = self.flat(coin, g, long).await.into_iter().collect();
                }
            }
            once(&mut said);
            return (!said.is_empty()).then(|| said.join("; "));
        }
        self.hub.algos_quit(&self.id);
        let late: Vec<(Name, Rc<Market>, Over)> = self.sending.borrow().iter().map(|(cid, (m, over))| (cid.clone(), m.clone(), over.clone())).collect();
        self.halts.set(self.halts.get() + 1);
        self.desk.halt(self);
        let moving: Vec<Over> = self.shifting.borrow().values().chain(self.guarding.borrow().iter()).cloned().collect();
        let mut said: Vec<String> = Vec::new();
        said.extend(self.flat(None, g, None).await);
        // What was on its way as the kill switch was pressed lands after it: waited for, and taken off by its name.
        for over in late.iter().map(|l| &l.2).chain(&moving) {
            over.came().await;
        }
        if !late.is_empty() {
            let refs = late.into_iter().map(|(cid, m, _)| self.now_of(Ref { m, id: None, cid: Some(cid), order: None })).collect();
            self.drop_all(refs).await;
        }
        // Then the account itself is asked: an order may have filled as it was being cancelled, or never been heard of here.
        let mut read = self.read_back().await;
        if read && (!self.still_held().is_empty() || !self.ledger.borrow().open.is_empty()) {
            said.extend(self.flat(None, g, None).await);
            read = self.read_back().await;
        }
        let open = self.still_held();
        if !read {
            said.push(format!("The account could not be read after: check it on {}", self.hub.name()));
        } else if !open.is_empty() {
            let list: Vec<String> = open.iter().map(|p| format!("{} {} {}", print(p.size.abs()), p.coin, if p.size > 0.0 { "long" } else { "short" })).collect();
            said.push(format!("Still open: {}", list.join(", ")));
        }
        once(&mut said);
        (!said.is_empty()).then(|| said.join("; "))
    }

    fn still_held(&self) -> Vec<Held> {
        self.ledger.borrow().positions.values().filter(|p| some(p.size)).cloned().collect()
    }

    /// The account read once what was just done to it has reached its lists.
    async fn read_back(&self) -> bool {
        let lag = self.ledger.borrow().lag;
        self.hub.run.sleep(300.0 + lag).await;
        self.desk.read_all(self).await && self.desk.spot_whole(self).await
    }

    async fn flat(&self, coin: Option<&str>, g: Guards, long: Option<bool>) -> No {
        let mut errors: Vec<String> = Vec::new();
        if coin.is_none() {
            let l = self.ledger.borrow();
            if !self.hub.markets.borrow().spot_by_symbol.is_empty() && !l.spot_known {
                errors.push(SPOT_UNREAD.into());
            }
            if l.usdc_unread {
                errors.push(USDC_UNREAD.into());
            }
        }
        // The kill switch takes the entries off first, spot's with them: one resting while the positions closed could
        // fill and open one again. One coin closed keeps its entries.
        if coin.is_none() {
            self.off(&|o| !o.reduce_only, "Cancel every order".into(), true, &mut errors).await;
        }
        let exit = |o: &Order| o.reduce_only && coin.is_none_or(|c| *o.coin == *c && long.is_none_or(|long| o.buy != long));
        let list: Vec<Held> = self.still_held().into_iter().filter(|p| coin.is_none_or(|c| *p.coin == *c) && long.is_none_or(|long| (p.size > 0.0) == long)).collect();
        let guards = Guards { max_usd: 0.0, slippage: most(g.slippage, SLIP), ..g };
        let left = pooled(list.len(), AT_ONCE, |i| {
            let p = &list[i];
            Box::pin(async move {
                let buy = p.size < 0.0;
                let (mut size, mut rest, mut no) = (p.size.abs(), None, None);
                for _ in 0..ROUNDS {
                    no = self.place(Request { coin: p.coin.clone(), buy, size, kind: Kind::Market, price: 0.0, trigger: 0.0, tif: None, reduce_only: true, tp: 0.0, sl: 0.0, guards }).await;
                    rest = self.desk.rest(&p.coin, buy).filter(|r| no.is_none() && some(*r));
                    let Some(r) = rest else { break };
                    size = r;
                }
                let refused = no.is_some();
                let left = if refused { no } else { self.left_over(p, rest).await };
                left.map(|left| (p.coin.clone(), buy, refused, left))
            })
        });
        // Those whose close was refused, never answered or took only a part keep their exits.
        let mut kept: Vec<(Name, bool, bool, String)> = left.await.into_iter().flatten().collect();
        // One gone all the same has nothing left for them to guard.
        if kept.iter().any(|(_, _, refused, _)| *refused) && self.known(&kept).await {
            let held = self.still_held();
            kept.retain(|(c, buy, refused, _)| !refused || held.iter().any(|p| p.coin == *c && (p.size < 0.0) == *buy));
        }
        // What the kill switch left is closed again, and said after that.
        for (c, buy, _, no) in kept.iter().filter(|(_, _, refused, _)| *refused || coin.is_some()) {
            let stays = self.ledger.borrow().open.values().any(|o| exit(o) && o.coin == *c && o.buy == *buy);
            errors.push(format!("{c}: {no}{}", if stays { KEPT } else { "" }));
        }
        let closed = coin.is_some() && errors.is_empty();
        // Then the exits, once the closes are through: a long's sells, a short's buys.
        let what = coin.map_or("Cancel every TP / SL".into(), |c| format!("Cancel {c}'s TP / SL"));
        self.off(&|o| exit(o) && !kept.iter().any(|(c, buy, ..)| o.coin == *c && o.buy == *buy), what, coin.is_none(), &mut errors).await;
        (!errors.is_empty()).then(|| format!("{}{}", if closed { format!("{LEFT}: ") } else { String::new() }, errors.join("; ")))
    }

    /// Whether what became of the refused closes is known: the account read, or its stream told that they are gone. Asked
    /// once, and for as long as it takes where one of them got no answer; none is sent again.
    async fn known(&self, kept: &[(Name, bool, bool, String)]) -> bool {
        if !kept.iter().any(|(_, _, refused, no)| *refused && unanswered(no)) {
            return self.desk.read_account(self).await;
        }
        let there = || self.still_held().iter().any(|p| kept.iter().any(|(c, buy, refused, _)| *refused && p.coin == *c && (p.size < 0.0) == *buy));
        let until = self.now() + LOST_MS;
        // One that did go through is in the lists only `lag` after.
        let lag = self.ledger.borrow().lag;
        self.hub.run.sleep(LOOK_MS + lag).await;
        while there() {
            if self.desk.read_account(self).await {
                return true;
            }
            if self.now() >= until {
                return false;
            }
            self.hub.run.sleep(ASK_MS).await;
        }
        true
    }

    /// What a close that went through left of its position, said. An order at the market takes no more than the book has
    /// within the slippage, and its rest is cancelled.
    /// `rest`: what the last of it said it did not fill.
    async fn left_over(&self, held: &Held, rest: Option<f64>) -> No {
        let left = || self.ledger.borrow().positions.values().filter(|p| p.coin == held.coin && (p.size > 0.0) == (held.size > 0.0)).fold(0.0, |s, p| s + p.size.abs());
        let (mut waited, most) = (0.0, CLOSED_MS + self.ledger.borrow().lag);
        while rest.is_none() && some(left()) && waited < most {
            self.hub.run.sleep(LOOK_MS).await;
            waited += LOOK_MS;
        }
        if some(left()) && !self.desk.read_account(self).await {
            return Some(UNSEEN.into());
        }
        some(left()).then(|| format!("{} still open, the book had too little near the price", print(round_to(rest.unwrap_or(left()), 8))))
    }

    /// Every open order that is one `of` those taken off; what would not go is said.
    async fn off(&self, of: &dyn Fn(&Order) -> bool, what: String, every: bool, errors: &mut Vec<String>) {
        // One at the market ends by itself: a close of this very moment, cancelled, would leave its rest without a word.
        let refs: Vec<Ref> = {
            let (l, ms) = (self.ledger.borrow(), self.hub.markets.borrow());
            l.open.iter().filter(|(_, o)| o.kind != "Market" && of(o)).filter_map(|(id, o)| Some(Ref { m: ms.by_coin.get(&o.coin)?.clone(), id: Some(id.clone()), cid: None, order: Some(o.clone()) })).collect()
        };
        if refs.is_empty() {
            return;
        }
        let mut not: Vec<String> = Vec::new();
        let no = self.noted(Some(what), Box::pin(async {
            let no = if every { self.desk.sweep(self, refs).await } else { self.drop_all(refs).await };
            not.extend(no.into_iter().flatten().filter(|x| !gone(x)));
            not.first().cloned()
        }));
        let no = no.await;
        // Locked keys took none of them off: that is said too.
        if not.is_empty() {
            not.extend(no);
        }
        once(&mut not);
        errors.append(&mut not);
    }
}

/// Each said once, in the order it first was.
fn once(list: &mut Vec<String>) {
    let mut i = 0;
    while i < list.len() {
        if list[..i].contains(&list[i]) {
            list.remove(i);
        } else {
            i += 1;
        }
    }
}
