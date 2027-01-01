// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Footprint columns: what was bought and what was sold at every price inside
//! a bar, beside the bar.
//!
//! Read as every footprint chart is read. A bar's slot is a thin candle at its
//! left and a column of cells beside it, one a price level, each carrying its
//! number: the delta, or the two sides apart, or their sum, or the delta beside
//! that sum. With two to show, the candle can stand between them instead. Every bar's rows
//! sit on ONE price grid, so a level reads straight across the screen; a grid
//! per bar would put neighbouring bars' rows at different prices and there
//! would be nothing to compare.
//!
//! The rows follow the zoom. Left to fit, a row covers the finest round number
//! of the grid's steps at which it stands tall enough to carry its number:
//! zooming in splits rows, zooming out joins them, and a cell is never a
//! hairline nobody can read. Set by the reader, a row covers what they set.
//!
//! A cell is filled against the loudest level of its own bar, so a quiet bar
//! reads as well as the busy one beside it. A cell whose side took far more
//! than the other side took one level away — the diagonal every platform
//! compares, at two and a half times unless the reader says otherwise — is
//! ringed as an imbalance, and the level that traded most as the bar's point of
//! control. Either can be carried on to the right for as long as price has not
//! been back ([`Naked`]). Under the bars a
//! table says what each came to: its volume, its delta, that delta as a share
//! of the volume, and the most and least the delta reached on the way.

use tradoor_core::format::letters;
use tradoor_core::num::Within;
use tradoor_core::Candle;
use crate::color::Color;
use crate::paint::{Align, Baseline, Frame, Rect};
use crate::theme::Theme;

/// How a level is shown: the two sides apart, their difference, or their sum.
/// Named as every footprint chart names them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Mode {
    /// One cell coloured by its delta, carrying both sides: sold on the left,
    /// bought on the right. The colour reads at a glance, the numbers up close.
    #[default]
    BidAsk,
    /// Sold on the left, bought on the right.
    Split,
    /// One cell, green where more was bought than sold and red where less.
    Delta,
    /// One cell: everything that traded at the level, whichever way.
    Total,
    /// A bar across the cell, as long as the level was busy, and its volume
    /// where it fits.
    Cluster,
    /// The delta added up from the foot of the bar, level by level.
    Ladder,
    /// A bar a side, out from the candle in the middle: sold to the left,
    /// bought to the right, each as long as that much traded.
    Sides,
    /// The delta in a cell coloured by it, and beside it a bar as long as the
    /// level's volume, each with its number: how far one side won, and of how much.
    DeltaVolume,
}

impl Mode {
    pub fn parse(raw: &str) -> Self {
        match raw {
            "split" => Self::Split,
            "total" => Self::Total,
            "cluster" => Self::Cluster,
            "ladder" => Self::Ladder,
            "delta" => Self::Delta,
            "sides" => Self::Sides,
            "deltavolume" => Self::DeltaVolume,
            _ => Self::BidAsk,
        }
    }
}

/// What else a column carries, beyond its cells.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Options {
    pub mode: Mode,
    /// The rows that hold most of the bar's volume, outlined.
    pub value_area: bool,
    /// What each bar came to, in a table under the bars: a bit for each of
    /// `TABLE_ROWS` shown, none for no table.
    pub stats: u8,
    /// Every visible bar summed by price, drawn against the right edge.
    pub profile: bool,
    /// The candle between what was sold and what was bought, where the mode
    /// tells the two apart.
    pub centre: bool,
    /// How many times the other side a side must take, one level down, to be an
    /// imbalance; 0 marks none.
    pub ratio: f64,
    /// The least a side must have taken for that, in what the chart counts in;
    /// 0 for a share of the bar's loudest level.
    pub minimum: f64,
    /// Imbalances in a row that make a run worth marking as one.
    pub stack: usize,
    /// Points of control, and runs of imbalances, carried on until price is back.
    pub naked_poc: bool,
    pub naked_stacks: bool,
    /// The box round each bar's point of control.
    pub poc: bool,
    /// What each bar came to, written under its candle: a bit for each of `TABLE_ROWS`.
    pub under: u8,
}

impl Default for Options {
    fn default() -> Self {
        Self { mode: Mode::default(), value_area: true, stats: DEFAULT_ROWS, profile: true, centre: false, ratio: IMBALANCE, minimum: 0.0, stack: STACKED, naked_poc: false, naked_stacks: false, poc: true, under: 0 }
    }
}

impl Options {
    /// Whether the candle stands between the two sides, or the delta and the volume.
    pub fn centred(&self) -> bool {
        self.mode == Mode::Sides || self.centre && matches!(self.mode, Mode::BidAsk | Mode::Split | Mode::DeltaVolume)
    }
}

/// A bar's levels — price, coins bought, coins sold, lowest price first — and
/// the most and least its delta reached from the open, read at the close of
/// each of its minutes.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Bar {
    pub time: i64,
    pub levels: Vec<(f64, f64, f64)>,
    pub max_delta: f64,
    pub min_delta: f64,
}

/// What a cell must have to carry a number, in pixels: the height of its row,
/// and the smallest a number is written at, fitted across it.
const NUMBER_HEIGHT: f32 = 7.0;
const SMALLEST_NUMBER: f32 = 5.0;
/// The same on a screen of two device pixels to one or more, where a smaller
/// number still has the pixels to be read.
const SMALLEST_SHARP: f32 = 4.0;
/// The bar width a footprint is opened at: room for a candle and a cell of numbers.
pub const READABLE_SPACING: f64 = 90.0;
/// How tall a row is made to stand when the rows are fitted to the zoom: room
/// for a number and the gap between cells.
const READABLE_ROW: f32 = 16.0;
/// A cell is never drawn thinner than this, so a busy bar still reads.
const MIN_ROW: f32 = 1.0;
/// A slot narrower than this is all cells: no room for a candle beside them,
/// nor for a number in a cell. Zoomed out that far, a column is colour alone.
const CANDLE_FROM: f32 = 32.0;
/// The shortest a row is fitted to, zoomed far out.
const COMPACT_ROW: f32 = 3.0;
/// A slot narrower than this drops every outline: a few pixels of colour read alone.
const OUTLINE_FROM: f32 = 14.0;
/// The narrowest a cell's figure is written in.
const NARROWEST_NUMBER: f32 = 8.0;
/// The size from which a figure is read without leaning in, on a screen of one device pixel to one.
const EASY_NUMBER: f32 = 7.0;
/// How strong a volume's bar is beside its delta: the text's own colour, so quiet that a figure on it reads.
const VOLUME_SHADE: u8 = 80;
/// How many times the other side a side must take, one level down, to be an
/// imbalance. Common settings run from one and a half to two and a half; this
/// takes the stricter, compared on the diagonal as usual.
pub const IMBALANCE: f64 = 2.5;
/// A level this quiet against the bar's loudest is noise, whatever its ratio.
const IMBALANCE_FLOOR: f64 = 0.04;
/// Imbalances in a row that make a run, until the reader says otherwise.
pub const STACKED: usize = 3;
/// The share of a bar's volume the value area holds, as every platform has it.
const VALUE_AREA: f64 = 0.7;
/// How wide the profile against the right edge is drawn, as a share of the plot.
const PROFILE_SHARE: f32 = 0.12;
/// The table under the bars, a row a figure. The extremes are read at each
/// minute's close, so they are near the true ones, not the true ones.
pub const TABLE_ROWS: [&str; 7] = ["Vol", "Delta", "Delta %", "Delta Max ≈", "Delta Min ≈", "Bought", "Sold"];
/// Every one of them shown, and those that are until the reader picks others.
pub const ALL_ROWS: u8 = (1 << TABLE_ROWS.len()) - 1;
pub const DEFAULT_ROWS: u8 = 0b11111;
/// The same named under a candle, where there is room to.
const UNDER_NAMES: [&str; TABLE_ROWS.len()] = ["Vol ", "Δ ", "", "Max ", "Min ", "Buy ", "Sell "];
/// How tall one row of that table stands, until the reader drags its top edge:
/// small, as the bars are what it stands under.
pub const TABLE_ROW: f32 = 14.0;
/// How short and how tall the reader can make a row.
const TABLE_ROW_RANGE: (f32, f32) = (10.0, 40.0);
/// The most of the plot the table takes: the bars are what it stands under.
const TABLE_SHARE: f32 = 0.5;
/// The biggest its figures are written, however tall the row.
const TABLE_TEXT: f32 = 15.0;

/// A row height as the reader may have it.
pub fn table_row(row: f32) -> f32 {
    row.within(TABLE_ROW_RANGE.0, TABLE_ROW_RANGE.1)
}

/// The rows shown, each its place in `TABLE_ROWS`, top to bottom.
fn shown(stats: u8) -> impl Iterator<Item = usize> {
    (0..TABLE_ROWS.len()).filter(move |r| stats >> r & 1 == 1)
}

/// The row height that makes the table `height` tall on a plot `plot_h` tall, as near as it goes.
pub fn table_row_for(height: f32, plot_h: f32, stats: u8) -> f32 {
    table_row(height.min(plot_h * TABLE_SHARE) / stats.count_ones().max(1) as f32)
}

/// How tall the table under the bars stands, which the price scale keeps clear.
pub fn table_height(row: f32, plot_h: f32, stats: u8) -> f32 {
    (row * stats.count_ones() as f32).min(plot_h * TABLE_SHARE)
}

/// What the chart lends the painter: where things go, and what they look like.
pub struct View<'a> {
    /// Device pixels to the CSS pixel: a sharper screen reads smaller numbers.
    pub dpr: f32,
    pub plot: Rect,
    pub bar_spacing: f32,
    /// How tall the table stands, when the options ask for one.
    pub table: f32,
    pub char_width: f32,
    pub theme: &'a Theme,
    /// Logical bar index to x, and price to y.
    pub x: &'a dyn Fn(f64) -> f32,
    pub y: &'a dyn Fn(f64) -> f32,
}

/// Where a bar's parts sit across its slot: the candle at the left, as narrow
/// as still reads, and the cells beside it — or either side of it. Too narrow
/// for both, the cells take it all.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Slot {
    pub left: f32,
    pub width: f32,
    /// The candle's middle, and its body's width: 0 where there is none.
    pub candle: f32,
    pub candle_width: f32,
    pub cells: f32,
    pub cells_width: f32,
    /// The room in the middle of the cells the candle stands in: 0 with it at their left.
    pub gap: f32,
}

/// Whether bars this far apart are too narrow for numbers: the columns are
/// colour alone, every outline dropped, as a footprint zoomed out is read.
pub fn compact(bar_spacing: f32) -> bool {
    slot(0.0, bar_spacing, false).candle_width <= 0.0
}

/// How tall a row is fitted to stand: finer as the bars narrow, so a narrow
/// bar still shows where inside it the buying and selling went, its numbers
/// written smaller with it; never taller than a number needs.
pub fn row_target(bar_spacing: f32) -> f32 {
    (slot(0.0, bar_spacing, false).width * 0.3).within(COMPACT_ROW, READABLE_ROW)
}

/// A cell's colour on the pale-to-strong scale footprints are read on: a quiet
/// level near the chart's text colour, a loud one its side's colour whole.
fn ramp(t: &Theme, side: Color, strength: f64) -> Color {
    side.with_alpha((35.0 + 220.0 * strength.within(0.0, 1.0)) as u8).over(t.text.with_alpha(240).over(t.background))
}

/// `centred`: the candle in the middle of the cells, not at their left.
pub fn slot(center: f32, bar_spacing: f32, centred: bool) -> Slot {
    let width = (bar_spacing * 0.86).max(2.0);
    let left = center - width / 2.0;
    if width < CANDLE_FROM {
        return Slot { left, width, candle: center, candle_width: 0.0, cells: left, cells_width: width, gap: 0.0 };
    }
    let candle_width = (width * 0.1).within(3.0, 9.0).round();
    let gap = 2.0;
    if centred {
        return Slot { left, width, candle: center, candle_width, cells: left, cells_width: width, gap: candle_width + 2.0 * gap };
    }
    Slot { left, width, candle: left + candle_width / 2.0, candle_width, cells: left + candle_width + gap, cells_width: width - candle_width - gap, gap: 0.0 }
}

/// The price one row covers. Fitted, it is the finest round number of `grid`'s
/// steps — 1, 2, 5, 10, 20, 25, 50… of them — at which a row stands `target`
/// tall where `at` sits ([`row_target`]); not fitted, it is `grid` as sent.
pub fn row_step(y: &dyn Fn(f64) -> f32, at: f64, grid: f64, fitted: bool, target: f32) -> f64 {
    if !fitted || grid <= 0.0 {
        return grid;
    }
    let tall = |step: f64| (y(at) - y(at + step)).abs();
    let mut power = 1.0;
    while power < 1e7 {
        // Twenty-five once there are tens of steps to a row: still whole steps, and
        // the gap between twenty and fifty is too wide to jump.
        for head in [1.0, 2.0, 2.5, 5.0].into_iter().filter(|h| *h != 2.5 || power >= 10.0) {
            let step = grid * head * power;
            if tall(step) >= target {
                return step;
            }
        }
        power *= 10.0;
    }
    grid * power
}

