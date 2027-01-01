// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Several books read as one: levels gathered into rows of a step, from the middle outwards, each market's part kept
//! apart. And what is counted by row over a stretch of time: trades, and how the resting size changed.

use crate::book::Book;

/// Rounding a price to its row forgives this much of a row: 0.3 / 0.1 is a hair under 3.
const HAIR: f64 = 1e-9;

/// The row a bid or a sell is in: its own price or the next row down.
pub fn down(price: f64, step: f64) -> i64 {
    (price / step + HAIR).floor() as i64
}

/// The row an ask or a buy is in: its own price or the next row up.
pub fn up(price: f64, step: f64) -> i64 {
    (price / step - HAIR).ceil() as i64
}

/// A row of one side: `size` in coins, `value` in dollars.
#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub struct Sum {
    pub size: f64,
    pub value: f64,
}

impl Sum {
    pub fn add(&mut self, size: f64, value: f64) {
        self.size += size;
        self.value += value;
    }

    pub fn of(&self, usd: bool) -> f64 {
        if usd { self.value } else { self.size }
    }
}

/// Every row of a side that holds anything, nearest first, handed to `row` as how many rows out it is, the whole of it
/// and each market's part; until `row` says stop. `base` is the bids' first row, the asks' the one above. An order that
/// rests past the middle, as one exchange's may beside another's, counts in the first row.
pub fn walk(books: &[&Book], side: usize, step: f64, base: i64, parts: &mut Vec<Sum>, mut row: impl FnMut(i64, Sum, &[Sum]) -> bool) {
    let out = |price: f64| (if side == 0 { base - down(price, step) } else { up(price, step) - base - 1 }).max(0);
    let mut heads: Vec<_> = books.iter().map(|b| b.levels(side).peekable()).collect();
    loop {
        let Some(k) = heads.iter_mut().filter_map(|h| h.peek().map(|l| out(l.0))).min() else { return };
        parts.clear();
        parts.resize(books.len(), Sum::default());
        let mut whole = Sum::default();
        for (head, part) in heads.iter_mut().zip(parts.iter_mut()) {
            while let Some((p, q)) = head.next_if(|l| out(l.0) <= k) {
                part.add(q, p * q);
            }
            whole.add(part.size, part.value);
        }
        if !row(k, whole, parts) {
            return;
        }
    }
}

/// Rows a count by time keeps, about where the price was when it began.
const SPAN: usize = 2048;

/// What traded by row over the last while, bought and sold: each trade counted as it comes and taken off as it ages.
#[derive(Default)]
pub struct Traded {
    step: f64,
    window: f64,
    first: i64,
    rows: Vec<[f64; 2]>,
    /// Of each book, the trades counted: from, to.
    read: Vec<(usize, usize)>,
}

impl Traded {
    fn place(&self, price: f64, buy: bool) -> usize {
        ((if buy { up(price, self.step) } else { down(price, self.step) }) - self.first).try_into().unwrap_or(usize::MAX)
    }

    /// Up to `now`. Counted anew for another row size, stretch or set of books, or once the price has moved well off.
    pub fn roll(&mut self, books: &[&Book], step: f64, window: f64, base: i64, now: f64) {
        let off = (base - self.first - SPAN as i64 / 2).unsigned_abs() as usize;
        if self.step != step || self.window != window || self.read.len() != books.len() || off > SPAN / 4 {
            (self.step, self.window, self.first) = (step, window, base - SPAN as i64 / 2);
            self.rows.clear();
            self.rows.resize(SPAN, [0.0; 2]);
            // From where the stretch begins, found by halves: trades come in the order of their time.
            self.read = books
                .iter()
                .map(|b| {
                    let (mut lo, mut hi) = (b.first(), b.count);
                    while lo < hi {
                        let mid = (lo + hi) / 2;
                        if b.at(mid).time <= now - window { lo = mid + 1 } else { hi = mid }
                    }
                    (lo, lo)
                })
                .collect();
        }
        for (i, b) in books.iter().enumerate() {
            let (mut from, mut to) = self.read[i];
            // The ring has gone past what was counted, or the book began again.
            if from < b.first() || to > b.count {
                self.step = 0.0;
                return self.roll(books, step, window, base, now);
            }
            while to < b.count {
                self.count(b, to, 1.0);
                to += 1;
            }
            while from < to && b.at(from).time <= now - window {
                self.count(b, from, -1.0);
                from += 1;
            }
            self.read[i] = (from, to);
        }
    }

