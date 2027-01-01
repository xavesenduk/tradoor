// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto and contributors, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Frost Script: tradoor's own small language for indicators and strategies.
//!
//! ```text
//! // Relative Strength Index
//! pane own
//! input length = 14 min 2 max 1000
//! move = change(close)
//! gain = rma(max(move, 0), length)
//! loss = rma(max(-move, 0), length)
//! plot(100 - 100 / (1 + gain / loss), "RSI", purple)
//! ```
//!
//! Safe by what it is, not by what it forbids. A script is read and run here,
//! by this crate, and nowhere becomes code a browser or server runs; the
//! language has no word for the page, the network, storage, an account or the
//! clock, so there is nothing for a script to reach. It reads candles and gives
//! back numbers, colours and short texts: lines, marks, shapes and a table to
//! draw. Every limit is checked — the text's length, how deep it nests, how
//! large it grows when its functions are written out, how many things it draws,
//! how much it keeps, how far it looks back, how often a loop goes round and how
//! much work it does in all — so a script always ends, and one that asks too
//! much ends with an error saying which line.
mod compile;
mod run;
mod strategy;
mod syntax;

pub use strategy::{Exit, Funding, Inner, Reason, Report, Settings, Size, Trade, MAX_ASKED, MAX_TRADES};
pub use syntax::At;

/// The longest script, in bytes.
pub const MAX_SOURCE: usize = 40_000;
pub const MAX_TOKENS: usize = 12_000;
/// How deep brackets and blocks nest.
pub const MAX_DEPTH: usize = 40;
/// How deep one expression's tree grows: brackets, calls, and each `+` or `and` of a chain.
pub const MAX_TREE: usize = 100;
/// How deep the whole script goes once its functions are written out where they
/// are called: what bounds the stack its checking and running take.
pub const MAX_LEVEL: usize = 200;
/// What one call is given.
pub const MAX_ARGS: usize = 26;
/// A text's characters: a label's, a table cell's, one in quotes.
pub const MAX_TEXT: usize = 200;
/// A title's: a line's, a setting's label, a mark's name.
pub const MAX_TITLE: usize = 40;
pub const MAX_INPUTS: usize = 40;
/// What one choice setting offers.
pub const MAX_CHOICES: usize = 16;
/// Lines, histograms and levels together.
pub const MAX_PLOTS: usize = 32;
pub const MAX_FILLS: usize = 16;
pub const MAX_MARKS: usize = 16;
/// `alert(…)` calls in one script.
pub const MAX_ALERTS: usize = 8;
/// Steps a run for an alert may take: one at a close, over the bars it needs.
pub const ALERT_STEPS: u64 = 5_000_000;
// The chart keys each line, fill and mark a script draws for its style, and its candles' close as a line more.
const _: () = assert!(tradoor_core::studies::FORMULA_LINES.len() > MAX_PLOTS && tradoor_core::studies::FORMULA_FILLS.len() >= MAX_FILLS && tradoor_core::studies::FORMULA_MARKS.len() >= MAX_MARKS);
pub const MAX_BACKGROUNDS: usize = 4;
/// Variables, counting each use of a function's own.
pub const MAX_VARS: usize = 1_000;
pub const MAX_FUNCTIONS: usize = 64;
/// How large a script may grow once every function is written out where it is called.
pub const MAX_NODES: usize = 60_000;
/// The longest length an average or window takes.
pub const MAX_LENGTH: usize = 5_000;
/// The most rows `profile(length, rows)` spreads its volume over.
pub const MAX_PROFILE_ROWS: usize = 500;
/// How far `x[n]` looks back.
pub const MAX_LOOKBACK: usize = 5_000;
/// Past values kept at once, every window and every `[n]` together: what bounds
/// a script's memory, 8 MB of them.
pub const MAX_KEPT: usize = 1_000_000;
/// How often one loop goes round.
pub const MAX_LOOP: usize = 10_000;
/// Steps in one run over every bar: past this, the script stops with an error.
pub const MAX_STEPS: u64 = 40_000_000;
pub const MAX_BARS: usize = 100_000;
/// Other markets one script reads: `cvd("bybit-perp")`.
pub const MAX_MARKETS: usize = 40;
/// `compare(…)` calls in one script: the coins they name are lines the page draws, 150 of them at most.
pub const MAX_COMPARES: usize = 16;
/// Higher timeframes one script reads: `high("1D", 1)`.
pub const MAX_TIMEFRAMES: usize = 8;
pub const MAX_LISTS: usize = 32;
/// What one list holds: pushed when full, its oldest value is let go.
pub const MAX_LIST: usize = 5_000;
/// Shapes kept at once: past these, the oldest is let go as a new one is drawn.
pub const MAX_LINES: usize = 500;
pub const MAX_LABELS: usize = 500;
pub const MAX_BOXES: usize = 200;
/// The chart's drawing tools a script draws: fewer, as some read the bars as they are painted.
pub const MAX_DRAWINGS: usize = 50;
pub const TABLE_COLUMNS: usize = 4;
pub const TABLE_ROWS: usize = 16;
/// How far past the newest bar a shape may reach, in bars.
pub const MAX_AHEAD: f64 = 500.0;