/// A bar's levels added up onto rows of `step`, lowest first.
pub fn grouped(bar: &Bar, step: f64) -> Bar {
    let mut levels: Vec<(f64, f64, f64)> = Vec::with_capacity(bar.levels.len());
    for (price, buy, sell) in &bar.levels {
        // A hair over, so a level that is a whole number of steps lands on its own row.
        let at = (price / step + 1e-9).floor() * step;
        match levels.last_mut() {
            Some(row) if (row.0 - at).abs() < step * 1e-6 => {
                row.1 += buy;
                row.2 += sell;
            }
            _ => levels.push((at, *buy, *sell)),
        }
    }
    // Not `..bar.clone()`: that copies every level only to throw them away.
    Bar { time: bar.time, levels, max_delta: bar.max_delta, min_delta: bar.min_delta }
}

/// How a figure is written inside a cell, in K, M or B: three figures at most, because the
/// room is short — and keeping its sign, since a delta that lost its minus
/// says the opposite.
fn short(v: f64) -> String {
    figures(v, 3)
}

/// Pushed, not `format!`: its machinery costs the wasm.
#[inline(never)]
fn joined(sign: &str, figures: &str, unit: &str) -> String {
    let mut text = String::from(sign);
    text.push_str(figures);
    text.push_str(unit);
    text
}

/// The same in `most` figures, three, two or one: fewer where a cell is too tight.
pub fn figures(v: f64, most: usize) -> String {
    let sign = if v < 0.0 { "-" } else { "" };
    let a = v.abs();
    if a < 0.001 {
        return "0".into();
    }
    let (n, unit) = match a {
        a if a >= 999_500_000.0 => (a / 1_000_000_000.0, "B"),
        a if a >= 999_500.0 => (a / 1_000_000.0, "M"),
        a if a >= 999.5 => (a / 1_000.0, "K"),
        a => (a, ""),
    };
    let decimals = match n {
        n if most < 2 && n >= 0.95 => 0,
        n if most < 3 && n >= 9.95 => 0,
        n if most < 3 && n >= 0.995 => 1,
        n if n >= 99.95 => 0,
        n if n >= 9.995 => 1,
        n if n >= 0.01 => 2,
        _ => 3,
    };
    joined(sign, &tradoor_core::format::fixed(n, decimals), unit)
}

/// A delta, with the sign either way.
/// Tight, a rise goes without its plus: the cell's colour already says which way.
fn signed_in(v: f64, most: usize) -> String {
    joined(if v > 0.0 && most >= 3 { "+" } else { "" }, &figures(v, most), "")
}

/// A share in whole per cent: tight, without its plus, then without its sign for per cent.
fn percent(v: f64, most: usize) -> String {
    let whole = tradoor_core::format::fixed(v, 0);
    let unit = if most >= 2 { "%" } else { "" };
    // A share that rounds to nothing has no side.
    if v.abs() < 0.5 {
        return joined("", "0", unit);
    }
    joined(if v > 0.0 && most >= 3 { "+" } else { "" }, &whole, unit)
}

/// The bars in view, each at its logical index, their levels put onto rows of
/// `step` — the same for every bar on screen.
pub fn paint(f: &mut Frame, view: &View<'_>, bars: &[(f64, &Bar)], options: Options, step: f64) {
    let t = view.theme;
    // The mode the reader chose holds at every zoom: zoomed out, a column
    // only drops its outlines and whatever figures no longer fit.
    let compact = compact(view.bar_spacing);
    let (mode, centred) = (options.mode, options.centred());
    let outlined = slot(0.0, view.bar_spacing, false).width >= OUTLINE_FROM;
    // Only the bars in view, each put onto the screen's rows.
    let rows: Vec<(f32, Bar)> = bars
        .iter()
        .filter_map(|(logical, bar)| {
            let x = (view.x)(*logical);
            let s = slot(x, view.bar_spacing, centred);
            if bar.levels.is_empty() || s.left + s.width < view.plot.x || s.left > view.plot.right() {
                return None;
            }
            let step = if step > 0.0 { step } else { level_step(bar) };
            Some((x, grouped(bar, step)))
        })
        .collect();
    if !rows.iter().any(|(_, bar)| loudest(mode, &bar.levels) > 0.0) {
        return;
    }
    // Numbers are written after every fill, so the table's background would not
    // hide what the bars write: they stop at its top themselves.
    let above = Rect { h: view.plot.h - if options.stats != 0 { view.table } else { 0.0 }, ..view.plot };

    for (x, bar) in &rows {
        // A cell is filled against the loudest level of ITS OWN bar. Against
        // the loudest on screen, a busy minute an hour ago left every level of
        // every quiet bar the same near-invisible wash.
        let loudest = loudest(mode, &bar.levels);
        if loudest <= 0.0 {
            continue;
        }
        let s = slot(*x, view.bar_spacing, centred);
        let step = if step > 0.0 { step } else { level_step(bar) };
        let row = row_height(view, bar.levels[bar.levels.len() / 2].0, step);
        // What was sold ends at `half`, what was bought starts at `right`: past the candle, between them.
        let half = (s.cells_width - s.gap) / 2.0;
        let right = s.cells + half + s.gap;
        let pad = if compact { 1.0 } else { 3.0 };
        // A number as big as its row allows and small enough to fit across its cell, or none.
        let fit = |text: &str, room: f32| fitted(view, text, room, row);
        // A figure in three places where it fits, else in fewer down to `fewest`, else none.
        // Too short a row or too narrow a cell for any figure: none is written out to find so.
        let room_for_text = row >= NUMBER_HEIGHT;
        let pick = |v: f64, sign: bool, room: f32, fewest: usize| {
            if !room_for_text || room < NARROWEST_NUMBER {
                return None;
            }
            [3, 2, 1].into_iter().filter(|most| *most >= fewest).map(|most| if sign { signed_in(v, most) } else { figures(v, most) }).find_map(|text| fit(&text, room).map(|size| (text, size)))
        };
        let top_of = |price: f64| (view.y)(price + step);
        let full_at = |price: f64| row_height(view, price, step);
        // A pixel between rows once there is room for one, so each cell reads as its own.
        let drawn_at = |price: f64| {
            let full = full_at(price);
            (full - if full >= 4.0 { 1.0 } else { 0.5 }).max(MIN_ROW)
        };
        let on_screen = |price: f64| top_of(price) + full_at(price) >= above.y && top_of(price) <= above.bottom();
        // Bid × ask writes both sides in every cell of the bar, or the delta in
        // every one: a bar that mixed the two would read as two kinds of data.
        let sides = mode == Mode::BidAsk
            && bar.levels.iter().filter(|(price, _, _)| on_screen(*price)).all(|(_, buy, sell)| pick(*sell, false, half - pad, 2).is_some() && pick(*buy, false, half - pad, 2).is_some());

        // What stands left and right of the middle: the two sides, or the delta and the volume.
        let both = mode == Mode::DeltaVolume;
        let pair = |buy: f64, sell: f64| if both { [buy - sell, buy + sell] } else { [sell, buy] };
        // Every figure beside the middle, in as many places and at a size that
        // fit them all: read down a column, not one by one. Written once, and
        // kept for when the cells are drawn, in the order they are.
        let mut even = [3, 2, 1].into_iter().filter(|_| both || mode == Mode::Sides).find_map(|most| {
            let (mut texts, mut size) = (Vec::with_capacity(bar.levels.len() * 2), f32::MAX);
            for (_, buy, sell) in bar.levels.iter().filter(|(price, _, _)| on_screen(*price)) {
                for (k, v) in pair(*buy, *sell).into_iter().enumerate() {
                    // Only a delta falls under nothing or has a sign to show.
                    let text = if both && k == 0 { signed_in(v, most) } else { figures(v, most) };
                    size = size.min(fit(&text, half - pad)?);
                    texts.push(text);
                }
            }
            // A sign and a unit beside three places are soon tiny: rather two, and larger.
            (!both || most < 3 || view.dpr >= 2.0 || size >= EASY_NUMBER).then(|| (texts.into_iter(), size))
        });
        // A delta is shaded against the bar's largest, a volume is as long against its own.
        let widest = if both { self::loudest(Mode::Delta, &bar.levels) } else { loudest };

        // The delta added up from the foot of the bar, for the ladder.
        let mut running = 0.0;
        for (price, buy, sell) in &bar.levels {
            running += buy - sell;
            if !on_screen(*price) {
                continue;
            }
            let (top, drawn) = (top_of(*price), drawn_at(*price));
            let tone = |share: f64| (55.0 + 200.0 * share.within(0.0, 1.0).sqrt() as f32) as u8;
            let alpha = |v: f64| tone(v / loudest);
            // A number reads in black or white, whichever stands out more from
            // the colour its cell actually shows — the fill over the background.
            let ink = |color: Color, fill: u8| color.with_alpha(fill).over(t.background).ink();
            let side = if buy >= sell { t.study_up } else { t.study_down };
            let middle = top + drawn / 2.0;
            match mode {
                Mode::Split => {
                    f.rect(s.cells, top, half - 0.5, drawn, t.study_down.with_alpha(alpha(*sell)));
                    f.rect(right + 0.5, top, half - 0.5, drawn, t.study_up.with_alpha(alpha(*buy)));
                    if let Some((sold, size)) = pick(*sell, false, half - pad, 1) {
                        f.text(s.cells + half - pad, middle, sold, ink(t.study_down, alpha(*sell)), Align::Right, Baseline::Middle, size, None, Some(above));
                    }
                    if let Some((bought, size)) = pick(*buy, false, half - pad, 1) {
                        f.text(right + pad, middle, bought, ink(t.study_up, alpha(*buy)), Align::Left, Baseline::Middle, size, None, Some(above));
                    }
                }
                Mode::BidAsk => {
                    let delta = buy - sell;
                    let fill = ramp(t, if delta >= 0.0 { t.study_up } else { t.study_down }, (delta.abs() / loudest).sqrt());
                    if s.gap > 0.0 {
                        f.rect(s.cells, top, half, drawn, fill);
                        f.rect(right, top, half, drawn, fill);
                    } else {
                        f.rect(s.cells, top, s.cells_width, drawn, fill);
                    }
                    // Both numbers or neither: one side alone would read as the
                    // whole level. Too narrow for both, the delta its colour shows.
                    let ink = fill.ink();
                    if let (true, Some((sold, a)), Some((bought, b))) = (sides, pick(*sell, false, half - pad, 2), pick(*buy, false, half - pad, 2)) {
                        let size = a.min(b);
                        f.text(s.cells + half - pad, middle, sold, ink, Align::Right, Baseline::Middle, size, None, Some(above));
                        f.text(right + pad, middle, bought, ink, Align::Left, Baseline::Middle, size, None, Some(above));
                    } else if let Some((text, size)) = pick(delta, true, if s.gap > 0.0 { half } else { s.cells_width }, 1).filter(|_| !sides) {
                        // With the candle in the middle, on the side that took more.
                        let at = if s.gap <= 0.0 { s.cells + s.cells_width / 2.0 } else { half / 2.0 + if delta < 0.0 { s.cells } else { right } };
                        f.text(at, middle, text, ink, Align::Center, Baseline::Middle, size, None, Some(above));
                    }
                }
                Mode::Cluster => {
                    // The length of the bar is the reading, which is all a
                    // chart zoomed out has room to say; where the row has room,
                    // the volume is written too.
                    let total = buy + sell;
                    let (bar, fill) = (s.cells_width * (total / loudest).within(0.0, 1.0) as f32, alpha(total));
                    f.rect(s.cells, top, bar, drawn, side.with_alpha(fill));
                    let fits = room_for_text && s.cells_width >= NARROWEST_NUMBER;
                    let text = [3, 2, 1].into_iter().filter(|_| fits).map(|most| figures(total, most)).find_map(|text| on_or_past(view, &text, bar, s.cells_width, row).map(|at| (text, at)));
                    if let Some((text, (on, size))) = text {
                        let (from, color) = if on { (s.cells, ink(side, fill)) } else { (s.cells + bar, t.background.ink()) };
                        f.text(from + pad, middle, text, color, Align::Left, Baseline::Middle, size, None, Some(above));
                    }
                }
                Mode::Sides | Mode::DeltaVolume => {
                    for (k, v) in pair(*buy, *sell).into_iter().enumerate() {
                        let left = k == 0;
                        let (from, out, color) = if left { (s.cells + half, -1.0, t.study_down) } else { (right, 1.0, t.study_up) };
                        let share = v.abs() / if left { widest } else { loudest };
                        // The delta's cell is whole, its colour the reading; the volume takes no side's colour.
                        // Never so strong that a figure half on it and half past it does not read.
                        let (long, color, shade) = match (both, left) {
                            (true, true) => (1.0, side, tone(share) / 5 * 3),
                            (true, _) => (share, t.text, VOLUME_SHADE),
                            _ => (share, color, tone(share) / 5 * 3),
                        };
                        let bar = half * long as f32;
                        f.rect(from.min(from + out * bar), top, bar, drawn, color.with_alpha(shade));
                        if let Some((text, size)) = even.as_mut().and_then(|(texts, size)| Some((texts.next()?, *size))) {
                            f.text(from + out * pad, middle, text, t.background.ink(), if left { Align::Right } else { Align::Left }, Baseline::Middle, size, None, Some(above));
                        }
                    }
                }
                Mode::Delta | Mode::Total | Mode::Ladder => {
                    let value = match mode {
                        Mode::Total => buy + sell,
                        Mode::Ladder => running,
                        _ => buy - sell,
                    };
                    let color = if mode == Mode::Total { side } else if value >= 0.0 { t.study_up } else { t.study_down };
                    f.rect(s.cells, top, s.cells_width, drawn, color.with_alpha(alpha(value.abs())));
                    if let Some((text, size)) = pick(value, mode != Mode::Total, s.cells_width, 1) {
                        f.text(s.cells + s.cells_width / 2.0, middle, text, ink(color, alpha(value.abs())), Align::Center, Baseline::Middle, size, None, Some(above));
                    }
                }
            }
        }

        // A side that took far more than the other side took one level away.
        // The diagonal, because a buyer lifts the offer where a seller hits the
        // bid a level beneath it.
        if !outlined {
            continue;
        }
        let runs = imbalances(&bar.levels, step, loudest, &options);
        // Told apart, a side is ringed alone; a bar, as long as it is; beside a volume, the delta.
        let apart = !both && (mode == Mode::Split || centred);
        let cell = if both { half } else { s.cells_width };
        for ((price, buy, sell), sides) in bar.levels.iter().zip(&runs).filter(|(level, _)| row >= 2.0 && on_screen(level.0)) {
            let (top, drawn) = (top_of(*price), drawn_at(*price));
            let long = |v: f64| if mode == Mode::Sides { half * (v / loudest) as f32 } else if apart { half } else { cell };
            if sides[0] {
                f.stroke_rect(if apart { right } else { s.cells }, top, long(*buy), drawn, 1.0, t.study_up);
            }
            if sides[1] {
                let w = long(*sell);
                f.stroke_rect(if apart { s.cells + half - w } else { s.cells }, top, w, drawn, 1.0, t.study_down);
            }
        }

        // Three imbalances in a row or more: a band of one-sided aggression,
        // which is what an order-flow reader is actually looking for. Marked
        // beside the cells so the run reads as one thing; with a bar a side, at
        // their foot by the candle, as beyond short bars it would hang in the air.
        for (k, side) in [t.study_up, t.study_down].into_iter().enumerate() {
            for (from, to) in stacked(&runs, k, options.stack) {
                let top = top_of(bar.levels[to].0);
                let bottom = top_of(bar.levels[from].0) + drawn_at(bar.levels[from].0);
                let at_x = match (mode == Mode::Sides, k) {
                    (true, 0) => right,
                    (true, _) => s.cells + half - 2.0,
                    (_, 0) => s.cells + s.cells_width + 1.0,
                    _ => s.cells - 2.0,
                };
                f.rect(at_x, top, 2.0, bottom - top, side);
            }
        }

        // The rows holding most of the bar's volume, and the one that held most.
        if options.value_area {
            if let Some((low, high)) = value_area(&bar.levels) {
                let top = top_of(bar.levels[high].0);
                let bottom = top_of(bar.levels[low].0) + drawn_at(bar.levels[low].0);
                f.stroke_rect(s.cells, top, s.cells_width, bottom - top, 1.0, t.text.with_alpha(70));
            }
        }
        if let Some(price) = busiest(&bar.levels).filter(|_| options.poc).map(|i| bar.levels[i].0) {
            f.stroke_rect(s.cells, top_of(price), s.cells_width, drawn_at(price), 1.0, t.text.with_alpha(150));
        }
    }

    // Every visible bar summed by price, against the right edge: where the
    // screen as a whole traded, which no single column can say.
    if options.profile && step > 0.0 {
        // Every bar's rows sit on one grid, so a row's place is its price in
        // steps: summed straight into its slot, not searched for.
        let (mut low, mut high) = (f64::MAX, f64::MIN);
        for (_, bar) in &rows {
            if let (Some(first), Some(last)) = (bar.levels.first(), bar.levels.last()) {
                low = low.min(first.0);
                high = high.max(last.0);
            }
        }
        let slots = ((high - low) / step + 1.5).floor();
        let mut summed: Vec<(f64, f64, f64)> = Vec::new();
        // A span no screen could show is a grid that did not hold: no profile rather than a vast one.
        if slots >= 1.0 && slots < 100_000.0 {
            summed = (0..slots as usize).map(|k| (low + k as f64 * step, 0.0, 0.0)).collect();
            for (_, bar) in &rows {
                for (price, buy, sell) in &bar.levels {
                    let row = &mut summed[((price - low) / step + 0.5).floor() as usize];
                    row.1 += buy;
                    row.2 += sell;
                }
            }
        }
        let loudest = summed.iter().map(|(_, buy, sell)| buy + sell).fold(0.0_f64, f64::max);
        let room = view.plot.w * PROFILE_SHARE;
        for (price, buy, sell) in &summed {
            let (top, drawn) = ((view.y)(price + step), (row_height(view, *price, step) - 0.5).max(MIN_ROW));
            if top + drawn < above.y || top > above.bottom() || loudest <= 0.0 || buy + sell <= 0.0 {
                continue;
            }
            let w = (room * ((buy + sell) / loudest) as f32).max(1.0);
            let color = if buy >= sell { t.study_up } else { t.study_down };
            f.rect(view.plot.right() - w, top, w, drawn, color.with_alpha(90));
            // What traded there, written from the right as the bar grows.
            let text = short(buy + sell);
            if let Some((on, size)) = on_or_past(view, &text, w, room, row_height(view, *price, step)) {
                let (to, ink) = if on { (view.plot.right(), color.with_alpha(90).over(t.background).ink()) } else { (view.plot.right() - w, t.background.ink()) };
                f.text(to - 3.0, top + drawn / 2.0, text, ink, Align::Right, Baseline::Middle, size, None, Some(above));
            }
        }
    }

    if options.stats != 0 {
        table(f, view, &rows, options.stats);
    }
}

