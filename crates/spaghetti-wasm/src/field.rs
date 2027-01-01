// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Closes of many markets at one bar length: a row a market, a column a bar. A bar is known by its number, its
//! open time over its length, and stands in column `number % BARS`: a new bar is written over the oldest and nothing
//! moves, here or on the graphics chip, which holds the same picture.

/// Bars held a market.
pub const BARS: usize = 2_048;
const N: i64 = BARS as i64;

#[derive(Clone, Default)]
pub struct Field {
    /// Row after row; 0 where a market has no price: not listed yet, or not loaded.
    pub cells: Vec<f32>,
    /// The newest bar held, of any market; 0 before the first.
    pub newest: i64,
    /// By row, the newest bar it was given itself: those after are its price carried on.
    given: Vec<i64>,
}

fn column(bar: i64) -> usize {
    bar.rem_euclid(N) as usize
}

impl Field {
    pub fn rows(&self) -> usize {
        self.given.len()
    }

    pub fn add_row(&mut self) -> usize {
        self.cells.resize(self.cells.len() + BARS, 0.0);
        self.given.push(i64::MIN);
        self.given.len() - 1
    }

    /// The oldest bar there is room for.
    pub fn floor(&self) -> i64 {
        self.newest - N + 1
    }

    /// 0 for a bar not held.
    pub fn at(&self, row: usize, bar: i64) -> f32 {
        if bar > self.newest || bar < self.floor() { 0.0 } else { self.cells[row * BARS + column(bar)] }
    }

    /// Room made up to `bar`: each market's price carried on over the new ones.
    fn reach(&mut self, bar: i64) {
        if bar <= self.newest {
            return;
        }
        if self.newest == 0 || bar - self.newest >= N {
            self.cells.fill(0.0);
            self.newest = bar;
            return;
        }
        for row in self.cells.chunks_exact_mut(BARS) {
            let last = row[column(self.newest)];
            for b in self.newest + 1..=bar {
                row[column(b)] = last;
            }
        }
        self.newest = bar;
    }

    /// A stretch of a market's bars, `(number, close)` oldest first: a bar missing between two keeps the price before it,
    /// and of several shorter ones under one number the last is its close.
    pub fn put(&mut self, row: usize, bars: impl Iterator<Item = (i64, f64)> + Clone) {
        let good = bars.filter(|(b, p)| *b > 0 && p.is_finite() && *p > 0.0);
        let Some(last) = good.clone().map(|(b, _)| b).max().filter(|_| row < self.rows()) else { return };
        self.reach(last);
        let floor = self.floor();
        let cells = &mut self.cells[row * BARS..(row + 1) * BARS];
        let (mut next, mut price) = (i64::MAX, 0.0f32);
        for (bar, close) in good {
            // The bars passed over since the one before.
            for b in next.max(floor)..bar {
                cells[column(b)] = price;
            }
            price = close as f32;
            if bar >= floor {
                cells[column(bar)] = price;
            }
            next = bar + 1;
        }
        // Carried on to the newest, over all but what it knows of later itself.
        for b in (last + 1).max(floor)..=self.newest {
            let cell = &mut cells[column(b)];
            if b > self.given[row] || *cell == 0.0 {
                *cell = price;
            }
        }
        self.given[row] = self.given[row].max(last);
    }

    /// The price now, in the bar now running.
    pub fn live(&mut self, row: usize, bar: i64, price: f64) {
        if row >= self.rows() || !(price > 0.0) || !price.is_finite() || bar <= 0 {
            return;
        }
        self.reach(bar);
        if bar >= self.floor() {
            self.cells[row * BARS + column(bar)] = price as f32;
            self.given[row] = self.given[row].max(bar);
        }
    }

    /// The oldest bar a row has a price at.
    pub fn oldest(&self, row: usize) -> i64 {
        (self.floor().max(0)..=self.newest).find(|b| self.at(row, *b) > 0.0).unwrap_or(i64::MAX)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn field(rows: usize) -> Field {
        let mut f = Field::default();
        for _ in 0..rows {
            f.add_row();
        }
        f
    }

    #[test]
    fn a_missing_bar_keeps_the_price_before_it() {
        let mut f = field(1);
        f.put(0, [(100, 1.0), (103, 2.0)].into_iter());
        assert_eq!((99..=104).map(|b| f.at(0, b)).collect::<Vec<_>>(), [0.0, 1.0, 1.0, 1.0, 2.0, 0.0]);
    }

    #[test]
    fn shorter_bars_fold_into_one() {
        let mut f = field(1);
        f.put(0, [(100, 1.0), (100, 1.2), (100, 1.4), (101, 2.0)].into_iter());
        assert_eq!([f.at(0, 100), f.at(0, 101)], [1.4, 2.0]);
    }

    #[test]
    fn one_markets_new_bar_carries_the_others_on() {
        let mut f = field(2);
        f.put(0, [(100, 1.0)].into_iter());
        f.put(1, [(100, 5.0)].into_iter());
        f.live(1, 102, 6.0);
        assert_eq!([f.at(0, 101), f.at(0, 102), f.at(1, 101), f.at(1, 102)], [1.0, 1.0, 5.0, 6.0]);
        // Its own bars, come late, take the place of what was carried on, and go on carrying.
        f.put(0, [(100, 1.0), (101, 1.5)].into_iter());
        assert_eq!([f.at(0, 101), f.at(0, 102)], [1.5, 1.5]);
    }

    #[test]
    fn older_bars_leave_the_live_price_alone() {
        let mut f = field(1);
        f.live(0, 200, 9.0);
        f.put(0, [(197, 1.0), (198, 2.0)].into_iter());
        assert_eq!([f.at(0, 197), f.at(0, 198), f.at(0, 199), f.at(0, 200)], [1.0, 2.0, 2.0, 9.0]);
        assert_eq!(f.oldest(0), 197);
    }

    #[test]
    fn the_oldest_make_way_and_nothing_old_shows_as_new() {
        let mut f = field(2);
        f.put(0, (1..=3_000).map(|b| (b, b as f64)));
        assert_eq!([f.at(0, 952), f.at(0, 953), f.at(0, 3_000)], [0.0, 953.0, 3_000.0]);
        f.live(1, 9_000, 7.0);
        assert_eq!([f.at(0, 9_000), f.at(0, 8_999), f.at(1, 9_000)], [0.0, 0.0, 7.0], "a leap past all that is held starts over");
    }

    #[test]
    fn prices_that_are_none_are_passed_over() {
        let mut f = field(1);
        f.put(0, [(10, f64::NAN), (11, 0.0), (12, 3.0)].into_iter());
        f.live(0, 13, -1.0);
        assert_eq!((f.newest, f.at(0, 11), f.at(0, 12)), (12, 0.0, 3.0));
        f.put(5, [(20, 1.0)].into_iter());
        assert_eq!(f.newest, 12, "no such row");
    }
}
