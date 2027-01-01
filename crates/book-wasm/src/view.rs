// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! One Order Book panel: which rows of its books are on screen, what each column says of them, and the quads that draw
//! it. Settings and the columns' places come from the page (web/src/lib/book-settings.ts, book-layout.ts), in the
//! order read here.

use tradoor_core::num::{magnitude, Within};

use crate::book::{Book, SECONDS};
use crate::merge::{down, up, walk, Changed, Sum, Traded};
use crate::paint::{faint, mixed, At, Color, Font, Paint, Style, Text, DOWN, EITHER, LEAST, SUM, UP};

/// The gauges by name: imbalance, updates, weighted.
const GAUGES: [&[u8]; 3] = [b"IMB", b"UPD", b"WGT"];

/// How the price in the middle is shown.
#[derive(Clone, Copy, PartialEq)]
pub enum Middle {
    Off,
    /// A line between two rows, its price beside the column of prices.
    Line,
    /// A row of its own: the price, and which side is heavier.
    Row,
    /// Two and a half rows: the price large, and under it which side is heavier.
    Band,
    /// No place of its own: written in the row it is at, in the column of prices.
    Tag,
}

/// The settings, one number each, in the order the page sends them (`CFG` in book-settings.ts).
#[derive(Clone, Copy)]
pub struct Cfg {
    pub step: f64,
    pub decimals: usize,
    pub row: f32,
    /// Rows that hold nothing are passed over.
    pub skip: bool,
    pub middle: Middle,
    /// The price kept in the very middle; else the rows stand still until it nears an edge.
    pub centred: bool,
    pub usd: bool,
    pub style: Style,
    pub bars: bool,
    pub cum_fill: bool,
    pub cum_line: bool,
    /// Bars parted by exchange.
    pub split: bool,
    /// Bids on the left and asks on the right, both from the top down; else asks over bids.
    pub facing: bool,
    /// A size this many times the average on screen stands out; 0, none does.
    pub big: f64,
    /// Delta is what traded, not how the resting size changed.
    pub traded: bool,
    pub window: f64,
    /// Bars are measured against the largest on screen; else against the largest of two hundred rows.
    pub fit: bool,
    /// Each exchange's cells are shaded by its own largest; else by the largest of all.
    pub own: bool,
    /// How far the depth strip goes either way, as a share of the price.
    pub strip: f64,
    /// How far out the book is added up; 0, not said.
    pub within: f64,
    /// Bars take about this long to reach a new size, in milliseconds; 0, at once.
    pub ease: f64,
    /// Where each size was when the stretch looked back over began, marked on its bar.
    pub ghost: bool,
    /// Bars coloured by how large they are, not by their side.
    pub by_size: bool,
    pub hover: bool,
    /// Bars thinner than their rows.
    pub slim: bool,
    /// The rows where all that rests up to them passes a round sum of money are marked with it.
    pub sums: bool,
    /// An exchange's cells hold a small bar each, in place of a shade.
    pub lines: bool,
    /// Money is dollars, and written so; else, another currency, without a sign.
    pub dollars: bool,
    /// Beside the price, what was bought and sold of late.
    pub spark: bool,
    /// And which side is heavier, three ways.
    pub gauges: bool,
}

pub const CFG: usize = 31;

impl Cfg {
    pub fn read(v: &[f64; CFG]) -> Cfg {
        let on = |i: usize| v[i] != 0.0;
        Cfg {
            step: v[0],
            decimals: v[1] as usize,
            row: v[2] as f32,
            skip: on(3),
            middle: match v[4] as u8 {
                1 => Middle::Line,
                2 => Middle::Row,
                3 => Middle::Band,
                4 => Middle::Tag,
                _ => Middle::Off,
            },
            centred: on(5),
            usd: on(6),
            style: Style { digits: v[7] as i32, commas: on(8) },
            bars: on(9),
            cum_fill: on(10),
            cum_line: on(11),
            split: on(12),
            facing: on(13),
            big: v[14],
            traded: on(15),
            window: v[16].max(1_000.0),
            fit: on(17),
            own: on(18),
            strip: v[19],
            within: v[20],
            ease: v[21],
            ghost: on(22),
            by_size: on(23),
            hover: on(24),
            slim: on(25),
            sums: on(26),
            lines: on(27),
            dollars: on(28),
            spark: on(29),
            gauges: on(30),
        }
    }
}

/// What a column holds, by the number the page gives it (`KIND` in book-layout.ts).
#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    Price = 1,
    Size,
    Value,
    Total,
    Delta,
    /// Where the bars run, behind the numbers or beside them.
    Bars,
    /// What traded, bought and sold together.
    Traded,
    /// Where the bars of what traded run.
    Wing,
    /// One exchange's size.
    Cell,
    Strip,
    /// The book itself, from its first column to its last.
    Book,
}

const KINDS: [Kind; 11] = [Kind::Price, Kind::Size, Kind::Value, Kind::Total, Kind::Delta, Kind::Bars, Kind::Traded, Kind::Wing, Kind::Cell, Kind::Strip, Kind::Book];

/// A column's place, in the canvas's own pixels.
#[derive(Clone, Copy)]
pub struct Col {
    pub kind: Kind,
    pub x: f32,
    pub w: f32,
    /// 0 from the left, 1 from the right: letters and bars both.
    pub side: f32,
    /// Of a cell, which exchange. Of the rest where the sides face each other, whose: 1 the bids', 2 the asks'.
    pub market: usize,
}

impl Col {
    fn of(&self, ask: bool) -> bool {
        self.market == 0 || (self.market == 2) == ask
    }

    /// A stretch of its bars' own axis, on the canvas: where it begins, and how long it is.
    fn across(&self, from: f32, to: f32) -> (f32, f32) {
        (if self.side > 0.5 { self.x + self.w - to } else { self.x + from }, to - from)
    }
}

/// The colours, in the order the page sends them (`COLORS` in book-settings.ts), then 256 of how much rests.
#[derive(Clone, Copy, Default)]
pub struct Colors {
    pub surface: Color,
    pub text: Color,
    pub border: Color,
    pub bid: Color,
    pub ask: Color,
    pub bought: Color,
    pub sold: Color,
    pub mark: Color,
}
pub const COLORS: usize = 8;
pub const HEAT: usize = 256;

#[derive(Clone, Copy, Default)]
struct Row {
    /// The price in steps.
    bucket: i64,
    ask: bool,
    /// Rows out from the middle.
    place: i64,
    sum: Sum,
    /// Everything from the middle to here.
    cum: Sum,
}

/// A row as last drawn: how long its bars had come.
#[derive(Clone, Copy)]
struct Shown {
    bucket: i64,
    ask: bool,
    bar: f32,
    cum: f32,
}

/// The depth strip: what rests in each slice of the price, a slice a few pixels tall, nearest first.
#[derive(Default)]
struct Slice {
    size: f64,
    /// The largest order in it, and its price.
    top: (f64, f64),
    /// How many of the books reach this far.
    known: usize,
    shown: f32,
}

/// What a book holds within a distance of the price, and whether every one of them reaches it.
#[derive(Clone, Copy, Default)]
struct Reach {
    sum: Sum,
    whole: bool,
}

/// What the page is told, in the order it reads (`INFO` in book-worker.ts).
pub const INFO: usize = 6;

pub struct View {
    pub books: Vec<u32>,
    pub cfg: Cfg,
    pub cols: Vec<Col>,
    /// Where the asks' half begins, the sides facing each other.
    split: f32,
    pub colors: Colors,
    pub heat: Vec<Color>,
    pub size: (f32, f32),
    pub dpr: f32,
    pub pointer: Option<(f32, f32)>,
    /// The exchange whose part of each bar stands out.
    pub focus: Option<usize>,
    pub info: [f64; INFO],
    /// The price, the bids' first row, and what the middle says.
    mid: f64,
    base: i64,
    last: f64,
    way: i8,
    spread: f64,
    /// The row at the very top: where it is, on its way to where it should be. Passing over empty rows, how far the
    /// middle was moved, in rows.
    top: f64,
    goal: f64,
    placed: bool,
    /// Drawn at least once since: the first frame is the books as they are, not on their way there.
    drawn: bool,
    /// The rows follow the price until scrolled by hand.
    pub follow: bool,
    rows: Vec<Row>,
    /// Each row's exchanges, one after another.
    cells: Vec<Sum>,
    most: Sum,
    cum_most: Sum,
    /// The round sum the rows are marked at every one of.
    round: f64,
    shown: Vec<Shown>,
    traded: Traded,
    changed: Changed,
    slices: [Vec<Slice>; 2],
    strip_most: [f64; 3],
    reach: [Reach; 2],
    /// How much heavier the bids are, from -1 to 1: of what is on screen; of what was added these last seconds; of
    /// what is on screen, the nearest counting most.
    lean: [f64; 3],
    lean_shown: [f32; 3],
    /// Bought and sold, stretch by stretch, and the one less the other over all of them.
    spark: [[f32; 2]; SPARKS],
    net: f64,
    summed: f64,
}

/// Slices of the strip and the book within a distance are added up this often: every level of every book.
const SUM_MS: f64 = 100.0;
/// Rows looked at for the largest size, where bars are not measured by the screen's alone.
const WIDE: i64 = 200;
/// Bars in the small chart of what traded.
const SPARKS: usize = 30;
/// Seconds of changes to the book that say which side is growing.
const GROWING: usize = 5;
/// Rows the middle can be scrolled away from the screen.
const FAR: f64 = 2_000.0;

impl View {
    pub fn new() -> Self {
        View {
            books: Vec::new(),
            cfg: Cfg::read(&[0.0; CFG]),
            cols: Vec::new(),
            split: 0.0,
            colors: Colors::default(),
            heat: vec![[0; 4]; HEAT],
            size: (0.0, 0.0),
            dpr: 1.0,
            pointer: None,
            focus: None,
            info: [0.0; INFO],
            mid: f64::NAN,
            base: 0,
            last: f64::NAN,
            way: 0,
            spread: 0.0,
            top: 0.0,
            goal: 0.0,
            placed: false,
            drawn: false,
            follow: true,
            rows: Vec::new(),
            cells: Vec::new(),
            most: Sum::default(),
            cum_most: Sum::default(),
            round: 0.0,
            shown: Vec::new(),
            traded: Traded::default(),
            changed: Changed::default(),
            slices: [Vec::new(), Vec::new()],
            strip_most: [0.0; 3],
            reach: [Reach::default(); 2],
            lean: [0.0; 3],
            lean_shown: [0.0; 3],
            spark: [[0.0; 2]; SPARKS],
            net: 0.0,
            summed: f64::NEG_INFINITY,
        }
    }

    /// Other books, or the same ones begun again: nothing of the last ones stays.
    pub fn start(&mut self, books: &[u32]) {
        self.books.clear();
        self.books.extend_from_slice(books);
        self.traded.forget();
        self.changed.forget();
        (self.placed, self.drawn) = (false, false);
        self.follow = true;
        self.rows.clear();
        self.shown.clear();
        self.mid = f64::NAN;
        self.summed = f64::NEG_INFINITY;
    }