/// The size a number is written at in a cell `room` wide in a row `row` tall:
/// as big as the row allows, small enough to fit across — or none, where it
/// would be too small to read.
fn fitted(view: &View<'_>, text: &str, room: f32, row: f32) -> Option<f32> {
    fitted_up_to(view, text, room, row, (row * 0.62).min(11.0))
}

/// The same, with the biggest it may be written at given.
fn fitted_up_to(view: &View<'_>, text: &str, room: f32, row: f32, largest: f32) -> Option<f32> {
    let size = largest.min((room - 2.0) / (letters(text).max(1) as f32 * char_share(view)));
    let smallest = if view.dpr >= 2.0 { SMALLEST_SHARP } else { SMALLEST_NUMBER };
    (row >= NUMBER_HEIGHT && room >= NARROWEST_NUMBER && size >= smallest).then_some(size)
}

/// The font's character width for its size, as the chart measured it.
fn char_share(view: &View<'_>) -> f32 {
    if view.theme.font_px > 0.0 { view.char_width / view.theme.font_px } else { 0.6 }
}

/// Where a volume is written against its bar, `bar` wide in a space `room`
/// wide: on the bar or past its end, whichever holds it bigger, so it sits on
/// one colour whole. Whether on the bar, and the size — or none, without room.
fn on_or_past(view: &View<'_>, text: &str, bar: f32, room: f32, row: f32) -> Option<(bool, f32)> {
    match (fitted(view, text, bar, row), fitted(view, text, room - bar, row)) {
        (Some(on), Some(past)) if past > on => Some((false, past)),
        (Some(on), _) => Some((true, on)),
        (None, past) => past.map(|size| (false, size)),
    }
}

/// What a bar came to, a figure for each of `TABLE_ROWS`, where it is across and how far down it reaches.
pub type Total = (f32, f32, [f64; TABLE_ROWS.len()]);

pub fn total(x: f32, foot: f32, bar: &Bar) -> Total {
    let (bought, sold) = bar.levels.iter().fold((0.0, 0.0), |(b, s), (_, buy, sell)| (b + buy, s + sell));
    let (volume, delta) = (bought + sold, bought - sold);
    let share = if volume > 0.0 { delta / volume * 100.0 } else { 0.0 };
    (x, foot, [volume, delta, share, bar.max_delta.max(0.0), bar.min_delta.min(0.0), bought, sold])
}

/// Every bar's figures of `rows`, bar by bar, and the one size they are written at: every one fits a cell
/// `width` by `row` or none is written, since a figure here and there, wherever a short one happened to
/// fit, reads as a gap in the data. In `most` places at first, fewer where that is too tight; four is
/// three with its name before it, where that leaves them nearly as large.
fn fit_all(view: &View<'_>, bars: &[Total], rows: u8, most: usize, (width, row): (f32, f32), largest: f32) -> Option<(Vec<String>, f32)> {
    let mut most = most + 1;
    'fewer: loop {
        most -= 1;
        if most == 0 {
            return None;
        }
        let (mut texts, mut size) = (Vec::new(), largest);
        for (_, _, values) in bars {
            for r in shown(rows) {
                let v = values[r];
                let mut text = match r {
                    0 | 5 | 6 => figures(v, most),
                    2 => percent(v, most),
                    _ => signed_in(v, most),
                };
                if most > 3 {
                    text = joined(UNDER_NAMES[r], &text, "");
                }
                let Some(fits) = fitted_up_to(view, &text, width, row, largest) else { continue 'fewer };
                size = size.min(fits);
                texts.push(text);
            }
        }
        if most < 4 || size > largest * 0.8 {
            return Some((texts, size));
        }
    }
}

/// How tall what is written under a candle stands, `rows` of it.
pub fn under_height(rows: u8, font: f32) -> f32 {
    4.0 + rows.count_ones() as f32 * (font + 2.0)
}

/// What each bar came to, written under it: a line a figure, each in its side's colour.
pub fn under(f: &mut Frame, view: &View<'_>, bars: &[Total], options: Options) {
    let t = view.theme;
    let line = t.font_px + 2.0;
    let above = Rect { h: view.plot.h - if options.stats != 0 { view.table } else { 0.0 }, ..view.plot };
    let Some((texts, size)) = fit_all(view, bars, options.under, 4, (view.bar_spacing, line), t.font_px - 1.0) else { return };
    let mut texts = texts.into_iter();
    for (x, foot, values) in bars {
        let mut y = foot + 4.0 - line / 2.0;
        for (r, text) in shown(options.under).zip(&mut texts) {
            y += line;
            let color = if r == 0 { t.text } else if r == 6 || values[r] < 0.0 { t.study_down } else { t.study_up };
            f.text(*x, y, text, color, Align::Center, Baseline::Middle, size, None, Some(above));
        }
    }
}

/// What each bar came to, in a table along the foot of the plot: a row a
/// figure, a cell a bar, under the bar it belongs to. Each row is shaded
/// against its own loudest on screen, so a big bar stands out of its row.
fn table(f: &mut Frame, view: &View<'_>, rows: &[(f32, Bar)], stats: u8) {
    let t = view.theme;
    let row = view.table / stats.count_ones() as f32;
    let top = view.plot.bottom() - view.table;
    f.rect(view.plot.x, top, view.plot.w, view.table, t.background);
    f.hline(view.plot.x, view.plot.right(), top, 1.0, t.border);
    // A grip in the middle of the top edge: it is there to be dragged.
    f.rect(view.plot.x + view.plot.w / 2.0 - 14.0, top - 1.0, 28.0, 3.0, t.text.with_alpha(110));
    let size = (row * 0.7).min(TABLE_TEXT);
    // A cell the bar's width and its row's height, a pixel apart once there is
    // room, so each bar's figure reads as its own even zoomed far out.
    let gap = if view.bar_spacing >= 4.0 { 1.0 } else { 0.0 };
    let row_gap = if row >= 8.0 { 1.0 } else { 0.0 };
    let cell = |x: f32| (x - view.bar_spacing / 2.0 + gap / 2.0, view.bar_spacing - gap);
    let bars: Vec<Total> = rows.iter().map(|(x, bar)| total(*x, 0.0, bar)).collect();
    for (at, r) in shown(stats).enumerate() {
        let loudest = bars.iter().map(|(_, _, v)| v[r].abs()).fold(0.0_f64, f64::max);
        let y = top + at as f32 * row;
        let mut texts = fit_all(view, &bars, 1 << r, 3, (cell(0.0).1, row), size);
        for (i, (x, _, values)) in bars.iter().enumerate() {
            let (left, width) = cell(*x);
            let v = values[r];
            let strength = if loudest > 0.0 { (v.abs() / loudest).within(0.0, 1.0).sqrt() } else { 0.0 };
            let fill = ramp(t, if v >= 0.0 && r != 6 { t.study_up } else { t.study_down }, strength);
            f.crisp_rect(left, y, width, row - row_gap, fill);
            if let Some((texts, size)) = &mut texts {
                let ink = fill.ink();
                f.text(left + width / 2.0, y + row / 2.0, std::mem::take(&mut texts[i]), ink, Align::Center, Baseline::Middle, *size, None, Some(view.plot));
            }
        }
    }
}

