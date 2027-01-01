// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! The US economic calendar: what is due, when, and what it came to.
//!
//! Three sources, each for what it alone has. FRED, the St. Louis Fed's, has the
//! releases' dates weeks ahead and the published figures, each as it stood on its
//! day; it takes a free key, and without one the calendar has no figures of what is
//! out. Forex Factory publishes its calendar of the week as a file: the times and
//! the forecasts. The Fed's own page has the FOMC's dates. Everything is held in
//! memory and read in the background: a browser never waits on any of them.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use anyhow::{anyhow, bail};
use axum::extract::{Query, State};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Notify;
use tokio::time::sleep;
use tradoor_core::time::{days_from_civil, iso_date, new_york_behind, parse_iso, DAY, HOUR, MINUTE};
use tradoor_store::now_ms;

use crate::api::AppState;
use crate::dns::Doh;

const FRED: &str = "https://api.stlouisfed.org/fred";
const WEEK: &str = "https://nfs.faireconomy.media/ff_calendar_thisweek.json";
const FED: &str = "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm";
const AGENT: &str = concat!("tradoor/", env!("CARGO_PKG_VERSION"));
const TIMEOUT: Duration = Duration::from_secs(15);

/// New York days held either side of today, and how far ahead the FOMC's are shown:
/// a month back, so last month's prints stand beside this one's.
const BACK: i64 = 30;
const AHEAD: i64 = 21;
const FED_AHEAD: i64 = 60;

/// FRED allows 120 requests a minute: spaced so, never half of it.
const PAUSE: Duration = Duration::from_millis(1_100);
/// How often what is due is looked for, and how much of it is read before looking again.
const TICK: Duration = Duration::from_secs(15);
const PER_LOOK: usize = 8;

/// The week's file: every half hour; a reader's refresh has it read again past five minutes.
const WEEK_MS: i64 = 30 * MINUTE;
const WEEK_LEAST_MS: i64 = 5 * MINUTE;
const DATES_MS: i64 = 12 * HOUR;
const FED_MS: i64 = 24 * HOUR;
/// A figure just out is asked for twice a minute, then each minute: FRED has most
/// within half an hour (PPI took 100 minutes, 15 December 2026). Past three hours,
/// each half hour, until 03:00 New York the next morning; then it is settled.
const WAITING_MS: i64 = 30_000;
const LATE_MS: i64 = MINUTE;
const SLOW_MS: i64 = 30 * MINUTE;
const WAITED_MS: i64 = 20 * MINUTE;
const GIVEN_UP_MS: i64 = 3 * HOUR;
const FAILED_MS: i64 = 5 * MINUTE;
/// After an answer that is none of FRED's, nothing is asked of it for so long: a key
/// it does not know fails every request alike.
const HELD_MS: i64 = MINUTE;

const DECISION: &str = "Fed Interest Rate Decision";

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    /// When it is due, in ms; midnight New York where no time is given.
    at: i64,
    /// The New York date it falls on, `YYYY-MM-DD`.
    day: String,
    title: String,
    all_day: bool,
    /// CPI, PPI or the FOMC; otherwise other US data that moves markets.
    core: bool,
    actual: Option<String>,
    forecast: Option<String>,
    previous: Option<String>,
    /// Its figure is looked for from the moment it is out.
    awaited: bool,
}

/// How a figure is written.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Form {
    Percent(usize),
    /// Thousands, of a series in units of this many.
    Thousands(f64),
    /// Millions, of a series in thousands.
    Millions,
}

impl Form {
    fn write(self, v: f64) -> String {
        let (n, places, unit) = match self {
            Form::Percent(places) => (v, places, "%"),
            Form::Thousands(of) => (v / of, 0, "K"),
            Form::Millions => (v / 1_000.0, 2, "M"),
        };
        let text = format!("{n:.places$}");
        // What rounds to nothing has no sign.
        let text = if text.starts_with('-') && !text.contains(|c: char| ('1'..='9').contains(&c)) { &text[1..] } else { &text };
        format!("{text}{unit}")
    }
}

/// One figure of a release: where FRED has it, and Forex Factory's names for it.
struct Figure {
    title: &'static str,
    core: bool,
    /// FRED's number for the release, and New York's time for it, in minutes.
    release: u32,
    minutes: i64,
    series: &'static str,
    /// FRED's own sum over the series: `pch` the month's change, `pc1` the year's, `chg` by how much.
    units: &'static str,
    form: Form,
    names: &'static [&'static str],
}

const MORNING: i64 = 8 * 60 + 30;
const ONE: Form = Form::Percent(1);
/// The FOMC's: dated by the Fed's page, and not one of FRED's releases here.
const FOMC: u32 = 0;

