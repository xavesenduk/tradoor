// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! One side of a book: size by price, in two flat arrays kept sorted, the best level last. A level coming
//! or going near the best, where nearly all do, moves the few after it.

use tradoor_core::sort::heap_sort_by;

#[derive(Clone)]
pub struct Side {
    bids: bool,
    /// A bid's price, an ask's below zero: both climb towards the best.
    keys: Vec<f64>,
    sizes: Vec<f64>,
}

impl Side {
    pub fn new(bids: bool) -> Self {
        Side { bids, keys: Vec::new(), sizes: Vec::new() }
    }

    /// A price as a key, and back: the same turn.
    fn turn(&self, v: f64) -> f64 {
        if self.bids { v } else { -v }
    }

    pub fn len(&self) -> usize {
        self.keys.len()
    }

    pub fn is_empty(&self) -> bool {
        self.keys.is_empty()
    }

    pub fn clear(&mut self) {
        self.keys.clear();
        self.sizes.clear();
    }

    /// The first place whose key is at or above `k`.
    fn lower(&self, k: f64) -> usize {
        self.keys.partition_point(|&x| x < k)
    }

    /// A level set, or gone where `size` is nothing; what stood there before.
    pub fn set(&mut self, price: f64, size: f64) -> f64 {
        if !price.is_finite() || !size.is_finite() {
            return size;
        }
        let k = self.turn(price);
        let i = self.lower(k);
        if self.keys.get(i) == Some(&k) {
            let before = self.sizes[i];
            if size > 0.0 {
                self.sizes[i] = size;
            } else {
                self.keys.remove(i);
                self.sizes.remove(i);
            }
            return before;
        }
        if size > 0.0 {
            self.keys.insert(i, k);
            self.sizes.insert(i, size);
        }
        0.0
    }

    /// The whole side from `price, size` pairs in any order; of a price twice, the later stands.
    pub fn load(&mut self, pairs: &[f64]) {
        self.clear();
        let mut levels: Vec<(f64, f64, usize)> = pairs.chunks_exact(2).enumerate().filter(|(_, l)| l[0].is_finite() && l[1] > 0.0).map(|(i, l)| (self.turn(l[0]), l[1], i)).collect();
        // Best first is how exchanges send a side: turned about, it is in order.
        if levels.windows(2).all(|w| w[0].0 > w[1].0) {
            levels.reverse();
        }
        if levels.windows(2).any(|w| w[0].0 > w[1].0) {
            heap_sort_by(&mut levels, |a, b| a.0 < b.0 || (a.0 == b.0 && a.2 < b.2));
        }
        for (k, q, _) in levels {
            if self.keys.last() == Some(&k) {
                self.sizes.pop();
            } else {
                self.keys.push(k);
            }
            self.sizes.push(q);
        }
    }

    /// The best price; `None` of an empty side.
    pub fn best(&self) -> Option<f64> {
        self.keys.last().map(|&k| self.turn(k))
    }

    /// The farthest price held.
    pub fn worst(&self) -> Option<f64> {
        self.keys.first().map(|&k| self.turn(k))
    }

    pub fn best_size(&self) -> f64 {
        self.sizes.last().copied().unwrap_or(0.0)
    }

    /// `price, size` from the best outwards.
    pub fn iter(&self) -> impl Iterator<Item = (f64, f64)> + '_ {
        self.keys.iter().rev().zip(self.sizes.iter().rev()).map(|(&k, &q)| (self.turn(k), q))
    }

    /// `price, size` farther out than `price`, the nearest first.
    pub fn beyond(&self, price: f64) -> impl Iterator<Item = (f64, f64)> + '_ {
        let end = self.lower(self.turn(price));
        self.keys[..end].iter().rev().zip(self.sizes[..end].iter().rev()).map(|(&k, &q)| (self.turn(k), q))
    }

    /// The nearest price at or nearer than `price`.
    pub fn next_in(&self, price: f64) -> Option<f64> {
        self.keys.get(self.lower(self.turn(price))).map(|&k| self.turn(k))
    }

    /// All that rests farther out than `price`; everything, of no price.
    pub fn sum_beyond(&self, price: Option<f64>) -> f64 {
        let end = price.map_or(self.keys.len(), |p| self.lower(self.turn(p)));
        self.sizes[..end].iter().sum()
    }

    pub fn pop_best(&mut self) {
        self.keys.pop();
        self.sizes.pop();
    }

    /// All but the best `keep` dropped: the exchange stops telling of them.
    pub fn keep_best(&mut self, keep: usize) {
        let over = self.keys.len().saturating_sub(keep);
        self.keys.drain(..over);
        self.sizes.drain(..over);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all(s: &Side) -> Vec<(f64, f64)> {
        s.iter().collect()
    }

    #[test]
    fn both_sides_run_from_the_best_outwards() {
        for (bids, best) in [(true, 12.0), (false, 9.0)] {
            let mut s = Side::new(bids);
            for (p, q) in [(10.0, 1.0), (12.0, 2.0), (9.0, 3.0), (11.0, 4.0)] {
                s.set(p, q);
            }
            assert_eq!(s.best(), Some(best));
            assert_eq!(s.len(), 4);
            let prices: Vec<f64> = s.iter().map(|l| l.0).collect();
            assert_eq!(prices, if bids { [12.0, 11.0, 10.0, 9.0] } else { [9.0, 10.0, 11.0, 12.0] });
        }
    }

    #[test]
    fn a_level_is_changed_dropped_and_said_as_it_was() {
        let mut s = Side::new(true);
        assert_eq!(s.set(5.0, 2.0), 0.0);
        assert_eq!(s.set(5.0, 7.0), 2.0);
        assert_eq!(s.set(5.0, 0.0), 7.0);
        assert_eq!(s.set(5.0, 0.0), 0.0);
        s.set(f64::NAN, 1.0);
        s.set(4.0, f64::NAN);
        assert!(s.is_empty());
    }

    #[test]
    fn a_snapshot_loads_in_any_order_and_the_later_of_two_stands() {
        for pairs in [[1.0, 5.0, 2.0, 6.0, 3.0, 7.0], [3.0, 7.0, 2.0, 6.0, 1.0, 5.0], [2.0, 6.0, 3.0, 7.0, 1.0, 5.0]] {
            let mut s = Side::new(false);
            s.load(&pairs);
            assert_eq!(all(&s), [(1.0, 5.0), (2.0, 6.0), (3.0, 7.0)]);
        }
        let mut s = Side::new(true);
        s.load(&[3.0, 1.0, 5.0, 4.0, 3.0, 2.0, 1.0, 0.0]);
        assert_eq!(all(&s), [(5.0, 4.0), (3.0, 2.0)]);
    }

    #[test]
    fn the_far_end_goes_and_what_is_beyond_a_price_is_read() {
        let mut s = Side::new(false);
        s.load(&[1.0, 1.0, 2.0, 1.0, 3.0, 1.0, 4.0, 1.0]);
        assert_eq!(s.beyond(2.0).map(|l| l.0).collect::<Vec<_>>(), [3.0, 4.0]);
        s.keep_best(2);
        assert_eq!((s.best(), s.worst()), (Some(1.0), Some(2.0)));
        s.pop_best();
        assert_eq!(s.best(), Some(2.0));
    }
}
