// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! The lines of a script's `compare(…)` on its Community card (`crate::showcase`): other coins, a line each, all on
//! one scale of per cent. The app draws them in a worker of its own (web/src/engine/spaghetti-worker.ts); here they
//! are laid out by the same maths (`tradoor_spaghetti_wasm`) and sent as each line's heights, a bar after another,
//! which the page joins up.
//!
//! Which coins a script asks for, in what colours, and how bars are numbered are the page's own rules
//! (web/src/lib/spaghetti.ts), as they are for a reader with no watchlist, no coins added and a dark theme. Both
//! are held to one file of cases, web/src/lib/spaghetti-cases.json.
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use serde_json::{json, Value};
use tradoor_codec::closes::Closes;
use tradoor_core::{Candle, ChartTimeframe, Interval};
use tradoor_frost_script::Compared;
use tradoor_render::Chart;
use tradoor_spaghetti_wasm::chart::{self, From, View, LINE};
use tradoor_spaghetti_wasm::field::{Field, BARS};
use tradoor_venues::Venue;

/// Lines one chart draws at most.
const MAX_COMPARED: usize = 150;
/// The time axis under the panes, as the chart draws it.
const TIME_AXIS: f32 = 22.0;

// ---------------------------------------------------------------- which markets, in which colours

/// `binance-perp:BTCUSDT`, as the page reads one.
fn is_market(s: &str) -> bool {
    let Some((venue, symbol)) = s.split_once(':') else { return false };
    let venue_ok = (2..=25).contains(&venue.len()) && !venue.starts_with('-') && venue.bytes().all(|b| b.is_ascii_lowercase() || b == b'-');
    venue_ok && (1..=40).contains(&symbol.len()) && symbol.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
}

/// A coin as a script writes it, as a market: `BTC`, `ETHUSDT`, `bybit-perp:HYPEUSDT`.
fn market_for(word: &str, top: &[String]) -> Option<String> {
    if word.contains(':') {
        return is_market(word).then(|| word.to_string());
    }
    let coin = word.to_uppercase();
    if coin.is_empty() || coin.len() > 30 || !coin.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()) {
        return None;
    }
    let symbol = if coin.len() > 4 && (coin.ends_with("USDT") || coin.ends_with("USDC")) { coin } else { format!("{coin}USDT") };
    // Listed by the thousand, where the coin costs next to nothing.
    let listed = [symbol.clone(), format!("1000{symbol}"), format!("1000000{symbol}")].into_iter().find(|s| top.contains(s));
    Some(format!("binance-perp:{}", listed.unwrap_or(symbol)))
}

/// What a `compare(…)` names: a set, or coins one by one.
enum Coins<'a> {
    Top(usize),
    Chart,
    /// The reader's watchlist or the coins they added: a card has no reader.
    Theirs,
    Named(&'a str),
}

fn coins_of(text: &str) -> Coins<'_> {
    let name = text.trim().to_lowercase();
    if let Some(n) = name.strip_prefix("top").map(str::trim_start).filter(|n| (1..=3).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit())) {
        return Coins::Top(n.parse().unwrap_or(0));
    }
    match name.as_str() {
        "chart" => Coins::Chart,
        "watchlist" | "my list" => Coins::Theirs,
        _ => Coins::Named(text),
    }
}

fn markets_of(text: &str, top: &[String], chart: &str) -> Vec<String> {
    match coins_of(text) {
        Coins::Top(n) => top.iter().take(n).map(|s| format!("binance-perp:{s}")).collect(),
        Coins::Chart => is_market(chart).then(|| chart.to_string()).into_iter().collect(),
        Coins::Theirs => Vec::new(),
        Coins::Named(list) => list.split(|c: char| c.is_whitespace() || c == ',').filter(|w| !w.is_empty()).filter_map(|w| market_for(w, top)).collect(),
    }
}

#[derive(Clone, Debug, PartialEq)]
struct Drawn {
    market: String,
    color: u32,
    width: f32,
    from: u32,
    bold: bool,
}