    pub fn set(&mut self, cfg: Cfg) {
        // Another row size: the row numbers mean other prices now.
        if cfg.step != self.cfg.step || cfg.skip != self.cfg.skip || cfg.facing != self.cfg.facing {
            self.placed = false;
            self.shown.clear();
        }
        self.summed = f64::NEG_INFINITY;
        self.cfg = cfg;
    }

    /// Columns as the page lays them out, five numbers each: kind, place, width, side, exchange.
    pub fn columns(&mut self, v: &[f64]) {
        let px = |v: f64| (v as f32 * self.dpr).round();
        self.cols = v
            .chunks_exact(5)
            .filter_map(|c| {
                let kind = *KINDS.get((c[0] as usize).wrapping_sub(1))?;
                Some(Col { kind, x: px(c[1]), w: px(c[1] + c[2]) - px(c[1]), side: c[3] as f32, market: c[4] as usize })
            })
            .collect();
        self.split = self.cols.iter().filter(|c| c.market == 2 && c.kind != Kind::Cell).fold(f32::INFINITY, |a, c| if c.x < a { c.x } else { a });
        self.summed = f64::NEG_INFINITY;
    }

    pub fn scroll(&mut self, rows: f64) {
        if !self.placed {
            return;
        }
        self.follow = false;
        self.goal += rows;
    }

    pub fn centre(&mut self) {
        self.follow = true;
        if !self.loose() {
            self.goal = self.centred();
        } else {
            self.goal = 0.0;
        }
    }

    fn col(&self, kind: Kind) -> Option<Col> {
        self.cols.iter().find(|c| c.kind == kind).copied()
    }

    /// Whether the rows are counted from the price rather than by it: it stands still, and they move past it.
    fn loose(&self) -> bool {
        self.cfg.skip || self.cfg.facing
    }

    /// The part of the panel a side's rows run over: where it begins, and how wide it is.
    fn half(&self, ask: bool) -> (f32, f32) {
        let Some(b) = self.col(Kind::Book) else { return (0.0, 0.0) };
        if !self.cfg.facing {
            return (b.x, b.w);
        }
        let split = self.split.within(b.x, b.x + b.w);
        if ask { (split, b.x + b.w - split) } else { (b.x, split - b.x) }
    }

    /// Whether what traded is written over its own bars.
    fn written_over(&self) -> bool {
        matches!((self.col(Kind::Traded), self.col(Kind::Wing)), (Some(t), Some(w)) if t.x < w.x + w.w && t.x + t.w > w.x)
    }

    fn row(&self) -> f32 {
        (self.cfg.row * self.dpr).round().max(4.0)
    }

    fn middle(&self) -> f32 {
        match self.cfg.middle {
            Middle::Off | Middle::Line | Middle::Tag => 0.0,
            Middle::Row => self.row(),
            Middle::Band => (self.row() * 2.0).max((42.0 * self.dpr).round()),
        }
    }

    /// Whole rows over the middle when it is centred; none where the sides face each other, the middle being the top.
    fn above(&self) -> f64 {
        if self.cfg.facing {
            return 0.0;
        }
        f64::from(((self.size.1 - self.middle()) / 2.0 / self.row()).floor().max(0.0))
    }

    fn centred(&self) -> f64 {
        self.base as f64 + self.above()
    }

    /// Rows over the middle, the top row being `top`.
    fn over(&self, top: f64) -> f64 {
        if self.loose() { self.above() + top } else { top - self.base as f64 }
    }

    /// Where the middle begins, in pixels from the top.
    fn middle_y(&self) -> f32 {
        (self.over(self.top) * f64::from(self.row())).round() as f32
    }

    fn y(&self, r: &Row, middle: f32) -> f32 {
        if r.ask && !self.cfg.facing { middle - (r.place + 1) as f32 * self.row() } else { middle + self.middle() + r.place as f32 * self.row() }
    }

    /// The rows moved so the price is in view, or as far as they were scrolled.
    fn place(&mut self) {
        let height = f64::from(self.size.1 / self.row());
        if self.loose() {
            // Facing each other, both sides begin at the top: there is nothing over them to see.
            self.goal = self.goal.within(-FAR.min(self.above() + height), if self.cfg.facing { 0.0 } else { FAR });
            if !self.placed {
                (self.goal, self.top) = (0.0, 0.0);
            }
        } else {
            let centred = self.centred();
            let over = self.goal - self.base as f64;
            let drifted = over < height * 0.25 || over > height * 0.75;
            if !self.placed || (self.follow && (self.cfg.centred || drifted)) {
                self.goal = centred;
            }
            self.goal = self.goal.within(centred - FAR, centred + FAR);
            // Out of sight of where it is going: there at once.
            if !self.placed || (self.goal - self.top).abs() > height {
                self.top = self.goal;
            }
        }
        self.placed = true;
    }

    /// Reads the books: the rows on screen, and all that is said of them.
    pub fn read(&mut self, all: &mut [Option<Book>], now: f64) {
        let Some(first) = self.books.first().and_then(|&id| all.get_mut(id as usize)?.as_mut()) else { return };
        let tick = first.tick();
        let step = if self.cfg.step > 0.0 { self.cfg.step } else { tick };
        if first.synced && first.mid().is_finite() {
            self.mid = first.mid();
            self.spread = first.sides[1].best().unwrap_or(f64::NAN) - first.sides[0].best().unwrap_or(f64::NAN);
        }
        (self.last, self.way) = (if first.last.is_finite() { first.last } else { self.mid }, first.way);
        self.info = [self.mid, tick, step, self.spread, self.last, 0.0];
        if !(self.mid.is_finite() && step > 0.0) {
            return;
        }
        self.base = crate::merge::down(self.mid, step);
        self.place();

        // Every book, a place each, those between two snapshots with nothing in it.
        let none = Book::new(0);
        let books: Vec<&Book> = self.books.iter().map(|&id| all.get(id as usize).and_then(|b| b.as_ref()).filter(|b| b.synced).unwrap_or(&none)).collect();
        let row = f64::from(self.row());
        let height = f64::from(self.size.1);
        // How many rows out each side is seen, either end of the way to where the rows are going.
        let (high, low) = (self.over(self.top.max(self.goal)) * row, self.over(self.top.min(self.goal)) * row);
        // And the first of them, the others being off the other end.
        let tall = f64::from(self.middle());
        let (mut seen, mut from) = ([(height - low - tall) / row, high / row], [(-high - tall) / row, (low - height) / row]);
        if self.cfg.facing {
            // Under the top, which stays where it is.
            (seen[1], from[0], from[1]) = (seen[0], -high / row, -high / row);
        }
        let (seen, from) = (seen.map(|n| n.ceil().max(0.0) as i64), from.map(|n| n.floor().max(0.0) as i64));

        let (mut rows, mut cells) = (std::mem::take(&mut self.rows), std::mem::take(&mut self.cells));
        rows.clear();
        cells.clear();
        (self.most, self.cum_most) = (Sum::default(), Sum::default());
        let larger = |most: &mut Sum, s: Sum| {
            most.size = most.size.max(s.size);
            most.value = most.value.max(s.value);
        };
        let mut parts = Vec::new();
        // As many rows of each side as fit under a price in the middle, wherever it is: a side with more of its rows on
        // screen is not the heavier for it.
        let even = if self.cfg.facing { seen[0] } else { self.above() as i64 };
        let mut leans = [[0.0f64; 2]; 2];
        for side in [1, 0] {
            let (mut n, mut cum) = (0, Sum::default());
            let wide = if self.cfg.fit { 0 } else { WIDE };
            let begin = rows.len();
            let mut put = |place: i64, k: i64, sum: Sum, cum: Sum, parts: &[Sum]| {
                if place >= from[side] && place < seen[side] {
                    let bucket = if side == 0 { self.base - k } else { self.base + 1 + k };
                    rows.push(Row { bucket, ask: side == 1, place, sum, cum });
                    if parts.is_empty() { cells.resize(cells.len() + books.len(), Sum::default()) } else { cells.extend_from_slice(parts) }
                }
            };
            walk(&books, side, step, self.base, &mut parts, |k, sum, parts| {
                if !self.cfg.skip {
                    while n < k && n < seen[side] {
                        put(n, n, Sum::default(), cum, &[]);
                        n += 1;
                    }
                    n = k;
                }
                if n >= seen[side].max(wide).max(even) {
                    return false;
                }
                if n < even {
                    leans[0][side] += sum.value;
                    leans[1][side] += sum.value / (n + 1) as f64;
                }
                cum.add(sum.size, sum.value);
                if n < seen[side].max(wide) {
                    larger(&mut self.most, sum);
                }
                if n < seen[side] {
                    larger(&mut self.cum_most, cum);
                    put(n, k, sum, cum, parts);
                }
                n += 1;
                true
            });
            // Past the last level any of them tells of: nothing is known there, not even how much came before.
            while !self.cfg.skip && n < seen[side] {
                put(n, n, Sum::default(), Sum::default(), &[]);
                n += 1;
            }
            // Asks from the top down, as the bids are.
            if side == 1 {
                rows[begin..].reverse();
                let each = books.len();
                let count = rows.len() - begin;
                for i in 0..count / 2 {
                    for m in 0..each {
                        cells.swap(i * each + m, (count - 1 - i) * each + m);
                    }
                }
            }
        }
        (self.rows, self.cells) = (rows, cells);
        // One, two or five of a power of ten, three to six of them on the longer side; kept while it is anywhere
        // near that, so a sum at the edge of the next does not swap one for the other and back.
        let whole = self.cum_most.value;
        if whole > 0.0 && !(2.0..6.5).contains(&(whole / self.round)) {
            let ten = 10f64.powi(magnitude(whole));
            self.round = ten * if whole / ten >= 5.0 { 2.0 } else if whole / ten >= 2.5 { 1.0 } else if whole / ten >= 1.25 { 0.5 } else { 0.2 };
        }

        let window = self.cfg.window;
        if self.col(Kind::Traded).is_some() || self.col(Kind::Wing).is_some() || (self.cfg.traded && self.col(Kind::Delta).is_some()) {
            self.traded.roll(&books, step, window, self.base, now);
        }
        if self.cfg.ghost || (!self.cfg.traded && self.col(Kind::Delta).is_some()) {
            self.changed.roll(&books, step, window, self.base, now, &mut parts);
        }
        let lean = |[bids, asks]: [f64; 2]| if bids + asks > 0.0 { (bids - asks) / (bids + asks) } else { 0.0 };
        (self.lean[0], self.lean[2]) = (lean(leans[0]), lean(leans[1]));
        if (self.cfg.spark || self.cfg.gauges) && self.middle() > 0.0 {
            self.seconds(&books, now);
        }
        if now - self.summed >= SUM_MS || self.summed > now {
            self.summed = now;
            self.sum(&books, now);
        }
        self.info[5] = f64::from(u8::from(self.follow));
    }

