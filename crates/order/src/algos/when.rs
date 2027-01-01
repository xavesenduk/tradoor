// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! An order, or another algo, held until its conditions are met, all at once or any of them; then it goes, and this is
//! done. A candle's are read from the exchange just after it closes; a volume over a level can be met while its candle
//! forms, under one only once it has closed.

use crate::cell::Cell;
use std::rc::Rc;

use super::spec::{sure, there};
use super::*;
use crate::figures::grouped;
use crate::json::{at, Json};
use crate::kinds::{read_guards, Request};
use crate::price::mid_of;

/// A candle just closed is read so long after; its volume while it forms, so often; and once more where it did not come.
const CLOSED_MS: f64 = 3_000.0;
const FORMING_MS: f64 = 5_000.0;
const READ_AGAIN_MS: f64 = 2_000.0;

enum What {
    Price,
    /// The price in another coin's.
    Ratio(Name),
    /// A candle's close, or its volume in dollars: the timeframe, and its length.
    Close(String, f64),
    Volume(String, f64),
    /// A time, and how the person reads it: where they are, only the page knows.
    Time(String),
}

pub(super) struct Condition {
    coin: Name,
    what: What,
    above: bool,
    value: f64,
    /// A candle's: whether it was met when last read, when that was, and when it may be read again.
    met: Cell<bool>,
    read: Cell<f64>,
    again: Cell<f64>,
}

enum Then {
    Order(Request),
    /// Another of these, its name, and as it was asked for: read again as it starts.
    Algo(String, String),
}

pub(super) struct When {
    pub conditions: Vec<Condition>,
    /// All at once, or the first of them.
    all: bool,
    then: Then,
    /// Why a candle would not come, while it does not.
    why: RefCell<No>,
}

fn length(tf: &str) -> Option<f64> {
    Some(match tf {
        "1m" => 60_000.0,
        "5m" => 300_000.0,
        "15m" => 900_000.0,
        "30m" => 1_800_000.0,
        "1h" => 3_600_000.0,
        "4h" => 14_400_000.0,
        "1d" => 86_400_000.0,
        _ => return None,
    })
}

impl Condition {
    fn read(j: &Json) -> Option<Condition> {
        let kind = at(j, "kind").text();
        let tf = || Some((at(j, "tf").text().to_string(), length(at(j, "tf").text())?));
        let time = kind == "time";
        let what = match kind {
            "price" => What::Price,
            "ratio" => What::Ratio(at(j, "of").text().into()),
            "close" => tf().map(|(tf, ms)| What::Close(tf, ms))?,
            "volume" => tf().map(|(tf, ms)| What::Volume(tf, ms))?,
            "time" => What::Time(at(j, "said").text().into()),
            _ => return None,
        };
        let above = if time { true } else if let Json::Bool(above) = *j.get("above")? { above } else { return None };
        Some(Condition { coin: at(j, "coin").text().into(), what, above, value: sure(j, if time { "at" } else { "value" })?, met: Cell::default(), read: Cell::default(), again: Cell::default() })
    }

    /// In words, what it waits for.
    fn text(&self) -> String {
        let (coin, op) = (&self.coin, if self.above { "over" } else { "under" });
        match &self.what {
            What::Price => format!("{coin} {op} {}", print(self.value)),
            What::Ratio(of) => format!("{coin}/{of} {op} {}", print(self.value)),
            What::Close(tf, _) => format!("a {tf} {coin} candle closes {op} {}", print(self.value)),
            What::Volume(tf, _) => format!("{tf} {coin} volume {op} ${}", grouped(self.value)),
            What::Time(said) => format!("at {}", if said.is_empty() { "its time" } else { said }),
        }
    }

    fn holds(&self, v: f64) -> bool {
        if self.above { v > self.value } else { v < self.value }
    }
}

impl When {
    pub fn read(j: &Json) -> Option<When> {
        let conditions = j.get("conditions")?.list().iter().map(Condition::read).collect::<Option<Vec<_>>>()?;
        let all = match at(j, "join").text() {
            "and" => true,
            "or" => false,
            _ => return None,
        };
        let then = j.get("then")?;
        let then = if at(then, "kind").text() == "order" {
            // Its limits are those this is held to.
            Then::Order(Request::within(then.get("req")?, read_guards(None))?)
        } else {
            let algo = there(then, "spec")?;
            // One that could not be read then is refused now; and one inside another is none.
            if matches!(Spec::read(algo)?.way, Way::When(_)) {
                return None;
            }
            let mut text = String::new();
            algo.write(&mut text);
            Then::Algo(at(algo, "kind").text().into(), text)
        };
        Some(When { conditions, all, then, why: RefCell::default() })
    }