/// The lines a script's `compare(…)`s make, and how many of them are named: a market asked for twice is drawn once, as
/// the last asked. Those named one by one in bold come first, so that a full set never leaves them out.
fn drawn_lines(rows: &[Compared], top: &[String], chart: &str) -> (Vec<Drawn>, usize) {
    let named = rows.iter().filter(|r| r.look[4] == 1.0 && matches!(coins_of(&r.coins), Coins::Named(_)));
    let mut lines: Vec<Drawn> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for r in named.chain(rows) {
        let [color, width, from, _, bold] = r.look;
        // In tenths, as the page is told every width.
        let (width, bold) = (((width * 10.0).round() / 10.0) as f32, bold == 1.0);
        for market in markets_of(&r.coins, top, chart) {
            let had = at.get(&market).copied();
            if had.is_none() && lines.len() >= MAX_COMPARED {
                continue;
            }
            let color = if color.is_nan() { hue_of(&market) } else { color as u32 >> 8 };
            let line = Drawn { color, width: if bold { width.max(2.0) } else { width }, from: from as u32, bold, market };
            match had {
                Some(i) => lines[i] = line,
                None => {
                    at.insert(line.market.clone(), lines.len());
                    lines.push(line);
                }
            }
        }
    }
    (lines, rows.iter().map(|r| r.look[3].max(0.0) as usize).max().unwrap_or(0))
}

fn symbol_of(market: &str) -> &str {
    market.split_once(':').map_or(market, |(_, s)| s)
}

/// `ETH` of `binance-perp:ETHUSDT`; the thousands a small coin is listed by left out, as a per cent is the same.
fn coin_name(market: &str) -> &str {
    let symbol = symbol_of(market).split(['-', '_']).next().unwrap_or_default();
    let less = symbol.strip_prefix("1000").map(|s| s.trim_start_matches('0')).filter(|s| s.starts_with(|c: char| c.is_ascii_alphabetic())).unwrap_or(symbol);
    ["USDT", "USDC", "USD"].iter().find_map(|q| less.strip_suffix(q).filter(|s| !s.is_empty())).unwrap_or(less)
}

/// What it is priced in: `USDC` of `binance-perp:BTCUSDC`; nothing where the market's name does not say.
fn quote_name(market: &str) -> &str {
    if market.starts_with("hyperliquid-perp:") {
        return "USDC";
    }
    let symbol = symbol_of(market);
    (1..symbol.len()).find_map(|i| ["USDT", "USDC", "USD", "EUR", "KRW"].into_iter().find(|q| symbol[i..].strip_prefix(q).is_some_and(|rest| rest.is_empty() || rest.starts_with(['-', '_'])))).unwrap_or("")
}

/// `Binance` for spot, `Binance Perp` for the perpetuals.
fn venue_label(market: &str) -> &'static str {
    let label = market.split_once(':').and_then(|(v, _)| Venue::parse(v)).map_or("", Venue::label);
    label.strip_suffix(" Spot").unwrap_or(label)
}

/// What each line is called beside it: its coin, and where two are of one coin, what sets them apart as well.
fn line_names(markets: &[&str]) -> Vec<String> {
    let mut alike: HashMap<&str, Vec<&str>> = HashMap::new();
    for m in markets {
        alike.entry(coin_name(m)).or_default().push(m);
    }
    markets
        .iter()
        .map(|m| {
            let name = coin_name(m);
            let mut others = alike[name].iter().filter(|o| *o != m).peekable();
            if others.peek().is_none() {
                return name.to_string();
            }
            let quote = quote_name(m);
            format!("{name} {}", if !quote.is_empty() && others.all(|o| quote_name(o) != quote) { quote } else { venue_label(m) })
        })
        .collect()
}

/// A coin's colour on a dark theme: always the same one for it, whatever stands beside it.
fn hue_of(market: &str) -> u32 {
    let name = coin_name(market);
    // The two everyone looks for, as they are known.
    match name {
        "BTC" => return 0xf7931a,
        "ETH" => return 0x8a9bf0,
        _ => {}
    }
    let h = name.bytes().fold(2_166_136_261u32, |h, b| (h ^ u32::from(b)).wrapping_mul(16_777_619));
    hsl(f64::from(h % 360) / 360.0, 0.55 + f64::from((h >> 16) & 3) * 0.08, 0.6 + f64::from((h >> 20) & 3) * 0.035)
}