    /// What traded, stretch by stretch, and which side the changes to the book lean to.
    fn seconds(&mut self, books: &[&Book], now: f64) {
        let each = (self.cfg.window / 1_000.0 / SPARKS as f64).ceil().max(1.0) as usize;
        let last = (now / 1_000.0).floor() as i64;
        let coin = if self.cfg.usd { self.mid } else { 1.0 };
        self.spark = [[0.0; 2]; SPARKS];
        self.net = 0.0;
        let (mut added, mut moved) = (0.0, 0.0);
        for b in books.iter().filter(|b| !b.seconds.is_empty()) {
            for ago in 0..(SPARKS * each).min(SECONDS) {
                let at = last - ago as i64;
                let s = b.seconds[at.rem_euclid(SECONDS as i64) as usize];
                if s.at != at as f64 {
                    continue;
                }
                let bar = &mut self.spark[SPARKS - 1 - ago / each];
                bar[0] += s.bought;
                bar[1] += s.sold;
                self.net += f64::from(s.bought - s.sold) * coin;
                if ago < GROWING {
                    added += f64::from(s.bids - s.asks);
                    moved += f64::from(s.moved);
                }
            }
        }
        self.lean[1] = if moved > 0.0 { added / moved } else { 0.0 };
    }

    /// The depth strip's slices, and the book within a distance: every level of every book, so not on every read.
    fn sum(&mut self, books: &[&Book], now: f64) {
        let count = if self.col(Kind::Strip).is_some() && self.cfg.strip > 0.0 { (self.size.1 / 2.0 / (3.0 * self.dpr)).floor() as usize } else { 0 };
        let reach = if self.cfg.within > 0.0 { self.cfg.within } else { 0.005 };
        let (mid, slice) = (self.mid, self.mid * self.cfg.strip / count.max(1) as f64);
        let far = mid * reach.max(if count > 0 { self.cfg.strip } else { 0.0 });
        self.strip_most = [0.0; 3];
        for side in 0..2 {
            let slices = &mut self.slices[side];
            slices.resize_with(count, Slice::default);
            for s in slices.iter_mut() {
                (s.size, s.top, s.known) = (0.0, (0.0, 0.0), 0);
            }
            let r = &mut self.reach[side];
            *r = Reach { sum: Sum::default(), whole: true };
            for b in books {
                let end = (b.reach(side, now) - mid).abs();
                r.whole &= end >= mid * reach;
                for s in slices.iter_mut().take(if end.is_finite() { (end / slice) as usize } else { 0 }) {
                    s.known += 1;
                }
                for (p, q) in b.levels(side) {
                    // An order past the middle rests at it, as in the rows.
                    let off = (if side == 0 { mid - p } else { p - mid }).max(0.0);
                    if off > far {
                        break;
                    }
                    if off <= mid * reach {
                        r.sum.add(q, p * q);
                    }
                    if count > 0 {
                        if let Some(s) = slices.get_mut((off / slice) as usize) {
                            let v = if self.cfg.usd { p * q } else { q };
                            s.size += v;
                            if v > s.top.0 {
                                s.top = (v, p);
                            }
                        }
                    }
                }
            }
            let mut cum = 0.0;
            for s in slices.iter() {
                cum += s.size;
                self.strip_most[2] = self.strip_most[2].max(s.size);
            }
            self.strip_most[side] = cum;
        }
    }

    /// The row under the pointer.
    fn hovered(&self, middle: f32) -> Option<usize> {
        self.row_at(self.pointer?, middle)
    }

    /// The price at a point, as its row says it; in the middle, the last one traded. Not a number where there is none:
    /// the book from afar has a scale of its own.
    pub fn price_at(&self, x: f32, y: f32) -> f64 {
        if self.rows.is_empty() || self.col(Kind::Strip).is_some_and(|c| x >= c.x && x < c.x + c.w) {
            return f64::NAN;
        }
        let middle = self.middle_y();
        let from = if self.cfg.facing { 0.0 } else { middle };
        if y >= from && y < from + self.middle() {
            return self.last;
        }
        let Some(r) = self.row_at((x, y), middle).map(|i| &self.rows[i]) else { return f64::NAN };
        // Written over by the last price, it is that one.
        if self.cfg.middle == Middle::Tag && self.last_row() == (r.ask, r.bucket) { self.last } else { r.bucket as f64 * self.info[2] }
    }

    /// The row the last trade was in: what was sold rests with the bids, what was bought with the asks.
    fn last_row(&self) -> (bool, i64) {
        let ask = self.last > self.mid;
        (ask, if ask { up(self.last, self.info[2]) } else { down(self.last, self.info[2]) })
    }

    fn row_at(&self, (x, y): (f32, f32), middle: f32) -> Option<usize> {
        if self.cfg.facing && y < self.middle() {
            return None;
        }
        self.rows.iter().position(|r| {
            if self.cfg.facing && r.ask != (x >= self.half(true).0) {
                return false;
            }
            let top = self.y(r, middle);
            y >= top && y < top + self.row()
        })
    }

    /// The frame, after `dt` milliseconds: whether anything is still on its way.
    pub fn draw(&mut self, p: &mut Paint, dt: f64) -> bool {
        p.quads.clear();
        let (w, h) = self.size;
        p.rect(0.0, 0.0, w, h, self.colors.surface);
        if self.rows.is_empty() {
            return false;
        }
        // The share of the way gone in this frame: the same speed whatever the frames come at.
        let near = if self.cfg.ease > 0.0 && std::mem::replace(&mut self.drawn, true) { 1.0 - 1.0 / (1.0 + dt / self.cfg.ease + dt * dt / (2.0 * self.cfg.ease * self.cfg.ease)) } else { 1.0 };
        let mut moving = false;
        let mut to = |from: &mut f64, goal: f64, close: f64| {
            if near >= 1.0 || (goal - *from).abs() <= close { *from = goal } else {
                *from += (goal - *from) * near;
                moving = true;
            }
        };
        let row = self.row();
        to(&mut self.top, self.goal, 0.4 / f64::from(row));
        let middle = self.middle_y();
        let usd = self.cfg.usd;
        let (most, cum_most) = (self.most.of(usd).max(1e-300), self.cum_most.of(usd).max(1e-300));

        // Each row's bars a step nearer their size: rows come in the same order as last time, so both are read once.
        let was = std::mem::take(&mut self.shown);
        let mut old = was.iter().peekable();
        for r in &self.rows {
            let after = |s: &Shown| s.ask && !r.ask || (s.ask == r.ask && s.bucket > r.bucket);
            while old.next_if(|s| after(s)).is_some() {}
            let (bar, cum) = ((r.sum.of(usd) / most) as f32, (r.cum.of(usd) / cum_most) as f32);
            let Some(mut s) = old.next_if(|s| s.ask == r.ask && s.bucket == r.bucket).copied() else {
                self.shown.push(Shown { bucket: r.bucket, ask: r.ask, bar, cum: if near >= 1.0 { cum } else { f32::NAN } });
                continue;
            };
            for (v, goal) in [(&mut s.bar, bar), (&mut s.cum, cum)] {
                let mut x = f64::from(*v);
                to(&mut x, f64::from(goal), 0.4 / f64::from(w.max(1.0)));
                *v = x as f32;
            }
            self.shown.push(s);
        }
        // A row that was not there begins between those either side of it: a running sum on its way elsewhere has no
        // row standing out of it.
        let asks = self.rows.partition_point(|r| r.ask);
        for ask in [true, false] {
            let n = if ask { asks } else { self.rows.len() - asks };
            let at = |k: usize| if ask { asks - 1 - k } else { asks + k };
            let goal = |k: usize| (self.rows[at(k)].cum.of(usd) / cum_most) as f32;
            let (mut from, mut past, mut k) = (0.0, 0.0, 0);
            while k < n {
                if self.shown[at(k)].cum.is_nan() {
                    // As far on as the next one that was there; past the last of those, as far as it will be.
                    let next = (k..n).find(|&j| !self.shown[at(j)].cum.is_nan());
                    let by = next.map_or(1.0, |j| (self.shown[at(j)].cum - from) / (goal(j) - past).max(1e-9));
                    for i in k..next.unwrap_or(n) {
                        self.shown[at(i)].cum = from + (goal(i) - past) * by;
                    }
                    k = next.unwrap_or(n);
                } else {
                    (from, past) = (self.shown[at(k)].cum, goal(k));
                    k += 1;
                }
            }
        }
        for (shown, lean) in self.lean_shown.iter_mut().zip(self.lean) {
            let mut x = f64::from(*shown);
            to(&mut x, lean, 0.004);
            *shown = x as f32;
        }
        let strip_most = self.strip_most[2].max(1e-300);
        for s in self.slices.iter_mut().flatten() {
            let mut x = f64::from(s.shown);
            to(&mut x, s.size / strip_most, 0.004);
            s.shown = x as f32;
        }

        let hovered = if self.cfg.hover { self.hovered(middle) } else { None };
        self.cells(p, middle);
        self.bars(p, middle, hovered);
        self.numbers(p, middle);
        self.between(p, middle);
        if let Some(i) = hovered {
            self.said(p, i, middle);
        }
        self.strip(p);
        moving
    }

    fn tone(&self, ask: bool) -> Color {
        if ask { self.colors.ask } else { self.colors.bid }
    }

    /// The matrix: each exchange's size in each row, shaded.
    fn cells(&self, p: &mut Paint, middle: f32) {
        let (each, usd, row) = (self.books.len(), self.cfg.usd, self.row());
        let cols: Vec<Col> = self.cols.iter().filter(|c| c.kind == Kind::Cell && c.market < each).copied().collect();
        if cols.is_empty() {
            return;
        }
        let gap = self.dpr.round().max(1.0);
        let mosts: Vec<f64> = (0..each).map(|m| self.cells.iter().skip(m).step_by(each).fold(1e-300, |a: f64, s| a.max(s.of(usd)))).collect();
        let whole = mosts.iter().fold(1e-300, |a: f64, &v| a.max(v));
        for c in &cols {
            let most = if self.cfg.own { mosts[c.market] } else { whole };
            let lit = self.focus == Some(c.market);
            for (i, r) in self.rows.iter().enumerate() {
                let y = self.y(r, middle);
                let v = self.cells[i * each + c.market].of(usd);
                let share = (v / most) as f32;
                let tone = self.tone(r.ask);
                if self.cfg.lines {
                    // Its size as a line under the number, the cells themselves as quiet as the rest of the row.
                    let thick = (2.0 * self.dpr).round();
                    p.rect(c.x, y, c.w - gap, row - gap, faint(self.colors.text, if lit { 0.09 } else { 0.03 }));
                    let long = ((c.w - gap) * share).round();
                    p.rect(c.x + c.w - gap - long, y + row - gap - thick, long, thick, faint(tone, 0.9));
                } else {
                    p.rect(c.x, y, c.w - gap, row - gap, faint(tone, if v > 0.0 { 0.10 + 0.55 * share } else { 0.04 } + if lit { 0.08 } else { 0.0 }));
                }
                if v > 0.0 {
                    let color = faint(self.colors.text, if share >= 0.25 { 1.0 } else { 0.62 });
                    self.number(p, c, y, v, if share >= 0.75 { Font::Bold } else { Font::Plain }, color);
                }
            }
        }
    }