/// What went wrong, and where: line and column from 1, or 0 for the script as a whole.
#[derive(Clone, Debug, PartialEq)]
pub struct Error {
    pub line: u32,
    pub col: u32,
    pub message: String,
}

impl Error {
    pub(crate) fn at(at: At, message: impl Into<String>) -> Self {
        Self { line: at.line, col: at.col, message: message.into() }
    }

    pub(crate) fn whole(message: impl Into<String>) -> Self {
        Self { line: 0, col: 0, message: message.into() }
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.line == 0 { write!(f, "{}", self.message) } else { write!(f, "line {}: {}", self.line, self.message) }
    }
}

/// What a setting is, and so how the page asks for it. Its value is always a number.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InputKind {
    Number,
    /// 1 or 0.
    Bool,
    /// A colour, as `0xRRGGBBAA`.
    Colour,
    /// Which of its `options`, from 0.
    Choice,
    /// A moment, in milliseconds since 1970, UTC.
    Time,
}

/// One setting a script offers: `input length = 14 min 2 max 500`.
#[derive(Clone, Debug, PartialEq)]
pub struct InputSpec {
    pub name: String,
    pub label: String,
    pub kind: InputKind,
    pub default: f64,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub step: f64,
    /// A choice's texts.
    pub options: Vec<String>,
    /// What it was run with.
    pub value: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlotKind {
    Line,
    Histogram,
    /// A horizontal level: `hline`.
    Level,
}

/// How a line is drawn through its values.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlotStyle {
    Line,
    /// Each value held flat until the next.
    Steps,
    /// A dot a bar, with nothing between.
    Dots,
    Dashed,
    Dotted,
}

/// The candles a script reads, oldest first, every column as long as the others.
pub struct Bars<'a> {
    pub time: &'a [f64],
    pub open: &'a [f64],
    pub high: &'a [f64],
    pub low: &'a [f64],
    pub close: &'a [f64],
    pub volume: &'a [f64],
    /// What market buyers took, where the exchange says: below 0, NaN or past its end where it does not.
    pub buy: &'a [f64],
    /// Other markets the script reads, as it names them, their bars matched to these.
    pub others: &'a [Other<'a>],
}

/// Another market's bars at the chart's times: a value a bar, NaN where it had none, an
/// empty column where the market is not listed at all.
pub struct Other<'a> {
    /// As the script names it: `bybit-perp`, `okx-spot:ETHUSDT`.
    pub market: &'a str,
    pub open: &'a [f64],
    pub high: &'a [f64],
    pub low: &'a [f64],
    pub close: &'a [f64],
    pub volume: &'a [f64],
    /// Below 0 or NaN where the exchange does not say.
    pub buy: &'a [f64],
}