const fn figure(title: &'static str, core: bool, release: u32, series: &'static str, units: &'static str, form: Form, names: &'static [&'static str]) -> Figure {
    Figure { title, core, release, minutes: MORNING, series, units, form, names }
}

/// A month's change is of the seasonally adjusted index, a year's of the plain one: as each is published.
const FIGURES: [Figure; 20] = [
    figure("CPI m/m", true, 10, "CPIAUCSL", "pch", ONE, &["CPI m/m"]),
    figure("CPI y/y", true, 10, "CPIAUCNS", "pc1", ONE, &["CPI y/y"]),
    figure("Core CPI m/m", true, 10, "CPILFESL", "pch", ONE, &["Core CPI m/m"]),
    figure("Core CPI y/y", true, 10, "CPILFENS", "pc1", ONE, &["Core CPI y/y"]),
    figure("PPI m/m", true, 46, "PPIFIS", "pch", ONE, &["PPI m/m"]),
    figure("PPI y/y", true, 46, "PPIFID", "pc1", ONE, &["PPI y/y"]),
    figure("Core PPI m/m", true, 46, "PPIFES", "pch", ONE, &["Core PPI m/m"]),
    figure("Core PPI y/y", true, 46, "PPICOR", "pc1", ONE, &["Core PPI y/y"]),
    figure("Nonfarm Payrolls", false, 50, "PAYEMS", "chg", Form::Thousands(1.0), &["Non-Farm Employment Change"]),
    figure("Unemployment Rate", false, 50, "UNRATE", "lin", ONE, &["Unemployment Rate"]),
    figure("Initial Jobless Claims", false, 180, "ICSA", "lin", Form::Thousands(1_000.0), &["Unemployment Claims"]),
    Figure { title: "JOLTS Job Openings", core: false, release: 192, minutes: 10 * 60, series: "JTSJOL", units: "lin", form: Form::Millions, names: &["JOLTS Job Openings"] },
    figure("Retail Sales m/m", false, 9, "RSAFS", "pch", ONE, &["Retail Sales m/m"]),
    figure("Core Retail Sales m/m", false, 9, "RSFSXMV", "pch", ONE, &["Core Retail Sales m/m"]),
    figure(GDP, false, 53, "A191RL1Q225SBEA", "lin", ONE, &["Advance GDP q/q", "Prelim GDP q/q", "Final GDP q/q"]),
    figure("PCE Price Index m/m", false, 54, "PCEPI", "pch", ONE, &["PCE Price Index m/m"]),
    figure("PCE Price Index y/y", false, 54, "PCEPI", "pc1", ONE, &["PCE Price Index y/y"]),
    figure("Core PCE Price Index m/m", false, 54, "PCEPILFE", "pch", ONE, &["Core PCE Price Index m/m"]),
    figure("Core PCE Price Index y/y", false, 54, "PCEPILFE", "pc1", ONE, &["Core PCE Price Index y/y"]),
    Figure { title: DECISION, core: true, release: FOMC, minutes: 14 * 60, series: "DFEDTARU", units: "lin", form: Form::Percent(2), names: &["Federal Funds Rate"] },
];
/// Told three times over, a month apart: the same quarter's, put right.
const GDP: &str = "GDP q/q";
const RELEASES: [u32; 8] = [10, 46, 50, 180, 192, 9, 53, 54];

/// A figure on its day, as FRED has it.
#[derive(Clone, Debug, Default, PartialEq)]
struct Print {
    /// The latest the evening before: the month or quarter it is of, and how much.
    before: Option<(String, f64)>,
    actual: Option<f64>,
    tried: i64,
    failed: bool,
}

/// A source read now and then.
#[derive(Clone, Copy, Default)]
struct Turn {
    read: i64,
    tried: i64,
}

impl Turn {
    fn due(self, every: i64, now: i64) -> bool {
        self.tried == 0 || (now - self.tried >= FAILED_MS.min(every) && now - self.read >= every)
    }

    fn took(&mut self, now: i64, ok: bool) {
        self.tried = now;
        if ok {
            self.read = now;
        }
    }
}

#[derive(Default)]
struct Book {
    /// Forex Factory's rows, each week's kept as the next comes.
    week: Vec<Event>,
    week_turn: Turn,
    /// Each release's New York days, from FRED.
    dates: HashMap<u32, Vec<i64>>,
    dates_turn: HashMap<u32, Turn>,
    prints: HashMap<(usize, i64), Print>,
    fed: Vec<Event>,
    fed_turn: Turn,
    /// Nothing is asked of FRED until then.
    held: i64,
}

/// One thing to read.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Job {
    Week,
    Fed,
    Dates(u32),
    Print(usize, i64),
}

pub struct Calendar {
    http: reqwest::Client,
    key: Option<String>,
    book: RwLock<Book>,
    /// A reader asked for it afresh; `wake` cuts the wait before the next look.
    hurry: AtomicBool,
    wake: Notify,
}

/// The start of a New York date, as midnight UTC of that date.
fn new_york_today(now: i64) -> i64 {
    // Five hours back is the same New York date or the one the offset is read for.
    let guess = (now - 5 * HOUR).div_euclid(DAY) * DAY;
    (now - new_york_behind(guess) * MINUTE).div_euclid(DAY) * DAY
}

/// A New York wall-clock time on a date, in ms.
fn new_york_at(day: i64, minutes: i64) -> i64 {
    day + (minutes + new_york_behind(day)) * MINUTE
}

/// `2026-12-10T08:30:00-05:00`, in ms.
fn zoned(text: &str) -> Option<i64> {
    let (local, zone) = text.split_at_checked(text.len().checked_sub(6)?)?;
    let (h, m) = zone.get(1..)?.split_once(':')?;
    let off = (h.parse::<i64>().ok()? * 60 + m.parse::<i64>().ok()?) * MINUTE;
    let at = parse_iso(&format!("{local}Z"))?;
    match zone.as_bytes()[0] {
        b'-' => Some(at + off),
        b'+' => Some(at - off),
        _ => None,
    }
}

fn figure_of(title: &str) -> Option<usize> {
    FIGURES.iter().position(|f| f.title == title)
}