/// The table's row names, in the price scale beside it, `height` tall from `top`:
/// the plot is left whole to the bars' figures. All at one size, the longest
/// of every row fitting the scale, so hiding a row resizes none.
/// `share` is the font's character width for its size.
pub fn table_names(f: &mut Frame, theme: &Theme, axis: Rect, (top, height): (f32, f32), font: f32, share: f32, stats: u8) {
    let row = height / stats.count_ones() as f32;
    if row < NUMBER_HEIGHT {
        return;
    }
    let longest = TABLE_ROWS.iter().map(|name| letters(name)).max().unwrap_or(1) as f32;
    let size = (row * 0.7).min(font).min((axis.w - 8.0) / (longest * share));
    for (at, r) in shown(stats).enumerate() {
        f.text(axis.x + 6.0, top + at as f32 * row + row / 2.0, TABLE_ROWS[r].to_string(), theme.text.with_alpha(190), Align::Left, Baseline::Middle, size, None, Some(axis));
    }
}

/// The rows holding `VALUE_AREA` of a bar's volume, taken from the busiest
/// level outwards, a neighbour at a time — the way every platform builds it.
/// Returns the lowest and highest row of that band.
fn value_area(levels: &[(f64, f64, f64)]) -> Option<(usize, usize)> {
    let total: f64 = levels.iter().map(|(_, buy, sell)| buy + sell).sum();
    if total <= 0.0 {
        return None;
    }
    let at = |i: usize| levels[i].1 + levels[i].2;
    let poc = busiest(levels)?;
    let (mut low, mut high, mut held) = (poc, poc, at(poc));
    while held < total * VALUE_AREA && (low > 0 || high + 1 < levels.len()) {
        let below = if low > 0 { at(low - 1) } else { f64::MIN };
        let above = if high + 1 < levels.len() { at(high + 1) } else { f64::MIN };
        if above >= below {
            high += 1;
            held += above;
        } else {
            low -= 1;
            held += below;
        }
    }
    Some((low, high))
}

/// The level that traded most: the bar's point of control.
fn busiest(levels: &[(f64, f64, f64)]) -> Option<usize> {
    let at = |i: usize| levels[i].1 + levels[i].2;
    (0..levels.len()).max_by(|a, b| at(*a).total_cmp(&at(*b)))
}

/// What a level's cell is filled by, against the loudest of its bar.
fn loudest(mode: Mode, levels: &[(f64, f64, f64)]) -> f64 {
    let weight = |buy: f64, sell: f64| match mode {
        Mode::Split | Mode::Sides => buy.max(sell),
        Mode::Delta | Mode::Ladder | Mode::BidAsk => (buy - sell).abs(),
        Mode::Total | Mode::Cluster | Mode::DeltaVolume => buy + sell,
    };
    levels.iter().map(|(_, buy, sell)| weight(*buy, *sell)).fold(0.0_f64, f64::max)
}

/// Which levels are imbalances: bought into, then sold into.
fn imbalances(levels: &[(f64, f64, f64)], step: f64, loudest: f64, options: &Options) -> Vec<[bool; 2]> {
    // The levels run lowest first, so a level's neighbours, where they
    // traded, are the entries beside it: no search through the bar.
    let level = |i: Option<usize>, price: f64| i.and_then(|i| levels.get(i)).filter(|(p, _, _)| (p - price).abs() < step / 2.0);
    let least = if options.minimum > 0.0 { options.minimum } else { loudest * IMBALANCE_FLOOR };
    levels
        .iter()
        .enumerate()
        .map(|(i, (price, buy, sell))| {
            let below_sell = level(i.checked_sub(1), *price - step).map_or(0.0, |(_, _, s)| *s);
            let above_buy = level(Some(i + 1), *price + step).map_or(0.0, |(_, b, _)| *b);
            imbalanced(*buy, *sell, below_sell, above_buy, options.ratio, least)
        })
        .collect()
}

/// Runs of `least` or more imbalances on a side, 0 bought and 1 sold, as index ranges.
fn stacked(flags: &[[bool; 2]], side: usize, least: usize) -> Vec<(usize, usize)> {
    let mut runs = Vec::new();
    let mut start = None;
    for (i, on) in flags.iter().chain(std::iter::once(&[false; 2])).enumerate() {
        match (on[side], start) {
            (true, None) => start = Some(i),
            (false, Some(from)) => {
                if i - from >= least {
                    runs.push((from, i - 1));
                }
                start = None;
            }
            _ => {}
        }
    }
    runs
}

/// Whether a side of a level took far more than the other side took one level
/// away — the diagonal, because a buyer lifts the offer where a seller hits the
/// bid beneath it. A side under `least` says nothing, whatever its ratio: one
/// coin against a tenth of one is not aggression.
fn imbalanced(buy: f64, sell: f64, below_sell: f64, above_buy: f64, ratio: f64, least: f64) -> [bool; 2] {
    [(buy, below_sell), (sell, above_buy)].map(|(side, diagonal)| ratio > 0.0 && side >= least && side >= diagonal * ratio && side > 0.0)
}

/// A level price has not traded at since the bar that left it: its point of
/// control, or a run of imbalances.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Untested {
    /// The bar that left it, by its place on the chart.
    pub from: usize,
    /// The first to trade back into it, where one has.
    pub to: Option<usize>,
    /// The prices it covers.
    pub low: f64,
    pub high: f64,
    /// Whether the run was bought or sold: none for a point of control.
    pub bought: Option<bool>,
}

impl Untested {
    /// Whether a bar that went from `low` to `high` traded in it: it has a cell in one of its rows.
    fn met(&self, low: f64, high: f64) -> bool {
        // A hair in, so a high that is just the row under it is not in the row.
        let hair = (self.high - self.low) * 1e-6;
        low < self.high - hair && high >= self.low - hair
    }
}

/// The levels of every bar held, carried on until price was back. Kept between
/// frames: a drag draws hundreds, and only a bar closed or changed, the rows or
/// the options make them anew — and of those a bar closed reads itself alone.
#[derive(Default)]
pub struct Naked {
    /// What `left` was read with.
    step: f64,
    options: Options,
    /// How many of the footprint's bars it was read from.
    read: usize,
    /// What each bar left: its time, and the level, its place on the chart still to come.
    left: Vec<(i64, Untested)>,
    /// How many candles were gone through, and the newest one's time.
    seen: (usize, i64),
    pub levels: Vec<Untested>,
}

impl Naked {
    /// The footprint's bars from the `same`th on are others now.
    pub fn keep(&mut self, same: usize, bars: &[Bar]) {
        if same < self.read {
            self.read = same;
            let since = same.checked_sub(1).map_or(i64::MIN, |i| bars[i].time);
            self.left.retain(|(time, _)| *time <= since);
            self.stale();
        }
    }

    /// Candles from before may be others now, though as many: go through them again.
    pub fn stale(&mut self) {
        self.seen = (0, 0);
    }

    /// The levels as they stand once every one of `candles`, all closed, has traded.
    pub fn update(&mut self, bars: &[Bar], candles: &[Candle], options: Options, step: f64) {
        if self.step != step || self.options != options {
            *self = Self { step, options, ..Self::default() };
        }
        let seen = (candles.len(), candles.last().map_or(0, |c| c.open_time));
        if step <= 0.0 || self.seen == seen && bars.get(self.read).is_none_or(|bar| bar.time > seen.1) {
            return;
        }
        self.seen = seen;
        // A bar still trading has left nothing yet.
        while let Some(bar) = bars.get(self.read).filter(|bar| bar.time <= seen.1) {
            self.read += 1;
            let levels = grouped(bar, step).levels;
            let mut leave = |from: usize, to: usize, bought| self.left.push((bar.time, Untested { from: 0, to: None, low: levels[from].0, high: levels[to].0 + step, bought }));
            if options.naked_stacks {
                let flags = imbalances(&levels, step, loudest(options.mode, &levels), &options);
                for side in 0..2 {
                    for (from, to) in stacked(&flags, side, options.stack) {
                        leave(from, to, Some(side == 0));
                    }
                }
            }
            if let Some(at) = busiest(&levels).filter(|_| options.naked_poc) {
                leave(at, at, None);
            }
        }
        self.levels.clear();
        let Some(first) = self.left.first().map(|l| l.0) else { return };
        let mut open: Vec<Untested> = Vec::new();
        let mut next = 0;
        for (i, c) in candles.iter().enumerate().skip(candles.partition_point(|c| c.open_time < first)) {
            open.retain(|level| {
                let met = level.met(c.low, c.high);
                // Back in the very next bar, it was never left.
                if met && i > level.from + 1 {
                    self.levels.push(Untested { to: Some(i), ..*level });
                }
                !met
            });
            while let Some((time, level)) = self.left.get(next).filter(|l| l.0 <= c.open_time) {
                if *time == c.open_time {
                    open.push(Untested { from: i, ..*level });
                }
                next += 1;
            }
        }
        self.levels.extend(open);
    }
}

/// Untested levels, each from its bar to the one that traded back into it, or to
/// the edge while none has: a line at a point of control, a band over a run of
/// imbalances. `live` is the bar still trading, its place and its low and high.
/// The edge is where the `profile` of every bar starts, with one drawn: a line
/// through its rows would strike out their figures.
pub fn paint_naked(f: &mut Frame, view: &View<'_>, levels: &[Untested], live: Option<(usize, f64, f64)>, profile: bool) {
    let t = view.theme;
    let edge = view.plot.right() - if profile { view.plot.w * PROFILE_SHARE } else { 0.0 };
    // Half of what a slot leaves free either side: from a bar's edge to the next one's.
    let half = slot(0.0, view.bar_spacing, false).width / 2.0;
    for level in levels {
        let from = ((view.x)(level.from as f64) + half).max(view.plot.x);
        let to = level.to.or(live.filter(|(i, low, high)| *i > level.from && level.met(*low, *high)).map(|l| l.0));
        if to == Some(level.from + 1) {
            continue;
        }
        let end = to.map_or(edge, |i| (view.x)(i as f64) - half).min(edge);
        let (a, b) = ((view.y)(level.high), (view.y)(level.low));
        let (top, bottom) = (a.min(b), a.max(b));
        if end <= from || bottom < view.plot.y || top > view.plot.bottom() {
            continue;
        }
        // One price has been back to is history: fainter than one still waiting.
        let shade = |open: u8| if to.is_some() { open / 2 } else { open };
        match level.bought {
            None => f.hline(from, end, (top + bottom) / 2.0, 1.0, t.text.with_alpha(shade(170))),
            Some(bought) => f.rect(from, top, end - from, bottom - top, (if bought { t.study_up } else { t.study_down }).with_alpha(shade(60))),
        }
    }
}

/// How tall one level stands on screen, measured at the price it sits at.
fn row_height(view: &View<'_>, price: f64, step: f64) -> f32 {
    ((view.y)(price) - (view.y)(price + step)).abs().max(MIN_ROW)
}

