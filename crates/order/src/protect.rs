// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Liquidation protection: the exchange never liquidates a position, tradoor
//! acts first, in steps, and the last step lives on the exchange.
//!
//! - A guard stop for the whole position, reduce-only, a buffer before its liquidation, kept there as that moves: it
//!   protects with everything of tradoor's closed. A stop of the person's own already before it stands in for it.
//! - A warning as the price comes within a distance of liquidation.
//! - Nearer still, margin added, a part of the position closed at the market, or all of it; so many times at most.
//!
//! The host says the rules, and whether it is this core that acts: a browser may have several at work, and one of them
//! does. It shows what is told here, and keeps what it is given to keep over a reload. The same as `Protector` in the
//! page's TypeScript (`web/src/trade/protector.ts`), held to it by a test.

use std::rc::Rc;

use crate::account::Account;
use crate::cell::{Cell, RefCell};
use crate::figures::{least, most, some, to_figures};
use crate::hub::Hub;
use crate::json::{Json, Row};
use crate::kinds::{read_guards, rows, Held, Name, No, Order, Request};
use crate::ledger::Ledger;
use crate::limits::{Guards, Kind};
use crate::map::Map;

/// How often each position is looked at.
const LOOK_MS: f64 = 2_000.0;
/// A guard just sent, until the exchange lists it: not sent again meanwhile.
const LISTED_MS: f64 = 10_000.0;
/// After a refusal a guard is left alone so long: no order a second sent again and again.
const REST_MS: f64 = 60_000.0;
/// Between two times it acts.
const ACT_MS: f64 = 20_000.0;
/// A size's decimals in a market nobody knows.
const DECIMALS: i32 = 4;

#[derive(Clone, Copy, PartialEq)]
enum Action {
    Reduce,
    Margin,
    Close,
    /// The guard stop and the warning alone.
    Nothing,
}

/// Distances and the part closed as fractions.
pub struct Rules {
    buffer: f64,
    warn: f64,
    act: f64,
    action: Action,
    part: f64,
    times: f64,
    add_usd: f64,
    guards: Guards,
    /// It is this one that places, moves and acts; else it only warns.
    lead: bool,
}

impl Rules {
    pub fn read(j: &Json, guards: Option<&Json>, lead: bool) -> Rules {
        let of = |key| j.get(key).map_or(0.0, Json::num);
        let action = match j.get("action").map_or("", Json::text) {
            "reduce" => Action::Reduce,
            "margin" => Action::Margin,
            "close" => Action::Close,
            _ => Action::Nothing,
        };
        Rules { buffer: of("buffer") / 100.0, warn: of("warn") / 100.0, act: of("act") / 100.0, action, part: of("part") / 100.0, times: of("times"), add_usd: of("addUsd"), guards: read_guards(guards), lead }
    }
}

/// One side of a coin on an account.
struct Side {
    account: Name,
    coin: Name,
    long: bool,

    // ---- kept over a reload ----
    /// Its guard stop's trigger; 0 for none.
    trigger: f64,
    warned: bool,
    /// The price has been outside the act distance of it since it opened: only then is it acted on. One opened inside it
    /// (50× and over, as the distances are at first) would be cut again and again from its first second.
    armed: bool,
    /// It was said to be inside that distance from the start.
    inside: bool,

    /// Where its guards were sent to: one may stand at any of them, its answer or its cancel lost.
    placed: Vec<f64>,
    /// The size the last was sent for, and when.
    size: f64,
    sent: f64,
    /// When any too many were last taken off.
    tidied: f64,
    busy: bool,
    /// Refused: left alone until then, unless the account has fewer orders open than it had, when there may be room.
    rest: Option<(f64, usize)>,
    acts: f64,
    acted: f64,
    acting: bool,
}

impl Side {
    /// Whether a stop is one of its guards: it stands where one was sent.
    fn ours(&self, x: &Order, step: f64) -> bool {
        stands(self.trigger, level(x), step) || self.placed.iter().any(|at| stands(*at, level(x), step))
    }

    /// Its guards taken off but for one, and looked for again a while later: one whose cancel was lost is still there then.
    fn off(&mut self, a: &Rc<Account>, l: &Ledger, step: f64, but: u32) {
        let gone: Vec<(Name, u32)> = stops(l, &self.coin, self.long).iter().filter(|x| x.oid != but && self.ours(x, step)).map(|x| (x.coin.clone(), x.oid)).collect();
        if gone.is_empty() || a.now() - self.tidied < LISTED_MS {
            return;
        }
        self.tidied = a.now();
        a.go(|a| async move { drop(a.cancel(&gone).await) });
    }
}