/// What a row of Forex Factory's is shown as, where it is, and whether it is one of
/// the three everyone waits for.
fn known(name: &str) -> Option<(&str, bool)> {
    if let Some(f) = FIGURES.iter().find(|f| f.names.contains(&name)) {
        return Some((f.title, f.core));
    }
    if ["FOMC Statement", "FOMC Press Conference", "FOMC Economic Projections", "FOMC Meeting Minutes"].contains(&name) {
        return Some((name, true));
    }
    let chair = name.strip_prefix("Fed Chair ").is_some_and(|rest| rest.ends_with(" Speaks") || rest.ends_with(" Testifies"));
    (chair || ["ISM Manufacturing PMI", "ISM Services PMI"].contains(&name)).then_some((name, false))
}

/// The week's releases shown, and the first New York day the file is of; nothing where it is no such file.
fn week_of(body: &Value) -> Option<(i64, Vec<Event>)> {
    let mut first = i64::MAX;
    let mut out = Vec::new();
    for row in body.as_array()? {
        let text = |k: &str| row[k].as_str().map(str::trim).filter(|t| !t.is_empty());
        let at = zoned(text("date")?)?;
        let day = new_york_today(at);
        first = first.min(day);
        if text("country") != Some("USD") {
            continue;
        }
        let Some((title, core)) = text("title").and_then(known) else { continue };
        let own = |k: &str| text(k).map(Into::into);
        out.push(Event { at, day: iso_date(day), title: title.into(), all_day: false, core, actual: None, forecast: own("forecast"), previous: own("previous"), awaited: false });
    }
    (first < i64::MAX).then_some((first, out))
}

/// A release's days in FRED's answer.
fn dates_in(body: &Value) -> Option<Vec<i64>> {
    body["release_dates"].as_array()?.iter().map(|row| parse_iso(row["date"].as_str()?)).collect()
}

/// A series' values in FRED's answer, as listed; one it has none for is left out.
fn values_in(body: &Value) -> Option<Vec<(String, f64)>> {
    let list = body["observations"].as_array()?;
    Some(list.iter().filter_map(|row| Some((row["date"].as_str()?.to_string(), row["value"].as_str()?.parse().ok()?))).collect())
}

/// The figure that came out on a day: one of a later month than stood the evening
/// before, or, for a quarter told again, another value.
fn came(title: &str, before: Option<&(String, f64)>, latest: &(String, f64)) -> Option<f64> {
    let new = before.is_none_or(|b| latest.0 > b.0 || (title == GDP && latest.1 != b.1));
    new.then_some(latest.1)
}

/// Text of a piece of markup.
fn strip(html: &str) -> String {
    let (mut out, mut tag) = (String::new(), false);
    for c in html.chars() {
        match c {
            '<' => tag = true,
            '>' => tag = false,
            c if !tag => out.push(c),
            _ => {}
        }
    }
    out.replace("&nbsp;", " ").split_whitespace().collect::<Vec<_>>().join(" ")
}

fn month_of(name: &str) -> Option<i64> {
    let key = name.trim().to_lowercase();
    ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].iter().position(|m| key.starts_with(m)).map(|i| i as i64 + 1)
}

/// `16-17*`, `30-1` or `9`: the first day, the last, and whether it has a star.
fn meeting_days(text: &str) -> Option<(i64, i64, bool)> {
    let digits = |s: &str| s.chars().take_while(char::is_ascii_digit).collect::<String>();
    let first = digits(text);
    let rest = text[first.len()..].trim_start();
    let first = first.parse::<i64>().ok()?;
    let (last, rest) = match rest.strip_prefix('-') {
        Some(after) => {
            let after = after.trim_start();
            let last = digits(after);
            (last.parse::<i64>().ok()?, after[last.len()..].trim_start())
        }
        None => (first, rest),
    };
    Some((first, last, rest.starts_with('*')))
}

/// The FOMC's meetings on the Fed's page, as the day each decides and whether it
/// brings projections. Under each `<year> FOMC Meetings`, rows of a month (`June`,
/// or `Apr/May` when one straddles two) and days. Notation votes and unscheduled
/// calls are left out: no statement at two, no press conference.
fn fomc_meetings(html: &str) -> Vec<(i64, bool)> {
    const HEAD: &str = " FOMC Meetings";
    let heads: Vec<(usize, i64)> = html.match_indices(HEAD).filter_map(|(at, _)| Some((at, html.get(at.checked_sub(4)?..at)?.parse().ok()?))).collect();
    let mut out = Vec::new();
    for (n, (at, year)) in heads.iter().enumerate() {
        let mut rest = &html[at + HEAD.len()..heads.get(n + 1).map_or(html.len(), |h| h.0)];
        while let Some(found) = rest.find("fomc-meeting__month") {
            rest = &rest[found..];
            let Some((label, after)) = between(rest, "<strong>", "</strong>") else { break };
            let Some(date) = after.find("fomc-meeting__date") else { break };
            let after = &after[date..];
            let Some((days, tail)) = between(after, ">", "</div>") else { break };
            rest = tail;
            let days = strip(days);
            let label = strip(label);
            let lower = days.to_lowercase();
            if ["notation", "unscheduled", "cancel"].iter().any(|w| lower.contains(w)) {
                continue;
            }
            let Some((first, last, star)) = meeting_days(&days) else { continue };
            let (start_name, end_name) = label.split_once('/').map_or((label.as_str(), None), |(a, b)| (a, Some(b)));
            let Some(start) = month_of(start_name) else { continue };
            let Some(mut end) = end_name.map_or(Some(start), month_of) else { continue };
            let mut y = *year;
            if end_name.is_none() && last < first {
                end = start + 1;
            }
            if end < start {
                y += 1;
            }
            if end > 12 {
                end -= 12;
                y += 1;
            }
            out.push((days_from_civil(y, end as u32, last as u32) * DAY, star));
        }
    }
    out
}