    fn count(&mut self, b: &Book, i: usize, by: f64) {
        let t = b.at(i);
        let buy = t.qty > 0.0;
        let at = self.place(t.price, buy);
        if let Some(row) = self.rows.get_mut(at) {
            row[usize::from(!buy)] += f64::from(t.qty.abs()) * by;
        }
    }

    /// Bought and sold in a row, in coins.
    pub fn at(&self, bucket: i64) -> [f64; 2] {
        let row = usize::try_from(bucket - self.first).ok().and_then(|i| self.rows.get(i)).copied().unwrap_or_default();
        // Taken off again, a trade can leave a hair of itself.
        row.map(|v| if v < 1e-9 { 0.0 } else { v })
    }

    /// Other books, though as many: counted anew.
    pub fn forget(&mut self) {
        self.step = 0.0;
    }
}

/// Pictures of the resting size by row, `SLOTS` over the stretch.
const SLOTS: usize = 60;

struct Shot {
    at: f64,
    first: i64,
    sizes: Vec<f32>,
}

/// How the resting size of each row changed over the last while.
#[derive(Default)]
pub struct Changed {
    step: f64,
    window: f64,
    shots: Vec<Shot>,
    /// Where the next goes: the oldest, once there are `SLOTS`.
    next: usize,
}

impl Changed {
    pub fn roll(&mut self, books: &[&Book], step: f64, window: f64, base: i64, now: f64, parts: &mut Vec<Sum>) {
        if self.step != step || self.window != window {
            (self.step, self.window, self.next) = (step, window, 0);
            self.shots.clear();
        }
        if self.newest().is_some_and(|s| now - s.at < window / SLOTS as f64) {
            return;
        }
        const HALF: i64 = SPAN as i64 / 4;
        let mut sizes = vec![0.0f32; HALF as usize * 2];
        for side in 0..2 {
            walk(books, side, step, base, parts, |k, whole, _| {
                if k < HALF {
                    sizes[(if side == 0 { HALF - 1 - k } else { HALF + k }) as usize] = whole.size as f32;
                }
                k < HALF
            });
        }
        let shot = Shot { at: now, first: base - HALF + 1, sizes };
        match self.shots.get_mut(self.next) {
            Some(s) => *s = shot,
            None => self.shots.push(shot),
        }
        self.next = (self.next + 1) % SLOTS;
    }

    fn newest(&self) -> Option<&Shot> {
        self.shots.get((self.next + SLOTS - 1) % SLOTS)
    }

    /// What rested in a row when the stretch began, or as far back as is held; none for a row out of the picture.
    pub fn was(&self, bucket: i64) -> Option<f64> {
        let shot = self.shots.get(if self.shots.len() < SLOTS { 0 } else { self.next })?;
        usize::try_from(bucket - shot.first).ok().and_then(|i| shot.sizes.get(i)).map(|&v| f64::from(v))
    }