    /// A size in its column, shorter where it would not fit.
    fn number(&self, p: &mut Paint, c: &Col, y: f32, v: f64, font: Font, color: Color) {
        let mut t = Text::default();
        t.size(v, self.cfg.style);
        self.written(p, c, y, v, t, font, color);
    }

    fn written(&self, p: &mut Paint, c: &Col, y: f32, v: f64, mut t: Text, font: Font, color: Color) {
        let pad = (5.0 * self.dpr).round();
        if p.width(font, t.bytes()) > c.w - pad {
            t = Text::default();
            t.short(v);
        }
        let x = if c.side > 0.5 { c.x + c.w - pad } else { c.x + pad };
        p.text(font, t.bytes(), At { x, y: y + self.row() / 2.0, side: c.side }, color);
    }

    fn bars(&self, p: &mut Paint, middle: f32, hovered: Option<usize>) {
        let row = self.row();
        let (px, gap) = (self.dpr.round().max(1.0), self.dpr.round().max(1.0));
        // How tall a bar is, and how far down its row it begins.
        let tall = if self.cfg.slim { (row * 0.36).round().max(3.0 * px) } else { row - gap };
        let inset = if self.cfg.slim { ((row - tall) / 2.0).round() } else { 0.0 };
        if let Some(i) = hovered {
            // From the price to the row pointed at: what an order that far would take.
            let (x, w) = self.half(self.rows[i].ask);
            for r in self.rows.iter().filter(|r| r.ask == self.rows[i].ask && r.place <= self.rows[i].place) {
                p.rect(x, self.y(r, middle), w, row, faint(self.colors.text, if r.place == self.rows[i].place { 0.09 } else { 0.03 }));
            }
        }
        let usd = self.cfg.usd;
        let ends = [false, true].map(|ask| self.cols.iter().find(|c| c.kind == Kind::Bars && c.of(ask)).copied());
        let most = self.most.of(usd).max(1e-300);
        let each = self.books.len();
        let behind = self.behind();
        let average = {
            let (mut sum, mut n) = (0.0, 0.0);
            for r in self.rows.iter().filter(|r| r.sum.size > 0.0) {
                sum += r.sum.of(usd);
                n += 1.0;
            }
            if n > 0.0 { sum / n } else { 0.0 }
        };
        for (i, (r, s)) in self.rows.iter().zip(&self.shown).enumerate() {
            let Some(c) = ends[usize::from(r.ask)] else { continue };
            let (y, side) = (self.y(r, middle), self.tone(r.ask));
            if self.cfg.cum_fill {
                let (x, w) = c.across(0.0, s.cum * c.w);
                p.rect(x, y, w, row, faint(side, if self.cfg.facing { 0.09 } else { 0.16 }));
            }
            let len = s.bar * c.w;
            let tone = if self.cfg.by_size { self.heat[(s.bar.within(0.0, 1.0) * (HEAT - 1) as f32) as usize] } else { side };
            if self.cfg.bars && s.bar > 0.0 {
                let big = self.big(r, average);
                let alpha = match (behind, big) {
                    // Numbers are read over these.
                    (true, true) => 0.5,
                    (true, false) => 0.16 + 0.22 * s.bar,
                    (false, true) => 0.95,
                    (false, false) => 0.34 + 0.4 * s.bar,
                };
                let (x, w) = c.across(0.0, len);
                p.rect(x, y + inset, w, tall, faint(tone, if self.focus.is_some() { alpha * 0.35 } else { alpha }));
                let whole = r.sum.of(usd);
                if (self.cfg.split || self.focus.is_some()) && each > 1 && whole > 0.0 {
                    let mut at = 0.0;
                    for (m, part) in self.cells[i * each..(i + 1) * each].iter().enumerate() {
                        let to = at + (part.of(usd) / whole) as f32 * len;
                        if self.focus == Some(m) {
                            let (x, w) = c.across(at, to);
                            p.rect(x, y + inset, w, tall, faint(tone, alpha));
                        }
                        if self.cfg.split && to > at + 2.0 * px && to < len - 2.0 * px {
                            let (x, w) = c.across(to, to + px);
                            p.rect(x, y + inset, w, tall, faint(self.colors.surface, 0.75));
                        }
                        at = to;
                    }
                }
            }
            if self.cfg.ghost && self.cfg.bars {
                // Where it was: what has gone since is left hollow, what has come stands past the mark.
                let Some(was) = self.changed.was(r.bucket) else { continue };
                let worth = if usd { r.bucket as f64 * self.info[2] } else { 1.0 };
                let was = ((was * worth / most) as f32).within(0.0, 1.0) * c.w;
                if was > len + px {
                    let (x, w) = c.across(len, was);
                    p.rect(x, y + inset, w, tall, faint(side, 0.12));
                }
                if (was - len).abs() > 2.0 * px && was > px {
                    let (x, w) = c.across(was - px, was);
                    p.rect(x, y + inset, w, tall, faint(self.colors.text, 0.5));
                }
            }
        }
        if self.cfg.cum_line {
            let mut before: Option<(bool, f32)> = None;
            for (r, s) in self.rows.iter().zip(&self.shown) {
                let Some(c) = ends[usize::from(r.ask)] else { continue };
                let (y, tone, at) = (self.y(r, middle), faint(self.tone(r.ask), if behind { 0.6 } else { 0.9 }), s.cum * c.w);
                let (x, _) = c.across(at, at + px);
                p.rect(x, y, px, row, tone);
                if let Some((ask, last)) = before {
                    if ask == r.ask && (at - last).abs() > px {
                        // Along the edge the two rows share: asks are read from the farthest in.
                        let (x, w) = c.across(at.min(last), at.max(last) + px);
                        p.rect(x, y + if !r.ask { 0.0 } else if self.cfg.facing { row - px } else { -px }, w, px, tone);
                    }
                }
                before = Some((r.ask, at));
            }
        }
        if self.cfg.sums {
            self.sums(p, middle, ends);
        }
        // What traded in each row, bought and then sold, against the busiest of them.
        let solid = if self.written_over() { 0.42 } else { 0.72 };
        for c in self.cols.iter().filter(|c| c.kind == Kind::Wing) {
            let busiest = self.rows.iter().fold(1e-300f64, |a, r| {
                let [bought, sold] = self.traded.at(r.bucket);
                a.max(bought + sold)
            });
            for r in self.rows.iter().filter(|r| c.of(r.ask)) {
                let [bought, sold] = self.traded.at(r.bucket).map(|v| (v / busiest) as f32 * c.w);
                for (from, to, tone) in [(0.0, bought, self.colors.bought), (bought, bought + sold, self.colors.sold)] {
                    let (x, w) = c.across(from, to);
                    p.rect(x, self.y(r, middle) + inset, w, tall, faint(tone, solid));
                }
            }
        }
        if self.cfg.facing {
            p.rect(self.half(true).0, self.middle(), px, self.size.1, self.colors.border);
        }
    }

    /// The rows where all that rests from the price to them passes a round sum: a line across the bars, and the sum.
    fn sums(&self, p: &mut Paint, middle: f32, ends: [Option<Col>; 2]) {
        let step = self.round;
        let (row, px, pad) = (self.row(), self.dpr.round().max(1.0), (4.0 * self.dpr).round());
        for r in self.rows.iter().filter(|r| r.sum.value > 0.0) {
            let Some(c) = ends[usize::from(r.ask)] else { continue };
            let passed = (r.cum.value / step).floor();
            if passed <= ((r.cum.value - r.sum.value) / step + 1e-9).floor() {
                continue;
            }
            // Along the row's far edge, the sum at the bars' far end, on the price's side of it.
            let far = self.y(r, middle) + if r.ask && !self.cfg.facing { 0.0 } else { row - px };
            let mut t = Text::default();
            self.money(&mut t).round(passed * step);
            let wide = p.width(Font::Small, t.bytes()) + pad * 2.0;
            let (x, w) = c.across(0.0, c.w);
            p.rect(x, far, w, px, faint(self.colors.text, 0.28));
            let (x, w) = c.across((c.w - wide).max(0.0), c.w);
            let y = self.y(r, middle);
            p.rect(x, y, w, row, faint(self.colors.surface, 0.8));
            p.rect(x, far, w, px, faint(self.colors.text, 0.28));
            p.text(Font::Small, t.bytes(), At { x: x + w / 2.0, y: y + row / 2.0, side: 0.5 }, faint(self.colors.text, 0.85));
        }
    }

    /// Whether the bars run behind the numbers rather than in a column of their own.
    fn behind(&self) -> bool {
        self.col(Kind::Bars).is_some_and(|b| self.col(Kind::Price).is_some_and(|c| c.x >= b.x && c.x < b.x + b.w))
    }

    fn big(&self, r: &Row, average: f64) -> bool {
        self.cfg.big > 0.0 && average > 0.0 && r.sum.of(self.cfg.usd) >= average * self.cfg.big
    }