/// What lies between the first `open` and the next `close`, and what follows it.
fn between<'a>(text: &'a str, open: &str, close: &str) -> Option<(&'a str, &'a str)> {
    let from = text.find(open)? + open.len();
    let to = text[from..].find(close)? + from;
    Some((&text[from..to], &text[to + close.len()..]))
}

/// A meeting's decision, projections and press conference, at their usual two and half past.
fn fomc_events(meetings: &[(i64, bool)]) -> Vec<Event> {
    let event = |day: i64, title: &str, minutes: i64| Event { at: new_york_at(day, minutes), day: iso_date(day), title: title.to_string(), all_day: false, core: true, actual: None, forecast: None, previous: None, awaited: false };
    let mut out = Vec::new();
    for (day, projections) in meetings {
        out.push(event(*day, "Fed Interest Rate Decision", 14 * 60));
        if *projections {
            out.push(event(*day, "FOMC Economic Projections", 14 * 60));
        }
        out.push(event(*day, "FOMC Press Conference", 14 * 60 + 30));
    }
    out
}

/// When a figure of a day is settled, in or not: 03:00 New York the next morning. A
/// decision's rate holds from the day after it, and is told that morning.
fn settles(f: &Figure, day: i64) -> i64 {
    new_york_at(day + if f.release == FOMC { 2 } else { 1 } * DAY, 3 * 60)
}

/// Whether a figure out at `at` is to be asked for.
fn print_due(held: Option<&Print>, at: i64, settles: i64, now: i64) -> bool {
    if now < at {
        return false;
    }
    let Some(p) = held else { return true };
    if p.actual.is_some() || (p.tried >= settles && !p.failed) {
        return false;
    }
    let wait = match now - at {
        _ if p.failed => LATE_MS,
        after if after < WAITED_MS => WAITING_MS,
        after if after < GIVEN_UP_MS => LATE_MS,
        _ => SLOW_MS,
    };
    now - p.tried >= wait
}

impl Book {
    /// Each figure's days: FRED's dates, or the Fed's, with Forex Factory's; and when each is out.
    fn days(&self, today: i64) -> BTreeMap<(i64, usize), i64> {
        let mut out = BTreeMap::new();
        for (i, f) in FIGURES.iter().enumerate() {
            for day in self.dates.get(&f.release).into_iter().flatten() {
                out.insert((*day, i), new_york_at(*day, f.minutes));
            }
        }
        for e in self.fed.iter().chain(&self.week) {
            if let Some(i) = figure_of(&e.title) {
                out.insert((new_york_today(e.at), i), e.at);
            }
        }
        out.retain(|(day, _), _| *day >= today - BACK * DAY && *day <= today + AHEAD * DAY);
        out
    }

    /// What is to be read, the figures just out first, then the latest day back.
    fn jobs(&self, key: bool, now: i64, hurried: bool) -> Vec<Job> {
        let today = new_york_today(now);
        let mut out = Vec::new();
        if self.week_turn.due(if hurried { WEEK_LEAST_MS } else { WEEK_MS }, now) {
            out.push(Job::Week);
        }
        if self.fed_turn.due(FED_MS, now) {
            out.push(Job::Fed);
        }
        if key && now >= self.held {
            out.extend(RELEASES.iter().filter(|r| self.dates_turn.get(r).copied().unwrap_or_default().due(DATES_MS, now)).map(|r| Job::Dates(*r)));
            let days = self.days(today);
            out.extend(days.iter().rev().filter(|((day, i), at)| {
                // The rate is told from the morning after.
                let from = if FIGURES[*i].release == FOMC { new_york_at(*day + DAY, MORNING) } else { **at };
                print_due(self.prints.get(&(*i, *day)), from, settles(&FIGURES[*i], *day), now)
            }).map(|((day, i), _)| Job::Print(*i, *day)));
        }
        out
    }

    /// What is shown, in order.
    fn events(&self, key: bool, now: i64) -> Vec<Event> {
        let today = new_york_today(now);
        let window = |day: i64, ahead: i64| day >= today - BACK * DAY && day <= today + ahead * DAY;
        let mut rows: BTreeMap<(i64, String), Event> = BTreeMap::new();
        let mut put = |e: Event| rows.insert((e.at, e.title.clone()), e);
        let fomc = |e: &Event| e.title == DECISION || e.title.starts_with("FOMC");
        let listed: HashSet<(&str, &str)> = self.week.iter().map(|e| (e.day.as_str(), e.title.as_str())).collect();
        let covered: HashSet<&str> = self.week.iter().filter(|e| fomc(e)).map(|e| e.day.as_str()).collect();
        for ((day, i), at) in self.days(today) {
            let (f, day_name) = (&FIGURES[i], iso_date(day));
            if f.release == FOMC || listed.contains(&(day_name.as_str(), f.title)) {
                continue;
            }
            // A day FRED had down for it, and nothing came.
            let none = self.prints.get(&(i, day)).is_some_and(|p| p.actual.is_none() && !p.failed && p.tried >= settles(f, day));
            if !none {
                put(Event { at, day: day_name, title: f.title.into(), all_day: false, core: f.core, actual: None, forecast: None, previous: None, awaited: false });
            }
        }
        for e in self.week.iter().filter(|e| window(new_york_today(e.at), AHEAD)) {
            put(e.clone());
        }
        for e in self.fed.iter().filter(|e| window(new_york_today(e.at), FED_AHEAD) && !covered.contains(e.day.as_str())) {
            put(e.clone());
        }
        // Each with its figures; one still to come has the latest there is as its previous.
        let mut latest: HashMap<usize, String> = HashMap::new();
        for e in rows.values_mut() {
            let Some(i) = figure_of(&e.title) else { continue };
            let f = &FIGURES[i];
            let p = self.prints.get(&(i, new_york_today(e.at)));
            e.actual = p.and_then(|p| p.actual).map(|v| f.form.write(v));
            let stood = p.and_then(|p| p.before.as_ref()).map(|b| f.form.write(b.1));
            let last = latest.remove(&i);
            if e.previous.is_none() {
                e.previous = stood.or(last);
            }
            e.awaited = key && f.release != FOMC && e.actual.is_none();
            if let Some(v) = &e.actual {
                latest.insert(i, v.clone());
            }
        }
        rows.into_values().collect()
    }
}