    pub fn forget(&mut self) {
        self.step = 0.0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn book(bids: &[f64], asks: &[f64]) -> Book {
        let mut b = Book::new(0);
        b.load(bids, asks, false, 0.0);
        b
    }

    fn rows(books: &[&Book], side: usize, step: f64, base: i64) -> Vec<(i64, f64, Vec<f64>)> {
        let (mut out, mut parts) = (Vec::new(), Vec::new());
        walk(books, side, step, base, &mut parts, |k, whole, parts| {
            out.push((k, whole.size, parts.iter().map(|p| p.size).collect()));
            true
        });
        out
    }

    #[test]
    fn levels_gather_into_rows_the_empty_ones_passed_over() {
        let b = book(&[48697.4, 1.0, 48690.0, 2.0, 48689.9, 3.0, 48660.0, 4.0], &[48697.5, 1.0, 48700.0, 2.0, 48700.1, 3.0, 48731.0, 4.0]);
        // Rows of 10 about 48,697: bids from 48,690 down, asks from 48,700 up.
        assert_eq!(rows(&[&b], 0, 10.0, 4869), [(0, 3.0, vec![3.0]), (1, 3.0, vec![3.0]), (3, 4.0, vec![4.0])]);
        assert_eq!(rows(&[&b], 1, 10.0, 4869), [(0, 3.0, vec![3.0]), (1, 3.0, vec![3.0]), (4, 4.0, vec![4.0])]);
    }

    #[test]
    fn exchanges_add_up_and_stay_apart() {
        let a = book(&[99.0, 1.0, 97.0, 1.0], &[101.0, 1.0]);
        let b = book(&[99.0, 2.0, 98.0, 5.0], &[102.0, 4.0]);
        assert_eq!(rows(&[&a, &b], 0, 1.0, 99), [(0, 3.0, vec![1.0, 2.0]), (1, 5.0, vec![0.0, 5.0]), (2, 1.0, vec![1.0, 0.0])]);
        assert_eq!(rows(&[&a, &b], 1, 1.0, 99), [(1, 1.0, vec![1.0, 0.0]), (2, 4.0, vec![0.0, 4.0])]);
    }

    #[test]
    fn an_order_past_the_middle_counts_in_the_first_row() {
        let a = book(&[99.0, 1.0], &[101.0, 1.0]);
        // A richer exchange: its bids stand over the first one's price.
        let b = book(&[103.0, 2.0, 98.0, 1.0], &[104.0, 4.0]);
        assert_eq!(rows(&[&a, &b], 0, 1.0, 100), [(0, 2.0, vec![0.0, 2.0]), (1, 1.0, vec![1.0, 0.0]), (2, 1.0, vec![0.0, 1.0])]);
    }

    #[test]
    fn trades_count_for_as_long_as_asked() {
        let mut b = book(&[99.0, 1.0], &[101.0, 1.0]);
        let mut t = Traded::default();
        b.trade(1_000.0, 101.0, 2.0, true);
        b.trade(2_000.0, 99.0, 3.0, false);
        t.roll(&[&b], 1.0, 10_000.0, 100, 2_000.0);
        assert_eq!((t.at(101), t.at(99), t.at(100)), ([2.0, 0.0], [0.0, 3.0], [0.0, 0.0]));
        b.trade(9_000.0, 101.0, 1.0, true);
        t.roll(&[&b], 1.0, 10_000.0, 100, 11_500.0);
        assert_eq!((t.at(101), t.at(99)), ([1.0, 0.0], [0.0, 3.0]));
        t.roll(&[&b], 1.0, 10_000.0, 100, 30_000.0);
        assert_eq!((t.at(101), t.at(99)), ([0.0; 2], [0.0; 2]));
    }

    #[test]
    fn trades_are_counted_anew_for_another_row_size_or_a_price_far_off() {
        let mut b = book(&[99.0, 1.0], &[101.0, 1.0]);
        for i in 0..100 {
            b.trade(f64::from(i) * 100.0, 100.0 + f64::from(i % 10), 1.0, true);
        }
        let mut t = Traded::default();
        t.roll(&[&b], 1.0, 5_000.0, 100, 9_900.0);
        // The last five seconds: fifty trades, five at each price.
        assert_eq!(t.at(103), [5.0, 0.0]);
        t.roll(&[&b], 10.0, 5_000.0, 10, 9_900.0);
        assert_eq!((t.at(10), t.at(11)), ([5.0, 0.0], [45.0, 0.0]));
        t.roll(&[&b], 1.0, 5_000.0, 5_000, 9_900.0);
        assert_eq!(t.at(103), [0.0; 2]);
        t.roll(&[&b], 1.0, 5_000.0, 100, 9_900.0);
        assert_eq!(t.at(103), [5.0, 0.0]);
    }

    #[test]
    fn a_rows_size_is_held_against_what_it_was() {
        let mut b = book(&[99.0, 1.0, 98.0, 2.0], &[101.0, 1.0]);
        let (mut c, mut parts) = (Changed::default(), Vec::new());
        assert_eq!(c.was(99), None);
        c.roll(&[&b], 1.0, 60_000.0, 100, 0.0, &mut parts);
        b.apply(&[99.0, 5.0], &[], 0.0);
        // Under a second on: no new picture yet.
        c.roll(&[&b], 1.0, 60_000.0, 100, 500.0, &mut parts);
        assert_eq!((c.shots.len(), c.was(99), c.was(98), c.was(101), c.was(102)), (1, Some(1.0), Some(2.0), Some(1.0), Some(0.0)));
        for i in 1..=60 {
            c.roll(&[&b], 1.0, 60_000.0, 100, f64::from(i) * 1_000.0, &mut parts);
        }
        // A minute on, the first picture has made way: from then on it is five.
        assert_eq!(c.was(99), Some(5.0));
        assert_eq!(c.was(100_000), None);
    }
}