/// The gap between levels, which is the market's own step wherever two levels
/// are neighbours — a bar that traded at four prices in a row says so itself.
pub(crate) fn level_step(bar: &Bar) -> f64 {
    let mut step = f64::MAX;
    for pair in bar.levels.windows(2) {
        let gap = pair[1].0 - pair[0].0;
        if gap > 0.0 && gap < step {
            step = gap;
        }
    }
    if step == f64::MAX {
        1.0
    } else {
        step
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bar() -> Bar {
        Bar { time: 0, levels: vec![(100.0, 1.0, 4.0), (101.0, 2.0, 1.0), (102.0, 8.0, 0.5)], ..Default::default() }
    }

    #[test]
    fn a_number_is_short_enough_for_the_cell_it_sits_in() {
        // Three figures, whatever the size: 1,240 is 1.24K, not a bare 1K.
        assert_eq!(short(1_240.0), "1.24K");
        assert_eq!(short(12_400.0), "12.4K");
        assert_eq!(short(124_000.0), "124K");
        assert_eq!(short(1_240_000.0), "1.24M");
        assert_eq!(short(999.6), "1.00K", "rounding up into the next unit writes it in that unit");
        assert_eq!(short(142.0), "142");
        assert_eq!(short(14.2), "14.2");
        assert_eq!(short(4.25), "4.25");
        assert_eq!(short(0.37), "0.37");
        assert_eq!(short(0.004), "0.004", "a few thousandths of a coin still says something");
        assert_eq!(short(0.0004), "0");
        assert_eq!(short(-3.0), "-3.00", "a delta that lost its minus would say the opposite");
        assert_eq!(signed_in(3.0, 3), "+3.00");
        assert_eq!(figures(4_420_000.0, 2), "4.4M", "two figures where three do not fit");
        assert_eq!(figures(26_700_000.0, 2), "27M");
        assert_eq!(figures(763_000.0, 2), "763K", "a whole number keeps its figures");
        assert_eq!(signed_in(-2.5, 2), "-2.5", "tight, a fall keeps its minus");
        assert_eq!(signed_in(2.5, 2), "2.5", "and a rise drops its plus");
        assert_eq!(signed_in(-4_420_000.0, 1), "-4M", "one figure as the last resort");
    }

    #[test]
    fn the_step_between_levels_is_the_market_s_own() {
        assert!((level_step(&bar()) - 1.0).abs() < f64::EPSILON);
        assert!((level_step(&Bar { time: 0, levels: vec![(100.0, 1.0, 1.0), (100.5, 1.0, 1.0)], ..Default::default() }) - 0.5).abs() < f64::EPSILON);
        assert!((level_step(&Bar { time: 0, levels: vec![(100.0, 1.0, 1.0)], ..Default::default() }) - 1.0).abs() < f64::EPSILON, "one level alone has no gap to measure");
    }

    /// A cell is as tall as its own level is on screen — never as tall as the
    /// chart. Measuring the step from price zero said otherwise on a scale
    /// where zero is nowhere near, and painted a bar over the whole plot.
    #[test]
    fn a_cell_is_as_tall_as_its_level_even_where_zero_is_nowhere_near() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let mut f = Frame::default();
        f.begin(400.0, 300.0, 1.0, theme.background);
        let x = |l: f64| 200.0 + l as f32;
        // A logarithmic scale over prices around 84,000, as a chart of BTC has.
        let y = |p: f64| 300.0 - ((p.ln() - 84_000f64.ln()) * 100_000.0) as f32;
        let bar = Bar { time: 0, levels: vec![(84_000.0, 1.0, 2.0), (84_001.0, 3.0, 1.0), (84_002.0, 2.0, 2.0)], ..Default::default() };
        let view = View { dpr: 1.0, plot, bar_spacing: 30.0, table: 0.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
        paint(&mut f, &view, &[(0.0, &bar)], Options { mode: Mode::Split, value_area: false, stats: 0, profile: false, ..Options::default() }, 1.0);
        // A dollar at 84,000 is about a pixel on this scale, so every vertex
        // sits within a few pixels of the levels — not spread over the plot.
        let ys: Vec<f32> = f.positions.chunks_exact(2).map(|p| p[1]).collect();
        let (top, bottom) = (ys.iter().copied().fold(f32::MAX, f32::min), ys.iter().copied().fold(f32::MIN, f32::max));
        assert!(bottom - top < 20.0, "the column stands where its levels are, not over the whole chart: {top} to {bottom}");
    }

    #[test]
    fn a_minute_that_traded_at_one_price_is_still_drawn() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let mut f = Frame::default();
        f.begin(400.0, 300.0, 1.0, theme.background);
        let x = |l: f64| 200.0 + l as f32;
        let y = |p: f64| 300.0 - (p as f32 - 99.0) * 100.0;
        let view = View { dpr: 1.0, plot, bar_spacing: 30.0, table: 0.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
        // One row, because the grid the screen shares is coarser than the
        // minute's own range. It is still a minute that traded.
        let bar = Bar { time: 0, levels: vec![(100.0, 2.0, 1.0)], ..Default::default() };
        paint(&mut f, &view, &[(0.0, &bar)], Options { mode: Mode::Split, value_area: false, stats: 0, profile: false, ..Options::default() }, 1.0);
        assert!(f.vertex_count() > 0, "a hole where there was trade is worse than a coarse row");
    }

    #[test]
    fn a_number_takes_the_colour_that_reads_over_its_own_cell() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let mut f = Frame::default();
        f.begin(400.0, 300.0, 1.0, theme.background);
        let x = |l: f64| 200.0 + l as f32;
        let y = |p: f64| 300.0 - (p as f32 - 99.0) * 100.0;
        let view = View { dpr: 1.0, plot, bar_spacing: 80.0, table: 0.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
        // One level traded a hundred coins, the next a fiftieth of that.
        let bar = Bar { time: 0, levels: vec![(100.0, 100.0, 0.02), (101.0, 0.02, 0.02)], ..Default::default() };
        paint(&mut f, &view, &[(0.0, &bar)], Options { mode: Mode::Split, value_area: false, stats: 0, profile: false, ..Options::default() }, 1.0);
        let colour_of = |text: &str| f.texts.iter().find(|t| t.text == text).map(|t| t.color);
        let black = Color::hex(0x0f0f0f);
        let white = Color::hex(0xf2f5f2);
        assert_eq!(colour_of("100"), Some(black), "over a filled cell, black reads");
        assert_eq!(colour_of("0.02"), Some(white), "over a faint one, white does — never a grey that reads over neither");
    }

    #[test]
    fn the_value_area_grows_from_the_busiest_level_outwards() {
        // A hundred coins: 3, 25, 50, 15, 7. The busiest row holds fifty, and
        // the seventy is reached by taking the busier neighbour, beneath it.
        let levels = vec![(100.0, 2.0, 1.0), (101.0, 13.0, 12.0), (102.0, 25.0, 25.0), (103.0, 8.0, 7.0), (104.0, 4.0, 3.0)];
        assert_eq!(value_area(&levels), Some((1, 2)), "the point of control and the busier side of it");
        assert_eq!(value_area(&[(100.0, 1.0, 1.0)]), Some((0, 0)), "one level is its own value area");
        assert_eq!(value_area(&[(100.0, 0.0, 0.0)]), None, "a bar that traded nothing has none");
    }

    #[test]
    fn three_imbalances_in_a_row_are_a_run_and_two_are_not() {
        let runs = |bought: &[bool], least: usize| stacked(&bought.iter().map(|on| [*on, false]).collect::<Vec<_>>(), 0, least);
        assert_eq!(runs(&[false, true, true, true, false], STACKED), vec![(1, 3)]);
        assert_eq!(runs(&[true, true, false, true, true], STACKED), vec![], "two is not a stack");
        assert_eq!(runs(&[true, true, false, true, true], 2), vec![(0, 1), (3, 4)], "unless the reader says it is");
        assert_eq!(runs(&[true, true, true, true], STACKED), vec![(0, 3)], "and a run to the end is still a run");
        assert_eq!(runs(&[], STACKED), vec![]);
        assert_eq!(stacked(&[[true, false]; 3], 1, 3), vec![], "the other side's are its own");
    }

    #[test]
    fn a_side_that_took_far_more_than_the_diagonal_is_an_imbalance() {
        let imbalanced = |buy, sell, below_sell, above_buy, loudest: f64| {
            let [bought, sold] = super::imbalanced(buy, sell, below_sell, above_buy, IMBALANCE, loudest * IMBALANCE_FLOOR);
            (bought, sold)
        };
        // Ten bought against one sold a level beneath: the buyers were paying up.
        assert_eq!(imbalanced(10.0, 1.0, 1.0, 1.0, 10.0), (true, false));
        // The same on the other side of the book.
        assert_eq!(imbalanced(1.0, 10.0, 1.0, 1.0, 10.0), (false, true));
        // Evenly matched, whichever way it is read.
        assert_eq!(imbalanced(1.0, 1.0, 1.0, 1.0, 10.0), (false, false));
        // A tenth of a coin against a hundredth is ten times as much and still
        // nothing at all, on a bar that traded ten.
        assert_eq!(imbalanced(0.1, 0.0, 0.01, 0.0, 10.0), (false, false));
        // Nothing on the diagonal at all, and a side worth noticing: an
        // imbalance, since the other side was not there to take it.
        assert_eq!(imbalanced(5.0, 0.0, 0.0, 0.0, 10.0), (true, false));
    }

    #[test]
    fn a_quiet_bar_is_as_legible_as_the_busy_one_beside_it() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let mut f = Frame::default();
        f.begin(400.0, 300.0, 1.0, theme.background);
        let x = |l: f64| 100.0 + l as f32 * 100.0;
        let y = |p: f64| 300.0 - (p as f32 - 99.0) * 100.0;
        let view = View { dpr: 1.0, plot, bar_spacing: 60.0, table: 0.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
        // One bar trades in hundreds, the next in tenths.
        let busy = Bar { time: 0, levels: vec![(100.0, 400.0, 100.0), (101.0, 50.0, 200.0)], ..Default::default() };
        let quiet = Bar { time: 60_000, levels: vec![(100.0, 0.4, 0.1), (101.0, 0.05, 0.2)], ..Default::default() };
        paint(&mut f, &view, &[(0.0, &busy), (1.0, &quiet)], Options { mode: Mode::Split, value_area: false, stats: 0, profile: false, ..Options::default() }, 1.0);
        // The strongest cell of each bar carries the same weight on screen.
        let alphas: Vec<u8> = f.colors.iter().map(|c| c[3]).collect();
        let strongest = *alphas.iter().max().unwrap();
        let faintest = *alphas.iter().min().unwrap();
        assert!(strongest > 240, "the loudest level of a bar is filled: {strongest}");
        assert!(faintest >= 55, "and the quietest is still visible, not a wash: {faintest}");
        assert_eq!(alphas.iter().filter(|a| **a > 240).count() % 6, 0, "each bar has its own loudest, filled the same");
    }

    #[test]
    fn each_mode_writes_what_it_is_about() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let wrote = |mode: Mode| {
            let mut f = Frame::default();
            f.begin(400.0, 300.0, 1.0, theme.background);
            let x = |l: f64| 200.0 + l as f32;
            let y = |p: f64| 300.0 - (p as f32 - 99.0) * 100.0;
            let view = View { dpr: 1.0, plot, bar_spacing: 80.0, table: 0.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
            paint(&mut f, &view, &[(0.0, &bar())], Options { mode, value_area: false, stats: 0, profile: false, ..Options::default() }, 1.0);
            f.texts.iter().map(|t| t.text.clone()).collect::<Vec<_>>()
        };
        // The lowest level was 1 bought against 4 sold.
        assert!(wrote(Mode::Split).contains(&"4.00".to_string()) && wrote(Mode::Split).contains(&"1.00".to_string()), "both sides of it");
        assert!(wrote(Mode::Delta).contains(&"-3.00".to_string()), "the difference, and which way it went");
        assert!(wrote(Mode::Total).contains(&"5.00".to_string()), "everything that traded there");
        assert!(wrote(Mode::Cluster).contains(&"5.00".to_string()), "and beside its bar, the same");
    }

    #[test]
    fn bid_ask_writes_both_sides_on_one_cell_coloured_by_its_delta() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let mut f = Frame::default();
        f.begin(400.0, 300.0, 1.0, theme.background);
        let x = |l: f64| 200.0 + l as f32;
        let y = |p: f64| 300.0 - (p as f32 - 99.0) * 100.0;
        let view = View { dpr: 1.0, plot, bar_spacing: 90.0, table: 0.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
        paint(&mut f, &view, &[(0.0, &bar())], Options { mode: Mode::BidAsk, value_area: false, stats: 0, profile: false, ..Options::default() }, 1.0);
        let wrote: Vec<String> = f.texts.iter().map(|t| t.text.clone()).collect();
        // The lowest level: 4 sold, 1 bought; written in that order, left to right.
        let sold = f.texts.iter().find(|t| t.text == "4.00").expect("what was sold");
        let bought = f.texts.iter().find(|t| t.text == "1.00").expect("what was bought");
        assert!(sold.x < bought.x, "sold on the left, bought on the right: {wrote:?}");
        assert_eq!(Mode::parse("bidask"), Mode::BidAsk);
        assert_eq!(Mode::parse(""), Mode::BidAsk, "the default, as footprints are read");
    }

    #[test]
    fn narrow_columns_still_carry_numbers_where_they_fit() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let mut f = Frame::default();
        f.begin(400.0, 300.0, 1.0, theme.background);
        let x = |l: f64| 200.0 + l as f32 * 30.0;
        let y = |p: f64| 300.0 - (p as f32 - 99.0) * 12.0;
        // Thirty pixels apart: no candle and no outlines, but room for a figure.
        let view = View { dpr: 1.0, plot, bar_spacing: 30.0, table: 0.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
        assert!(compact(30.0));
        let busy = Bar { time: 0, levels: vec![(100.0, 27_000_000.0, 4_000_000.0), (101.0, 1_000_000.0, 8_000_000.0)], ..Default::default() };
        paint(&mut f, &view, &[(0.0, &busy)], Options { mode: Mode::BidAsk, value_area: true, stats: 0, profile: false, ..Options::default() }, 1.0);
        assert!(!f.texts.is_empty(), "small numbers rather than none");
        assert!(f.texts.iter().all(|t| t.size >= SMALLEST_NUMBER), "never smaller than can be read");
    }

    #[test]
    fn a_table_row_shows_every_bar_s_figure_or_none() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let mut f = Frame::default();
        f.begin(400.0, 300.0, 1.0, theme.background);
        let x = |l: f64| 200.0 + l as f32 * 14.0;
        let y = |p: f64| 300.0 - (p as f32 - 99.0) * 6.0;
        let view = View { dpr: 1.0, plot, bar_spacing: 14.0, table: 130.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
        // One bar whose figures are short and one whose figures are long.
        let short_bar = Bar { time: 0, levels: vec![(100.0, 1.0, 1.0)], ..Default::default() };
        let long_bar = Bar { time: 1, levels: vec![(100.0, 4_420_000.0, 1_130_000.0)], max_delta: 3_290_000.0, min_delta: -1_170_000.0 };
        paint(&mut f, &view, &[(0.0, &short_bar), (1.0, &long_bar)], Options { mode: Mode::Delta, value_area: false, stats: ALL_ROWS, profile: false, ..Options::default() }, 1.0);
        for name in TABLE_ROWS {
            let row_y = f.texts.iter().find(|t| t.text == name).map(|t| t.y);
            let Some(row_y) = row_y else { continue };
            let count = f.texts.iter().filter(|t| (t.y - row_y).abs() < 0.5 && t.text != name).count();
            assert!(count == 0 || count == 2, "{name}: {count} of 2 figures written");
        }
    }

    #[test]
    fn zoomed_out_a_column_is_colour_alone_on_finer_rows() {
        assert!(!compact(READABLE_SPACING as f32) && compact(8.0));
        assert!((row_target(READABLE_SPACING as f32) - READABLE_ROW).abs() < f32::EPSILON);
        let narrow = row_target(8.0);
        assert!((COMPACT_ROW..READABLE_ROW).contains(&narrow), "about as tall as the column is wide: {narrow}");
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        for mode in [Mode::BidAsk, Mode::Split, Mode::Cluster, Mode::Delta] {
            let mut f = Frame::default();
            f.begin(400.0, 300.0, 1.0, theme.background);
            let x = |l: f64| 200.0 + l as f32 * 8.0;
            let y = |p: f64| 300.0 - (p as f32 - 99.0) * 6.0;
            let view = View { dpr: 1.0, plot, bar_spacing: 8.0, table: 0.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
            let busy = Bar { time: 0, levels: (0..20).map(|i| (100.0 + f64::from(i), if i % 3 == 0 { 30.0 } else { 1.0 }, 2.0)).collect(), ..Default::default() };
            paint(&mut f, &view, &[(0.0, &busy)], Options { mode, value_area: true, stats: 0, profile: false, ..Options::default() }, 1.0);
            assert!(f.texts.is_empty(), "{mode:?}: no numbers on a few pixels");
            // A cell is two triangles, two for Split's halves; an outline would add four thin rectangles more.
            let cells = if mode == Mode::Split { 2 } else { 1 };
            assert_eq!(f.colors.len(), busy.levels.len() * 6 * cells, "{mode:?}: its own cells, every outline dropped");
        }
    }

    #[test]
    fn the_profile_writes_what_traded_at_each_price_on_screen() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let mut f = Frame::default();
        f.begin(400.0, 300.0, 1.0, theme.background);
        let x = |l: f64| 100.0 + l as f32 * 80.0;
        // Seventy pixels to the price, so all three rows are on screen.
        let y = |p: f64| 300.0 - (p as f32 - 99.0) * 70.0;
        let view = View { dpr: 1.0, plot, bar_spacing: 80.0, table: 0.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
        let (one, two) = (bar(), bar());
        paint(&mut f, &view, &[(0.0, &one), (1.0, &two)], Options { mode: Mode::Delta, value_area: false, stats: 0, profile: true, ..Options::default() }, 1.0);
        // Both bars summed: 10, 6 and 17 by price, against the right edge.
        for total in [10.0, 6.0, 17.0] {
            let text = short(total);
            assert!(f.texts.iter().any(|t| t.text == text && t.x > plot.right() - plot.w * PROFILE_SHARE), "{text} by the edge");
        }
    }

    #[test]
    fn a_cluster_number_sits_wholly_on_its_bar_or_wholly_past_it() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let mut f = Frame::default();
        f.begin(400.0, 300.0, 1.0, theme.background);
        let x = |l: f64| 200.0 + l as f32;
        let y = |p: f64| 300.0 - (p as f32 - 99.0) * 100.0;
        let view = View { dpr: 1.0, plot, bar_spacing: 80.0, table: 0.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
        paint(&mut f, &view, &[(0.0, &bar())], Options { mode: Mode::Cluster, value_area: false, stats: 0, profile: false, ..Options::default() }, 1.0);
        let s = slot(200.0, 80.0, false);
        let loudest = bar().levels.iter().map(|(_, b, s)| b + s).fold(0.0_f64, f64::max);
        for (_, buy, sell) in &bar().levels {
            let text = short(buy + sell);
            let written = f.texts.iter().find(|t| t.text == text).expect("every level writes its volume");
            let end = s.cells + s.cells_width * ((buy + sell) / loudest) as f32;
            let width = text.chars().count() as f32 * 6.0 / theme.font_px * written.size;
            let on = written.x + width <= end + 0.5;
            let past = written.x >= end;
            assert!(on || past, "{text} straddles the end of its bar: x {} width {width} end {end}", written.x);
        }
    }

    #[test]
    fn a_wide_bar_carries_its_numbers_and_a_narrow_one_only_its_cells() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let paint_at = |spacing: f32| {
            let mut f = Frame::default();
            f.begin(400.0, 300.0, 1.0, theme.background);
            let x = |l: f64| 200.0 + l as f32;
            // A hundred pixels to the price, so the rows are tall.
            let y = |p: f64| 300.0 - (p as f32 - 99.0) * 100.0;
            let view = View { dpr: 1.0, plot, bar_spacing: spacing, table: 0.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
            paint(&mut f, &view, &[(0.0, &bar())], Options { mode: Mode::Split, value_area: false, stats: 0, profile: false, ..Options::default() }, 1.0);
            f
        };
        let wide = paint_at(80.0);
        assert!(wide.texts.iter().any(|t| t.text == "8.00"), "the loudest level writes what it was");
        assert!(wide.texts.len() >= 6, "both sides of every level: {:?}", wide.texts.len());

        let narrow = paint_at(6.0);
        assert!(narrow.texts.is_empty(), "no room for numbers, so none are drawn");
        assert!(narrow.vertex_count() > 0, "the cells are still there");
    }

    #[test]
    fn rows_join_onto_round_steps_and_keep_every_coin() {
        let bar = Bar { time: 0, levels: vec![(100.0, 1.0, 2.0), (101.0, 3.0, 0.5), (102.0, 0.25, 4.0), (103.0, 1.0, 1.0)], max_delta: 2.0, min_delta: -3.0 };
        let joined = grouped(&bar, 2.0);
        assert_eq!(joined.levels, vec![(100.0, 4.0, 2.5), (102.0, 1.25, 5.0)]);
        assert_eq!((joined.max_delta, joined.min_delta), (2.0, -3.0), "the bar's own figures go with it");
    }

    #[test]
    fn fitted_rows_are_the_finest_round_grouping_that_reads() {
        let near = |a: f64, b: f64| (a - b).abs() < 1e-9;
        // Ten pixels to the dollar: one dollar is ten, two are twenty.
        let y = |p: f64| 1000.0 - p as f32 * 10.0;
        assert!(near(row_step(&y, 100.0, 1.0, true, READABLE_ROW), 2.0));
        assert!(near(row_step(&y, 100.0, 0.1, true, READABLE_ROW), 2.0), "from a finer grid, the same round step");
        // Half a pixel to the dollar: fifty a row.
        let y = |p: f64| 1000.0 - p as f32 * 0.5;
        assert!(near(row_step(&y, 100.0, 1.0, true, READABLE_ROW), 50.0));
        // Two thirds of a pixel: twenty is thirteen pixels, twenty-five is the row.
        let y = |p: f64| 1000.0 - p as f32 * 0.65;
        assert!(near(row_step(&y, 100.0, 1.0, true, READABLE_ROW), 25.0));
        // Never two and a half steps: a row is whole levels.
        let y = |p: f64| 1000.0 - p as f32 * 7.0;
        assert!(near(row_step(&y, 100.0, 1.0, true, READABLE_ROW), 5.0));
        assert!(near(row_step(&y, 100.0, 1.0, false, READABLE_ROW), 1.0), "set by the reader, the grid stands");
    }

    #[test]
    fn a_wide_slot_has_a_thin_candle_at_its_left_and_the_cells_beside_it() {
        let wide = slot(100.0, 80.0, false);
        assert!(wide.candle_width >= 3.0 && wide.candle < wide.cells, "the candle first: {wide:?}");
        assert!(wide.cells + wide.cells_width <= wide.left + wide.width + 0.01, "the cells within the slot: {wide:?}");
        for centred in [false, true] {
            let narrow = slot(100.0, 10.0, centred);
            assert_eq!(narrow.candle_width, 0.0, "too narrow for both, the cells take it all");
            assert_eq!((narrow.cells, narrow.cells_width, narrow.gap), (narrow.left, narrow.width, 0.0));
        }
        let middle = slot(100.0, 80.0, true);
        assert_eq!(middle.candle, 100.0, "or the candle stands where the bar does, the cells either side of it");
        assert_eq!((middle.cells, middle.cells_width), (middle.left, middle.width));
        assert!(middle.gap > middle.candle_width, "clear of both: {middle:?}");
    }

    /// Every rectangle a frame holds: left, top, right, bottom.
    fn rects(f: &Frame) -> Vec<[f32; 4]> {
        let corners: Vec<&[f32]> = f.positions.chunks_exact(2).collect();
        corners.chunks_exact(6).map(|six| six.iter().fold([f32::MAX, f32::MAX, f32::MIN, f32::MIN], |r, p| [r[0].min(p[0]), r[1].min(p[1]), r[2].max(p[0]), r[3].max(p[1])])).collect()
    }

    #[test]
    fn with_the_candle_in_the_middle_nothing_is_drawn_over_it() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let x = |l: f64| 200.0 + l as f32;
        let y = |p: f64| 300.0 - (p as f32 - 99.0) * 60.0;
        for (mode, spacing) in [(Mode::BidAsk, 90.0), (Mode::BidAsk, 45.0), (Mode::Split, 90.0), (Mode::Sides, 90.0), (Mode::Sides, 60.0), (Mode::DeltaVolume, 90.0)] {
            let view = View { dpr: 1.0, plot, bar_spacing: spacing, table: 0.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
            let mut f = Frame::default();
            f.begin(400.0, 300.0, 1.0, theme.background);
            // No imbalance to ring, and a value area off: the cells and their figures alone, but for the point of control's ring.
            paint(&mut f, &view, &[(0.0, &bar())], Options { mode, centre: true, ratio: 0.0, value_area: false, stats: 0, profile: false, ..Options::default() }, 1.0);
            let s = slot(200.0, spacing, true);
            let (from, to) = (200.0 - s.candle_width / 2.0, 200.0 + s.candle_width / 2.0);
            let over = rects(&f).into_iter().filter(|r| r[0] < to && r[2] > from && r[3] - r[1] > 1.5).count();
            assert_eq!(over, 0, "{mode:?} at {spacing}: a cell under the candle");
            for text in &f.texts {
                let w = text.text.chars().count() as f32 * 0.6 * text.size;
                let left = text.x - match text.align { Align::Left => 0.0, Align::Center => w / 2.0, Align::Right => w };
                assert!(left >= to || left + w <= from, "{mode:?} at {spacing}: {} written over the candle", text.text);
            }
            assert!(!f.texts.is_empty(), "{mode:?} at {spacing}: its figures are written");
        }
        // One cell a level has no two sides to stand between.
        for mode in [Mode::Delta, Mode::Total, Mode::Cluster, Mode::Ladder] {
            assert!(!Options { mode, centre: true, ..Options::default() }.centred(), "{mode:?}");
        }
        assert!(Options { mode: Mode::parse("sides"), ..Options::default() }.centred(), "and a bar a side always has");
    }

    #[test]
    fn the_boxes_round_a_bar_are_each_the_reader_s_to_leave_out() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let x = |l: f64| 200.0 + l as f32;
        let y = |p: f64| 300.0 - (p as f32 - 99.0) * 60.0;
        let view = View { dpr: 1.0, plot, bar_spacing: 90.0, table: 0.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
        let drawn = |value_area: bool, poc: bool| {
            let mut f = Frame::default();
            f.begin(400.0, 300.0, 1.0, theme.background);
            paint(&mut f, &view, &[(0.0, &bar())], Options { value_area, poc, stats: 0, profile: false, ..Options::default() }, 1.0);
            rects(&f).len()
        };
        let none = drawn(false, false);
        assert_eq!([drawn(true, false), drawn(false, true), drawn(true, true)], [none + 4, none + 4, none + 8], "four edges each, and none left behind");
    }

    #[test]
    fn a_stack_is_marked_against_what_it_marks() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let x = |l: f64| 200.0 + l as f32;
        let y = |p: f64| 300.0 - (p as f32 - 99.0) * 60.0;
        let view = View { dpr: 1.0, plot, bar_spacing: 90.0, table: 0.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
        let s = slot(200.0, 90.0, true);
        // Three rows of nothing but the one side: a stack, two pixels wide and as tall as the three.
        for (buy, sell) in [(5.0, 0.0), (0.0, 5.0)] {
            let bar = Bar { time: 0, levels: vec![(100.0, buy, sell), (101.0, buy, sell), (102.0, buy, sell)], ..Default::default() };
            let mark = |mode: Mode| {
                let mut f = Frame::default();
                f.begin(400.0, 300.0, 1.0, theme.background);
                paint(&mut f, &view, &[(0.0, &bar)], Options { mode, centre: true, value_area: false, stats: 0, profile: false, ..Options::default() }, 1.0);
                rects(&f).into_iter().find(|r| (r[2] - r[0] - 2.0).abs() < 0.01 && r[3] - r[1] > 170.0).expect("a mark")
            };
            let (beside, foot) = (mark(Mode::BidAsk), mark(Mode::Sides));
            if buy > 0.0 {
                assert!(beside[0] >= s.cells + s.cells_width, "past cells that fill the slot: {beside:?}");
                assert!((foot[0] - (200.0 + s.gap / 2.0)).abs() < 0.01, "where the bars start, by the candle: {foot:?}");
            } else {
                assert!(beside[2] <= s.cells, "past cells that fill the slot: {beside:?}");
                assert!((foot[2] - (200.0 - s.gap / 2.0)).abs() < 0.01, "where the bars start, by the candle: {foot:?}");
            }
        }
    }

    #[test]
    fn a_delta_stands_beside_the_volume_it_was_won_in() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let x = |l: f64| 200.0 + l as f32;
        let y = |p: f64| 300.0 - (p as f32 - 99.0) * 60.0;
        // Both a delta of three bought: out of three, and out of twenty-seven. The last is even.
        let bar = Bar { time: 0, levels: vec![(100.0, 3.0, 0.0), (101.0, 15.0, 12.0), (102.0, 0.0, 6.0), (103.0, 2.0, 2.0)], ..Default::default() };
        for centre in [false, true] {
            let view = View { dpr: 1.0, plot, bar_spacing: 90.0, table: 0.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
            let options = Options { mode: Mode::parse("deltavolume"), centre, ratio: 0.0, poc: false, value_area: false, stats: 0, profile: false, ..Options::default() };
            let mut f = Frame::default();
            f.begin(400.0, 300.0, 1.0, theme.background);
            paint(&mut f, &view, &[(0.0, &bar)], options, 1.0);
            let s = slot(200.0, 90.0, centre);
            let half = (s.cells_width - s.gap) / 2.0;
            let (split, right) = (s.cells + half, s.cells + half + s.gap);
            let row = |k: usize| {
                let mut on: Vec<_> = f.texts.iter().filter(|t| (t.y - (300.0 - (k as f32 + 1.0) * 60.0 - 30.0)).abs() < 1.5).collect();
                on.sort_by(|a, b| a.x.total_cmp(&b.x));
                on.iter().map(|t| t.text.as_str()).collect::<Vec<_>>()
            };
            assert_eq!([row(0), row(1), row(2), row(3)], [["+3.00", "3.00"], ["+3.00", "27.0"], ["-6.00", "6.00"], ["0", "4.00"]], "the delta, then the volume; centre {centre}");
            assert!(f.texts.windows(2).all(|t| t[0].size == t[1].size), "at one size, down the column");
            let cells: Vec<[f32; 4]> = rects(&f).into_iter().filter(|r| r[3] - r[1] > 40.0 && r[2] - r[0] > 1.5).collect();
            let (deltas, volumes): (Vec<[f32; 4]>, Vec<[f32; 4]>) = cells.into_iter().partition(|r| r[0] < split - 0.01);
            assert!(deltas.len() == 4 && deltas.iter().all(|r| (r[0] - s.cells).abs() < 0.01 && (r[2] - split).abs() < 0.01), "a whole cell for each delta: {deltas:?}");
            let mut long: Vec<f32> = volumes.iter().map(|r| (r[2] - r[0]) / half).collect();
            long.sort_by(f32::total_cmp);
            assert!(volumes.iter().all(|r| (r[0] - right).abs() < 0.01), "each volume out from the middle: {volumes:?}");
            assert!(long.iter().zip([3.0 / 27.0, 4.0 / 27.0, 6.0 / 27.0, 1.0]).all(|(a, b)| (a - b).abs() < 0.01), "as long as it traded: {long:?}");
            // Three times over is ringed, on the delta alone.
            let mut ringed = Frame::default();
            ringed.begin(400.0, 300.0, 1.0, theme.background);
            paint(&mut ringed, &view, &[(0.0, &bar)], Options { ratio: 3.0, stack: 9, ..options }, 1.0);
            let rings: Vec<[f32; 4]> = rects(&ringed).into_iter().skip(rects(&f).len()).collect();
            assert!(rings.iter().all(|r| r[2] <= split + 1.0), "never round the volume: {rings:?}");
            // Where three places would be tiny, two and larger.
            let near = View { bar_spacing: 64.0, ..view };
            let mut f = Frame::default();
            f.begin(400.0, 300.0, 1.0, theme.background);
            paint(&mut f, &near, &[(0.0, &bar)], options, 1.0);
            assert!(f.texts.iter().any(|t| t.text == "-6.0") && f.texts.iter().all(|t| t.size >= EASY_NUMBER), "{:?}", f.texts.iter().map(|t| (&t.text, t.size)).collect::<Vec<_>>());
            // Too tight for both figures, neither: the colour and the length are left.
            let tight = View { bar_spacing: 30.0, ..view };
            let mut f = Frame::default();
            f.begin(400.0, 300.0, 1.0, theme.background);
            paint(&mut f, &tight, &[(0.0, &bar)], options, 1.0);
            let texts = f.texts.len();
            assert!(texts == 0 || texts == 8, "both or neither: {texts}");
        }
        // A bar in which every level was even has no delta to shade by, and is drawn all the same.
        let even = Bar { time: 0, levels: vec![(100.0, 2.0, 2.0)], ..Default::default() };
        let view = View { dpr: 1.0, plot, bar_spacing: 90.0, table: 0.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
        let mut f = Frame::default();
        f.begin(400.0, 300.0, 1.0, theme.background);
        paint(&mut f, &view, &[(0.0, &even)], Options { mode: Mode::DeltaVolume, stats: 0, profile: false, ..Options::default() }, 1.0);
        assert_eq!(f.texts.iter().map(|t| t.text.as_str()).collect::<Vec<_>>(), ["0", "4.00"]);
        assert!(rects(&f).iter().all(|r| r.iter().all(|v| v.is_finite())));
    }

    #[test]
    fn a_bar_a_side_is_as_long_as_that_side_traded() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let x = |l: f64| 200.0 + l as f32;
        let y = |p: f64| 300.0 - (p as f32 - 99.0) * 60.0;
        let view = View { dpr: 1.0, plot, bar_spacing: 90.0, table: 0.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
        let mut f = Frame::default();
        f.begin(400.0, 300.0, 1.0, theme.background);
        // Eight bought is the loudest; four sold at the foot is half of it.
        paint(&mut f, &view, &[(0.0, &bar())], Options { mode: Mode::Sides, ratio: 0.0, value_area: false, stats: 0, profile: false, ..Options::default() }, 1.0);
        let s = slot(200.0, 90.0, true);
        let half = (s.cells_width - s.gap) / 2.0;
        let bars: Vec<[f32; 4]> = rects(&f).into_iter().filter(|r| r[3] - r[1] > 40.0 && r[2] - r[0] > 1.5).collect();
        let longest = |right: bool| bars.iter().filter(|r| (r[0] > 200.0) == right).map(|r| r[2] - r[0]).fold(0.0, f32::max);
        assert!((longest(true) - half).abs() < 0.01, "the loudest fills its side: {}", longest(true));
        assert!((longest(false) - half / 2.0).abs() < 0.01, "half as much, half as long: {}", longest(false));
        assert!(bars.iter().all(|r| (r[0] - (200.0 + s.gap / 2.0)).abs() < 0.01 || (r[2] - (200.0 - s.gap / 2.0)).abs() < 0.01), "each out from the candle: {bars:?}");
        // Every figure beside the candle and at one size, however short its bar.
        assert_eq!(f.texts.len(), 6);
        assert!(f.texts.iter().all(|t| t.size == f.texts[0].size), "one size");
        assert!(f.texts.iter().all(|t| (t.x - 200.0).abs() == s.gap / 2.0 + 3.0), "one column a side: {:?}", f.texts.iter().map(|t| t.x).collect::<Vec<_>>());
    }

    #[test]
    fn the_reader_says_what_an_imbalance_is() {
        let with = |ratio, minimum| imbalances(&bar().levels, 1.0, loudest(Mode::Split, &bar().levels), &Options { ratio, minimum, ..Options::default() });
        // Sold × bought, lowest first: 4 × 1, 1 × 2, 0.5 × 8. With nothing under the foot or over the top, the one bought
        // there and the half sold there met no one: imbalances at any ratio.
        assert_eq!(with(2.5, 0.0), [[true, false], [false, false], [true, true]], "eight bought against the one sold under it");
        assert_eq!(with(2.0, 0.0), [[true, true], [false, false], [true, true]], "twice is enough for the four sold, against two bought");
        assert_eq!(with(10.0, 0.0), [[true, false], [false, false], [false, true]], "ten times is more than the eight reaches");
        assert_eq!(with(2.0, 5.0), [[false, false], [false, false], [true, false]], "a side under the least says nothing");
        assert_eq!(with(0.0, 0.0), [[false; 2]; 3], "none at all, turned off");
    }

    fn candle(i: usize, low: f64, high: f64) -> Candle {
        Candle { open_time: i as i64 * 60_000, open: low, high, low, close: high, ..Candle::default() }
    }

    #[test]
    fn a_level_is_carried_on_until_a_later_bar_trades_in_its_row() {
        // The busiest row of the first bar is 100 to 101; the third bar comes down to exactly 101, the fourth to a hair under it.
        let bars = [Bar { time: 0, levels: vec![(100.0, 9.0, 1.0), (101.0, 1.0, 1.0)], ..Default::default() }];
        let candles = [candle(0, 100.0, 102.0), candle(1, 103.0, 105.0), candle(2, 101.0, 104.0), candle(3, 100.9, 102.0), candle(4, 99.0, 103.0)];
        let options = Options { naked_poc: true, ..Options::default() };
        let read = |candles: &[Candle]| {
            let mut naked = Naked::default();
            naked.update(&bars, candles, options, 1.0);
            naked.levels
        };
        let level = Untested { from: 0, to: None, low: 100.0, high: 101.0, bought: None };
        assert_eq!(read(&candles[..3]), [level], "a low on the row's upper edge is of the row over it");
        assert_eq!(read(&candles), [Untested { to: Some(3), ..level }], "the first to trade in it ends it, and no later one");
        assert_eq!(read(&[candles[0], candles[4]]), [], "back in the very next bar, it was never left");
        assert_eq!(read(&[]), [], "and a bar still trading leaves nothing yet");
    }

    /// Kept between frames and mended a bar at a time, or worked out whole: the same levels.
    #[test]
    fn untested_levels_kept_are_the_levels_worked_out_anew() {
        let mut seed = 7u64;
        let mut random = move |n: u64| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed % n
        };
        for _ in 0..60 {
            let mut at = 200i64;
            let (mut bars, mut candles) = (Vec::new(), Vec::new());
            for i in 0..80 {
                at += random(13) as i64 - 6;
                let (low, tall) = (at, 1 + random(8) as i64);
                candles.push(candle(i, low as f64, (low + tall) as f64 - 0.5));
                // A bar in nine was never recorded.
                if random(9) > 0 {
                    let levels = (0..tall).map(|k| ((low + k) as f64, random(40) as f64, random(40) as f64)).collect();
                    bars.push(Bar { time: i as i64 * 60_000, levels, ..Default::default() });
                }
            }
            let options = Options { naked_poc: true, naked_stacks: true, ratio: 1.5, stack: 2, mode: Mode::Split, ..Options::default() };
            let mut kept = Naked::default();
            let mut held: Vec<Bar> = Vec::new();
            for closed in 40..=80 {
                // The bar still trading comes half read, then whole; now and then one from before is mended.
                let until = candles[closed - 1].open_time + 60_000;
                let mut now: Vec<Bar> = bars.iter().filter(|b| b.time <= until).cloned().collect();
                if let Some(live) = now.last_mut().filter(|b| b.time == until) {
                    live.levels.truncate(1);
                }
                if random(4) == 0 {
                    let k = random(now.len() as u64) as usize;
                    now[k].levels[0].1 += 90.0;
                }
                let same = held.iter().zip(&now).take_while(|(a, b)| a == b).count();
                kept.keep(same, &now);
                held = now;
                let step = if closed == 60 { 2.0 } else { 1.0 };
                kept.update(&held, &candles[..closed], options, step);
                let mut anew = Naked::default();
                anew.update(&held, &candles[..closed], options, step);
                assert_eq!(kept.levels, anew.levels);
                // And as said: each one's end is the first later bar to trade in its rows.
                for level in &kept.levels {
                    let first = (level.from + 1..closed).find(|i| candles[*i].low < level.high && candles[*i].high >= level.low);
                    assert_eq!(level.to, first, "{level:?}");
                }
            }
            assert!(kept.levels.iter().any(|l| l.bought.is_some()) && kept.levels.iter().any(|l| l.bought.is_none()), "both kinds to tell about");
        }
    }

    #[test]
    fn an_untested_level_reaches_the_edge_until_the_live_bar_is_back() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let x = |l: f64| 50.0 + l as f32 * 100.0;
        let y = |p: f64| 300.0 - (p as f32 - 99.0) * 60.0;
        let view = View { dpr: 1.0, plot, bar_spacing: 100.0, table: 0.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
        let level = Untested { from: 0, to: None, low: 100.0, high: 101.0, bought: None };
        let drawn = |level: Untested, live: Option<(usize, f64, f64)>| {
            let mut f = Frame::default();
            f.begin(400.0, 300.0, 1.0, theme.background);
            paint_naked(&mut f, &view, &[level], live, false);
            rects(&f).first().map(|r| (r[0], r[2]))
        };
        assert_eq!(drawn(level, None), Some((93.0, 400.0)), "from its bar's edge to the chart's");
        assert_eq!(drawn(level, Some((2, 102.0, 103.0))), Some((93.0, 400.0)), "a live bar elsewhere leaves it");
        assert_eq!(drawn(level, Some((2, 100.5, 103.0))), Some((93.0, 207.0)), "one trading in it ends it where that bar starts");
        assert_eq!(drawn(level, Some((1, 100.5, 103.0))), None, "and in the very next bar there is nothing to draw");
        let mut f = Frame::default();
        f.begin(400.0, 300.0, 1.0, theme.background);
        paint_naked(&mut f, &view, &[level], None, true);
        assert_eq!(rects(&f).first().map(|r| r[2]), Some(400.0 - 400.0 * PROFILE_SHARE), "or to where the profile of every bar starts");
        assert_eq!(drawn(Untested { from: 9, ..level }, None), None, "a bar off the right edge has none on screen");
        assert_eq!(drawn(Untested { low: 200.0, high: 201.0, ..level }, None), None, "nor has a price off the top");
    }

    #[test]
    fn the_table_under_the_bars_says_what_each_came_to() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let mut f = Frame::default();
        f.begin(400.0, 300.0, 1.0, theme.background);
        let x = |l: f64| 200.0 + l as f32;
        let y = |p: f64| 200.0 - (p as f32 - 99.0) * 40.0;
        let view = View { dpr: 1.0, plot, bar_spacing: 80.0, table: table_height(TABLE_ROW, plot.h, DEFAULT_ROWS), char_width: 6.0, theme: &theme, x: &x, y: &y };
        // Eleven bought and five and a half sold; on the way the delta reached six and fell to minus one.
        let bar = Bar { max_delta: 6.0, min_delta: -1.0, ..bar() };
        paint(&mut f, &view, &[(0.0, &bar)], Options { mode: Mode::Delta, value_area: false, stats: DEFAULT_ROWS, profile: false, ..Options::default() }, 1.0);
        let texts: Vec<&str> = f.texts.iter().map(|t| t.text.as_str()).collect();
        for figure in ["16.5", "+5.50", "+33%", "+6.00", "-1.00"] {
            assert!(texts.contains(&figure), "{figure} is written: {texts:?}");
        }
        assert_eq!([short(1_366_000_000.0), short(-2_191_000_000.0), short(999_400_000.0)], ["1.37B", "-2.19B", "999M"], "past a thousand million, in B");
        // Each cell the bar's whole width, touching its row's next: no gap between them.
        let fills: Vec<f32> = f.positions.chunks(2).map(|p| p[0]).filter(|px| (*px - 160.0).abs() < 0.5 || (*px - 240.0).abs() < 0.5).collect();
        assert!(!fills.is_empty(), "a cell from one bar's edge to the next");
    }

    #[test]
    fn the_table_holds_only_the_rows_left_shown() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let x = |l: f64| 200.0 + l as f32;
        let y = |p: f64| 200.0 - (p as f32 - 99.0) * 40.0;
        let bar = Bar { max_delta: 6.0, min_delta: -1.0, ..bar() };
        // Volume and delta % alone: two rows, one under the other, nothing between them.
        let stats = 0b00101;
        let table = table_height(20.0, plot.h, stats);
        assert_eq!(table, 40.0);
        let mut f = Frame::default();
        f.begin(400.0, 300.0, 1.0, theme.background);
        let view = View { dpr: 1.0, plot, bar_spacing: 80.0, table, char_width: 6.0, theme: &theme, x: &x, y: &y };
        paint(&mut f, &view, &[(0.0, &bar)], Options { mode: Mode::Delta, value_area: false, stats, profile: false, ..Options::default() }, 1.0);
        let written: Vec<(&str, f32)> = f.texts.iter().filter(|t| t.clip == Some(plot)).map(|t| (t.text.as_str(), t.y)).collect();
        assert_eq!(written, [("16.5", 270.0), ("+33%", 290.0)]);
        let mut names = Frame::default();
        names.begin(500.0, 300.0, 1.0, theme.background);
        table_names(&mut names, &theme, Rect { x: 400.0, y: 0.0, w: 80.0, h: 300.0 }, (260.0, table), 12.0, 0.6, stats);
        let names: Vec<(&str, f32)> = names.texts.iter().map(|t| (t.text.as_str(), t.y)).collect();
        assert_eq!(names, [("Vol", 270.0), ("Delta %", 290.0)], "each beside its own figures");
        assert_eq!([percent(19.4, 3), percent(-41.0, 3), percent(19.4, 2), percent(-41.0, 1), percent(-0.3, 3)], ["+19%", "-41%", "19%", "-41", "0%"]);
    }

    #[test]
    fn nothing_the_bars_write_reaches_into_the_table() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let table = table_height(TABLE_ROW, plot.h, DEFAULT_ROWS);
        let top = plot.bottom() - table;
        let mut f = Frame::default();
        f.begin(400.0, 300.0, 1.0, theme.background);
        // Right of the names' column, which takes the table's left as its rows grow.
        let x = |l: f64| 160.0 + l as f32;
        // A row 24 tall, the bar's rows reaching from above the table's top to under it.
        let y = |p: f64| top - (p as f32 - 101.0) * 24.0;
        let view = View { dpr: 1.0, plot, bar_spacing: 80.0, table, char_width: 6.0, theme: &theme, x: &x, y: &y };
        let bar = Bar { levels: vec![(98.0, 7.0, 1.0), (99.0, 6.0, 1.0), (100.0, 5.0, 1.0), (101.0, 4.0, 1.0), (102.0, 3.0, 1.0)], ..Default::default() };
        paint(&mut f, &view, &[(0.0, &bar)], Options { mode: Mode::Total, value_area: false, stats: DEFAULT_ROWS, profile: true, ..Options::default() }, 1.0);
        let table_text = |t: &&crate::paint::TextCmd| t.clip == Some(plot);
        assert_eq!(f.texts.iter().filter(table_text).count(), DEFAULT_ROWS.count_ones() as usize, "a figure a row, in the table; the names stand in the price scale");
        for text in f.texts.iter().filter(|t| !table_text(t)) {
            assert_eq!(text.clip.map(|c| c.bottom()), Some(top), "{} stops at the table", text.text);
            assert!(text.y < top + 24.0, "{} is of a row above the table", text.text);
        }
        // The rows wholly under its top are not written at all, in the bar or in the profile.
        let written: Vec<&str> = f.texts.iter().filter(|t| !table_text(t)).map(|t| t.text.as_str()).collect();
        assert!(!written.contains(&"8.00") && !written.contains(&"7.00"), "{written:?}");
        assert!(written.contains(&"5.00"), "the rows above it still are: {written:?}");
    }

    #[test]
    fn what_a_bar_bought_and_sold_are_rows_of_the_table_too_each_in_its_colour() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let (x, y) = (|l: f64| 200.0 + l as f32, |p: f64| 200.0 - (p as f32 - 99.0) * 40.0);
        let stats = 0b1100000;
        let mut f = Frame::default();
        f.begin(400.0, 300.0, 1.0, theme.background);
        let view = View { dpr: 1.0, plot, bar_spacing: 80.0, table: table_height(20.0, plot.h, stats), char_width: 6.0, theme: &theme, x: &x, y: &y };
        paint(&mut f, &view, &[(0.0, &bar())], Options { mode: Mode::Delta, value_area: false, stats, profile: false, ..Options::default() }, 1.0);
        let written: Vec<(&str, f32)> = f.texts.iter().filter(|t| t.clip == Some(plot)).map(|t| (t.text.as_str(), t.y)).collect();
        assert_eq!(written, [("11.0", 270.0), ("5.50", 290.0)]);
        // Each the only one of its row, so the loudest: its side's colour whole.
        for (color, row) in [(theme.study_up, 262.0..=280.0), (theme.study_down, 282.0..=300.0)] {
            let c = ramp(&theme, color, 1.0);
            let at = f.colors.iter().rposition(|k| *k == [c.r, c.g, c.b, c.a]).expect("its cell");
            assert!(row.contains(&f.positions[at * 2 + 1]), "{} in {row:?}", f.positions[at * 2 + 1]);
        }
    }

    #[test]
    fn what_a_bar_came_to_is_written_under_its_candle_named_where_there_is_room() {
        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 };
        let (x, y) = (|l: f64| 200.0 + l as f32, |p: f64| 200.0 - (p as f32 - 99.0) * 40.0);
        let quiet = Bar { max_delta: 6.0, min_delta: -1.0, ..bar() };
        let busy = Bar { levels: vec![(100.0, 1_000.0, 9_310.0)], ..Default::default() };
        let at = |spacing: f32, under_rows: u8, stats: u8| {
            let mut f = Frame::default();
            f.begin(400.0, 300.0, 1.0, theme.background);
            let view = View { dpr: 1.0, plot, bar_spacing: spacing, table: 100.0, char_width: 6.0, theme: &theme, x: &x, y: &y };
            under(&mut f, &view, &[total(100.0, 150.0, &quiet), total(100.0 + spacing, 80.0, &busy)], Options { under: under_rows, stats, ..Options::default() });
            f.texts
        };
        let read = |texts: &[crate::paint::TextCmd]| texts.iter().map(|t| t.text.clone()).collect::<Vec<_>>();
        let wide = at(90.0, ALL_ROWS, 0);
        assert_eq!(read(&wide)[..7], ["Vol 16.5", "Δ +5.50", "+33%", "Max +6.00", "Min -1.00", "Buy 11.0", "Sell 5.50"]);
        assert!(wide.iter().all(|t| t.size == wide[0].size), "all at one size");
        assert!(wide[..7].windows(2).all(|w| w[1].y - w[0].y == theme.font_px + 2.0) && wide[0].y > 150.0 && wide[7].y > 80.0, "a line each, from under its own candle down");
        assert_eq!([wide[1].color, wide[6].color, wide[8].color, wide[0].color], [theme.study_up, theme.study_down, theme.study_down, theme.text]);
        assert_eq!(wide[0].clip, Some(plot));
        assert_eq!(at(90.0, 0b10, DEFAULT_ROWS)[0].clip.unwrap().bottom(), 200.0, "none is written over the table");
        // Narrower, the names go, then the places, and then all of them: every bar's alike.
        assert_eq!(read(&at(40.0, 0b11, 0)), ["16.5", "+5.50", "10.3K", "-8.31K"]);
        assert_eq!(read(&at(15.0, 0b11, 0)), ["16", "6", "10K", "-8K"]);
        assert!(at(6.0, 0b11, 0).is_empty() && at(90.0, 0, 0).is_empty());
        assert_eq!(under_height(0b11, 11.0), 30.0);
    }

    #[test]
    fn the_table_s_names_stand_in_the_price_scale() {
        let theme = Theme::default();
        let mut f = Frame::default();
        f.begin(500.0, 300.0, 1.0, theme.background);
        let axis = Rect { x: 400.0, y: 0.0, w: 80.0, h: 300.0 };
        table_names(&mut f, &theme, axis, (230.0, 70.0), 12.0, 0.6, ALL_ROWS);
        let names: Vec<&str> = f.texts.iter().map(|t| t.text.as_str()).collect();
        assert_eq!(names, TABLE_ROWS);
        assert!(f.texts.iter().all(|t| t.x >= axis.x && t.clip == Some(axis)));
        assert!(f.texts.iter().all(|t| t.x + t.text.chars().count() as f32 * 0.6 * t.size <= axis.right()), "none is cut by the scale's edge");
        let mut short = Frame::default();
        short.begin(500.0, 300.0, 1.0, theme.background);
        table_names(&mut short, &theme, axis, (280.0, 20.0), 12.0, 0.6, ALL_ROWS);
        assert!(short.texts.is_empty(), "rows too short for a name carry none");
    }

    #[test]
    fn the_table_stays_within_half_the_plot_and_its_figures_grow_with_it() {
        assert_eq!(table_height(40.0, 1000.0, DEFAULT_ROWS), 200.0);
        assert_eq!(table_height(40.0, 300.0, DEFAULT_ROWS), 150.0, "half the plot at most");
        assert_eq!(table_row_for(10.0, 1000.0, DEFAULT_ROWS), 10.0, "a row as short as still reads");
        assert_eq!(table_row_for(5000.0, 1000.0, DEFAULT_ROWS), 40.0, "and no taller than this");
        assert_eq!(table_row_for(5000.0, 300.0, DEFAULT_ROWS), 30.0, "what half the plot allows is what is kept");

        let theme = Theme::default();
        let plot = Rect { x: 0.0, y: 0.0, w: 400.0, h: 1000.0 };
        let sizes = |row: f32| {
            let mut f = Frame::default();
            f.begin(400.0, 1000.0, 1.0, theme.background);
            let x = |l: f64| 200.0 + l as f32;
            let y = |p: f64| 200.0 - (p as f32 - 99.0) * 40.0;
            let view = View { dpr: 1.0, plot, bar_spacing: 90.0, table: table_height(row, plot.h, DEFAULT_ROWS), char_width: 6.0, theme: &theme, x: &x, y: &y };
            paint(&mut f, &view, &[(0.0, &bar())], Options { mode: Mode::Delta, value_area: false, stats: DEFAULT_ROWS, profile: false, ..Options::default() }, 1.0);
            f.texts.iter().find(|t| t.text == "16.5").map(|t| t.size).expect("the volume is written")
        };
        assert!(sizes(30.0) > sizes(18.0) && sizes(18.0) > sizes(12.0));
        assert_eq!(sizes(40.0), TABLE_TEXT, "however tall the row");
    }
}