impl Calendar {
    /// Starts reading, for as long as the server runs.
    pub fn start(doh: &Arc<Doh>) -> anyhow::Result<Arc<Self>> {
        let http = reqwest::Client::builder().dns_resolver(doh.resolver()).user_agent(AGENT).timeout(TIMEOUT).build()?;
        let key = std::env::var("TRADOOR_FRED_KEY").ok().map(|k| k.trim().to_string()).filter(|k| !k.is_empty());
        if key.is_none() {
            tracing::info!("no TRADOOR_FRED_KEY: the economic calendar has no published figures");
        }
        let it = Arc::new(Self { http, key, book: RwLock::new(Book::default()), hurry: AtomicBool::new(false), wake: Notify::new() });
        tokio::spawn(it.clone().keep());
        Ok(it)
    }

    async fn keep(self: Arc<Self>) {
        loop {
            let jobs = {
                let hurried = self.hurry.swap(false, Ordering::Relaxed);
                self.book.read().unwrap_or_else(|e| e.into_inner()).jobs(self.key.is_some(), now_ms(), hurried)
            };
            let more = jobs.len() > PER_LOOK;
            for job in jobs.into_iter().take(PER_LOOK) {
                let read = match job {
                    Job::Week => self.read_week().await,
                    Job::Fed => self.read_fed().await,
                    Job::Dates(release) => self.read_dates(release).await,
                    Job::Print(i, day) => self.read_print(i, day).await,
                };
                if let Err(e) = read {
                    tracing::warn!(?job, error = %e, "reading the economic calendar");
                    if matches!(job, Job::Dates(_) | Job::Print(..)) {
                        self.write(|book| book.held = now_ms() + HELD_MS);
                        break;
                    }
                }
            }
            if more && self.book.read().unwrap_or_else(|e| e.into_inner()).held <= now_ms() {
                continue;
            }
            tokio::select! {
                () = sleep(TICK) => {}
                () = self.wake.notified() => {}
            }
        }
    }

    fn write<T>(&self, change: impl FnOnce(&mut Book) -> T) -> T {
        change(&mut self.book.write().unwrap_or_else(|e| e.into_inner()))
    }

    /// A reader asked for it afresh.
    fn hurry(&self) {
        self.hurry.store(true, Ordering::Relaxed);
        self.wake.notify_one();
    }

    async fn json(&self, url: &str) -> anyhow::Result<Value> {
        // The key is in the address: no error may carry it into the log.
        let asked = async { self.http.get(url).send().await?.error_for_status()?.bytes().await };
        let bytes = asked.await.map_err(reqwest::Error::without_url)?;
        Ok(serde_json::from_slice(&bytes)?)
    }

    async fn fred(&self, what: &str, query: &[(&str, &str)]) -> anyhow::Result<Value> {
        let key = self.key.as_deref().unwrap_or_default();
        sleep(PAUSE).await;
        let asked: String = query.iter().map(|(k, v)| format!("&{k}={v}")).collect();
        self.json(&format!("{FRED}/{what}?api_key={key}&file_type=json{asked}")).await
    }

    async fn read_week(&self) -> anyhow::Result<()> {
        let got = self.json(WEEK).await.and_then(|body| week_of(&body).ok_or_else(|| anyhow!("not a week of Forex Factory's")));
        self.write(|book| {
            book.week_turn.took(now_ms(), got.is_ok());
            let (first, events) = got?;
            let oldest = new_york_today(now_ms()) - BACK * DAY;
            book.week.retain(|e| (oldest..first).contains(&new_york_today(e.at)));
            book.week.extend(events);
            Ok(())
        })
    }

    async fn read_dates(&self, release: u32) -> anyhow::Result<()> {
        let from = iso_date(new_york_today(now_ms()) - BACK * DAY);
        let query = [("release_id", &*release.to_string()), ("realtime_start", &*from), ("include_release_dates_with_no_data", "true")];
        let got = self.fred("release/dates", &query).await.and_then(|body| dates_in(&body).ok_or_else(|| anyhow!("no dates of FRED's")));
        self.write(|book| {
            book.dates_turn.entry(release).or_default().took(now_ms(), got.is_ok());
            book.dates.insert(release, got?);
            Ok(())
        })
    }

    /// A series' latest, as FRED had it on a day.
    async fn latest(&self, f: &Figure, day: i64) -> anyhow::Result<Option<(String, f64)>> {
        let day = iso_date(day);
        let query = [("series_id", f.series), ("units", f.units), ("realtime_start", &*day), ("realtime_end", &*day), ("sort_order", "desc"), ("limit", "3")];
        let body = self.fred("series/observations", &query).await?;
        Ok(values_in(&body).ok_or_else(|| anyhow!("no values of FRED's"))?.into_iter().next())
    }