impl Bars<'_> {
    pub fn len(&self) -> usize {
        self.close.len()
    }

    pub fn is_empty(&self) -> bool {
        self.close.is_empty()
    }
}

/// `compare(coins, color, width, since, names, bold)`: coins as lines of per cent, all on one scale. Only what is
/// asked: the closes are read, counted and drawn apart from the script and the chart (crates/spaghetti-wasm).
#[derive(Clone, Debug, PartialEq)]
pub struct Compared {
    /// `top 100`, `watchlist`, `my list`, `chart`, or coins with commas between.
    pub coins: String,
    /// Its colour, one for all of them, or NaN where each has its own; the width; what the per cent counts from (0 the
    /// first bar on screen, 1 the day, 2 the week, 3 the month); how many are named; 1 where it stands out.
    pub look: [f64; 5],
}

/// Colours are `0xRRGGBBAA`; 0 is none.
#[derive(Clone, Debug, PartialEq)]
pub struct Plot {
    pub title: String,
    pub kind: PlotKind,
    pub style: PlotStyle,
    /// None: the chart's own, as a histogram's above zero and below.
    pub color: Option<u32>,
    pub width: f32,
    /// Bars it is moved by: to the right where above 0, into the space ahead of the newest.
    pub offset: i32,
    /// One a bar; NaN where it has none.
    pub values: Vec<f64>,
    /// One a bar where the script colours the line bar by bar.
    pub colors: Option<Vec<u32>>,
}

/// `candles(open, high, low, close, …)` or `ohlc(…)`: a candle or a bar each, drawn as the chart's are.
#[derive(Clone, Debug, PartialEq)]
pub struct Candles {
    pub title: String,
    /// Bars rather than candles: a tick left for the open, right for the close.
    pub ohlc: bool,
    /// Open, high, low, close a bar; NaN in any where there is no candle.
    pub bars: Vec<[f64; 4]>,
    /// A colour a bar for each the script gives, else None: the body's (0 no candle; else the
    /// chart's up and down), the wicks' (0 none; else the body's), the border's (0 none; else none).
    pub paint: [Option<Vec<u32>>; 3],
}