/// An exchange's protection.
#[derive(Default)]
pub struct Protect {
    rules: RefCell<Option<Rc<Rules>>>,
    going: Cell<bool>,
    sides: RefCell<Vec<Side>>,
    /// What the host was last given to keep, by account.
    kept: RefCell<Map<String>>,
}

impl Protect {
    fn side<T>(&self, account: &Name, coin: &Name, long: bool, run: impl FnOnce(&mut Side) -> T) -> T {
        let i = self.find(account, coin, long);
        run(&mut self.sides.borrow_mut()[i])
    }

    fn find(&self, account: &Name, coin: &Name, long: bool) -> usize {
        let list = &mut *self.sides.borrow_mut();
        list.iter().position(|s| s.long == long && s.coin == *coin && s.account == *account).unwrap_or_else(|| {
            let never = f64::NEG_INFINITY;
            list.push(Side { account: account.clone(), coin: coin.clone(), long, trigger: 0.0, warned: false, armed: false, inside: false, placed: Vec::new(), size: 0.0, sent: never, tidied: never, busy: false, rest: None, acts: 0.0, acted: never, acting: false });
            list.len() - 1
        })
    }
}

/// Whether a stop at `b` is the one sent for `a`: moved onto the market's step at most, whose last decimal is `step`. One
/// of the person's own a little beside it is not.
fn stands(a: f64, b: f64, step: f64) -> bool {
    a > 0.0 && (a - b).abs() <= most(3.0 * step, b * 1e-5)
}

fn level(x: &Order) -> f64 {
    x.trigger.unwrap_or(0.0)
}

/// The last decimal a price of a coin may have.
fn step_of(a: &Account, coin: &str) -> f64 {
    1.0 / 10f64.powi(a.market(coin).map_or(8, |m| m.grid.px_decimals))
}

/// Whether a stop at `x` is still between the mark and the liquidation.
fn in_range(long: bool, liq: f64, mark: f64, x: f64) -> bool {
    if long { x < mark && x > liq } else { x > mark && x < liq }
}

/// Where the guard goes: `buffer` short of the liquidation, but never nearer the mark than halfway to it (then said with
/// it): at 50x the liquidation may be 1% away, and a guard 1% short of that would close it on its first tick. None with no
/// room between the two.
fn guard_at(long: bool, liq: f64, mark: f64, buffer: f64) -> Option<(f64, bool)> {
    let spot = liq * if long { 1.0 + buffer } else { 1.0 - buffer };
    let half = (mark + liq) / 2.0;
    let tight = if long { half < spot } else { half > spot };
    let at = to_figures(if tight { half } else { spot }, 5);
    in_range(long, liq, mark, at).then_some((at, tight))
}

/// A position looked at: how far it is from its liquidation, and where that is.
#[derive(Clone)]
struct Seen {
    p: Held,
    long: bool,
    liq: f64,
    mark: f64,
    d: f64,
}

impl Hub {
    /// The rules, or none while it is off or the keys are locked; and what was kept, where it is to take the place of what
    /// is known here.
    pub fn protect(self: &Rc<Self>, rules: Option<Rules>, kept: Option<&Json>) {
        let on = rules.is_some();
        self.protect.rules.replace(rules.map(Rc::new));
        if let Some(list) = kept {
            for s in self.protect.sides.borrow_mut().iter_mut() {
                (s.trigger, s.warned, s.armed, s.inside) = (0.0, false, false, false);
            }
            for j in list.list() {
                let text = |key| j.get(key).map_or("", Json::text).into();
                let yes = |key| j.get(key).is_some_and(Json::yes);
                self.protect.side(&text("account"), &text("coin"), yes("long"), |s| {
                    (s.trigger, s.warned, s.armed, s.inside) = (j.get("trigger").map_or(0.0, Json::num), yes("warned"), yes("armed"), yes("inside"));
                });
            }
        }
        if !on || self.protect.going.replace(true) {
            return;
        }
        let hub = self.clone();
        self.run.spawn(async move {
            loop {
                hub.run.sleep(LOOK_MS).await;
                let Some(o) = hub.protect.rules.borrow().clone() else { return hub.protect.going.set(false) };
                hub.each(|a| {
                    // Not read yet, it holds nothing that is known, which is not nothing.
                    if a.trades() && a.loaded() {
                        hub.look_after(a, &o);
                    }
                });
            }
        });
    }

