// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! One market's book and the trades that print on it: kept from the exchange's snapshot and its changes, as
//! web/src/lib/orderflow.ts keeps the DOM's, by the same rules.

use crate::side::Side;

/// Trades held: a quarter of an hour of a busy market.
const TRADES: usize = 1 << 16;
/// Seconds of bought and sold, and of what was added to and taken from the book.
pub const SECONDS: usize = 1024;
/// Changes to the book count within this share of the price: farther out is no one's market now.
const NEAR: f64 = 0.005;
/// A book kept from changes has seen its far levels once it has been whole this long.
const FILLED_MS: f64 = 900_000.0;

/// `qty` below zero where the taker sold.
#[derive(Clone, Copy)]
pub struct Trade {
    pub time: f64,
    pub price: f64,
    pub qty: f32,
}

/// What a second saw: bought and sold in coins, and what the bids and the asks grew by, net and together gross, in
/// dollars.
#[derive(Clone, Copy, Default)]
pub struct Second {
    pub at: f64,
    pub bought: f32,
    pub sold: f32,
    pub bids: f32,
    pub asks: f32,
    pub moved: f32,
}

pub struct Book {
    /// Bids, asks.
    pub sides: [Side; 2],
    /// A deeper picture taken now and then: read only past where the live book ends.
    pub far: [Side; 2],
    pub synced: bool,
    keep: usize,
    /// Where the last snapshot ended, each side, and when it came.
    whole: [f64; 2],
    since: f64,
    trades: Vec<Trade>,
    /// Trades ever read: number `i` is at `i % TRADES`.
    pub count: usize,
    pub seconds: Vec<Second>,
    pub last: f64,
    /// Whether the last price came from below: 1 up, -1 down.
    pub way: i8,
    tick: f64,
    pub version: u32,
}

impl Book {
    pub fn new(keep: usize) -> Self {
        Book {
            sides: [Side::new(true), Side::new(false)],
            far: [Side::new(true), Side::new(false)],
            synced: false,
            keep: if keep == 0 { usize::MAX } else { keep },
            whole: [f64::NAN; 2],
            since: 0.0,
            trades: Vec::new(),
            count: 0,
            seconds: Vec::new(),
            last: f64::NAN,
            way: 0,
            tick: 0.0,
            version: 0,
        }
    }

    /// The whole book, `price, size` pairs: from a snapshot, or in place of one held (`changes`), read then as what
    /// changed between the two.
    pub fn load(&mut self, bids: &[f64], asks: &[f64], changes: bool, now: f64) {
        for (i, pairs) in [bids, asks].into_iter().enumerate() {
            let mut side = Side::new(i == 0);
            side.load(pairs);
            if changes && self.synced {
                let (added, moved) = between(&self.sides[i], &side);
                self.flow(i, added, moved, now);
            }
            self.whole[i] = side.worst().unwrap_or(f64::NAN);
            self.sides[i] = side;
        }
        if !(changes && self.synced) {
            self.since = now;
        }
        self.synced = true;
        self.tick = 0.0;
        self.settle(true);
    }

    /// Changes on top of what is held: a size of nothing is a level gone.
    pub fn apply(&mut self, bids: &[f64], asks: &[f64], now: f64) {
        let mid = self.mid();
        for (i, pairs) in [bids, asks].into_iter().enumerate() {
            let (mut added, mut moved) = (0.0, 0.0);
            for l in pairs.chunks_exact(2).filter(|l| l[0].is_finite() && l[1].is_finite()) {
                let before = self.sides[i].set(l[0], l[1]);
                if (l[0] - mid).abs() < mid * NEAR {
                    let change = (l[1] - before) * l[0];
                    added += change;
                    moved += change.abs();
                }
            }
            self.flow(i, added, moved, now);
            if self.keep != usize::MAX && self.sides[i].len() > self.keep + self.keep / 4 {
                self.sides[i].keep_best(self.keep);
            }
        }
        self.settle(bids.len() >= asks.len());
    }