    pub fn watches(&self, coins: &mut Vec<Name>) {
        for c in &self.conditions {
            let of = if let What::Ratio(of) = &c.what { Some(of) } else { None };
            for coin in [Some(&c.coin), of].into_iter().flatten().filter(|c| !c.is_empty()) {
                if !coins.contains(coin) {
                    coins.push(coin.clone());
                }
            }
        }
    }

    /// What it waits for, those met now ticked.
    pub fn waits(&self, met: &[bool]) -> String {
        let list: Vec<String> = self.conditions.iter().enumerate().map(|(i, c)| format!("{}{}", if met.get(i) == Some(&true) { "✓ " } else { "" }, c.text())).collect();
        let n = met.iter().filter(|m| **m).count();
        let count = if self.all && met.len() > 1 { format!(" ({n} of {})", met.len()) } else { String::new() };
        format!("Waiting: {}{count}", list.join(if self.all { " and " } else { " or " }))
    }
}

impl Algo {
    fn mid(&self, coin: &str) -> f64 {
        mid_of(self.hub.markets.borrow().best(coin).filter(Best::whole))
    }

    /// Whether one condition holds now.
    async fn holds(&self, w: &When, c: &Condition) -> bool {
        let now = self.now();
        match &c.what {
            What::Time(_) => now >= c.value,
            What::Price => {
                let p = self.mid(&c.coin);
                p > 0.0 && c.holds(p)
            }
            What::Ratio(of) => {
                let (a, b) = (self.mid(&c.coin), self.mid(of));
                a > 0.0 && b > 0.0 && c.holds(a / b)
            }
            What::Close(tf, ms) => self.candle(w, c, tf, *ms, false).await,
            What::Volume(tf, ms) => self.candle(w, c, tf, *ms, true).await,
        }
    }

    /// The same for a candle's, read from the exchange as it is due. Only one that closes after this was set counts: the one
    /// closed before it would have it go at once.
    async fn candle(&self, w: &When, c: &Condition, tf: &str, ms: f64, volume: bool) -> bool {
        let (now, forming) = (self.now(), volume && c.above);
        let closed = (now / ms).floor() * ms;
        let due = if forming { now - c.read.get() > FORMING_MS } else { c.read.get() < closed && closed > self.started && now - closed > CLOSED_MS };
        if !due || now < c.again.get() {
            return c.met.get();
        }
        // Not come, or not of that candle yet, it is asked for again shortly.
        c.again.set(now + READ_AGAIN_MS);
        let list = match self.hub.candles(&c.coin, tf.into(), 3).await {
            Ok(list) => list,
            Err(why) => {
                w.why.replace(Some(why));
                return c.met.get();
            }
        };
        w.why.replace(None);
        let k = if forming { list.last() } else { list.iter().rfind(|k| k.t + ms <= now).filter(|k| k.t == closed - ms) };
        let Some(k) = k else { return c.met.get() };
        c.read.set(now);
        c.met.set(c.holds(if volume { k.usd } else { k.c }));
        c.met.get()
    }

    pub(super) async fn when(self: &Rc<Self>, a: &Rc<Account>, w: &When) {
        let mut met = Vec::with_capacity(w.conditions.len());
        for c in &w.conditions {
            met.push(self.holds(w, c).await);
        }
        // Stopped as a candle was read, the kill switch with it: met or not, nothing is sent.
        if !self.live() {
            return;
        }
        if !(if w.all { met.iter().all(|m| *m) } else { met.contains(&true) }) {
            let why = w.why.borrow().clone();
            return self.says(why.unwrap_or_else(|| w.waits(&met)));
        }
        let (went, not, no) = match &w.then {
            Then::Order(req) => ("the order was sent".into(), "the order was refused", a.place(Request { guards: self.guards, ..req.clone() }).await),
            Then::Algo(kind, text) => {
                let Some(s) = Json::read(text).as_ref().and_then(Spec::read) else { return };
                let work: Soon<No> = Box::pin(self.hub.algo(s, self.guards, Some(self)));
                (format!("the {kind} started"), "the algorithm did not start", work.await)
            }
        };
        match no {
            None => self.finish(Status::Done, format!("Met: {went}")),
            Some(no) => self.finish(Status::Failed, format!("Met, but {not}: {no}")),
        }
    }
}
