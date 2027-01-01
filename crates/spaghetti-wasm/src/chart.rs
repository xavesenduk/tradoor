// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! One chart's lines: what each counts its per cent from, how far they reach, which are named and where. The
//! points themselves never leave the graphics chip: a frame gives each line one number to multiply its closes by.

use crate::field::{Field, BARS};
use tradoor_core::num::Within;
use tradoor_core::sort::{heap_sort_by, insertion_sort_by};

/// Numbers a line is handed to the chip in: its row, its multiplier, half its width, whether it stands out; then its colour.
pub const LINE: usize = 8;
/// Room over and under the lines, a share of the pane.
const MARGIN: f64 = 0.07;
/// Between two figures on the scale, and between two names, in CSS pixels.
const TICK_GAP: f64 = 38.0;
pub const NAME_GAP: f64 = 15.0;
/// How near a pane's edge 0% is still written; and the room lines that fit their pane leave on either side of it, for
/// a name there.
const NOUGHT: f64 = 5.5;
const ASIDE: f64 = NAME_GAP * 1.5 + 0.5;
/// How near the pointer comes to a line to pick it.
const NEAR: f64 = 14.0;
/// The whole pane's range when the scale is stretched by hand: a hundredth of a per cent at least, 10,000% at most.
const LEAST: f64 = 1e-4;
const MOST: f64 = 100.0;
/// How much of its own colour a line keeps while another is picked.
const DIMMED: f32 = 0.22;

/// What a line's per cent is counted from.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum From {
    /// The first bar on screen.
    Screen,
    /// The day's, week's or month's start: the bar before it.
    Day,
    Week,
    Month,
}