    /// The rate before a decision, and from the day after it.
    async fn rate(&self, f: &Figure, day: i64) -> anyhow::Result<(Option<(String, f64)>, Option<f64>)> {
        let (from, to) = (iso_date(day), iso_date(day + DAY));
        let body = self.fred("series/observations", &[("series_id", f.series), ("observation_start", &*from), ("observation_end", &*to)]).await?;
        let values = values_in(&body).ok_or_else(|| anyhow!("no values of FRED's"))?;
        let on = |day: &str| values.iter().find(|v| v.0 == day).cloned();
        Ok((on(&from), on(&to).map(|v| v.1)))
    }

    async fn read_print(&self, i: usize, day: i64) -> anyhow::Result<()> {
        let f = &FIGURES[i];
        let held = self.book.read().unwrap_or_else(|e| e.into_inner()).prints.get(&(i, day)).and_then(|p| p.before.clone());
        let asked = async {
            if f.release == FOMC {
                return self.rate(f, day).await;
            }
            let before = match held.clone() {
                Some(b) => Some(b),
                None => self.latest(f, day - DAY).await?,
            };
            let latest = self.latest(f, day).await?;
            let actual = latest.and_then(|l| came(f.title, before.as_ref(), &l));
            Ok((before, actual))
        };
        let got: anyhow::Result<_> = asked.await;
        self.write(|book| {
            let today = new_york_today(now_ms());
            book.prints.retain(|(_, day), _| *day >= today - BACK * DAY);
            let p = book.prints.entry((i, day)).or_default();
            p.tried = now_ms();
            p.failed = got.is_err();
            (p.before, p.actual) = got?;
            Ok(())
        })
    }

    async fn read_fed(&self) -> anyhow::Result<()> {
        let asked = async {
            let html = self.http.get(FED).header("accept", "text/html").send().await?.error_for_status()?.text().await?;
            let meetings = fomc_meetings(&html);
            // A new layout would read as no meetings: that must not wipe the dates held.
            if meetings.is_empty() {
                bail!("no FOMC meetings on the Fed's page");
            }
            anyhow::Ok(fomc_events(&meetings))
        };
        let got = asked.await;
        self.write(|book| {
            book.fed_turn.took(now_ms(), got.is_ok());
            book.fed = got?;
            Ok(())
        })
    }

    fn answer(&self, now: i64) -> Value {
        let key = self.key.is_some();
        let book = self.book.read().unwrap_or_else(|e| e.into_inner());
        // Still to be read for the first time; one that failed is not waited for.
        let pending = book.jobs(key, now, false).iter().filter(|job| match job {
            Job::Week => book.week_turn.tried == 0,
            Job::Fed => book.fed_turn.tried == 0,
            Job::Dates(r) => !book.dates_turn.contains_key(r),
            Job::Print(i, day) => !book.prints.contains_key(&(*i, *day)),
        }).count();
        json!({ "events": book.events(key, now), "pending": pending, "fred": key })
    }
}

#[derive(Deserialize)]
pub struct Ask {
    /// Set: the week's forecasts read again, within what their source allows.
    fresh: Option<String>,
}

