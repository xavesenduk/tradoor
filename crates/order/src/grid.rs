// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! A market's grid: the sizes and prices an exchange takes, and an order's own
//! put on it. A size is always rounded down, never to more than was asked.

use crate::figures::{decimals_of, fixed, most, round, round_to, six, some};

/// What sizes and prices a market takes.
#[derive(Clone, Copy, Debug)]
pub struct Grid {
    /// The smallest change of a price, and of a size in coins.
    pub tick: f64,
    pub step: f64,
    pub px_decimals: i32,
    /// The most figures a price has, where the exchange counts them (5: 44123, 4412.3), whole numbers aside; 0 for any.
    pub figures: i32,
    pub sz_decimals: i32,
    /// Coins in one of the exchange's units (a contract's on OKX, 1 elsewhere), and the decimals its sizes are written with.
    pub lot: f64,
    pub digits: i32,
    /// The smallest order, in coins and in USD.
    pub min_qty: f64,
    pub min_usd: f64,
}

/// The decimals a step is written with: 3 for 0.001, none for 10, 13 for one of 1e-13.
pub fn decimals(step: f64) -> i32 {
    if step > 0.0 && step < 1e-9 {
        return decimals_of(six(step));
    }
    fixed(step, 12).trim_end_matches('0').split_once('.').map_or(0, |(_, d)| d.len() as i32)
}

impl Grid {
    /// How many steps go into a size: the hair is for one that is on the grid and reads just under it (0.3 / 0.1).
    fn steps(&self, size: f64) -> f64 {
        (size / self.step + 1e-9).floor() * self.step
    }

    /// Coins on the grid: rounded down, never more than asked.
    pub fn on_step(&self, size: f64) -> f64 {
        round_to(self.steps(size), self.sz_decimals)
    }

    /// A size as the exchange takes it.
    pub fn qty(&self, size: f64) -> String {
        fixed(self.steps(size) / self.lot, self.digits)
    }

    /// The smallest change of a price around this one.
    pub fn tick_at(&self, price: f64) -> f64 {
        if self.figures == 0 || !(price > 0.0) {
            return self.tick;
        }
        // A whole number is taken always, however long it is.
        let decimals = (0..self.px_decimals).find(|d| price * 10f64.powi(*d) >= 10f64.powi(self.figures - 1)).unwrap_or(self.px_decimals);
        most(self.tick, 1.0 / 10f64.powi(decimals))
    }

    /// A price as the exchange takes it: the nearest there is.
    pub fn px(&self, price: f64) -> String {
        let tick = self.tick_at(price);
        fixed(round(price / tick) * tick, self.px_decimals)
    }

    /// The same as a number: what tradoor holds of an order is what the exchange was asked for, not where a drag let go.
    pub fn near(&self, price: f64) -> f64 {
        let tick = self.tick_at(price);
        round_to(round(price / tick) * tick, self.px_decimals)
    }

    /// A market order's worst price on the grid: rounded towards the book, never past the guard.
    pub fn px_within(&self, price: f64, buy: bool) -> f64 {
        let tick = self.tick_at(price);
        let n = price / tick;
        round_to(if buy { (n + 1e-9).floor() } else { (n - 1e-9).ceil() } * tick, self.px_decimals)
    }

    /// What goes on again of an order taken off to move it, by what its cancel says had filled: 0, too little for one
    /// of its own. `size` is what was open of its `whole` when last seen.
    pub fn rest_of(&self, whole: f64, size: f64, filled: f64, price: f64) -> f64 {
        let rest = self.on_step(whole - most(if some(filled) { filled } else { 0.0 }, whole - size));
        if rest >= self.min_qty && rest * price >= self.min_usd { rest } else { 0.0 }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BTC: Grid = Grid { tick: 0.1, step: 0.001, px_decimals: 1, figures: 0, sz_decimals: 3, lot: 1.0, digits: 3, min_qty: 0.001, min_usd: 5.0 };

    #[test]
    fn a_size_never_grows() {
        assert_eq!([BTC.qty(0.0029999), BTC.qty(0.003), BTC.qty(0.0009)], ["0.002", "0.003", "0.000"]);
        // 0.3 / 0.1 is 2.9999999999999996.
        let tenths = Grid { step: 0.1, sz_decimals: 1, digits: 1, ..BTC };
        assert_eq!((tenths.on_step(0.3), tenths.on_step(0.1 + 0.2)), (0.3, 0.3));
        // Contracts of 0.01 coins.
        assert_eq!(Grid { lot: 0.01, digits: 1, ..BTC }.qty(0.0259), "2.5");
    }

    #[test]
    fn a_market_orders_worst_price_stays_inside_the_guard() {
        assert_eq!((BTC.px_within(100.19, true), BTC.px_within(100.11, false)), (100.1, 100.2));
        assert_eq!(BTC.px(100.15), "100.2");
    }

    #[test]
    fn a_price_of_five_figures() {
        // As Hyperliquid takes them: five figures, six decimals less the size's, and any whole number.
        let g = |px_decimals: i32| Grid { tick: 10f64.powi(-px_decimals), px_decimals, figures: 5, ..BTC };
        let of = |d: i32, p: f64| g(d).px(p);
        assert_eq!([of(1, 45_123.46), of(1, 9_876.54), of(1, 123_456.7), of(4, 1.234_567), of(6, 0.001_234_56), of(5, 99.999_6)], ["45123.0", "9876.5", "123457.0", "1.2346", "0.001235", "100.00000"]);
        assert_eq!([g(1).tick_at(45_000.0), g(1).tick_at(9_999.0), g(4).tick_at(1.2), g(6).tick_at(0.001), g(2).tick_at(150_000.0)], [1.0, 0.1, 0.0001, 0.000_001, 1.0]);
        // Inside the guard still.
        assert_eq!((g(1).px_within(45_100.9, true), g(1).px_within(45_100.1, false)), (45_100.0, 45_101.0));
    }

    #[test]
    fn a_price_held_is_the_one_sent() {
        assert_eq!((BTC.near(43_871.656_432_270_5), BTC.near(0.0)), (43_871.7, 0.0));
        let five = Grid { figures: 5, ..BTC };
        let tiny = Grid { tick: 1e-13, px_decimals: 13, ..BTC };
        for (g, p) in [(BTC, 100.15), (BTC, 49_547.749_9), (five, 45_123.46), (five, 99_999.6), (tiny, 6.151_234_567e-9)] {
            assert_eq!((g.px(g.near(p)), crate::digits::read(&g.px(p))), (g.px(p), Some(g.near(p))), "{p}");
        }
    }

    #[test]
    fn what_goes_on_again_leaves_out_what_filled() {
        assert_eq!(BTC.rest_of(0.01, 0.01, 0.004, 50_000.0), 0.006);
        // Seen to have filled more than the cancel says.
        assert_eq!(BTC.rest_of(0.01, 0.003, 0.004, 50_000.0), 0.003);
        assert_eq!((BTC.rest_of(0.01, 0.01, 0.01, 50_000.0), BTC.rest_of(0.01, 0.01, 0.009, 100.0)), (0.0, 0.0));
    }

    #[test]
    fn the_decimals_of_a_step() {
        assert_eq!([0.001, 10.0, 0.5, 1.0, 1e-13, 6.15e-10].map(decimals), [3, 0, 1, 0, 13, 12]);
    }
}