impl From {
    pub fn read(v: f64) -> Self {
        match v as u8 {
            1 => Self::Day,
            2 => Self::Week,
            3 => Self::Month,
            _ => Self::Screen,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Line {
    pub row: usize,
    /// Red, green and blue, 0 to 1.
    pub color: [f32; 3],
    /// In CSS pixels.
    pub width: f32,
    pub from: From,
    /// Drawn over the others and always named.
    pub bold: bool,
}

/// Where the bars stand and how much of the chart is this one's.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct View {
    /// The bar's place at x 0, the newest bar's place, and its number.
    pub from: f64,
    pub newest: f64,
    pub bar: i64,
    /// CSS pixels a bar, and the plot's width.
    pub px: f64,
    pub w: f64,
    pub top: f64,
    pub bottom: f64,
    /// The first bars of today, this week and this month.
    pub starts: [i64; 3],
    /// Whether the scale beside them is theirs: over the candles it is the price's.
    pub apart: bool,
}

impl View {
    pub fn read(v: &[f64]) -> Option<Self> {
        let &[from, room, back, bar, w, top, bottom, day, week, month, apart] = v else { return None };
        // The bar at x 0 is the whole one nearest `from`; the newest is `back` bars on.
        let newest = from.round().max(0.0) + back;
        let px = w / (newest + room + 0.5 - from);
        (v.iter().all(|x| x.is_finite()) && px > 0.0 && px < 1e4 && w > 1.0 && bottom - top > 20.0).then_some(Self { from, newest, bar: bar as i64, px, w, top, bottom, starts: [day as i64, week as i64, month as i64], apart: apart != 0.0 })
    }

    /// Where a bar's middle stands.
    pub fn x(&self, bar: i64) -> f64 {
        (self.newest - (self.bar - bar) as f64 - self.from) * self.px
    }

    fn bar_at(&self, x: f64) -> i64 {
        self.bar - (self.newest - self.from - x / self.px).round() as i64
    }
}

/// A frame, as the worker draws it.
#[derive(Default)]
pub struct Frame {
    pub lines: Vec<f32>,
    /// The scale's figures: `y, value` each.
    pub ticks: Vec<f64>,
    /// The names: `line, y, value` each.
    pub names: Vec<f64>,
    /// First bar's column, segments a line, bars a segment, the bars from the first to the last; x of the first and
    /// a bar's width; y of nought and pixels to a whole (100%); the line picked or -1; the scale's decimals; the
    /// pointer's bar's x and its value there, not a number with no pointer.
    pub info: [f64; 12],
}

pub struct Chart {
    pub field: usize,
    pub lines: Vec<Line>,
    pub view: Option<View>,
    pub pointer: Option<(f64, f64)>,
    /// Names at most, the bold ones and the picked one aside.
    pub names: usize,
    /// What a dimmed line fades into.
    pub back: [f32; 3],
    pub frame: Frame,
    /// The values at the pane's foot and top: as the reader left them, else none and the lines fill it; and the last frame's.
    range: Option<(f64, f64)>,
    shown: (f64, f64),
}

/// What a line is on screen.
#[derive(Clone, Copy)]
struct Seen {
    k: f64,
    /// Its close at the last bar on screen, counted; not a number where it has none.
    last: f64,
}

impl Chart {
    pub fn new(field: usize) -> Self {
        Self { field, lines: Vec::new(), view: None, pointer: None, names: 10, back: [0.0; 3], frame: Frame::default(), range: None, shown: (0.0, 0.0) }
    }

    /// The scale stretched or squeezed by hand to `by` times the range it showed: about nought while that is on the
    /// pane, so that the lines part from where they all began, else about its middle. With 0 the lines fill the pane
    /// again. Whether it is by hand now.
    pub fn stretch(&mut self, by: f64) -> bool {
        let (foot, head) = self.range.unwrap_or(self.shown);
        let span = head - foot;
        self.range = (by > 0.0 && by.is_finite() && span > 0.0).then(|| {
            let k = (span * by).within(LEAST.min(span), MOST.max(span)) / span;
            let at = if foot <= 0.0 && head >= 0.0 { 0.0 } else { (foot + head) / 2.0 };
            (at + (foot - at) * k, at + (head - at) * k)
        });
        self.range.is_some()
    }

    /// The lines moved `down` by as many pixels, on a scale set by hand: one that fits them has nowhere to go.
    pub fn slide(&mut self, down: f64) {
        if let (Some((foot, head)), Some(v), true) = (self.range, self.view, down.is_finite()) {
            let by = down * (head - foot) / (v.bottom - v.top);
            self.range = Some((foot + by, head + by));
        }
    }

    /// The bar a line counts from, where it has a price there: the first after it that has one, for a market listed since.
    fn base(f: &Field, l: &Line, v: &View, first: i64, last: i64) -> f64 {
        let at = match l.from {
            From::Screen => first,
            From::Day => v.starts[0] - 1,
            From::Week => v.starts[1] - 1,
            From::Month => v.starts[2] - 1,
        };
        // Scrolled back past the day's start, its lines count from the first bar on screen.
        let at = if at > last { first } else { at.max(f.floor()) };
        (at..=last).map(|b| f64::from(f.at(l.row, b))).find(|p| *p > 0.0).unwrap_or(0.0)
    }

    /// The oldest bar the lines need: the worker loads back to it.
    pub fn wants(&self) -> i64 {
        let Some(v) = self.view else { return i64::MAX };
        let first = v.bar_at(0.0);
        self.lines.iter().map(|l| match l.from {
            From::Screen => first,
            From::Day => first.min(v.starts[0] - 1),
            From::Week => first.min(v.starts[1] - 1),
            From::Month => first.min(v.starts[2] - 1),
        }).min().unwrap_or(i64::MAX)
    }

    /// A frame of `f`, on a screen of `dpr`: the lines on it, 0 with nothing to draw.
    pub fn draw(&mut self, f: &Field, dpr: f64) -> usize {
        self.frame.lines.clear();
        self.frame.ticks.clear();
        self.frame.names.clear();
        self.frame.info = [0.0; 12];
        let Some(v) = self.view else { return 0 };
        let (first, last) = (v.bar_at(0.0).max(f.floor()).max(1), v.bar_at(v.w).min(f.newest));
        if last <= first || self.lines.is_empty() {
            return 0;
        }
        let (mut lo, mut hi) = (0.0f64, 0.0f64);
        let mut seen: Vec<Seen> = Vec::with_capacity(self.lines.len());
        for l in &self.lines {
            let base = if l.row < f.rows() { Self::base(f, l, &v, first, last) } else { 0.0 };
            if base <= 0.0 {
                seen.push(Seen { k: 0.0, last: f64::NAN });
                continue;
            }
            let k = 1.0 / base;
            let (low, high) = Self::reach(f, l.row, first, last);
            if low <= high {
                lo = lo.min(f64::from(low) * k - 1.0);
                hi = hi.max(f64::from(high) * k - 1.0);
            }
            let end = f64::from(f.at(l.row, last));
            seen.push(Seen { k, last: if end > 0.0 { end * k - 1.0 } else { f64::NAN } });
        }
        // A market that has not moved has a scale all the same.
        if hi - lo < 1e-5 {
            (lo, hi) = (lo - 5e-6, hi + 5e-6);
        }
        let tall = v.bottom - v.top;
        let room = (hi - lo) * MARGIN / (1.0 - 2.0 * MARGIN);
        let (mut foot, mut head) = (lo - room, hi + room);
        if v.apart {
            let share = (ASIDE / tall).min(0.25);
            let least = share / (1.0 - share);
            (foot, head) = (foot.min(-head * least), head.max(-foot * least));
        }
        let (foot, head) = self.range.unwrap_or((foot, head));
        self.shown = (foot, head);
        let per = tall / (head - foot);
        let zero = v.top + head * per;
        let y = |value: f64| zero - value * per;

        let picked = self.pointer.filter(|p| p.1 >= v.top && p.1 <= v.bottom && p.0 >= 0.0 && p.0 <= v.w).and_then(|p| self.pick(f, &v, &seen, (first, last), p, &y));
        self.paint(&seen, picked, dpr);
        self.scale(foot, per, &y, &v);
        self.name(&seen, picked, &y, &v);

        // Several bars share a segment where they stand closer than a pixel and a half: whole multiples, so none
        // trembles as the chart moves.
        let step = ((1.5 / (v.px * dpr)).ceil().max(1.0)) as i64;
        let start = (first - first.rem_euclid(step)).max(f.floor());
        let info = &mut self.frame.info;
        info[..4].copy_from_slice(&[start.rem_euclid(BARS as i64) as f64, ((last - start + step - 1) / step) as f64, step as f64, (last - start) as f64]);
        info[4..9].copy_from_slice(&[v.x(start), v.px, zero, per, picked.map_or(-1.0, |i| i as f64)]);
        (info[10], info[11]) = match self.pointer {
            Some((px, py)) => (v.x(v.bar_at(px.within(0.0, v.w)).within_bars(first, last)), (zero - py) / per),
            None => (f64::NAN, f64::NAN),
        };
        self.frame.lines.len() / LINE
    }

    /// The lowest and the highest close from `first` to `last`, a hole aside.
    fn reach(f: &Field, row: usize, first: i64, last: i64) -> (f32, f32) {
        let cells = &f.cells[row * BARS..(row + 1) * BARS];
        let (a, b) = (first.rem_euclid(BARS as i64) as usize, last.rem_euclid(BARS as i64) as usize);
        // The ring's end may come between the two.
        let (one, two) = if a <= b { (&cells[a..=b], &cells[..0]) } else { (&cells[a..], &cells[..=b]) };
        let (mut low, mut high) = (f32::INFINITY, 0.0f32);
        // One after the other, not chained: a frame spends most of its time here, and took 40% longer so.
        for part in [one, two] {
            for c in part {
                low = if *c > 0.0 && *c < low { *c } else { low };
                high = if *c > high { *c } else { high };
            }
        }
        (low, high)
    }

    /// The line nearest the pointer, a few pixels off at most.
    fn pick(&self, f: &Field, v: &View, seen: &[Seen], (first, last): (i64, i64), (px, py): (f64, f64), y: &impl Fn(f64) -> f64) -> Option<usize> {
        let place = v.newest - v.from - px / v.px;
        let left = (v.bar - place.ceil() as i64).within_bars(first, last);
        let right = (left + 1).min(last);
        let part = ((px - v.x(left)) / v.px).within(0.0, 1.0);
        let mut best = (NEAR, None);
        for (i, (l, s)) in self.lines.iter().zip(seen).enumerate() {
            let (a, b) = (f64::from(f.at(l.row, left)), f64::from(f.at(l.row, right)));
            if s.k > 0.0 && a > 0.0 && b > 0.0 {
                let off = (y((a + (b - a) * part) * s.k - 1.0) - py).abs();
                if off < best.0 {
                    best = (off, Some(i));
                }
            }
        }
        best.1
    }

    /// The lines as the chip takes them: the plain ones, the bold over them, the picked over all.
    fn paint(&mut self, seen: &[Seen], picked: Option<usize>, dpr: f64) {
        for pass in 0..3 {
            for (i, (l, s)) in self.lines.iter().zip(seen).enumerate() {
                let on = picked == Some(i);
                if s.k <= 0.0 || pass != if on { 2 } else { usize::from(l.bold) } {
                    continue;
                }
                let own = if picked.is_none() || on { 1.0 } else if l.bold { 0.6 } else { DIMMED };
                let tone = |c: usize| self.back[c] + (l.color[c] - self.back[c]) * own;
                let width = if on { l.width.max(1.5) + 1.0 } else { l.width };
                self.frame.lines.extend([l.row as f32, s.k as f32, (width * dpr as f32 / 2.0).max(0.5), 0.0, tone(0), tone(1), tone(2), 1.0]);
            }
        }
    }

    /// The scale's figures, a round step apart.
    fn scale(&mut self, foot: f64, per: f64, y: &impl Fn(f64) -> f64, v: &View) {
        let least = TICK_GAP / per * 100.0;
        let mut unit = 1e-4;
        while unit * 10.0 < least {
            unit *= 10.0;
        }
        let step = [1.0, 2.0, 5.0, 10.0].into_iter().map(|m| m * unit).find(|s| *s >= least).unwrap_or(unit * 10.0);
        let mut decimals = 0.0;
        let mut whole = step;
        while decimals < 4.0 && (whole - whole.round()).abs() > 1e-6 {
            whole *= 10.0;
            decimals += 1.0;
        }
        self.frame.info[9] = decimals;
        // As far as the pane goes, not only the lines.
        let from = (foot * 100.0 / step).ceil() as i64;
        for n in from..from + 60 {
            let value = n as f64 * step / 100.0;
            let at = y(value);
            let edge = if n == 0 { NOUGHT } else { 8.0 };
            if at < v.top + edge {
                break;
            }
            if at <= v.bottom - edge {
                self.frame.ticks.extend([at, value]);
            }
        }
    }

    /// Which lines are named, and where: the strongest and the weakest that end on the pane, the bold and the picked
    /// wherever they end, none over another. On a scale of their own none is over its 0% either, which is always
    /// written: those up stand above it and those down under it, as many as there is room for on each side.
    fn name(&mut self, seen: &[Seen], picked: Option<usize>, y: &impl Fn(f64) -> f64, v: &View) {
        let kept = |i: usize| picked == Some(i) || self.lines[i].bold;
        let (foot, head) = self.shown;
        let mut order: Vec<usize> = (0..seen.len()).filter(|i| { let last = seen[*i].last; last.is_finite() && (kept(*i) || (last >= foot && last <= head)) }).collect();
        heap_sort_by(&mut order, |a, b| (seen[*a].last, *b) > (seen[*b].last, *a));
        let (half, zero) = (NAME_GAP / 2.0, y(0.0));
        let parted = v.apart && zero >= v.top + NOUGHT && zero <= v.bottom - NOUGHT;
        // Where each side's first and last name may stand, and how many go between.
        let sides = if parted { [(v.top + half, zero - NAME_GAP), (zero + NAME_GAP, v.bottom - half)] } else { [(v.top + half, v.bottom - half), (0.0, -NAME_GAP)] };
        let mut room = sides.map(|(from, to)| ((to - from) / NAME_GAP + 1.0).max(0.0) as usize);
        let side = |i: usize| usize::from(parted && seen[i].last < 0.0);
        let mut named: [Vec<(usize, f64)>; 2] = [Vec::new(), Vec::new()];
        // The bold and the picked first, from the ends in: with no room left on its side, one goes to the other.
        let up = order.iter().filter(|i| side(**i) == 0);
        let down = order.iter().rev().filter(|i| side(**i) == 1);
        for i in up.chain(down).copied().filter(|i| kept(*i)) {
            let at = if room[side(i)] > 0 { side(i) } else { 1 - side(i) };
            if room[at] > 0 {
                room[at] -= 1;
                named[at].push((i, y(seen[i].last)));
            }
        }
        // Then the strongest and the weakest by turns, until one end's side is full: the other end has the rest.
        let plain: Vec<usize> = order.iter().copied().filter(|i| !kept(*i)).collect();
        let (mut most, mut top, mut end) = (self.names, 0, plain.len());
        let (mut open, mut turn) = ([true; 2], 0);
        while most > 0 && top < end && (open[0] || open[1]) {
            let from = if open[turn] { turn } else { 1 - turn };
            turn = 1 - turn;
            let i = plain[if from == 0 { top } else { end - 1 }];
            let at = side(i);
            if room[at] == 0 {
                open[from] = false;
                continue;
            }
            (top, end) = if from == 0 { (top + 1, end) } else { (top, end - 1) };
            (room[at], most) = (room[at] - 1, most - 1);
            named[at].push((i, y(seen[i].last)));
        }
        for (mut named, (from, to)) in named.into_iter().zip(sides) {
            insertion_sort_by(&mut named, |a, b| a.1 < b.1);
            // Down from the top, each clear of the one over it; then back up from the foot.
            let mut edge = from;
            for n in named.iter_mut() {
                n.1 = n.1.max(edge);
                edge = n.1 + NAME_GAP;
            }
            let mut edge = to;
            for n in named.iter_mut().rev() {
                n.1 = n.1.min(edge);
                edge = n.1 - NAME_GAP;
            }
            for (i, at) in named {
                self.frame.names.extend([i as f64, at, seen[i].last]);
            }
        }
    }
}

trait WithinBars {
    fn within_bars(self, first: i64, last: i64) -> i64;
}
impl WithinBars for i64 {
    fn within_bars(self, first: i64, last: i64) -> i64 {
        self.max(first).min(last)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(row: usize) -> Line {
        Line { row, color: [1.0, 0.5, 0.0], width: 1.0, from: From::Screen, bold: false }
    }

    /// `n` markets, the k-th rising k per cent over bars 1,000 to 1,100, shown whole over 500 by 300 pixels.
    fn chart(n: usize) -> (Field, Chart) {
        let mut f = Field::default();
        let mut c = Chart::new(0);
        for k in 0..n {
            let row = f.add_row();
            f.put(row, (0..=100).map(|i| (1_000 + i, 50.0 * (1.0 + k as f64 / 100.0 * i as f64 / 100.0))));
            c.lines.push(line(row));
        }
        c.view = View::read(&[0.0, 0.0, 100.0, 1_100.0, 500.0, 100.0, 400.0, 1_050.0, 1_000.0, 900.0, 0.0]);
        (f, c)
    }

    fn names(c: &Chart) -> Vec<(usize, f64, f64)> {
        c.frame.names.chunks(3).map(|n| (n[0] as usize, n[1], n[2])).collect()
    }

    #[test]
    fn each_line_counts_from_its_first_bar_on_screen() {
        let (f, mut c) = chart(3);
        assert_eq!(c.draw(&f, 1.0), 3);
        assert_eq!(c.frame.lines.chunks(LINE).map(|l| (l[0], l[1])).collect::<Vec<_>>(), [(0.0, 0.02), (1.0, 0.02), (2.0, 0.02)]);
        let last: Vec<f64> = names(&c).iter().map(|n| (n.2 * 1e4).round()).collect();
        assert_eq!(last, [200.0, 100.0, 0.0], "strongest on top");
        // Scrolled on by half: what it rose by since then alone.
        c.view = View::read(&[50.0, 0.0, 50.0, 1_100.0, 500.0, 100.0, 400.0, 1_050.0, 1_000.0, 900.0, 0.0]);
        c.draw(&f, 1.0);
        assert!((names(&c)[0].2 - (51.0 / 50.5 - 1.0)).abs() < 1e-6);
    }

    #[test]
    fn a_days_line_counts_from_the_bar_before_the_day() {
        let (f, mut c) = chart(3);
        c.lines[2].from = From::Day;
        c.draw(&f, 1.0);
        let k = c.frame.lines[2 * LINE + 1];
        assert!((f64::from(k) - 1.0 / (50.0 * (1.0 + 0.02 * 0.49))).abs() < 1e-7);
        assert_eq!(c.wants(), 1_000, "the screen's first bar is older than the day's");
        c.lines[2].from = From::Month;
        assert_eq!(c.wants(), 899);
    }

    #[test]
    fn a_market_listed_since_starts_where_it_starts_and_one_with_nothing_is_left_out() {
        let (mut f, mut c) = chart(2);
        let late = f.add_row();
        f.put(late, (1_060..=1_100).map(|b| (b, if b < 1_100 { 10.0 } else { 11.0 })));
        let none = f.add_row();
        c.lines.extend([line(late), line(none), line(99)]);
        assert_eq!(c.draw(&f, 1.0), 3);
        assert!((names(&c)[0].2 - 0.1).abs() < 1e-6);
    }

    #[test]
    fn names_keep_clear_of_each_other_and_inside_the_pane() {
        let (f, mut c) = chart(150);
        for (most, bold) in [(10, None), (50, Some(75)), (0, Some(3)), (0, None)] {
            c.names = most;
            c.lines.iter_mut().enumerate().for_each(|(i, l)| l.bold = bold == Some(i));
            c.draw(&f, 2.0);
            let all = names(&c);
            assert!(all.len() <= 20 && all.len() >= most.min(18), "{most}: {}", all.len());
            assert!(all.windows(2).all(|w| w[1].1 - w[0].1 >= NAME_GAP - 1e-6), "{all:?}");
            assert!(all.iter().all(|n| n.1 >= 107.0 && n.1 <= 393.0), "{all:?}");
            assert!(bold.is_none_or(|b| all.iter().any(|n| n.0 == b)), "the bold one is always named");
        }
        c.names = 4;
        c.lines.iter_mut().for_each(|l| l.bold = false);
        c.draw(&f, 2.0);
        assert_eq!(names(&c).iter().map(|n| n.0).collect::<Vec<_>>(), [149, 148, 1, 0]);
    }

    #[test]
    fn the_line_under_the_pointer_is_picked_and_drawn_last() {
        let (f, mut c) = chart(5);
        c.draw(&f, 1.0);
        let [_, _, _, _, _, _, zero, per, ..] = c.frame.info;
        // On the third line at bar 1,080: 1.6% up.
        c.pointer = Some((400.0 * 500.0 / 502.5, zero - 0.016 * per));
        c.draw(&f, 1.0);
        assert_eq!(c.frame.info[8], 2.0);
        assert_eq!(c.frame.lines[4 * LINE], 2.0, "over the others");
        assert!((c.frame.info[11] - 0.016).abs() < 1e-9);
        c.pointer = Some((400.0, 20.0));
        c.draw(&f, 1.0);
        assert_eq!(c.frame.info[8], -1.0, "over another pane");
    }

    #[test]
    fn the_scales_figures_are_round_and_apart() {
        let (f, mut c) = chart(9);
        c.draw(&f, 1.0);
        let ticks: Vec<(f64, f64)> = c.frame.ticks.chunks(2).map(|t| (t[0], t[1] * 100.0)).collect();
        assert_eq!(ticks.iter().map(|t| t.1.round()).collect::<Vec<_>>(), [0.0, 2.0, 4.0, 6.0, 8.0], "{ticks:?}");
        assert!(ticks.windows(2).all(|w| w[0].0 - w[1].0 >= TICK_GAP));
        assert_eq!(c.frame.info[9], 0.0);
    }

    /// Lines that end at these per cents, on a pane of their own from 100 to `bottom`.
    fn ended(at: &[f64], bottom: f64) -> (Field, Chart) {
        let (_, mut c) = chart(at.len());
        let mut f = Field::default();
        for p in at {
            let row = f.add_row();
            f.put(row, (0..=100).map(|i| (1_000 + i, 50.0 * (1.0 + p / 100.0 * i as f64 / 100.0))));
        }
        c.view = View::read(&[0.0, 0.0, 100.0, 1_100.0, 500.0, 100.0, bottom, 1_050.0, 1_000.0, 900.0, 1.0]);
        (f, c)
    }

    #[test]
    fn nought_is_always_on_their_own_scale_and_the_names_part_round_it() {
        let skewed: Vec<f64> = (0..60).map(|k| if k < 30 { 400.0 / (k + 1) as f64 } else { -2.0 * (k - 29) as f64 }).collect();
        let fell: Vec<f64> = (0..60).map(|k| -f64::from(k) / 4.0).collect();
        let level: Vec<f64> = (0..60).map(|k| f64::from(k - 30) / 1e3).collect();
        let rose: Vec<f64> = fell.iter().map(|p| -p).collect();
        for (at, bottom) in [(&skewed, 243.0), (&skewed, 400.0), (&fell, 243.0), (&rose, 243.0), (&level, 243.0), (&fell, 140.0), (&rose, 130.0)] {
            let (f, mut c) = ended(at, bottom);
            for bold in [None, Some(0), Some(31), Some(59)] {
                c.lines.iter_mut().enumerate().for_each(|(i, l)| l.bold = bold == Some(i));
                c.draw(&f, 2.0);
                let zero = c.frame.info[6];
                assert!(c.frame.ticks.chunks(2).any(|t| t[1] == 0.0 && (t[0] - zero).abs() < 1e-9), "{bottom}: {:?}", c.frame.ticks);
                let all = names(&c);
                assert!(all.iter().all(|n| (n.1 - zero).abs() >= NAME_GAP - 1e-6 && n.1 >= 107.0 && n.1 <= bottom - 7.0), "{zero} {all:?}");
                assert!(all.windows(2).all(|w| w[1].1 - w[0].1 >= NAME_GAP - 1e-6), "{all:?}");
                assert!(all.iter().all(|n| bold == Some(n.0) || (n.2 < 0.0) == (n.1 > zero)), "each on its own side: {zero} {all:?}");
                assert!(bold.is_none_or(|b| all.iter().any(|n| n.0 == b)), "{bottom} {bold:?} {all:?}");
                // The strongest and the weakest, whichever way the rest went.
                let ends = [0, 1].map(|end| (0..60).filter(|i| if end == 0 { at[*i] >= 0.0 } else { at[*i] < 0.0 }).reduce(|a, b| if (at[a] >= at[b]) == (end == 0) { a } else { b }));
                assert!(bottom < 200.0 || bold.is_some() || ends.iter().flatten().all(|i| all.iter().any(|n| n.0 == *i)), "{ends:?} {all:?}");
            }
        }
        // As many as were asked for, where one side has no room for its half.
        let (f, mut c) = ended(&skewed, 243.0);
        c.draw(&f, 2.0);
        assert!(names(&c).iter().filter(|n| n.2 >= 0.0).count() > 5 && names(&c).iter().any(|n| n.0 == 59), "{:?}", names(&c));
        // Slid off the pane, 0% parts nothing.
        c.stretch(0.5);
        c.slide(400.0);
        c.draw(&f, 2.0);
        assert!(c.frame.ticks.chunks(2).all(|t| t[1] != 0.0));
    }

    #[test]
    fn a_scale_stretched_by_hand_parts_the_lines_from_nought_and_names_those_on_it() {
        let (f, mut c) = chart(9);
        assert!(!c.stretch(0.5), "nothing drawn yet: nothing to stretch");
        c.draw(&f, 1.0);
        let [_, _, _, _, _, _, zero, per, ..] = c.frame.info;
        // Two halvings before the next frame are a quarter, and nought stays where it was.
        assert!(c.stretch(0.5) && c.stretch(0.5));
        c.draw(&f, 1.0);
        assert!((c.frame.info[6] - zero).abs() < 1e-6 && (c.frame.info[7] / per - 4.0).abs() < 1e-9, "{:?}", c.frame.info);
        // 8.6% / 0.86 of range, a quarter of it over nought: the coins past it are off the pane, and named nowhere.
        assert_eq!(names(&c).iter().map(|n| n.0).collect::<Vec<_>>(), [2, 1, 0]);
        assert!(names(&c).iter().all(|n| (n.1 - (zero - n.2 * per * 4.0)).abs() < NAME_GAP));
        let ticks: Vec<f64> = c.frame.ticks.chunks(2).map(|t| t[0]).collect();
        assert!(ticks.len() >= 4 && ticks.iter().all(|y| *y >= 108.0 && *y <= 392.0), "{ticks:?}");
        c.lines[8].bold = true;
        c.draw(&f, 1.0);
        assert_eq!(names(&c)[0].0, 8, "a bold one is, at the edge it went past");
        c.lines[8].bold = false;
        // Slid down by 120 pixels, more of the strong come in; past nought, it stretches about its middle.
        c.slide(120.0);
        c.draw(&f, 1.0);
        assert!((c.frame.info[6] - zero - 120.0).abs() < 1e-6);
        assert_eq!(names(&c).iter().map(|n| n.0).collect::<Vec<_>>(), [3, 2, 1]);
        c.slide(300.0);
        c.stretch(0.5);
        c.draw(&f, 1.0);
        assert!((c.frame.info[7] / per - 8.0).abs() < 1e-9);
        // Back to fitting them, where a slide does nothing.
        assert!(!c.stretch(0.0));
        c.slide(50.0);
        c.draw(&f, 1.0);
        assert!((c.frame.info[6] - zero).abs() < 1e-9 && (c.frame.info[7] - per).abs() < 1e-9);
    }

    #[test]
    fn a_scale_stops_at_its_ends_whatever_it_is_told() {
        let (f, mut c) = chart(3);
        c.draw(&f, 1.0);
        for (by, span) in [(1e-3, LEAST), (1e3, MOST)] {
            (0..9).for_each(|_| assert!(c.stretch(by)));
            c.draw(&f, 1.0);
            assert!((300.0 / c.frame.info[7] / span - 1.0).abs() < 1e-9);
            assert!(c.frame.ticks.len() / 2 <= 8 && c.frame.info[9] <= 4.0);
        }
        c.slide(f64::NAN);
        assert!(!c.stretch(f64::NAN) && !c.stretch(f64::INFINITY) && !c.stretch(-1.0));
        assert_eq!(c.draw(&f, 1.0), 3);
    }

    #[test]
    fn bars_closer_than_a_pixel_share_a_segment_and_the_last_is_always_reached() {
        let mut f = Field::default();
        let row = f.add_row();
        f.put(row, (1..=5_000).map(|b| (b, 10.0 + (b % 7) as f64)));
        let mut c = Chart::new(0);
        c.lines.push(line(row));
        for back in [100.0, 1_999.0, 4_000.0] {
            c.view = View::read(&[0.0, 0.0, back, 5_000.0, 500.0, 0.0, 300.0, 1.0, 1.0, 1.0, 1.0]);
            c.draw(&f, 1.0);
            let [column, segments, step, span, ..] = c.frame.info;
            assert!(segments * step >= span && (segments - 1.0) * step < span, "{:?}", c.frame.info);
            assert!(column < BARS as f64 && span < BARS as f64);
            assert!(segments <= 500.0);
        }
    }

    #[test]
    fn a_view_that_makes_no_sense_draws_nothing() {
        let (f, mut c) = chart(2);
        for bad in [[f64::NAN; 11], [0.0; 11]] {
            c.view = View::read(&bad);
            assert_eq!(c.draw(&f, 1.0), 0);
        }
    }
}