    /// A bid at or above the best ask cannot stand: one side is stale. The one just changed is taken as right.
    fn settle(&mut self, bids_right: bool) {
        while let (Some(bid), Some(ask)) = (self.sides[0].best(), self.sides[1].best()) {
            if bid < ask {
                break;
            }
            self.sides[usize::from(bids_right)].pop_best();
        }
        self.version = self.version.wrapping_add(1);
    }

    pub fn clear(&mut self) {
        for side in self.sides.iter_mut().chain(&mut self.far) {
            side.clear();
        }
        self.synced = false;
        self.tick = 0.0;
        self.version = self.version.wrapping_add(1);
    }

    fn second(&mut self, now: f64) -> &mut Second {
        if self.seconds.is_empty() {
            self.seconds = vec![Second::default(); SECONDS];
        }
        let at = (now / 1_000.0).floor();
        let s = &mut self.seconds[at as usize % SECONDS];
        if s.at != at {
            *s = Second { at, ..Second::default() };
        }
        s
    }

    fn flow(&mut self, side: usize, added: f64, moved: f64, now: f64) {
        if moved > 0.0 {
            let s = self.second(now);
            *(if side == 0 { &mut s.bids } else { &mut s.asks }) += added as f32;
            s.moved += moved as f32;
        }
    }

    pub fn trade(&mut self, time: f64, price: f64, qty: f64, buy: bool) {
        if !(qty > 0.0 && price > 0.0) {
            return;
        }
        let s = self.second(time);
        *(if buy { &mut s.bought } else { &mut s.sold }) += qty as f32;
        if price != self.last && self.last.is_finite() {
            self.way = if price > self.last { 1 } else { -1 };
        }
        self.last = price;
        let trade = Trade { time, price, qty: if buy { qty as f32 } else { -qty as f32 } };
        match self.trades.get_mut(self.count % TRADES) {
            Some(t) => *t = trade,
            None => self.trades.push(trade),
        }
        self.count += 1;
        self.version = self.version.wrapping_add(1);
    }

    /// The oldest trade still held.
    pub fn first(&self) -> usize {
        self.count.saturating_sub(TRADES)
    }

    pub fn at(&self, i: usize) -> Trade {
        self.trades[i % TRADES]
    }

    /// Between the best bid and ask; NaN while a side is empty.
    pub fn mid(&self) -> f64 {
        match (self.sides[0].best(), self.sides[1].best()) {
            (Some(b), Some(a)) => (a + b) / 2.0,
            _ => f64::NAN,
        }
    }

    /// Levels from the best outwards, the far picture's after the live book's last. The picture may be coarser, each of
    /// its levels standing for all up to the next one in: of the first past the live book's end, what the live book
    /// holds of that stretch is taken off.
    pub fn levels(&self, side: usize) -> impl Iterator<Item = (f64, f64)> + '_ {
        let (live, far) = (&self.sides[side], &self.far[side]);
        let end = live.worst().unwrap_or(if side == 0 { f64::INFINITY } else { f64::NEG_INFINITY });
        let mut over = if far.is_empty() { 0.0 } else { live.sum_beyond(far.next_in(end)) };
        live.iter().chain(far.beyond(end).map(move |(p, q)| (p, (q - std::mem::take(&mut over)).max(0.0))))
    }

    /// The price up to which every level is known: the snapshot's last, until the changes since have filled the rest.
    pub fn reach(&self, side: usize, now: f64) -> f64 {
        let farther = |a: f64, b: f64| if side == 0 { a.min(b) } else { a.max(b) };
        let live = if now - self.since > FILLED_MS { self.sides[side].worst() } else { None };
        // `min` and `max` pass over what is not a number.
        farther(farther(self.whole[side], live.unwrap_or(f64::NAN)), self.far[side].worst().unwrap_or(f64::NAN))
    }

    /// The step between prices: the least gap among the best levels, clear of float noise.
    pub fn tick(&mut self) -> f64 {
        if self.tick == 0.0 {
            let mut least = f64::INFINITY;
            for side in &self.sides {
                let mut before = f64::NAN;
                for (p, _) in side.iter().take(200) {
                    let gap = (p - before).abs();
                    if gap > 0.0 && gap < least {
                        least = gap;
                    }
                    before = p;
                }
            }
            if least.is_finite() {
                // Six figures of it.
                let unit = 10f64.powi(tradoor_core::num::magnitude(least) - 5);
                let n = (least / unit).round();
                self.tick = if unit < 1.0 { n / (1.0 / unit).round() } else { n * unit };
            }
        }
        self.tick
    }
}