    fn look_after(&self, a: &Rc<Account>, o: &Rc<Rules>) {
        let l = a.ledger.borrow();
        for p in l.positions.values().filter(|p| some(p.size)) {
            let mark = p.entry + p.pnl / p.size;
            let Some(liq) = l.liquidation(&self.markets.borrow(), p).filter(|liq| *liq > 0.0 && mark > 0.0) else { continue };
            let at = Seen { p: p.clone(), long: p.size > 0.0, liq, mark, d: (mark - liq).abs() / mark };
            self.protect.side(&a.id, &p.coin, at.long, |s| {
                if o.lead {
                    self.guard(a, &l, s, &at, o);
                }
                // Warned once each time it comes near; acted again only after it has moved well away.
                if at.d < o.warn && !s.warned {
                    s.warned = true;
                    // `deep`: inside the distance it is acted on at, and never outside it, which is said by itself.
                    self.tell(a, &at, "near", Row::default().yes("deep", at.d < o.act && !s.armed && !s.inside));
                } else if at.d > o.warn * 1.2 {
                    (s.warned, s.acts, s.acted) = (false, 0.0, f64::NEG_INFINITY);
                }
                if at.d >= o.act {
                    s.armed = true;
                } else if s.armed {
                    if o.lead {
                        self.act(a, l.free_for(&p.coin), s, &at, o);
                    }
                } else if !s.inside {
                    s.inside = true;
                    self.tell(a, &at, "inside", Row::default());
                }
            });
        }
        for s in self.protect.sides.borrow_mut().iter_mut().filter(|s| s.account == a.id) {
            if held(&l, &s.coin, s.long) {
                continue;
            }
            // What was refused, and how often it acted, is of the position that is gone: the next one starts anew.
            (s.warned, s.armed, s.inside, s.rest, s.acts, s.acted) = (false, false, false, None, 0.0, f64::NEG_INFINITY);
            if !o.lead || s.busy || !(s.trigger > 0.0 || !s.placed.is_empty()) {
                continue;
            }
            // A guard whose position is gone is taken off, and forgotten once it is seen to be.
            let step = step_of(a, &s.coin);
            if stops(&l, &s.coin, s.long).iter().any(|x| s.ours(x, step)) {
                s.off(a, &l, step, 0);
            } else if a.now() - s.sent >= LISTED_MS {
                s.trigger = 0.0;
                s.placed.clear();
            }
        }
        self.keep_guards(a);
    }

    fn guard(&self, a: &Rc<Account>, l: &Ledger, s: &mut Side, at: &Seen, o: &Rc<Rules>) {
        let (long, coin, now, size) = (at.long, &at.p.coin, self.run.now(), at.p.size.abs());
        let Some((to, tight)) = guard_at(long, at.liq, at.mark, o.buffer) else { return };
        let step = step_of(a, coin);
        // There may be several: one placed again since the answer to the first was lost, or an old one whose cancel was.
        // The one that is kept is for all of it, and the nearest to where it goes.
        let all = |x: &Order| x.of_position || x.size >= size * 0.99;
        let worth = |x: &Order| if all(x) { (true, -(level(x) - to).abs()) } else { (false, x.size) };
        let (mut best, mut listed, mut covered) = (None::<&Order>, false, false);
        for x in stops(l, coin, long) {
            covered |= if long { level(x) >= to } else { level(x) <= to };
            if !s.ours(x, step) {
                continue;
            }
            listed |= s.placed.last().is_some_and(|sent| stands(*sent, level(x), step)) && (x.of_position || x.size >= s.size * 0.99);
            if best.is_none_or(|b| worth(x) > worth(b)) {
                best = Some(x);
            }
        }
        // One just sent, and not listed yet: what is listed is of before.
        if now - s.sent < LISTED_MS && !listed {
            return;
        }
        if s.busy || (best.is_none() && covered) {
            return;
        }
        if let Some(x) = best {
            s.trigger = level(x);
        }
        let whole = best.is_some_and(all);
        // Kept while it is near enough; or, so near the mark, for as long as it is between the two.
        if whole && ((s.trigger - to).abs() <= most(at.mark * 0.0025, step) || (tight && in_range(long, at.liq, at.mark, s.trigger))) {
            return s.off(a, l, step, best.map_or(0, |x| x.oid));
        }
        if s.rest.is_some_and(|(until, orders)| until > now && l.open.len() >= orders) {
            return;
        }
        // Known from here on: it may be there whatever is answered.
        s.placed.retain(|x| *x != to);
        if s.placed.len() > 7 {
            s.placed.remove(0);
        }
        s.placed.push(to);
        (s.busy, s.sent, s.size) = (true, now, size);
        let (at, old, guards) = (at.clone(), best.map(|x| x.oid), o.guards);
        a.go(|a| async move {
            let coin = &at.p.coin;
            let no = match old {
                Some(oid) if whole => a.move_to(coin, oid, !long, to).await,
                _ => {
                    let no = a.place(way_out(&at, size, Kind::Stop, to, guards)).await;
                    // It has grown: the new guard first, then the old one off, so that it is never without.
                    if let Some(oid) = old.filter(|_| no.is_none()) {
                        a.cancel(&[(coin.clone(), oid)]).await;
                    }
                    no
                }
            };
            let first = a.hub.protect.side(&a.id, coin, long, |s| {
                s.busy = false;
                if no.is_none() {
                    (s.trigger, s.sent, s.rest) = (to, a.now(), None);
                    return false;
                }
                let l = a.ledger.borrow();
                // Closed while it was on its way, it needs none.
                s.rest.replace((a.now() + REST_MS, l.open.len())).is_none() && held(&l, coin, long)
            });
            if first {
                a.hub.tell(&a, &at, "unguarded", Row::default().maybe("why", no.as_deref()));
            }
            a.hub.keep_guards(&a);
        });
    }