fn hsl(h: f64, s: f64, l: f64) -> u32 {
    let a = s * l.min(1.0 - l);
    let part = |n: f64| {
        let k = (n + h * 12.0) % 12.0;
        (255.0 * (l - a * (k - 3.0).min(9.0 - k).min(1.0).max(-1.0)) + 0.5).floor() as u32
    };
    part(0.0) << 16 | part(8.0) << 8 | part(4.0)
}

// ---------------------------------------------------------------- bars by number

/// How a timeframe's bars are numbered.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Numbering {
    /// One bar, in milliseconds, and when bar 0 opened.
    ms: i64,
    origin: i64,
    /// The length of the closes it is folded from, how many of them make a bar, and how many of them bar 0 opened at.
    pub interval: Interval,
    by: i64,
    shift: i64,
}

impl Numbering {
    /// None for a timeframe with no even length (months) or under a minute: it has no such lines.
    pub fn of(tf: ChartTimeframe) -> Option<Self> {
        let ms = tf.approx_ms();
        if matches!(tf.source().interval, Interval::Mo1 | Interval::S1) {
            return None;
        }
        let (interval, kept) = [Interval::D1, Interval::H4, Interval::H1, Interval::M30, Interval::M15, Interval::M5, Interval::M1].into_iter().filter_map(|i| Some((i, i.ms()?))).find(|(_, k)| ms % k == 0)?;
        // 1 January 2026.
        let origin = tf.align(1_767_225_600_000).rem_euclid(ms);
        Some(Self { ms, origin, interval, by: ms / kept, shift: origin / kept })
    }

    fn bar(&self, time: i64) -> i64 {
        (time - self.origin).div_euclid(self.ms)
    }

    /// The numbers of the first bars of today, this week and this month, UTC.
    fn starts(&self, now: i64) -> [i64; 3] {
        ["1d", "1w", "1M"].map(|tf| self.bar(ChartTimeframe::parse(tf).map_or(now, |t| t.align(now))))
    }

    /// How many of the kept closes these lines go back over: to where the month, week or day they count from began, or a card's width.
    pub fn back(&self, rows: &[Compared], now: i64) -> usize {
        let day = self.starts(now);
        let bars = rows.iter().map(|r| match r.look[2] as usize { n @ 1..=3 => self.bar(now) - day[n - 1] + 2, _ => 0 }).max().unwrap_or(0);
        (bars.max(ON_A_CARD) * self.by) as usize
    }
}

/// Bars on the widest card, about.
const ON_A_CARD: i64 = 160;

// ---------------------------------------------------------------- the closes

/// Closes at one bar length, for every script drawn at it.
#[derive(Clone)]
pub struct Table {
    n: Numbering,
    /// The server's coins, busiest first.
    top: Vec<String>,
    rows: HashMap<String, usize>,
    field: Arc<Field>,
}

impl Table {
    pub fn new(n: Numbering, closes: &[Closes], prices: &HashMap<String, f64>, now: i64) -> Self {
        let (mut field, mut rows, mut top) = (Field::default(), HashMap::new(), Vec::with_capacity(closes.len()));
        for c in closes {
            let row = field.add_row();
            let unit = 10f64.powi(i32::from(c.scale));
            field.put(row, c.ticks.iter().enumerate().map(|(k, t)| ((c.first + k as i64 - n.shift).div_euclid(n.by), *t as f64 / unit)));
            rows.insert(format!("binance-perp:{}", c.symbol), row);
            top.push(c.symbol.clone());
        }
        for (symbol, row) in top.iter().filter_map(|s| Some((s, *rows.get(&format!("binance-perp:{s}"))?))) {
            if let Some(price) = prices.get(symbol) {
                field.live(row, n.bar(now), *price);
            }
        }
        Self { n, top, rows, field: Arc::new(field) }
    }

    /// The markets these lines are of that it has no closes of.
    pub fn lacks(&self, compares: &[Compared], chart: &str) -> Vec<String> {
        let mut said = HashSet::new();
        drawn_lines(compares, &self.top, chart).0.into_iter().map(|l| l.market).filter(|m| !self.rows.contains_key(m) && said.insert(m.clone())).collect()
    }