#[derive(Clone, Debug, PartialEq)]
pub struct Fill {
    pub upper: usize,
    pub lower: usize,
    pub color: u32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Mark {
    pub text: String,
    pub above: bool,
    pub color: u32,
    /// One a bar: whether the mark is there.
    pub hits: Vec<bool>,
}

/// A straight line between two points, each a bar's place (0 the first bar; past the newest is ahead of it) and a price.
#[derive(Clone, Debug, PartialEq)]
pub struct LineArt {
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
    pub color: u32,
    pub width: f32,
    /// 0 solid, 1 dashed, 2 dotted.
    pub style: u8,
    /// 0 its own length, 1 on to the left, 2 to the right, 3 both ways.
    pub extend: u8,
    /// `behind`: under the candles or over them, whichever its script is; none, with its script.
    pub behind: Option<bool>,
}

/// A text at a point.
#[derive(Clone, Debug, PartialEq)]
pub struct LabelArt {
    pub x: f64,
    pub y: f64,
    pub text: String,
    /// Its box; a plain label's text. 0: the chart's own.
    pub color: u32,
    /// 0: whichever of dark and light reads on its box.
    pub text_color: u32,
    /// 0 above the point, 1 below, 2 left of it, 3 right, 4 on it.
    pub place: u8,
    /// 0 tiny, 1 small, 2 normal, 3 large.
    pub size: u8,
    /// Text alone, no box.
    pub plain: bool,
    /// `behind`: under the candles or over them, whichever its script is; none, with its script.
    pub behind: Option<bool>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct BoxArt {
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
    pub fill: u32,
    pub border: u32,
    pub width: f32,
    /// `behind`: under the candles or over them, whichever its script is; none, with its script.
    pub behind: Option<bool>,
}

/// One of the chart's drawing tools: `drawing(kind, x1, y1, …)`.
#[derive(Clone, Debug, PartialEq)]
pub struct DrawingArt {
    /// An index into `tradoor_core::studies::DRAWING_KINDS`.
    pub kind: u8,
    /// A bar's place (or `rightedge` less some) and a price each.
    pub points: Vec<(f64, f64)>,
    pub text: String,
    /// More of its settings, `key=value` pairs joined by `;`, as the chart keeps a drawing's.
    pub options: String,
    /// 0: the tool's own.
    pub color: u32,
    /// 0: the tool's own.
    pub width: f32,
    /// 0 solid, 1 dashed, 2 dotted.
    pub style: u8,
    /// `behind`: under the candles or over them, whichever its script is; none, with its script.
    pub behind: Option<bool>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Cell {
    pub col: u8,
    pub row: u8,
    pub text: String,
    pub color: u32,
    pub background: u32,
}

/// A small table in a corner of the pane.
#[derive(Clone, Debug, PartialEq)]
pub struct Table {
    /// 0 top, 1 middle, 2 bottom.
    pub down: u8,
    /// 0 left, 1 centre, 2 right.
    pub across: u8,
    pub cells: Vec<Cell>,
}

/// One `alert(…)` of the script: the mark it draws (in `Output::marks`, its
/// hits the bars it held on), and its text where it held on the newest bar.
#[derive(Clone, Debug, PartialEq)]
pub struct Alerted {
    pub mark: usize,
    pub text: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Output {
    pub own_pane: bool,
    pub plots: Vec<Plot>,
    pub candles: Option<Candles>,
    pub fills: Vec<Fill>,
    pub marks: Vec<Mark>,
    /// Each a colour a bar behind the chart; 0 where there is none.
    pub backgrounds: Vec<Vec<u32>>,
    /// The candles' colours a bar each, where the script sets them; 0 leaves a candle as it is.
    pub bar_colors: Option<Vec<u32>>,
    pub lines: Vec<LineArt>,
    pub labels: Vec<LabelArt>,
    pub boxes: Vec<BoxArt>,
    pub drawings: Vec<DrawingArt>,
    pub table: Option<Table>,
    /// Other markets it read and was not given, as it names them: give them, and run it again.
    pub wanted: Vec<String>,
    /// The markets given it that it read: the rest it no longer needs.
    pub read: Vec<String>,
    /// Drawn in the candle pane along its foot: its height and the gap above it, in percent of the pane.
    pub overlay: Option<(f64, f64)>,
    /// The candles are drawn over it, where it is on the price chart.
    pub behind: bool,
    /// Its name in the legend, where it gives one.
    pub title: Option<String>,
    /// Its `alert(…)` calls, in order.
    pub alerts: Vec<Alerted>,
}

/// What a script offers and draws, read without running it: for its settings and the editor.
#[derive(Clone, Debug, PartialEq)]
pub struct Description {
    pub own_pane: bool,
    /// The candles are drawn over it, unless its reader has it otherwise.
    pub behind: bool,
    pub inputs: Vec<InputSpec>,
    pub plots: Vec<(String, PlotKind, Option<u32>)>,
    pub marks: Vec<String>,
    /// Whether it draws lines, labels or boxes, shades the background, colours candles, fills a table.
    pub draws: bool,
    /// Whether it gives orders: `long(…)` or `short(…)`, and so can be backtested.
    pub strategy: bool,
    /// How many `alert(…)` calls it makes: an alert may be set on it where any.
    pub alerts: usize,
    /// The coins its `compare(…)` lines ask for.
    pub compares: Vec<Compared>,
}

fn program(src: &str, inputs: &[f64]) -> Result<compile::Program, Error> {
    if src.len() > MAX_SOURCE {
        return Err(Error::whole(format!("a script is {MAX_SOURCE} characters at most")));
    }
    compile::compile(&syntax::parse(src)?, inputs)
}

/// Checked, and what it offers: an error points to its line and column.
pub fn describe(src: &str) -> Result<Description, Error> {
    describe_with(src, &[])
}

/// As `describe`, with these settings: they choose the coins a `compare(…)` asks for.
pub fn describe_with(src: &str, inputs: &[f64]) -> Result<Description, Error> {
    let p = program(src, inputs)?;
    Ok(Description {
        own_pane: p.own_pane,
        behind: p.behind,
        plots: p.plots.iter().map(|s| (s.title.clone(), s.kind, s.color)).collect(),
        marks: p.marks.iter().map(|m| m.text.clone()).collect(),
        draws: p.draws,
        strategy: p.orders.iter().any(|o| matches!(o, compile::Order::Long | compile::Order::Short)),
        alerts: p.alerts.len(),
        inputs: p.inputs,
        compares: p.compares,
    })
}

/// Run over `bars` with these settings, in the order the script writes them; missing ones take their default.
/// `decimals` is how many a price of this market is written with, for `price(x)` and `tick`.
pub fn run(src: &str, inputs: &[f64], bars: &Bars, decimals: u8) -> Result<Output, Error> {
    checked(bars)?;
    run::run(&program(src, inputs)?, bars, decimals.min(12), MAX_STEPS)
}

/// Bars a script can be run over: columns of one length, and not too many.
fn checked(bars: &Bars) -> Result<(), Error> {
    let n = bars.len();
    if [bars.time.len(), bars.open.len(), bars.high.len(), bars.low.len(), bars.volume.len()].iter().any(|l| *l != n) {
        return Err(Error::whole("the bars' columns differ in length"));
    }
    if n > MAX_BARS {
        return Err(Error::whole(format!("{MAX_BARS} bars at most")));
    }
    Ok(())
}

/// A script as it stood before the newest bar of its last run.
pub struct Live {
    /// What it was run over, all but that bar.
    over: u64,
    /// The script, its settings and where its bars start: one kept of each.
    whose: u64,
    program: compile::Program,
    saved: Option<run::Saved>,
}

/// Scripts kept so at most, the one run longest ago let go.
const MAX_LIVE: usize = 16;
/// Values of theirs kept so at most, 32 MB of them: the newest script's whatever its size.
const MAX_LIVE_VALUES: usize = 4_000_000;

/// As `run`, for a chart whose newest bar moves: only that bar is worked out again while `kept`
/// has the script from before it. What it gives is the same either way.
pub fn run_live(kept: &mut Vec<Live>, src: &str, inputs: &[f64], bars: &Bars, decimals: u8) -> Result<Output, Error> {
    checked(bars)?;
    let n = bars.len();
    let closed = |c: &[f64], h: u64| c[..c.len().min(n.saturating_sub(1))].iter().fold(mix(h, c.len() as u64), |h, v| mix(h, v.to_bits()));
    let first = |c: &[f64]| c.first().map_or(0, |v| v.to_bits());
    let whose = inputs.iter().map(|v| v.to_bits()).chain([u64::from(decimals), first(bars.time), first(bars.open)]).fold(words(src, 0), mix);
    let mut over = [bars.open, bars.high, bars.low, bars.close, bars.volume, bars.buy].iter().fold(whose, |h, c| closed(c, h));
    over = bars.time.iter().fold(over, |h, v| mix(h, v.to_bits()));
    for o in bars.others {
        over = [o.open, o.high, o.low, o.close, o.volume, o.buy].iter().fold(words(o.market, over), |h, c| closed(c, h));
    }
    let mut live = match kept.iter().position(|l| l.whose == whose).map(|i| kept.remove(i)) {
        Some(l) if l.over == over => l,
        // Another bar, or older ones before them: from the start, as it was written.
        Some(l) => Live { over, saved: None, ..l },
        None => Live { over, whose, program: program(src, inputs)?, saved: None },
    };
    let out = run::run_on(&live.program, bars, decimals.min(12), &mut live.saved, MAX_STEPS);
    let values = |l: &Live| l.saved.as_ref().map_or(0, run::Saved::values);
    while kept.len() >= MAX_LIVE || !kept.is_empty() && kept.iter().map(values).sum::<usize>() + values(&live) > MAX_LIVE_VALUES {
        kept.remove(0);
    }
    kept.push(live);
    out
}

/// A number worked into a fingerprint.
fn mix(h: u64, v: u64) -> u64 {
    let h = (h ^ v).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    h ^ (h >> 32)
}

/// A text worked into one.
fn words(text: &str, h: u64) -> u64 {
    text.bytes().fold(mix(h, text.len() as u64), |h, b| mix(h, u64::from(b)))
}

/// Run for its alerts, as the server weighs one at a close: as `run`, ending
/// with an error past `steps`, and refused for a script that reads other
/// markets, which are not given here.
pub fn run_alerts(src: &str, inputs: &[f64], bars: &Bars, decimals: u8, steps: u64) -> Result<Output, Error> {
    let p = program(src, inputs)?;
    if p.alerts.is_empty() {
        return Err(Error::whole("this script has no alert(condition, \"Text\")"));
    }
    run_alone(&p, bars, decimals, steps)
}

/// Run for the lines it draws, for an alert on one of them: as `run_alerts`,
/// with no `alert(…)` of its own needed.
pub fn run_lines(src: &str, inputs: &[f64], bars: &Bars, decimals: u8, steps: u64) -> Result<Output, Error> {
    run_alone(&program(src, inputs)?, bars, decimals, steps)
}

/// Run on its own market's bars alone.
fn run_alone(p: &compile::Program, bars: &Bars, decimals: u8, steps: u64) -> Result<Output, Error> {
    checked(bars)?;
    let out = run::run(p, bars, decimals.min(12), steps)?;
    if !out.wanted.is_empty() {
        return Err(Error::whole("an alert's script reads its own market alone"));
    }
    Ok(out)
}

/// The lines a script draws, by their titles in the order the chart keys them
/// (`p0`, `p1`…): its plots, histograms and levels, then its candles' close.
pub fn line_titles(src: &str, inputs: &[f64]) -> Result<Vec<String>, Error> {
    let p = program(src, inputs)?;
    Ok(p.plots.iter().map(|s| s.title.clone()).chain(p.candles.iter().map(|c| c.title.clone())).collect())
}

/// As `line_titles`, what each holds: its value a bar, NaN where it has none, and the bars the chart moves it by.
pub fn lines_of(out: &Output) -> Vec<(Vec<f64>, i32)> {
    let close = out.candles.iter().map(|c| (c.bars.iter().map(|b| b[3]).collect(), 0));
    out.plots.iter().map(|p| (p.values.clone(), p.offset)).chain(close).collect()
}

/// Run as a strategy over `bars`: its orders filled as the settings say, a bar's order of high and
/// low read from `inner` where it holds the bars inside it, a perpetual's `funding` paid as it settles.
pub fn backtest<'a>(src: &str, inputs: &[f64], bars: &'a Bars<'a>, decimals: u8, settings: Settings, inner: Inner<'a>, funding: Funding<'a>) -> Result<(Output, Report), Error> {
    checked(bars)?;
    let p = program(src, inputs)?;
    if !p.orders.iter().any(|o| matches!(o, compile::Order::Long | compile::Order::Short)) {
        return Err(Error::whole("a strategy enters with long(condition) or short(condition)"));
    }
    let broker = strategy::Broker::new(settings, inner, funding, run::interval_of(bars), bars.len());
    let (out, report) = run::run_with(&p, bars, decimals.min(12), Some(broker), MAX_STEPS)?;
    Ok((out, report.unwrap_or_default()))
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod strategy_tests;