/// What a side gained from `old` to `new`, net and gross, in dollars: only where both reach, a level past either's end
/// being out of sight and no order pulled.
fn between(old: &Side, new: &Side) -> (f64, f64) {
    let (Some(a), Some(b)) = (old.worst(), new.worst()) else { return (0.0, 0.0) };
    let bids = old.best().is_some_and(|best| best >= a);
    let nearer = |x: f64, y: f64| if bids { x > y } else { x < y };
    let edge = if nearer(a, b) { a } else { b };
    let (mut added, mut moved) = (0.0, 0.0);
    let mut change = |d: f64| {
        added += d;
        moved += d.abs();
    };
    let (mut o, mut n) = (old.iter().peekable(), new.iter().peekable());
    loop {
        match (o.peek().copied().filter(|l| !nearer(edge, l.0)), n.peek().copied().filter(|l| !nearer(edge, l.0))) {
            (None, None) => return (added, moved),
            (Some(x), Some(y)) if x.0 == y.0 => {
                change((y.1 - x.1) * x.0);
                o.next();
                n.next();
            }
            (Some(x), y) if y.is_none_or(|y| nearer(x.0, y.0)) => {
                change(-x.1 * x.0);
                o.next();
            }
            (_, Some(y)) => {
                change(y.1 * y.0);
                n.next();
            }
            // Taken by the one before.
            (Some(_), None) => return (added, moved),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn book() -> Book {
        let mut b = Book::new(0);
        b.load(&[99.0, 1.0, 98.0, 2.0, 97.0, 3.0], &[101.0, 1.0, 102.0, 2.0, 103.0, 3.0], false, 0.0);
        b
    }

    #[test]
    fn a_snapshot_then_changes() {
        let mut b = book();
        assert_eq!((b.mid(), b.tick()), (100.0, 1.0));
        b.apply(&[99.0, 0.0, 98.5, 4.0], &[101.0, 5.0], 1.0);
        assert_eq!(b.sides[0].best(), Some(98.5));
        assert_eq!(b.sides[1].best_size(), 5.0);
    }

    #[test]
    fn a_crossed_level_goes_from_the_side_not_just_changed() {
        let mut b = book();
        b.apply(&[101.0, 1.0], &[], 1.0);
        assert_eq!((b.sides[0].best(), b.sides[1].best()), (Some(101.0), Some(102.0)));
        let mut b = book();
        b.apply(&[], &[99.0, 1.0], 1.0);
        assert_eq!((b.sides[0].best(), b.sides[1].best()), (Some(98.0), Some(99.0)));
    }

    #[test]
    fn the_far_picture_counts_only_past_the_live_one() {
        let mut b = book();
        b.far[1].load(&[102.0, 50.0, 103.0, 50.0, 104.0, 7.0, 105.0, 8.0]);
        assert_eq!(b.levels(1).collect::<Vec<_>>(), [(101.0, 1.0), (102.0, 2.0), (103.0, 3.0), (104.0, 7.0), (105.0, 8.0)]);
        assert_eq!((b.reach(1, 0.0), b.reach(0, 0.0)), (105.0, 97.0));
    }

    #[test]
    fn a_coarser_picture_does_not_count_twice_what_the_live_book_has() {
        let mut b = book();
        // Tens: 90 stands for 90 to 99.9, and holds the live book's 6 of it.
        b.far[0].load(&[90.0, 10.0, 80.0, 20.0]);
        assert_eq!(b.levels(0).collect::<Vec<_>>(), [(99.0, 1.0), (98.0, 2.0), (97.0, 3.0), (90.0, 4.0), (80.0, 20.0)]);
        // In twos: 96 stands for 96 to 97.9, and of it the live book has the 3 at 97.
        b.far[0].load(&[98.0, 3.5, 96.0, 5.0, 94.0, 7.0]);
        assert_eq!(b.levels(0).skip(3).collect::<Vec<_>>(), [(96.0, 2.0), (94.0, 7.0)]);
    }

    #[test]
    fn a_change_that_is_no_number_changes_nothing() {
        let mut b = book();
        b.apply(&[99.0, f64::NAN, f64::NAN, 1.0], &[], 1.0);
        assert_eq!((b.sides[0].len(), b.sides[0].best_size()), (3, 1.0));
    }

    #[test]
    fn levels_told_of_after_the_snapshot_are_known_to_be_all_once_it_has_filled() {
        let mut b = book();
        b.apply(&[90.0, 1.0], &[], 1.0);
        assert_eq!(b.reach(0, 2_000.0), 97.0);
        assert_eq!(b.reach(0, FILLED_MS + 1.0), 90.0);
    }

    #[test]
    fn a_whole_book_in_place_of_one_is_read_as_its_changes() {
        let mut b = book();
        // 99 went from 1 to 3, 98 is gone, 97 is past the new one's end; 101 stands.
        b.load(&[99.0, 3.0, 97.5, 1.0], &[101.0, 1.0, 102.0, 2.0, 103.0, 3.0], true, 5_000.0);
        let s = b.seconds[5];
        assert_eq!(f64::from(s.bids), 2.0 * 99.0 - 2.0 * 98.0 + 97.5);
        assert_eq!(f64::from(s.moved), 2.0 * 99.0 + 2.0 * 98.0 + 97.5);
        assert_eq!(s.asks, 0.0);
    }

    #[test]
    fn a_second_holds_its_own_trades_and_changes_alone() {
        let mut b = Book::new(0);
        b.load(&[999.0, 1.0, 900.0, 1.0], &[1_001.0, 1.0], false, 0.0);
        b.trade(10_100.0, 1_000.0, 2.0, true);
        b.trade(10_900.0, 999.5, 1.0, false);
        // 900 is too far from the price to count.
        b.apply(&[999.0, 3.0, 900.0, 50.0], &[1_001.0, 0.5], 10_500.0);
        let s = b.seconds[10];
        assert_eq!((s.bought, s.sold, s.bids, s.asks, s.moved), (2.0, 1.0, 1_998.0, -500.5, 2_498.5));
        // A thousand seconds on, the place is another second's.
        b.trade((10.0 + SECONDS as f64) * 1_000.0, 1_000.0, 5.0, true);
        let s = b.seconds[10];
        assert_eq!((s.bought, s.sold, s.moved), (5.0, 0.0, 0.0));
    }

    #[test]
    fn trades_say_which_way() {
        let mut b = book();
        b.trade(10_100.0, 100.0, 2.0, true);
        b.trade(10_900.0, 99.5, 1.0, false);
        assert_eq!((b.at(0).qty, b.at(1).qty, b.way, b.last), (2.0, -1.0, -1, 99.5));
    }

    #[test]
    fn the_oldest_trades_go() {
        let mut b = book();
        for i in 0..TRADES + 10 {
            b.trade(i as f64, 100.0 + i as f64, 1.0, true);
        }
        assert_eq!((b.first(), b.at(b.first()).price, b.at(b.count - 1).price), (10, 110.0, 100.0 + (TRADES + 9) as f64));
    }

    #[test]
    fn ticks_come_clear_of_float_noise() {
        for tick in [0.1, 0.01, 0.5, 0.0001, 1e-8, 2.5, 10.0] {
            let mut b = Book::new(0);
            let at = |i: i32| 48_697.0f64.min(tick * 1e5) + f64::from(i) * tick;
            let side = |from: i32, by: i32| (0..30).flat_map(|i| [at(from + i * by), 1.0]).collect::<Vec<_>>();
            b.load(&side(0, -1), &side(1, 1), false, 0.0);
            assert_eq!(b.tick(), tick);
        }
    }
}