    /// One of those, from its own bars.
    pub fn add(&mut self, market: String, bars: &[Candle]) {
        let field = Arc::make_mut(&mut self.field);
        let row = field.add_row();
        field.put(row, bars.iter().map(|b| (self.n.bar(b.open_time), b.close)));
        self.rows.insert(market, row);
    }
}

// ---------------------------------------------------------------- on a card

/// A script's lines, held beside its chart.
pub struct Lines {
    n: Numbering,
    field: Arc<Field>,
    chart: chart::Chart,
    drawn: Vec<(u32, String)>,
    /// When they were made: what day it was then is what a line of the day counts from.
    at: i64,
}

/// The script's own pane, by its name: none where it draws over the candles.
fn own_pane(chart: &Chart) -> Option<(&'static str, f32)> {
    chart.legend().panes.into_iter().find(|(group, _, over)| *group != "price" && !over).map(|(group, top, _)| (group, top))
}

impl Lines {
    /// The lines of `compares` that `table` has closes of, and the room their pane needs on `chart`.
    pub fn new(compares: &[Compared], table: &Table, market: &str, chart: &mut Chart, now: i64) -> Self {
        let (lines, names) = drawn_lines(compares, &table.top, market);
        let called = line_names(&lines.iter().map(|l| l.market.as_str()).collect::<Vec<_>>());
        let back = chart.theme().background;
        let mut own = chart::Chart::new(0);
        own.names = names;
        own.back = [back.r, back.g, back.b].map(|c| f32::from(c) / 255.0);
        let mut drawn = Vec::new();
        for (l, name) in lines.into_iter().zip(called) {
            let Some(row) = table.rows.get(&l.market) else { continue };
            own.lines.push(chart::Line { row: *row, color: [16, 8, 0].map(|by| ((l.color >> by) & 255) as f32 / 255.0), width: l.width, from: From::read(f64::from(l.from)), bold: l.bold });
            drawn.push((l.color, name));
        }
        // Many lines in a strip under the candles are a smudge: here they are what the chart is about.
        chart.resize(480.0, 270.0, 1.0);
        chart.render(now);
        if let Some((group, _)) = own_pane(chart) {
            chart.set_pane_weights(&format!("price:1,{group}:2"));
        }
        Self { n: table.n, field: table.field.clone(), chart: own, drawn, at: now }
    }