/// `GET /api/econ`: the releases around today, and how much is still to be read.
/// `?fresh=1` has the forecasts read again soon; the answer is what is held now.
pub async fn calendar(State(state): State<AppState>, Query(ask): Query<Ask>) -> Json<Value> {
    if ask.fresh.is_some() {
        state.econ.hurry();
    }
    Json(state.econ.answer(now_ms()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(iso: &str) -> i64 {
        parse_iso(iso).unwrap()
    }

    fn week() -> Value {
        json!([
            { "title": "Bank Holiday", "country": "NZD", "date": "2026-12-06T15:00:00-05:00", "impact": "Holiday", "forecast": "", "previous": "" },
            { "title": "Federal Funds Rate", "country": "USD", "date": "2026-12-09T14:00:00-05:00", "impact": "High", "forecast": "4.25%", "previous": "4.00%" },
            { "title": "CPI m/m", "country": "USD", "date": "2026-12-10T08:30:00-05:00", "impact": "High", "forecast": "-0.1%", "previous": "0.4%" },
            { "title": "CPI m/m", "country": "CAD", "date": "2026-12-10T08:30:00-05:00", "impact": "High", "forecast": "9%", "previous": "9%" },
            { "title": "Crude Oil Inventories", "country": "USD", "date": "2026-12-09T10:30:00-05:00", "impact": "Low", "forecast": "1M", "previous": "" },
            { "title": "Unemployment Claims", "country": "USD", "date": "2026-12-10T08:30:00-05:00", "impact": "Medium", "forecast": "191K", "previous": "181K" }
        ])
    }

    fn print(before: f64, actual: Option<f64>, tried: i64) -> Print {
        Print { before: Some(("2026-10-01".into(), before)), actual, tried, failed: false }
    }

    #[test]
    fn a_week_is_read_for_what_is_followed_and_by_new_yorks_days() {
        let (first, events) = week_of(&week()).unwrap();
        assert_eq!(iso_date(first), "2026-12-06");
        assert_eq!(events.iter().map(|e| (e.title.as_str(), e.core)).collect::<Vec<_>>(), [(DECISION, true), ("CPI m/m", true), ("Initial Jobless Claims", false)]);
        assert_eq!((events[1].at, events[1].day.as_str(), events[1].forecast.as_deref()), (at("2026-12-10T13:30:00Z"), "2026-12-10", Some("-0.1%")));
        assert!(week_of(&json!([])).is_none() && week_of(&json!({ "error": "busy" })).is_none(), "no week at all");
        for name in ["Fed Chair Powell Speaks", "ISM Services PMI", "FOMC Meeting Minutes", "Final GDP q/q"] {
            assert!(known(name).is_some(), "{name}");
        }
        for name in ["FOMC Member Daly Speaks", "Core CPI Index", "GDPNow", "Chicago PMI"] {
            assert!(known(name).is_none(), "{name}");
        }
    }

    #[test]
    fn a_time_with_its_zone_is_read() {
        assert_eq!(zoned("2026-07-14T08:30:00-04:00"), parse_iso("2026-07-14T12:30:00Z"));
        assert_eq!(zoned("2026-07-14T08:30:00+05:30"), parse_iso("2026-07-14T03:00:00Z"));
        assert!(zoned("2026-07-14T08:30:00Z").is_none() && zoned("").is_none());
    }

    /// The sources themselves, FRED with the key in `TRADOOR_FRED_KEY`:
    /// `cargo test -p tradoor-server the_sources_answer -- --ignored --nocapture`
    #[tokio::test]
    #[ignore = "asks the internet"]
    async fn the_sources_answer() {
        let http = reqwest::Client::builder().user_agent(AGENT).timeout(TIMEOUT).build().unwrap();
        let of = |key: Option<String>| Calendar { http: http.clone(), key, book: RwLock::default(), hurry: AtomicBool::new(false), wake: Notify::new() };
        let bad = of(Some("0123456789abcdef0123456789abcdef".into())).read_dates(10).await.unwrap_err();
        assert!(!format!("{bad:?}").contains("0123456789abcdef"), "a key told in an error");
        let it = of(std::env::var("TRADOOR_FRED_KEY").ok());
        it.read_week().await.unwrap();
        it.read_fed().await.unwrap();
        if it.key.is_some() {
            it.read_dates(180).await.unwrap();
            let claims = figure_of("Initial Jobless Claims").unwrap();
            let past = it.book.read().unwrap().dates[&180].iter().copied().filter(|d| *d < new_york_today(now_ms())).max().unwrap();
            it.read_print(claims, past).await.unwrap();
            assert!(it.book.read().unwrap().prints[&(claims, past)].actual.is_some());
        }
        println!("{bad:?}\n{:#}", it.answer(now_ms()));
    }

    #[test]
    fn a_figure_is_written_as_it_is_published() {
        assert_eq!(ONE.write(-0.0829), "-0.1%");
        assert_eq!(ONE.write(-0.04), "0.0%", "nothing has no sign");
        assert_eq!(Form::Percent(2).write(4.25), "4.25%");
        assert_eq!(Form::Thousands(1.0).write(-6.0), "-6K");
        assert_eq!(Form::Thousands(1_000.0).write(188_000.0), "188K");
        assert_eq!(Form::Millions.write(7_739.0), "7.74M");
    }

    #[test]
    fn freds_answers_are_read_and_what_is_none_is_not() {
        let body = json!({ "observations": [{ "date": "2026-12-01", "value": "." }, { "date": "2026-11-01", "value": "337.196" }] });
        assert_eq!(values_in(&body).unwrap(), [("2026-11-01".to_string(), 337.196)]);
        assert_eq!(dates_in(&json!({ "release_dates": [{ "release_id": 10, "date": "2027-01-13" }] })).unwrap(), [at("2027-01-13")]);
        let no = json!({ "error_code": 400, "error_message": "Bad Request." });
        assert!(values_in(&no).is_none() && dates_in(&no).is_none());
    }

    #[test]
    fn a_figure_is_new_by_its_month_and_a_quarters_by_its_value_too() {
        let (oct, nov) = (("2026-10-01".to_string(), 0.4), ("2026-11-01".to_string(), 0.4));
        assert_eq!(came("CPI m/m", Some(&oct), &nov), Some(0.4));
        assert_eq!(came("CPI m/m", Some(&oct), &("2026-10-01".to_string(), 0.5)), None, "last month's put right is not this month's");
        assert_eq!(came(GDP, Some(&oct), &("2026-10-01".to_string(), 0.5)), Some(0.5));
        assert_eq!(came(GDP, Some(&oct), &oct), None);
    }

    #[test]
    fn a_figure_is_asked_for_from_its_time_until_it_is_in_or_settled() {
        let (out, settled) = (at("2026-12-10T13:30:00Z"), at("2026-12-11T08:00:00Z"));
        let due = |p: Option<&Print>, now: i64| print_due(p, out, settled, now);
        assert!(!due(None, out - 1) && due(None, out));
        let since = |ago: i64, now: i64| print(0.4, None, now - ago);
        let (soon, late, slow) = (out + 5 * MINUTE, out + HOUR, out + 4 * HOUR);
        assert!(due(Some(&since(30_000, soon)), soon) && !due(Some(&since(29_000, soon)), soon));
        assert!(due(Some(&since(MINUTE, late)), late) && !due(Some(&since(40_000, late)), late));
        assert!(due(Some(&since(30 * MINUTE, slow)), slow) && !due(Some(&since(20 * MINUTE, slow)), slow));
        assert!(!due(Some(&print(0.4, Some(-0.1), out)), slow), "it is in");
        assert!(!due(Some(&print(0.4, None, settled)), settled + DAY), "settled with none");
        assert!(due(Some(&Print { failed: true, ..print(0.4, None, settled) }), settled + DAY), "a failure settles nothing");
    }

    fn book() -> Book {
        let mut b = Book { week: week_of(&week()).unwrap().1, ..Book::default() };
        b.fed = fomc_events(&[(at("2026-12-09"), true), (at("2027-01-27"), false)]);
        b.dates.insert(10, vec![at("2026-12-10"), at("2026-12-22"), at("2027-01-13")]);
        b.dates.insert(180, vec![at("2026-12-10"), at("2026-12-17")]);
        b
    }

    #[test]
    fn the_sources_are_one_list() {
        let mut b = book();
        let claims = figure_of("Initial Jobless Claims").unwrap();
        b.prints.insert((0, at("2026-12-10")), print(0.4, Some(-0.08), 1));
        b.prints.insert((claims, at("2026-12-10")), print(181_000.0, Some(193_000.0), 1));
        b.prints.insert((figure_of(DECISION).unwrap(), at("2026-12-09")), print(4.0, Some(4.25), 1));
        for i in 0..4 {
            // A day FRED had down for prices, and none came.
            b.prints.insert((i, at("2026-12-22")), print(0.4, None, at("2026-12-24")));
        }
        let events = b.events(true, at("2026-12-24T15:00:00Z"));
        let one = |day: &str, title: &str| events.iter().filter(|e| e.day == day && e.title == title).collect::<Vec<_>>();
        let cells = |e: &Event| [&e.actual, &e.forecast, &e.previous].map(|c| c.clone().unwrap_or_default());
        assert_eq!(one("2026-12-10", "CPI m/m").len(), 1, "both sources' one release");
        assert_eq!(cells(one("2026-12-10", "CPI m/m")[0]), ["-0.1%", "-0.1%", "0.4%"]);
        assert_eq!(cells(one("2026-12-09", DECISION)[0]), ["4.25%", "4.25%", "4.00%"]);
        assert!(one("2026-12-09", "FOMC Press Conference").is_empty(), "the week's rows stand over the Fed's page that day");
        assert!(one("2026-12-22", "CPI m/m").is_empty());
        assert_eq!(cells(one("2027-01-13", "CPI m/m")[0]), ["", "", "-0.1%"], "the last figure is the next one's previous");
        assert_eq!(cells(one("2026-12-17", "Initial Jobless Claims")[0]), ["", "", "193K"]);
        assert!(one("2027-01-13", "CPI m/m")[0].awaited && !one("2027-01-27", DECISION)[0].awaited);
        assert!(events.windows(2).all(|w| w[0].at <= w[1].at));
    }

    #[test]
    fn without_a_key_nothing_is_asked_of_fred_nor_waited_for() {
        let b = book();
        let now = at("2026-12-10T14:00:00Z");
        assert_eq!(b.jobs(false, now, false), [Job::Week, Job::Fed]);
        assert!(b.events(false, now).iter().all(|e| !e.awaited));
        let jobs = b.jobs(true, now, false);
        assert!(jobs.contains(&Job::Dates(54)) && jobs.contains(&Job::Print(0, at("2026-12-10"))) && !jobs.contains(&Job::Print(0, at("2026-12-22"))));
        assert!(!Book { held: now + 1, ..book() }.jobs(true, now, false).iter().any(|j| matches!(j, Job::Dates(_) | Job::Print(..))), "held off");
    }

    const FED_PAGE: &str = r#"<h4>2026 FOMC Meetings</h4>
        <div class="fomc-meeting__month"><strong>June</strong></div><div class="fomc-meeting__date">16-17*</div>
        <div class="fomc-meeting__month"><strong>Apr/May</strong></div><div class="fomc-meeting__date">28-29</div>
        <div class="fomc-meeting__month"><strong>July</strong></div><div class="fomc-meeting__date">30-1</div>
        <div class="fomc-meeting__month"><strong>August</strong></div><div class="fomc-meeting__date">5 (notation vote)</div>
        <div class="fomc-meeting__month"><strong>December</strong></div><div class="fomc-meeting__date">8-9<br/>&nbsp;</div>
        <h4>2027 FOMC Meetings</h4>
        <div class="fomc-meeting__month"><strong>Dec/Jan</strong></div><div class="fomc-meeting__date">30-1</div>"#;

    #[test]
    fn the_feds_page_gives_the_day_each_meeting_decides() {
        let meetings = fomc_meetings(FED_PAGE);
        let read: Vec<(String, bool)> = meetings.iter().map(|(d, star)| (iso_date(*d), *star)).collect();
        let want: Vec<(String, bool)> = [("2026-06-17", true), ("2026-05-29", false), ("2026-08-01", false), ("2026-12-09", false), ("2028-01-01", false)].iter().map(|(d, s)| ((*d).to_string(), *s)).collect();
        assert_eq!(read, want);
        let events = fomc_events(&meetings[..1]);
        assert_eq!(events.iter().map(|e| e.title.as_str()).collect::<Vec<_>>(), ["Fed Interest Rate Decision", "FOMC Economic Projections", "FOMC Press Conference"]);
        assert_eq!(events[0].at, parse_iso("2026-06-17T18:00:00Z").unwrap());
        assert!(fomc_meetings("<html>a new layout</html>").is_empty());
    }

    #[test]
    fn new_yorks_date_is_its_own_not_utcs() {
        assert_eq!(iso_date(new_york_today(parse_iso("2026-11-11T03:00:00Z").unwrap())), "2026-11-10", "ten at night there");
        assert_eq!(iso_date(new_york_today(parse_iso("2026-11-11T06:00:00Z").unwrap())), "2026-11-11");
        assert_eq!(iso_date(new_york_today(parse_iso("2026-07-11T03:30:00Z").unwrap())), "2026-07-10");
        assert_eq!(iso_date(new_york_today(parse_iso("2026-07-11T04:30:00Z").unwrap())), "2026-07-11");
    }
}