    fn numbers(&self, p: &mut Paint, middle: f32) {
        let usd = self.cfg.usd;
        let row = self.row();
        let (mut sum, mut n) = (0.0, 0.0);
        for r in &self.rows {
            if r.sum.size > 0.0 {
                sum += r.sum.of(usd);
                n += 1.0;
            }
        }
        let average = if n > 0.0 { sum / n } else { 0.0 };
        let most = self.most.of(usd).max(1e-300);
        let behind = self.behind() && (self.cfg.bars || self.cfg.cum_fill);
        let (ladder, over) = (self.cfg.middle == Middle::Tag, self.written_over());
        for c in &self.cols {
            for r in self.rows.iter().filter(|r| c.of(r.ask)) {
                let y = self.y(r, middle);
                let price = r.bucket as f64 * self.info[2];
                let worth = if usd { price } else { 1.0 };
                match c.kind {
                    Kind::Price => {
                        // Every tenth row's price is a round one.
                        let font = if !self.cfg.skip && r.bucket % 10 == 0 { Font::Bold } else { Font::Plain };
                        let mut t = Text::default();
                        t.fixed(price, self.cfg.decimals, self.cfg.style.commas);
                        let pad = (5.0 * self.dpr).round();
                        let x = if c.side > 0.5 { c.x + c.w - pad } else { c.x + pad };
                        // Over a bar of its own colour, brought nearer the text's.
                        let color = match behind {
                            // On a ladder it is the bars that say which side: the only price in colour is the last.
                            _ if ladder => faint(self.colors.text, if r.bucket % 10 == 0 { 1.0 } else { 0.72 }),
                            true if self.big(r, average) => self.colors.text,
                            true => mixed(self.tone(r.ask), self.colors.text, 0.3),
                            false => self.tone(r.ask),
                        };
                        p.text(font, t.bytes(), At { x, y: y + row / 2.0, side: c.side }, color);
                    }
                    Kind::Size if r.sum.size > 0.0 => {
                        let big = self.big(r, average);
                        self.number(p, c, y, r.sum.of(usd), if big { Font::Bold } else { Font::Plain }, faint(self.colors.text, if big { 1.0 } else { 0.9 }));
                    }
                    Kind::Value if r.sum.size > 0.0 => {
                        let mut t = Text::default();
                        t.short(r.sum.value);
                        self.written(p, c, y, r.sum.value, t, Font::Plain, faint(self.colors.text, 0.62));
                    }
                    Kind::Total if r.cum.size > 0.0 => self.number(p, c, y, r.cum.of(usd), Font::Plain, faint(self.colors.text, 0.62)),
                    Kind::Delta => {
                        let v = if self.cfg.traded {
                            let [bought, sold] = self.traded.at(r.bucket);
                            if bought + sold == 0.0 {
                                continue;
                            }
                            bought - sold
                        } else {
                            let Some(was) = self.changed.was(r.bucket) else { continue };
                            r.sum.size - was
                        } * worth;
                        // Under a thousandth of the largest row: as good as unchanged.
                        let (v, color) = if v.abs() < most * 0.001 { (0.0, faint(self.colors.text, 0.35)) } else if v > 0.0 { (v, self.colors.bought) } else { (v, self.colors.sold) };
                        let mut t = Text::default();
                        t.signed(v, self.cfg.style);
                        self.written(p, c, y, v, t, Font::Plain, color);
                    }
                    Kind::Traded => {
                        let [bought, sold] = self.traded.at(r.bucket);
                        if bought + sold > 0.0 {
                            // The bars under it say which way: over them it is the text's own colour.
                            let color = if over { self.colors.text } else { mixed(if bought >= sold { self.colors.bought } else { self.colors.sold }, self.colors.text, 0.3) };
                            self.number(p, c, y, (bought + sold) * worth, Font::Plain, color);
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    /// The price and what is said beside it, between the asks and the bids.
    fn between(&self, p: &mut Paint, mut middle: f32) {
        let Some(book) = self.col(Kind::Book) else { return };
        let (px, row, tall) = (self.dpr.round().max(1.0), self.row(), self.middle());
        // The sides facing each other, it is the top of both, and the rows go by under it.
        let rows = middle;
        if self.cfg.facing {
            middle = 0.0;
        }
        let c = self.colors;
        let way = if self.way > 0 { c.bought } else if self.way < 0 { c.sold } else { c.text };
        let pad = (5.0 * self.dpr).round();
        let mut price = Text::default();
        price.fixed(self.last, finer(self.cfg.decimals, self.info[1]), self.cfg.style.commas);
        match self.cfg.middle {
            Middle::Off => {}
            Middle::Line if self.cfg.facing => {}
            Middle::Line => {
                p.rect(book.x, middle - px, book.w, px, c.mark);
                // Beside the price's own column, on the row over the line.
                let Some(col) = self.col(Kind::Price) else { return };
                let wide = p.width(Font::Plain, price.bytes()) + pad * 2.0;
                let x = if col.side > 0.5 { (col.x - wide).max(book.x) } else { (col.x + col.w).min(book.x + book.w - wide) };
                p.rect(x, middle - row, wide, row - px, faint(c.surface, 0.85));
                p.text(Font::Plain, price.bytes(), At { x: x + pad, y: middle - (row + px) / 2.0, side: 0.0 }, c.mark);
            }
            Middle::Row => {
                p.rect(0.0, middle, self.size.0, tall, c.surface);
                p.rect(0.0, middle, self.size.0, tall, faint(c.text, 0.07));
                p.rect(0.0, middle, self.size.0, px, c.border);
                p.rect(0.0, middle + tall - px, self.size.0, px, c.border);
                let y = middle + tall / 2.0;
                let mut said = Text::default();
                said.push(if self.way < 0 { DOWN } else { UP }).push(b' ').say(price.bytes());
                let x = book.x + p.text(Font::Bold, said.bytes(), At { x: book.x + pad, y, side: 0.0 }, way) + pad * 3.0;
                let mut near = Text::default();
                if self.cfg.within > 0.0 {
                    near.push(EITHER).percent(self.cfg.within);
                }
                // How near is counted, where there is room to say it.
                let wide = if near.bytes().is_empty() { 0.0 } else { p.width(Font::Small, near.bytes()) + pad * 2.0 };
                // The chart and the gauges under the exchanges' columns, where the row has nothing to say; else beside
                // the line, where it has room for them.
                let past = self.cols.iter().filter(|c| c.kind == Kind::Cell).fold(book.x + book.w, |a, c| a.max(c.x + c.w));
                let (mut end, need) = (book.x + book.w - pad, 150.0 * self.dpr);
                if past - end >= need {
                    self.beside(p, book.x + book.w + pad, middle, past - book.x - book.w - pad * 2.0, tall);
                } else if (self.cfg.spark || self.cfg.gauges) && end - x >= need * 3.0 {
                    let w = ((end - x) / 2.0).round();
                    self.beside(p, end - w, middle, w, tall);
                    end -= w + pad * 3.0;
                }
                let said = wide > 0.0 && end - x > wide + 190.0 * self.dpr;
                if said {
                    p.text(Font::Small, near.bytes(), At { x, y, side: 0.0 }, faint(c.text, 0.62));
                }
                let x = x + if said { wide } else { 0.0 };
                // The first of the gauges, by its name where there are the others.
                let x = x + if self.cfg.gauges { p.text(Font::Small, GAUGES[0], At { x, y, side: 0.0 }, faint(c.text, 0.62)) + pad } else { 0.0 };
                self.balance(p, x, y, end - x);
            }
            Middle::Band => {
                p.rect(book.x, middle, book.w, tall, c.surface);
                p.rect(book.x, middle, book.w, tall, faint(c.text, 0.04));
                p.rect(book.x, middle + tall - px, book.w, px, c.border);
                let room = ((book.w - p.width(Font::Large, price.bytes())) / 2.0 - pad * 2.0).min(170.0 * self.dpr).floor();
                let fits = room >= 52.0 * self.dpr;
                // The first gauge says what the line under the price would.
                let (gauges, under) = (self.cfg.gauges && fits, (13.0 * self.dpr).round());
                let y = middle + if gauges { tall / 2.0 } else { ((tall - under) / 2.0).round() + px };
                p.text(Font::Large, price.bytes(), At { x: book.x + book.w / 2.0, y, side: 0.5 }, way);
                if gauges {
                    for i in 0..GAUGES.len() {
                        self.gauge(p, i, book.x + book.w - pad - room, middle + (tall * (i + 1) as f32 / 4.0).round(), room);
                    }
                } else {
                    self.balance(p, book.x + pad, middle + tall - (9.0 * self.dpr).round(), book.w - pad * 2.0);
                }
                if self.cfg.spark && fits {
                    self.trend(p, book.x + pad, middle + pad, room, tall - pad * 2.0 - if gauges { 0.0 } else { under });
                }
            }
            Middle::Tag => {
                p.rect(book.x, middle, book.w, px, c.border);
                let (ask, bucket) = self.last_row();
                let col = self.cols.iter().find(|c| c.kind == Kind::Price && c.of(ask));
                if let (Some(col), Some(r)) = (col, self.rows.iter().find(|r| r.ask == ask && r.bucket == bucket)) {
                    let y = self.y(r, rows);
                    let (x, side) = if col.side > 0.5 { (col.x + col.w - pad, 1.0) } else { (col.x + pad, 0.0) };
                    p.rect(col.x, y, col.w, row - px, way);
                    p.text(Font::Bold, price.bytes(), At { x, y: y + row / 2.0, side }, c.surface);
                }
            }
        }
    }

    fn money<'a>(&self, t: &'a mut Text) -> &'a mut Text {
        if self.cfg.dollars { t.push(b'$') } else { t }
    }

    /// Which side is heavier: the longer half of a line, a knot where the two meet and a notch where they would be
    /// even. At its ends what rests within the distance asked for, in dollars, or each side's share of what is on screen.
    fn balance(&self, p: &mut Paint, x: f32, y: f32, w: f32) {
        let c = self.colors;
        let [bids, asks] = self.reach.map(|r| r.sum.value);
        let near = self.cfg.within > 0.0 && bids + asks > 0.0;
        let share = if near { bids / (bids + asks) } else { f64::from((1.0 + self.lean_shown[0].within(-1.0, 1.0)) / 2.0) };
        let mut ends = [Text::default(), Text::default()];
        for (i, t) in ends.iter_mut().enumerate() {
            if near {
                if !self.reach[i].whole {
                    t.push(LEAST);
                }
                self.money(t).short(self.reach[i].sum.value);
            } else {
                t.fixed(if i == 0 { share } else { 1.0 - share } * 100.0, 0, false).push(b'%');
            }
        }
        // As wide as they get, so the line does not breathe with them.
        let least = p.width(Font::Small, if near { b"0$000.0M" } else { b"100%" });
        let wide = ends.iter().fold(least, |a, t| a.max(p.width(Font::Small, t.bytes()))) + 6.0 * self.dpr;
        let (from, room) = ((x + wide).round(), (w - wide * 2.0).round());
        if room < 24.0 * self.dpr {
            return;
        }
        // Each beside its end of the line.
        p.text(Font::Small, ends[0].bytes(), At { x: from - 6.0 * self.dpr, y, side: 1.0 }, c.bid);
        p.text(Font::Small, ends[1].bytes(), At { x: from + room + 6.0 * self.dpr, y, side: 0.0 }, c.ask);
        self.line(p, from, y, room, share as f32);
    }

    /// Two sides against each other: the bids' share of a line, a knot where it meets the asks', and a notch halfway.
    fn line(&self, p: &mut Paint, from: f32, y: f32, room: f32, share: f32) {
        let c = self.colors;
        let (px, thick) = (self.dpr.round().max(1.0), (3.0 * self.dpr).round());
        let (top, knot) = ((y - thick / 2.0).round(), (room * share).round());
        p.rect(from, top, knot, thick, faint(c.bid, 0.85));
        p.rect(from + knot, top, room - knot, thick, faint(c.ask, 0.85));
        p.rect((from + room / 2.0).round(), top - 2.0 * px, px, thick + 4.0 * px, faint(c.text, 0.45));
        p.rect(from + knot - px, top - 3.0 * px, 3.0 * px, thick + 6.0 * px, c.text);
    }

    /// One of the gauges: its name, the line, and the share of the side that has more of it.
    fn gauge(&self, p: &mut Paint, i: usize, x: f32, y: f32, w: f32) {
        let c = self.colors;
        let share = (1.0 + self.lean_shown[i].within(-1.0, 1.0)) / 2.0;
        let mut t = Text::default();
        t.fixed(f64::from(share.max(1.0 - share)) * 100.0, 0, false).push(b'%');
        let gap = 5.0 * self.dpr;
        let name = p.width(Font::Small, GAUGES[i]) + gap;
        let said = p.width(Font::Small, b"99%") + gap;
        p.text(Font::Small, GAUGES[i], At { x, y, side: 0.0 }, faint(c.text, 0.62));
        p.text(Font::Small, t.bytes(), At { x: x + w, y, side: 1.0 }, if (share - 0.5).abs() < 0.005 { faint(c.text, 0.62) } else if share > 0.5 { c.bid } else { c.ask });
        let from = (x + name).round();
        let room = (x + w - said - from).round();
        if room >= 12.0 * self.dpr {
            self.line(p, from, y, room, share);
        }
    }

    /// What traded of late: bought standing on a line and sold hanging from it, the newest at the right and brightest;
    /// under it, or beside it where it is low, the one less the other.
    fn trend(&self, p: &mut Paint, x: f32, y: f32, w: f32, h: f32) {
        let c = self.colors;
        let px = self.dpr.round().max(1.0);
        let mut t = Text::default();
        t.signed(self.net, Style { digits: -1, ..self.cfg.style });
        let tone = if self.net < 0.0 { c.sold } else { c.bought };
        let cap = p.caps[Font::Small as usize];
        let below = h >= 24.0 * self.dpr;
        let (w, h) = if below {
            p.text(Font::Small, t.bytes(), At { x, y: y + h - cap / 2.0, side: 0.0 }, tone);
            (w, h - cap - 4.0 * self.dpr)
        } else {
            // As wide as it gets, so the chart does not breathe with it.
            let said = p.width(Font::Small, b"+00.0K") + 5.0 * self.dpr;
            p.text(Font::Small, t.bytes(), At { x: x + w - said + 5.0 * self.dpr, y: y + h / 2.0, side: 0.0 }, tone);
            (w - said, h)
        };
        let most = self.spark.iter().flatten().fold(1e-30f32, |a, v| a.max(*v));
        let (zero, half) = ((y + h / 2.0).round(), (h / 2.0).floor());
        p.rect(x, zero, w, px, faint(c.text, 0.2));
        let at = |i: usize| (x + w * i as f32 / SPARKS as f32).round();
        for (i, [bought, sold]) in self.spark.iter().enumerate() {
            let (from, wide) = (at(i), (at(i + 1) - at(i) - px).max(px));
            let glow = 0.45 + 0.55 * (i + 1) as f32 / SPARKS as f32;
            // By the square root: one large trade does not flatten the rest.
            let [up, down] = [bought, sold].map(|v| ((v / most).sqrt() * half).round());
            p.rect(from, zero - up, wide, up, faint(c.bought, glow));
            p.rect(from, zero + px, wide, down, faint(c.sold, glow));
        }
    }

    /// The chart and two of the gauges in one row, the line beside the price being the first of the three.
    fn beside(&self, p: &mut Paint, x: f32, y: f32, w: f32, h: f32) {
        let (gap, inset) = ((14.0 * self.dpr).round(), (3.0 * self.dpr).round());
        let each = if self.cfg.gauges { ((w - if self.cfg.spark { 110.0 * self.dpr } else { 0.0 }) / 2.0 - gap).within(66.0 * self.dpr, 110.0 * self.dpr).floor() } else { 0.0 };
        let taken = if self.cfg.gauges { (each + gap) * 2.0 } else { 0.0 };
        if self.cfg.spark && w - taken >= 72.0 * self.dpr {
            self.trend(p, x, y + inset, (w - taken).min(190.0 * self.dpr), h - inset * 2.0);
        }
        if self.cfg.gauges {
            for i in [1, 2] {
                self.gauge(p, i, x + w - (each + gap) * (3 - i) as f32 + gap, y + (h / 2.0).round(), each);
            }
        }
    }

    /// Of the row pointed at: how far off it is, all that rests up to it, and what taking that would cost a coin.
    fn said(&self, p: &mut Paint, i: usize, middle: f32) {
        let (Some(book), Some((px, _))) = (self.col(Kind::Book), self.pointer) else { return };
        let r = &self.rows[i];
        if r.cum.size <= 0.0 || px > book.x + book.w {
            return;
        }
        let price = r.bucket as f64 * self.info[2];
        let mut t = Text::default();
        t.signed((price / self.mid - 1.0) * 100.0, Style { digits: 2, commas: false }).say(b"%  ").push(SUM).push(b' ').size(r.cum.size, self.cfg.style).say(b"  ");
        self.money(&mut t).short(r.cum.value).say(b"  avg ");
        t.fixed(r.cum.value / r.cum.size, finer(self.cfg.decimals, self.info[1]), self.cfg.style.commas);
        let (row, pad) = (self.row(), (6.0 * self.dpr).round());
        let (wide, tall) = (p.width(Font::Plain, t.bytes()) + pad * 2.0, row + (4.0 * self.dpr).round());
        // On the far side of the row, away from the price, where the pointer does not cover what it reads.
        let over = r.ask && !self.cfg.facing;
        let y = self.y(r, middle) + if over { -tall } else { row };
        let y = if y < 0.0 || y + tall > self.size.1 { self.y(r, middle) + if over { row } else { -tall } } else { y };
        let x = (px - wide / 2.0).round().within(book.x, (book.x + book.w - wide).max(book.x));
        let edge = self.dpr.round().max(1.0);
        p.rect(x, y, wide, tall, faint(self.tone(r.ask), 0.9));
        p.rect(x + edge, y + edge, wide - edge * 2.0, tall - edge * 2.0, self.colors.surface);
        p.text(Font::Plain, t.bytes(), At { x: x + pad, y: y + tall / 2.0, side: 0.0 }, self.colors.text);
    }

    /// The book from afar: what rests in each slice of the price, all of it added up, the walls, and the rows' own part.
    fn strip(&self, p: &mut Paint) {
        let Some(c) = self.col(Kind::Strip) else { return };
        let count = self.slices[0].len();
        if count == 0 {
            return;
        }
        let colors = self.colors;
        let (px, h) = (self.dpr.round().max(1.0), self.size.1);
        let tall = h / 2.0 / count as f32;
        let y_of = |side: usize, i: f32| h / 2.0 + if side == 0 { i * tall } else { -i * tall };
        let most = self.strip_most[0].max(self.strip_most[1]).max(1e-300);
        let (room, books) = (c.w * 0.62, self.books.len().max(1));
        for (side, slices) in self.slices.iter().enumerate() {
            let tone = self.tone(side == 1);
            let mut cum = 0.0;
            let average = slices.iter().map(|s| s.size).sum::<f64>() / count as f64;
            for (i, s) in slices.iter().enumerate() {
                cum += s.size;
                let (a, b) = (y_of(side, i as f32).round(), y_of(side, i as f32 + 1.0).round());
                let (y, tall) = (a.min(b), (a - b).abs());
                let at = ((cum / most) as f32 * (c.w - px * 2.0)).round();
                // Where a book has ended, less is known: fainter.
                let known = 0.35 + 0.65 * s.known as f32 / books as f32;
                p.rect(c.x, y, at, tall, faint(tone, 0.17 * known));
                p.rect(c.x, y, (s.shown * room).round(), (tall - px).max(1.0), faint(tone, 0.75 * known));
            }
            // The two walls that stand out, by price.
            let mut named: [Option<usize>; 2] = [None; 2];
            for k in 0..2 {
                let clear = |i: usize| named.iter().flatten().all(|&n| n.abs_diff(i) as f32 * tall > 14.0 * self.dpr);
                let best = slices.iter().enumerate().filter(|(i, s)| s.size > average * 2.5 && *i as f32 * tall > 14.0 * self.dpr && (count - i) as f32 * tall > 22.0 * self.dpr && clear(*i)).fold(None, |m: Option<(usize, f64)>, (i, s)| if m.is_none_or(|m| s.size > m.1) { Some((i, s.size)) } else { m });
                named[k] = best.map(|b| b.0);
            }
            for i in named.into_iter().flatten() {
                let mut t = Text::default();
                t.fixed(slices[i].top.1, self.cfg.decimals, self.cfg.style.commas);
                let x = c.x + (slices[i].shown * room).round() + 4.0 * self.dpr;
                p.text(Font::Small, t.bytes(), At { x, y: y_of(side, i as f32 + 0.5), side: 0.0 }, colors.text);
            }
            // How far it goes, and all of it.
            let mut t = Text::default();
            t.share(if side == 1 { self.cfg.strip } else { -self.cfg.strip });
            let y = if side == 1 { 9.0 * self.dpr } else { h - 9.0 * self.dpr };
            p.text(Font::Small, t.bytes(), At { x: c.x + c.w - 3.0 * self.dpr, y, side: 1.0 }, faint(colors.text, 0.62));
            let mut t = Text::default();
            t.short(self.strip_most[side]);
            p.text(Font::Small, t.bytes(), At { x: c.x + 4.0 * self.dpr, y, side: 0.0 }, tone);
        }
        // The stretch the rows show.
        let slice = self.mid * self.cfg.strip / count as f64;
        let place = |price: f64| (f64::from(h) / 2.0 - (price - self.mid) / slice * f64::from(tall)) as f32;
        if let (Some(a), Some(b)) = (self.rows.first(), self.rows.last()) {
            let (a, b) = (place(a.bucket as f64 * self.info[2]).within(0.0, h).round(), place(b.bucket as f64 * self.info[2]).within(0.0, h).round());
            p.rect(c.x, a, c.w, (b - a).max(px), faint(colors.text, 0.06));
            p.rect(c.x, a, 2.0 * px, (b - a).max(px), faint(colors.text, 0.9));
        }
        p.rect(c.x, (h / 2.0).round(), c.w, px, faint(colors.mark, 0.9));
    }
}

/// Decimals that hold the market's own tick, where rows are coarser than it.
fn finer(decimals: usize, tick: f64) -> usize {
    let mut n = decimals;
    while tick > 0.0 && n < 16 && ((tick * 10f64.powi(n as i32)).round() / 10f64.powi(n as i32) - tick).abs() > tick * 1e-6 {
        n += 1;
    }
    n
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paint::{Glyph, FONTS, LETTERS, PLAIN};

    /// A book of a level each dollar, the same size all the way: bids from 100 down, asks from 101 up.
    fn flat(size: f64) -> Option<Book> {
        let mut b = Book::new(0);
        let side = |from: f64, by: f64| (0..200).flat_map(|i| [from + f64::from(i) * by, size]).collect::<Vec<_>>();
        b.load(&side(300.0, -1.0), &side(301.0, 1.0), false, 0.0);
        Some(b)
    }

    fn cfg(change: impl Fn(&mut [f64; CFG])) -> Cfg {
        let mut v = [0.0; CFG];
        // Rows of 20, a line in the middle, at most twenty shown.
        (v[0], v[2], v[4], v[7], v[9], v[16], v[17]) = (1.0, 20.0, 1.0, -1.0, 1.0, 60_000.0, 1.0);
        change(&mut v);
        Cfg::read(&v)
    }

    fn paint() -> Paint {
        let g = Glyph { u: 1, v: 1, w: 6.0, h: 8.0, step: 7.0, dx: 0.0, dy: -8.0 };
        Paint { glyphs: vec![g; FONTS * LETTERS], caps: [8.0; FONTS], phases: 1, ..Paint::default() }
    }

    fn view(cfg: Cfg, books: &[u32]) -> View {
        let mut v = View::new();
        v.size = (400.0, 400.0);
        v.start(books);
        v.set(cfg);
        // The book over the whole width; prices, sizes, bars.
        v.columns(&[11.0, 0.0, 400.0, 0.0, 0.0, 1.0, 0.0, 80.0, 0.0, 0.0, 2.0, 80.0, 80.0, 1.0, 0.0, 6.0, 200.0, 200.0, 0.0, 0.0]);
        v
    }

    fn placed(v: &View) -> Vec<(i64, bool, f32)> {
        v.rows.iter().map(|r| (r.bucket, r.ask, v.y(r, v.middle_y()))).collect()
    }

    #[test]
    fn a_click_is_the_price_of_its_row() {
        // The middle a row of its own: the last price there, a row's own on it, and none past the last one.
        let (mut books, view) = (vec![flat(1.0)], |c: Cfg| view(c, &[0]));
        let mut v = view(cfg(|c| c[4] = 2.0));
        v.read(&mut books, 0.0);
        let middle = v.middle_y();
        for r in &v.rows {
            assert_eq!(v.price_at(10.0, v.y(r, middle) + 1.0), r.bucket as f64);
        }
        assert_eq!(v.price_at(10.0, middle + 1.0), v.last);
        assert!(v.price_at(10.0, 5_000.0).is_nan());
        // The last price written over its row: that one there, and the rows beside it their own.
        let mut v = view(cfg(|c| c[4] = 4.0));
        v.read(&mut books, 0.0);
        v.last = 299.6;
        let at = |bucket: i64| v.rows.iter().find(|r| !r.ask && r.bucket == bucket).map(|r| v.price_at(10.0, v.y(r, v.middle_y()) + 1.0));
        assert_eq!([at(300), at(299), at(298)], [Some(300.0), Some(299.6), Some(298.0)]);
        // The sides facing each other: bids on the left, asks on the right of the same height.
        let mut v = facing(|_| {});
        v.read(&mut books, 0.0);
        assert_eq!([(50.0, 45.0), (250.0, 45.0), (50.0, 5.0)].map(|(x, y)| v.price_at(x, y)), [299.0, 302.0, v.last]);
    }

    #[test]
    fn the_ladder_fills_the_screen_about_the_price() {
        let mut all = [flat(1.0)];
        let mut v = view(cfg(|_| {}), &[0]);
        v.read(&mut all, 0.0);
        let rows = placed(&v);
        assert_eq!(rows.first(), Some(&(310, true, 0.0)));
        assert_eq!(rows[9], (301, true, 180.0));
        assert_eq!(rows[10], (300, false, 200.0));
        assert_eq!(rows.last(), Some(&(291, false, 380.0)));
        assert_eq!(v.rows[0].cum.size, 10.0);
        assert_eq!((v.info[0], v.info[1], v.info[2]), (300.5, 1.0, 1.0));
    }

    #[test]
    fn a_row_between_the_sides_moves_the_bids_down_by_its_height() {
        let mut all = [flat(1.0)];
        let mut v = view(cfg(|c| c[4] = 2.0), &[0]);
        v.read(&mut all, 0.0);
        let rows = placed(&v);
        assert_eq!(v.middle_y(), 180.0);
        assert_eq!(rows.iter().find(|r| r.0 == 301).unwrap().2, 160.0);
        assert_eq!(rows.iter().find(|r| r.0 == 300).unwrap().2, 200.0);
    }

    #[test]
    fn the_rows_stand_still_until_the_price_nears_an_edge() {
        let mut all = [flat(1.0)];
        let mut v = view(cfg(|_| {}), &[0]);
        v.read(&mut all, 0.0);
        let move_to = |b: &mut Option<Book>, p: f64| b.as_mut().unwrap().load(&[p, 1.0, p - 1.0, 1.0], &[p + 1.0, 1.0, p + 2.0, 1.0], false, 0.0);
        move_to(&mut all[0], 304.0);
        v.read(&mut all, 0.0);
        v.draw(&mut paint(), 16.0);
        // The same price in the same place, the middle four rows up.
        assert_eq!(placed(&v).iter().find(|r| r.0 == 305).unwrap().2, 100.0);
        assert_eq!(v.middle_y(), 120.0);
        move_to(&mut all[0], 306.0);
        v.read(&mut all, 0.0);
        while v.draw(&mut paint(), 16.0) {}
        assert_eq!(v.middle_y(), 200.0);
    }

    #[test]
    fn scrolled_by_hand_it_stays_until_centred() {
        let mut all = [flat(1.0)];
        let mut v = view(cfg(|_| {}), &[0]);
        v.read(&mut all, 0.0);
        v.scroll(30.0);
        v.read(&mut all, 0.0);
        while v.draw(&mut paint(), 16.0) {}
        v.read(&mut all, 0.0);
        let rows = placed(&v);
        assert!(!v.follow && rows.iter().all(|r| r.1));
        assert_eq!((rows[0].0, v.rows[0].cum.size), (340, 40.0));
        v.centre();
        while v.draw(&mut paint(), 16.0) {}
        assert_eq!(v.middle_y(), 200.0);
    }

    #[test]
    fn empty_rows_are_passed_over_when_asked() {
        let mut b = Book::new(0);
        b.load(&[100.0, 1.0, 90.0, 2.0, 50.0, 3.0], &[101.0, 1.0, 140.0, 5.0], false, 0.0);
        let mut v = view(cfg(|c| c[3] = 1.0), &[0]);
        v.read(&mut [Some(b)], 0.0);
        assert_eq!(placed(&v), [(140, true, 160.0), (101, true, 180.0), (100, false, 200.0), (90, false, 220.0), (50, false, 240.0)]);
    }

    #[test]
    fn exchanges_are_kept_apart_top_to_bottom() {
        let mut all = [flat(1.0), flat(3.0)];
        all[1].as_mut().unwrap().apply(&[], &[305.0, 9.0], 0.0);
        let mut v = view(cfg(|_| {}), &[0, 1]);
        v.read(&mut all, 0.0);
        let i = v.rows.iter().position(|r| r.bucket == 305 && r.ask).unwrap();
        assert_eq!((v.cells[i * 2].size, v.cells[i * 2 + 1].size, v.rows[i].sum.size), (1.0, 9.0, 10.0));
        assert_eq!(v.cells.len(), v.rows.len() * 2);
        assert_eq!(v.most.size, 10.0);
    }

    #[test]
    fn a_row_that_comes_while_the_sum_moves_does_not_stand_out_of_it() {
        let mut b = Book::new(0);
        b.load(&[100.0, 10.0, 98.0, 1.0, 97.0, 1.0], &[101.0, 1.0], false, 0.0);
        let mut all = [Some(b)];
        let mut v = view(cfg(|c| (c[3], c[21]) = (1.0, 80.0)), &[0]);
        v.read(&mut all, 0.0);
        let mut p = Paint::default();
        v.draw(&mut p, 16.0);
        // The best bid shrinks, and a new one comes under it.
        all[0].as_mut().unwrap().apply(&[100.0, 1.0, 99.0, 1.0], &[], 0.0);
        v.read(&mut all, 100.0);
        v.draw(&mut p, 16.0);
        let bids: Vec<f32> = v.rows.iter().zip(&v.shown).filter(|(r, _)| !r.ask).map(|(_, s)| s.cum).collect();
        assert_eq!(bids.len(), 4);
        assert!(bids.windows(2).all(|w| w[0] < w[1]), "{bids:?}");
    }

    #[test]
    fn a_bar_eases_to_its_size_and_then_nothing_moves() {
        let mut all = [flat(1.0)];
        let mut v = view(cfg(|c| c[21] = 80.0), &[0]);
        v.read(&mut all, 0.0);
        assert!(!v.draw(&mut paint(), 16.0));
        all[0].as_mut().unwrap().apply(&[300.0, 2.0], &[], 0.0);
        v.read(&mut all, 1.0);
        assert!(v.draw(&mut paint(), 16.0));
        let at = v.rows.iter().position(|r| r.bucket == 299).unwrap();
        // Half as long as the longest from now on: on its way there.
        assert!(v.shown[at].bar < 1.0 && v.shown[at].bar > 0.5);
        let mut frames = 0;
        while v.draw(&mut paint(), 16.0) {
            frames += 1;
        }
        assert_eq!(v.shown[at].bar, 0.5);
        assert!((10..90).contains(&frames), "{frames}");
    }

    #[test]
    fn every_number_is_centred_in_its_row() {
        let mut all = [flat(1.0)];
        let mut v = view(cfg(|c| c[4] = 0.0), &[0]);
        v.read(&mut all, 0.0);
        let mut p = paint();
        v.draw(&mut p, 16.0);
        let letters: Vec<_> = p.quads.iter().filter(|q| q.u != PLAIN).collect();
        assert!(letters.len() > 100);
        // Eight tall in a row of twenty: six over it, six under.
        assert!(letters.iter().all(|q| q.y.rem_euclid(20.0) == 6.0));
    }

    #[test]
    fn a_book_that_is_down_leaves_its_cells_empty_and_the_others_stand() {
        let mut all = [flat(1.0), flat(3.0)];
        all[1].as_mut().unwrap().synced = false;
        let mut v = view(cfg(|_| {}), &[0, 1]);
        v.read(&mut all, 0.0);
        assert_eq!(v.rows[0].sum.size, 1.0);
        // The first one down: the last price stands, with nothing new to say.
        all[0].as_mut().unwrap().synced = false;
        v.read(&mut all, 0.0);
        assert_eq!(v.mid, 300.5);
    }

    /// Bids on the left half, asks on the right: price, size and bars in each.
    fn facing(change: impl Fn(&mut [f64; CFG])) -> View {
        let mut v = view(cfg(|c| {
            (c[3], c[4], c[13], c[24]) = (1.0, 2.0, 1.0, 1.0);
            change(c);
        }), &[0]);
        let of = |kind: f64, x: f64, w: f64, side: f64, whose: f64| [kind, x, w, side, whose];
        let cols = [of(11.0, 0.0, 400.0, 0.0, 0.0), of(1.0, 120.0, 80.0, 1.0, 1.0), of(2.0, 40.0, 80.0, 1.0, 1.0), of(6.0, 0.0, 200.0, 1.0, 1.0), of(1.0, 200.0, 80.0, 0.0, 2.0), of(2.0, 280.0, 80.0, 0.0, 2.0), of(6.0, 200.0, 200.0, 0.0, 2.0)];
        v.columns(&cols.concat());
        v
    }

    #[test]
    fn facing_each_other_both_sides_go_down_from_the_top() {
        let mut all = [flat(1.0)];
        let mut v = facing(|_| {});
        v.read(&mut all, 0.0);
        let rows = placed(&v);
        assert_eq!(v.half(false), (0.0, 200.0));
        assert_eq!(v.half(true), (200.0, 200.0));
        assert_eq!(rows.len(), 38);
        for (bucket, ask, y) in rows {
            assert_eq!(y, 20.0 + 20.0 * (if ask { bucket - 301 } else { 300 - bucket }) as f32);
        }
        // Nothing is over the top; farther down, both move.
        v.scroll(5.0);
        v.read(&mut all, 0.0);
        while v.draw(&mut paint(), 16.0) {}
        assert_eq!(v.middle_y(), 0.0);
        v.scroll(-10.0);
        v.read(&mut all, 0.0);
        while v.draw(&mut paint(), 16.0) {}
        v.read(&mut all, 0.0);
        assert_eq!(placed(&v).iter().filter(|r| r.2 >= 20.0 && r.2 < 40.0).map(|r| r.0).collect::<Vec<_>>(), [311, 290]);
        assert_eq!(placed(&v).len(), 38);
    }

    #[test]
    fn facing_each_other_the_pointer_reads_the_side_it_is_on() {
        let mut all = [flat(1.0)];
        let mut v = facing(|_| {});
        v.read(&mut all, 0.0);
        let mut at = |x: f32, y: f32| {
            v.pointer = Some((x, y));
            v.hovered(v.middle_y()).map(|i| (v.rows[i].bucket, v.rows[i].ask))
        };
        assert_eq!((at(50.0, 45.0), at(250.0, 45.0), at(50.0, 5.0)), (Some((299, false)), Some((302, true)), None));
    }

    #[test]
    fn bars_grow_away_from_the_price_on_both_sides() {
        let mut all = [flat(1.0)];
        let mut v = facing(|c| (c[4], c[24]) = (0.0, 0.0));
        (v.colors.bid, v.colors.ask) = ([1, 1, 1, 255], [2, 2, 2, 255]);
        v.read(&mut all, 0.0);
        let mut p = paint();
        v.draw(&mut p, 16.0);
        let bars: Vec<_> = p.quads.iter().filter(|q| q.u == PLAIN && q.h == 19.0).map(|q| (q.x, q.w)).collect();
        assert_eq!(bars.len(), 40);
        assert!(bars.iter().all(|b| *b == (0.0, 200.0) || *b == (200.0, 200.0)));
        // Half the size, half as long, from the middle still.
        all[0].as_mut().unwrap().apply(&[300.0, 0.5], &[301.0, 0.5], 0.0);
        v.read(&mut all, 0.0);
        v.draw(&mut p, 16.0);
        let first: Vec<_> = p.quads.iter().filter(|q| q.u == PLAIN && q.h == 19.0 && q.y == 0.0).map(|q| (q.x, q.w)).collect();
        assert_eq!(first, [(200.0, 100.0), (100.0, 100.0)]);
    }

    #[test]
    fn an_exchange_pointed_at_stands_out_of_bars_that_are_not_split() {
        let mut all = [flat(1.0), flat(3.0)];
        let mut v = view(cfg(|c| c[4] = 0.0), &[0, 1]);
        v.colors.bid = [1, 1, 1, 255];
        v.read(&mut all, 0.0);
        let bars = |v: &mut View| {
            let mut p = paint();
            v.draw(&mut p, 16.0);
            p.quads.iter().filter(|q| q.u == PLAIN && q.h == 19.0 && q.y == 200.0).map(|q| (q.x, q.w)).collect::<Vec<_>>()
        };
        assert_eq!(bars(&mut v), [(200.0, 200.0)]);
        v.focus = Some(1);
        assert_eq!(bars(&mut v), [(200.0, 200.0), (250.0, 150.0)]);
    }

    #[test]
    fn gauges_and_the_small_chart_stand_either_side_of_the_large_price() {
        let mut b = flat(1.0).unwrap();
        // Bids three times the asks, and growing; bought two, sold one.
        for i in 0..20 {
            b.apply(&[300.0 - f64::from(i), 3.0], &[], 60_000.0);
        }
        b.trade(60_000.0, 301.0, 2.0, true);
        b.trade(60_000.0, 300.0, 1.0, false);
        let mut all = [Some(b)];
        let mut v = view(cfg(|c| (c[4], c[29], c[30]) = (3.0, 1.0, 1.0)), &[0]);
        v.colors.bought = [2, 2, 2, 255];
        v.colors.sold = [3, 3, 3, 255];
        v.read(&mut all, 60_500.0);
        assert_eq!((v.net, v.spark[SPARKS - 1], v.lean[1]), (1.0, [2.0, 1.0], 1.0));
        assert!(v.lean[0] > 0.45 && v.lean[0] < 0.52 && v.lean[2] > 0.4, "{:?}", v.lean);
        let mut p = paint();
        v.draw(&mut p, 16.0);
        let [up, down] = [2u8, 3].map(|c| p.quads.iter().filter(|q| q.u == PLAIN && q.color[0] == c && q.w > 0.0 && q.h > 0.0).map(|q| (q.x, q.y, q.h)).collect::<Vec<_>>());
        assert_eq!((up.len(), down.len()), (1, 1));
        // The less of the two shorter, from the other side of the same line, and left of the price.
        assert!(up[0].2 > down[0].2 && down[0].1 == up[0].1 + up[0].2 + 1.0 && up[0].0 < 200.0, "{up:?} {down:?}");
        // Scrolled so far that hardly an ask is on screen, the bids are no heavier for it.
        let before = v.lean;
        v.scroll(8.0);
        v.read(&mut all, 60_500.0);
        assert_eq!(v.lean, before);
        // Too narrow for them: the line under the price instead, and nothing over the edge.
        v.columns(&[11.0, 0.0, 130.0, 0.0, 0.0, 1.0, 0.0, 80.0, 0.0, 0.0]);
        v.draw(&mut p, 16.0);
        assert!(p.quads.iter().filter(|q| q.color[0] == 2 && q.u == PLAIN).count() == 0);
    }

    #[test]
    fn the_last_price_is_written_in_the_row_it_is_at() {
        let mut all = [flat(1.0)];
        let mut v = view(cfg(|c| c[4] = 4.0), &[0]);
        v.colors.bought = [1, 2, 3, 255];
        let tag = |v: &mut View, all: &mut [Option<Book>]| {
            v.read(all, 0.0);
            let mut p = paint();
            v.draw(&mut p, 16.0);
            p.quads.iter().filter(|q| q.u == PLAIN && q.color == [1, 2, 3, 255]).map(|q| (q.x, q.y, q.w, q.h)).collect::<Vec<_>>()
        };
        all[0].as_mut().unwrap().trade(0.0, 300.0, 1.0, false);
        all[0].as_mut().unwrap().trade(1.0, 301.0, 1.0, true);
        assert_eq!(tag(&mut v, &mut all), [(0.0, 180.0, 80.0, 19.0)]);
        // Off the screen, or its row being elsewhere: nowhere.
        all[0].as_mut().unwrap().trade(2.0, 390.0, 1.0, true);
        assert_eq!(tag(&mut v, &mut all), []);
    }

    #[test]
    fn round_sums_are_marked_once_each_and_keep_their_step() {
        let mut all = [flat(1.0)];
        let mut v = view(cfg(|c| c[26] = 1.0), &[0]);
        v.read(&mut all, 0.0);
        // Ten rows of about 300 dollars a side.
        assert_eq!(v.round, 1_000.0);
        let mut p = paint();
        v.colors.text = [9, 9, 9, 255];
        v.draw(&mut p, 16.0);
        let line = faint([9, 9, 9, 255], 0.28);
        let mut at: Vec<_> = p.quads.iter().filter(|q| q.u == PLAIN && q.h == 1.0 && q.w == 200.0 && q.color == line).map(|q| q.y).collect();
        at.dedup();
        // 301 to 304 pass a thousand, to 307 two, to 310 three; bids 300 to 297, 294; the tenth ends at 2,955.
        assert_eq!(at, [0.0, 60.0, 120.0, 279.0, 339.0]);
        for (size, round) in [(2.0, 1_000.0), (3.0, 2_000.0), (2.0, 2_000.0), (0.5, 500.0)] {
            all[0] = flat(size);
            v.read(&mut all, 0.0);
            assert_eq!(v.round, round, "{size}");
        }
    }

    #[test]
    fn nothing_breaks_before_a_book_comes_or_on_a_panel_too_small() {
        for (middle, facing) in [(1.0, 0.0), (2.0, 0.0), (3.0, 0.0), (4.0, 0.0), (1.0, 1.0), (2.0, 1.0), (3.0, 1.0), (4.0, 1.0)] {
            let mut v = view(cfg(|c| {
                (c[4], c[13], c[19], c[20]) = (middle, facing, 0.05, 0.005);
                c[22..].fill(1.0);
            }), &[0]);
            v.read(&mut [Some(Book::new(0))], 0.0);
            assert!(!v.draw(&mut paint(), 16.0));
            v.read(&mut [None], 0.0);
            let mut all = [flat(1.0)];
            for size in [(0.0, 0.0), (1.0, 1.0), (30.0, 25.0), (2_000.0, 3_000.0)] {
                v.size = size;
                v.pointer = Some((1.0, 1.0));
                let w = f64::from(size.0);
                v.columns(&[11.0, 0.0, w, 0.0, 0.0, 6.0, 0.0, w, 0.0, 0.0, 10.0, 0.0, w, 0.0, 0.0, 9.0, 0.0, 50.0, 0.0, 7.0, 8.0, 0.0, w, 0.0, 0.0, 7.0, 0.0, w, 0.0, 0.0, 1.0, 0.0, w, 0.0, 2.0]);
                v.read(&mut all, 0.0);
                v.draw(&mut paint(), 16.0);
            }
        }
    }

    #[test]
    fn the_book_within_a_distance_says_whether_every_exchange_reaches_it() {
        let mut short = Book::new(0);
        short.load(&[300.0, 1.0], &[301.0, 1.0], false, 0.0);
        let mut all = [flat(1.0), Some(short)];
        let mut v = view(cfg(|c| c[20] = 0.1), &[0, 1]);
        v.read(&mut all, 0.0);
        assert!(!v.reach[0].whole);
        // 270.45 to 300.5: 30 levels, and the other's one.
        assert_eq!(v.reach[0].sum.size, 31.0);
        v.start(&[0]);
        v.read(&mut all, 1_000.0);
        assert!(v.reach[0].whole);
    }
}