    /// The lines over `chart` as it was last drawn, for the page to join up and write on (web/src/community/still.ts):
    /// each line's heights in tenths of the screen's pixels, the first whole and the rest as steps from it. All else
    /// is in the page's own pixels.
    pub fn over(&mut self, chart: &Chart, height: f32, dpr: f32) -> Option<Value> {
        let legend = chart.legend();
        let own = own_pane(chart);
        let top = own.map_or(0.0, |(_, y)| y.round());
        // To the pane under it, or the time axis: a strip inside the price pane is none.
        let bottom = legend.panes.iter().filter(|(_, y, over)| !over && y.round() > top + 1.0).map(|(_, y, _)| y.round()).fold(height - TIME_AXIS, f32::min);
        let n = self.n;
        let (first, newest) = (n.bar(chart.bar_time_at(0.0)?), n.bar(chart.bar_time_at(1e9)?));
        let [day, week, month] = n.starts(self.at);
        let plot = f64::from(legend.axis_x);
        self.chart.view = View::read(&[chart.visible_from(), chart.right_room(), (newest - first) as f64, newest as f64, plot, f64::from(top), f64::from(bottom), day as f64, week as f64, month as f64, f64::from(own.is_some())]);
        let dpr = f64::from(dpr);
        self.chart.draw(&self.field, dpr);
        let frame = &self.chart.frame;
        // What the graphics chip is told in the app (`chart::Frame::info`): the first bar's column, pieces a line, bars a piece…
        let [column, parts, step, span, x, px, zero, per, _, decimals, ..] = frame.info;
        let [column, parts, step, span] = [column, parts, step, span].map(|v| v as usize);
        let tenth = |v: f64| (v * dpr * 10.0).round() as i64;
        let paths: Vec<Value> = frame
            .lines
            .chunks_exact(LINE)
            .filter_map(|l| {
                let (row, k) = (l[0] as usize, f64::from(l[1]));
                let heights: Vec<(usize, i64)> = (0..=parts)
                    .filter_map(|i| {
                        let price = f64::from(self.field.cells[row * BARS + (column + (i * step).min(span)) % BARS]);
                        (price > 0.0).then(|| (i, tenth(zero - (price * k - 1.0) * per)))
                    })
                    .collect();
                let (from, y) = *heights.first().filter(|_| heights.len() > 1)?;
                let color = format!("#{:02x}{:02x}{:02x}", (l[4] * 255.0).round() as u8, (l[5] * 255.0).round() as u8, (l[6] * 255.0).round() as u8);
                let steps: Vec<i64> = std::iter::once(y).chain(heights.windows(2).map(|w| w[1].1 - w[0].1)).collect();
                Some(json!([color, (f64::from(l[2]) * 20.0).round() / 10.0, from, steps]))
            })
            .collect();
        let tenths = |v: f64| (v * 10.0).round() / 10.0;
        let figure = |v: f64| (v * 1e6).round() / 1e6;
        let ink = chart.theme();
        let hex = |c: tradoor_render::Color| format!("#{:02x}{:02x}{:02x}", c.r, c.g, c.b);
        Some(json!({
            "top": top,
            "bottom": bottom,
            "plot": legend.axis_x,
            "apart": own.is_some(),
            "grid": hex(ink.border),
            "text": hex(ink.text),
            "decimals": decimals,
            // The first bar's x, a piece's length, the last piece's own, which may be shorter, and which it is.
            "x": [figure(x * dpr), figure(px * step as f64 * dpr), figure((x + span as f64 * px) * dpr), parts],
            "paths": paths,
            "ticks": frame.ticks.chunks_exact(2).map(|t| [tenths(t[0]), figure(t[1])]).collect::<Vec<_>>(),
            "names": frame.names.chunks_exact(3).filter_map(|n| self.drawn.get(n[0] as usize).map(|(color, name)| json!([tenths(n[1]), figure(n[2]), name, color]))).collect::<Vec<_>>(),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOUR: i64 = 3_600_000;

    fn row(v: &Value) -> Compared {
        let at = |i: usize| v[i].as_f64().unwrap_or(f64::NAN);
        // A script's colours have their opacity last.
        Compared { coins: v[0].as_str().unwrap().into(), look: [at(1) * 256.0 + 255.0, at(2), at(3), at(4), at(5)] }
    }

    fn strings(v: &Value) -> Vec<String> {
        v.as_array().unwrap().iter().map(|s| s.as_str().unwrap().to_string()).collect()
    }

    #[test]
    fn coins_colours_names_and_bars_are_the_pages_own() {
        let v: Value = serde_json::from_str(include_str!("../../../web/src/lib/spaghetti-cases.json")).unwrap();
        for c in v["lines"].as_array().unwrap() {
            let top = c["many"].as_u64().map_or_else(|| strings(&v["top"]), |n| (0..n).map(|i| format!("C{i}USDT")).collect());
            let rows: Vec<Compared> = c["rows"].as_array().unwrap().iter().map(row).collect();
            let (lines, names) = drawn_lines(&rows, &top, c["chart"].as_str().unwrap());
            let said: Vec<Value> = lines.iter().map(|l| json!([l.market, l.color, f64::from(l.width), l.from, u8::from(l.bold)])).collect();
            let same = |a: &Value, b: &Value| (0..5).all(|i| a[i].as_str() == b[i].as_str() && a[i].as_f64() == b[i].as_f64());
            assert_eq!((names as u64, said.len() as u64), (c["names"].as_u64().unwrap(), c["count"].as_u64().unwrap()), "{c}");
            for (got, want) in said.iter().zip(c["first"].as_array().unwrap()).chain(said.last().map(|l| (l, &c["last"]))) {
                assert!(same(got, want), "{got} for {want}");
            }
        }
        for m in v["markets"].as_array().unwrap() {
            let market = m[0].as_str().unwrap();
            assert_eq!(json!([market, coin_name(market), quote_name(market), hue_of(market)]), *m);
        }
        let alike = v["alike"].as_array().unwrap();
        let named = line_names(&alike.iter().map(|m| m[0].as_str().unwrap()).collect::<Vec<_>>());
        assert_eq!(named, alike.iter().map(|m| m[1].as_str().unwrap()).collect::<Vec<_>>());
        let now = v["now"].as_i64().unwrap();
        for b in v["bars"].as_array().unwrap() {
            let n = ChartTimeframe::parse(b[0].as_str().unwrap()).and_then(Numbering::of);
            let said = n.map_or(Value::Null, |n| { let [d, w, m] = n.starts(now); json!([n.interval.as_str(), n.by, n.shift, n.bar(now), d, w, m]) });
            assert_eq!(said, b[1], "{b}");
        }
    }

    fn compares(source: &str) -> Vec<Compared> {
        tradoor_frost_script::describe(source).unwrap().compares
    }

    /// Hourly closes from bar 1,000 to `last`, each coin rising by its own part of a hundredth a bar.
    fn table(coins: &[(&str, i64)], last: i64) -> Table {
        let closes: Vec<Closes> = coins.iter().map(|(s, by)| Closes { symbol: s.to_string(), scale: 2, first: 1_000, ticks: (0..=last - 1_000).map(|i| 10_000 + i * by).collect() }).collect();
        Table::new(Numbering::of(ChartTimeframe::parse("1h").unwrap()).unwrap(), &closes, &HashMap::new(), last * HOUR + 1)
    }

    fn drawn(source: &str, table: &Table, last: i64, size: (f32, f32), dpr: f32) -> Value {
        let mut chart = Chart::new(ChartTimeframe::parse("1h").unwrap());
        chart.set_candles((1_000..=last).map(|i| { let p = 100.0 + (i % 9) as f64; Candle { open_time: i * HOUR, open: p, high: p + 1.0, low: p - 1.0, close: p, volume: 1.0, quote_volume: None, taker_buy: None } }).collect());
        let time: Vec<f64> = (1_000..=last).map(|i| (i * HOUR) as f64).collect();
        let flat = vec![100.0; time.len()];
        let given = tradoor_frost_script::Bars { time: &time, open: &flat, high: &flat, low: &flat, close: &flat, volume: &flat, buy: &flat, others: &[] };
        let out = tradoor_frost_script::run(source, &[], &given, 2).unwrap();
        let (meta, values) = tradoor_frost_script_wasm::drawing(&out, time.len());
        chart.set_studies("fx-x");
        chart.set_formula("fx-x", "", &meta, &values, false);
        let mut lines = Lines::new(&compares(source), table, "binance-perp:BTCUSDT", &mut chart, last * HOUR + 1);
        chart.resize(size.0, size.1, dpr);
        chart.reset_view();
        chart.render(last * HOUR + 1);
        lines.over(&chart, size.1, dpr).unwrap()
    }

    #[test]
    fn a_card_is_sent_each_lines_heights_in_a_pane_of_its_own() {
        let t = table(&[("BTCUSDT", 1), ("ETHUSDT", 4), ("SOLUSDT", -2)], 1_300);
        let v = drawn("pane own\ncompare(\"top 50\")\ncompare(\"BTC\", orange, 2, names = 5, bold = true)", &t, 1_300, (480.0, 270.0), 2.0);
        let (top, bottom, plot) = (v["top"].as_f64().unwrap(), v["bottom"].as_f64().unwrap(), v["plot"].as_f64().unwrap());
        assert!(v["apart"] == json!(true) && bottom == 248.0);
        assert!((0.3..0.4).contains(&(top / 248.0)), "two thirds of the card are the lines': {top}");
        let paths = v["paths"].as_array().unwrap();
        assert_eq!(paths.len(), 3);
        assert_eq!((&paths[2][0], paths[2][1].as_f64()), (&json!("#ff9800"), Some(4.0)), "the bold one last, over the others, twice as wide on this screen");
        let [x, step, end, parts] = [0, 1, 2, 3].map(|i| v["x"][i].as_f64().unwrap());
        assert!((x + step * parts - end).abs() < 0.01 && x > -step && end < plot * 2.0 && end > plot * 2.0 - 60.0, "{}", v["x"]);
        for p in paths {
            let steps: Vec<i64> = p[3].as_array().unwrap().iter().map(|n| n.as_i64().unwrap()).collect();
            assert_eq!(steps.len() as f64, parts + 1.0);
            let ends = [steps[0], steps.iter().sum()].map(|y| y as f64 / 20.0);
            assert!(ends.iter().all(|y| *y > top && *y < bottom), "{ends:?}");
        }
        // All from one height, each to where its own rise takes it: ETH up, SOL down.
        let first = paths[0][3][0].as_i64().unwrap();
        assert!(paths.iter().all(|p| p[3][0].as_i64().unwrap() == first));
        let run = |i: usize| paths[i][3].as_array().unwrap()[1..].iter().map(|n| n.as_i64().unwrap()).sum::<i64>();
        assert!(run(0) < 0 && run(1) > 0 && run(2) < 0 && run(0) < run(2));
        let names: Vec<&str> = v["names"].as_array().unwrap().iter().map(|n| n[2].as_str().unwrap()).collect();
        assert_eq!(names, ["ETH", "BTC", "SOL"]);
        assert!(v["ticks"].as_array().unwrap().len() >= 2);
    }

    #[test]
    fn lines_over_the_candles_take_the_price_pane_and_one_listed_late_starts_where_it_does() {
        let mut t = table(&[("BTCUSDT", 1)], 1_300);
        assert_eq!(t.lacks(&compares("compare(\"BTC, bybit-perp:NEWUSDT, bybit-perp:NEWUSDT\")"), "x"), ["bybit-perp:NEWUSDT"]);
        let bars: Vec<Candle> = (1_280..=1_300).map(|i| Candle { open_time: i * HOUR, open: 5.0, high: 5.0, low: 5.0, close: 5.0, volume: 0.0, quote_volume: None, taker_buy: None }).collect();
        t.add("bybit-perp:NEWUSDT".into(), &bars);
        let v = drawn("compare(\"BTC, bybit-perp:NEWUSDT, okx-perp:GONEUSDT\")", &t, 1_300, (400.0, 300.0), 1.0);
        assert_eq!((&v["apart"], v["top"].as_f64(), v["bottom"].as_f64()), (&json!(false), Some(0.0), Some(278.0)));
        let paths = v["paths"].as_array().unwrap();
        assert_eq!(paths.len(), 2, "one it has no closes of has no line");
        let parts = v["x"][3].as_i64().unwrap();
        assert_eq!((&paths[0][2], paths[1][2].as_i64().unwrap(), paths[1][3].as_array().unwrap().len()), (&json!(0), parts - 20, 21));
        assert_eq!(v["names"].as_array().unwrap().iter().map(|n| n[2].as_str().unwrap()).collect::<HashSet<_>>(), HashSet::from(["BTC", "NEW"]));
    }

    #[test]
    fn as_many_closes_are_asked_for_as_the_lines_go_back() {
        let n = |tf: &str| Numbering::of(ChartTimeframe::parse(tf).unwrap()).unwrap();
        // 28 December, a Monday, at 13:07.
        let now = 1_798_463_220_000;
        assert_eq!(n("1h").back(&compares("compare(\"BTC\")"), now), 160);
        assert_eq!(n("3h").back(&compares("compare(\"BTC\")"), now), 480);
        assert_eq!(n("1h").back(&compares("compare(\"BTC\", since = month)\ncompare(\"ETH\", since = day)"), now), 27 * 24 + 13 + 2);
        assert_eq!(n("1m").back(&compares("compare(\"BTC\", since = day)"), now), 13 * 60 + 7 + 2);
    }

    #[test]
    fn the_running_bar_is_at_the_price_now() {
        let closes = [Closes { symbol: "BTCUSDT".into(), scale: 0, first: 1_000, ticks: vec![100; 50] }];
        let t = Table::new(Numbering::of(ChartTimeframe::parse("1h").unwrap()).unwrap(), &closes, &HashMap::from([("BTCUSDT".to_string(), 110.0)]), 1_050 * HOUR + 5);
        assert_eq!([t.field.at(0, 1_049), t.field.at(0, 1_050)], [100.0, 110.0]);
        let copy = t.clone();
        let mut more = t;
        more.add("okx-perp:X".into(), &[]);
        assert_eq!((copy.field.rows(), more.field.rows()), (1, 2), "a card drawn before keeps its own");
    }
}