    fn act(&self, a: &Rc<Account>, free: f64, s: &mut Side, at: &Seen, o: &Rc<Rules>) {
        let now = self.run.now();
        if o.action == Action::Nothing || s.acts >= o.times || now - s.acted < ACT_MS {
            return;
        }
        (s.acts, s.acted) = (s.acts + 1.0, now);
        if std::mem::replace(&mut s.acting, true) {
            return;
        }
        let (at, o) = (at.clone(), o.clone());
        a.go(|a| async move {
            let (coin, long) = (&at.p.coin, at.long);
            // Margin first where it is chosen and can be: an isolated position, money free. Else a reduce.
            let usd = least(o.add_usd, (free * 100.0).floor() / 100.0);
            let added = o.action == Action::Margin && !at.p.cross && usd >= 1.0 && a.margin(coin, usd).await.is_none();
            if added {
                a.hub.tell(&a, &at, "margin", Row::default().num("usd", usd));
            } else {
                let step = 10f64.powi(a.market(coin).map_or(DECIMALS, |m| m.grid.sz_decimals));
                let part = (at.p.size.abs() * o.part * step).floor() / step;
                let all = o.action == Action::Close || !(part > 0.0);
                let no: No = if all { a.flatten(Some(coin), o.guards, Some(long)).await } else { a.place(way_out(&at, part, Kind::Market, 0.0, o.guards)).await };
                a.hub.tell(&a, &at, "closed", Row::default().yes("all", all).maybe("why", no.as_deref()));
            }
            a.hub.protect.side(&a.id, coin, long, |s| s.acting = false);
        });
    }

    fn tell(&self, a: &Account, at: &Seen, what: &str, more: Row) {
        let row = Row::default().text("t", "protect").text("account", &a.id).text("coin", &at.p.coin).yes("long", at.long);
        self.say(row.num("distance", at.d).num("liq", at.liq).text("what", what).with(more));
    }

    /// What of an account's is to be kept over a reload, where that changed.
    fn keep_guards(&self, a: &Account) {
        let list = self.protect.sides.borrow();
        let kept = rows(list.iter().filter(|s| s.account == a.id && (s.trigger > 0.0 || s.warned || s.armed || s.inside)).map(|s| {
            Row::default().text("account", &s.account).text("coin", &s.coin).yes("long", s.long).num("trigger", s.trigger).yes("warned", s.warned).yes("armed", s.armed).yes("inside", s.inside)
        }));
        let was = &mut *self.protect.kept.borrow_mut();
        // The first time said even if it is nothing: what the host has from before may be over.
        if was.get(&a.id).is_none_or(|w| *w != kept) {
            self.say(Row::default().text("t", "guarded").text("account", &a.id).raw("sides", &kept));
            was.set(&a.id, kept);
        }
    }
}

/// Whether a position is there.
fn held(l: &Ledger, coin: &Name, long: bool) -> bool {
    l.positions.values().any(|p| p.coin == *coin && some(p.size) && (p.size > 0.0) == long)
}

/// The closing stops of a side: reduce-only, triggered, on the side that takes the position off.
fn stops<'l>(l: &'l Ledger, coin: &Name, long: bool) -> Vec<&'l Order> {
    l.open.values().filter(|o| o.coin == *coin && o.reduce_only && o.trigger.is_some() && o.buy != long).collect()
}

/// So much of a position closed: at the market, or as its price comes to `trigger`.
fn way_out(at: &Seen, size: f64, kind: Kind, trigger: f64, guards: Guards) -> Request {
    Request { coin: at.p.coin.clone(), buy: !at.long, size, kind, price: 0.0, trigger, tif: None, reduce_only: true, tp: 0.0, sl: 0.0, guards }
}
