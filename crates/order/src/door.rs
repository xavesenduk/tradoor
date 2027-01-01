// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! The one way in: everything the page, an algo or a bot asks of an exchange
//! and its accounts, as text. What it is asked to do waits its turn and is
//! answered with a `done`; what it is asked to tell is answered at once.
//!
//! There is no way here to send an order past the limits: `place` holds it to
//! them, and a door for the exchange's own words there is not.

use crate::cell::RefCell;
use std::rc::Rc;

use crate::account::Account;
use crate::algos::Spec;
use crate::hub::{Exchange, Hub};
use crate::json::{quote, Json, Row};
use crate::kinds::{no_json, read_guards, rows, Name, Paid, Past, Request};
use crate::protect::Rules;
use crate::run::{Act, Reply, Run};

pub struct Door {
    run: Run,
    hub: Rc<Hub>,
    /// The accounts by the number the host gave each: what their lines are heard under.
    lines: RefCell<Vec<(u32, Name)>>,
}

const UNREAD: &str = "tradoor could not read what was asked: nothing was sent";
const NOT_THERE: &str = "This account is not connected: nothing was sent";

fn text<'j>(j: &'j Json, key: &str) -> &'j str {
    j.get(key).map_or("", Json::text)
}

fn num(j: &Json, key: &str) -> f64 {
    j.get(key).map_or(0.0, Json::num)
}

fn yes(j: &Json, key: &str) -> bool {
    j.get(key).is_some_and(Json::yes)
}

fn there<'j>(j: &'j Json, key: &str) -> Option<&'j Json<'j>> {
    j.get(key).filter(|v| **v != Json::Null)
}

fn names(j: &Json, key: &str) -> Vec<Name> {
    j.get(key).map_or(&[][..], Json::list).iter().map(|c| c.text().into()).collect()
}

/// An answer that is an error, not a refusal: the host throws it.
fn error(why: &str) -> String {
    Row::default().text("error", why).end()
}

impl Door {
    /// The door of one exchange on one network.
    pub fn open(exchange: Box<dyn Exchange>, network: &str, seed: u64) -> Door {
        let run = Run::new(seed);
        let hub = Hub::new(run.clone(), exchange, network.into());
        Door { run, hub, lines: RefCell::default() }
    }

    /// With the partner's codes that go before an order's own id there: the perpetuals', and spot's.
    pub fn coded(self, codes: [String; 2]) -> Door {
        self.hub.codes.replace(codes);
        self
    }

    // ---- what the host brings ----

    pub fn at(&self, now: f64) {
        self.run.at(now);
    }

    /// Everything that can go on does. Then what is to be done, as JSON; empty for nothing.
    pub fn turn(&self) -> String {
        self.run.turn();
        let acts = self.run.acts();
        if acts.is_empty() { String::new() } else { rows(acts.iter().map(act)) }
    }

    /// When it wants to be woken next; none, not before something happens.
    pub fn next(&self) -> Option<f64> {
        self.run.next()
    }

    pub fn reply(&self, id: u32, ok: bool, status: u32, text: &str) {
        self.run.reply(id, Reply { ok, status, text: text.into() });
    }

    /// A public feed's message.
    pub fn feed(&self, feed: usize, text: &str) {
        self.hub.heard(feed, text);
    }

    /// A message on an account's line.
    pub fn line(&self, account: u32, line: usize, text: &str) {
        let id = self.lines.borrow().iter().find(|l| l.0 == account).map(|l| l.1.clone());
        let a = id.and_then(|id| self.hub.account(&id));
        if let (Some(a), Some(m)) = (a, Json::read(text)) {
            a.desk.heard(&a, line, &m);
        }
    }

    // ---- what is asked ----

    pub fn ask(&self, what: &str) {
        let Some(j) = Json::read(what) else { return };
        if self.told(&j) {
            return;
        }
        let (id, hub, what) = (num(&j, "id") as u32, self.hub.clone(), what.to_string());
        self.run.spawn(async move {
            let answer = answer(&hub, &what).await.unwrap_or_else(|| error(UNREAD));
            hub.run.act(Act::Done { id, answer });
        });
    }

    /// What the host tells of, with nothing to answer.
    fn told(&self, j: &Json) -> bool {
        let hub = &self.hub;
        let account = || hub.account(text(j, "account"));
        let line = num(j, "line") as usize;
        match text(j, "do") {
            "follow" => {
                let tickets = j.get("tickets").map_or(&[][..], Json::list).iter().map(|t| (text(t, "account").into(), text(t, "coin").into())).collect();
                hub.follow(names(j, "coins"), names(j, "ladders"), tickets);
            }
            "want" => hub.want(&text(j, "owner").into(), names(j, "coins")),
            "protect" => {
                let rules = there(j, "rules").map(|r| Rules::read(r, j.get("guards"), yes(j, "lead")));
                hub.protect(rules, there(j, "kept"));
            }
            "feedGone" => hub.own.gone(hub, line),
            "add" => {
                let id: Name = text(j, "account").into();
                self.lines.borrow_mut().retain(|l| l.1 != id);
                self.lines.borrow_mut().push((num(j, "n") as u32, id.clone()));
                hub.remove(&id);
                hub.add(Account::new(hub.clone(), id, text(j, "user").into(), text(j, "label").into(), yes(j, "trades"), num(j, "until")));
            }
            "is" => {
                if let Some(a) = account() {
                    a.is(text(j, "label").into(), yes(j, "trades"), num(j, "until"));
                }
            }
            "remove" => {
                self.lines.borrow_mut().retain(|l| *l.1 != *text(j, "account"));
                hub.remove(text(j, "account"));
            }
            "close" => hub.close(),
            "line" => {
                if let Some(a) = account() {
                    a.line_is(line, yes(j, "open"));
                }
            }
            "up" => {
                if let Some(a) = account() {
                    a.line_is(line, true);
                    a.desk.up(&a, line);
                }
            }
            "down" => {
                if let Some(a) = account() {
                    a.desk.down(&a, line, text(j, "why"), yes(j, "first"));
                }
            }
            #[cfg(feature = "checks")]
            "poke" => self.poke(j),
            _ => return false,
        }
        true
    }

    /// Something looked at as it is now, answered at once; empty for nothing there.
    pub fn look(&self, what: &str) -> String {
        let Some(j) = Json::read(what) else { return String::new() };
        match text(&j, "of") {
            "books" => return self.hub.books_json(),
            "markets" => return self.hub.markets_json(),
            "algos" => return self.hub.algos_json(),
            #[cfg(feature = "checks")]
            "marks" => return self.hub.markets.borrow().marks.iter().fold(Row::default(), |row, (coin, v)| row.num(coin, *v)).end(),
            // The smallest change of a price around this one.
            #[cfg(feature = "checks")]
            "tick" => return self.hub.markets.borrow().by_coin.get(text(&j, "coin")).map_or(String::new(), |m| crate::figures::print(m.grid.tick_at(num(&j, "price")))),
            // What a login or a key was refused with.
            "words" => return no_json(&Some(self.hub.own.login_refusal(num(&j, "code"), text(&j, "text"), yes(&j, "spot")))),
            _ => {}
        }
        let Some(a) = self.hub.account(text(&j, "account")) else { return String::new() };
        match text(&j, "of") {
            "state" => {
                a.ledger.borrow_mut().now = if a.loaded() { a.now() } else { 0.0 };
                a.ledger.borrow().json(num(&j, "seen") as u32)
            }
            #[cfg(feature = "checks")]
            _ => by_hand::look(&a, &j),
            #[cfg(not(feature = "checks"))]
            _ => String::new(),
        }
    }

    /// For the tests alone: something of an account or its exchange set as if it had come about.
    #[cfg(feature = "checks")]
    fn poke(&self, j: &Json) {
        let v = j.get("v").unwrap_or(&Json::Null);
        match (self.hub.account(text(j, "account")), text(j, "what")) {
            (Some(a), what) => a.poke(what, v),
            (None, what) => self.hub.poke(what, v, yes(j, "spot")),
        }
    }
}

/// What was asked, done: refused in words, or null, or what was to be read. None for what cannot be read: nothing is done.
/// All of it in one, as each apart would weigh its own.
async fn answer(hub: &Rc<Hub>, what: &str) -> Option<String> {
    let j = &Json::read(what)?;
    let does = text(j, "do");
    let no = match does {
        "start" => hub.start().await,
        // Started, or the reason it may not; it runs here from then on.
        "algo" => hub.algo(Spec::read(j.get("spec")?)?, read_guards(Some(there(j, "guards")?)), None).await,
        "algoStop" => {
            hub.algo_stop(text(j, "algo")).await;
            None
        }
        // An account's, all of them; with none said, everyone's.
        "algosOff" => {
            hub.algos_off(there(j, "account").map(Json::text)).await;
            None
        }
        _ => {
            #[cfg(feature = "checks")]
            if let Some(work) = by_hand::of_hub(hub.clone(), j) {
                return Some(work.await);
            }
            let Some(a) = hub.account(text(j, "account")) else { return Some(error(NOT_THERE)) };
            let coin = text(j, "coin");
            let price = |key: &str| there(j, key).map(Json::num);
            match does {
                "place" => a.place(Request::read(j.get("req")?)?).await,
                "cancel" => {
                    let orders: Vec<(Name, u32)> = j.get("orders")?.list().iter().map(|o| (text(o, "coin").into(), num(o, "oid") as u32)).collect();
                    a.cancel(&orders).await
                }
                "move" => {
                    let o = j.get("order")?;
                    a.move_to(text(o, "coin"), num(o, "oid") as u32, yes(o, "buy"), num(j, "price")).await
                }
                "leverage" => a.leverage(coin, num(j, "leverage"), yes(j, "cross")).await,
                "margin" => a.margin(coin, num(j, "usd")).await,
                "exits" => a.exits(coin, price("tp"), price("sl"), price("share").unwrap_or(1.0)).await,
                "flatten" => {
                    // No coin is every coin, so it is said, never left out.
                    let one = match j.get("coin")? {
                        Json::Null => None,
                        _ if coin.is_empty() => return None,
                        _ => Some(coin),
                    };
                    a.flatten(one, read_guards(Some(j.get("guards")?)), there(j, "long").map(Json::yes)).await
                }
                "history" => return Some(rows(a.history().await.iter().map(Past::row))),
                "funding" => {
                    return Some(match a.funding(num(j, "since")).await {
                        Ok(list) => rows(list.iter().map(Paid::row)),
                        Err(why) => error(&why),
                    });
                }
                #[cfg(feature = "checks")]
                _ => return Some(by_hand::of_account(a, j)?.await),
                #[cfg(not(feature = "checks"))]
                _ => return None,
            }
        }
    };
    Some(no_json(&no))
}

/// The page's own algorithms (training's, in TypeScript) run over the core: in the tests alone, against the core's own.
#[cfg(feature = "checks")]
mod by_hand {
    use super::*;
    use crate::kinds::{Candle, Child, No};
    use crate::run::Soon;

    fn said(work: Soon<'static, No>) -> Soon<'static, String> {
        Box::pin(async move { no_json(&work.await) })
    }

    pub fn of_hub(hub: Rc<Hub>, j: &Json) -> Option<Soon<'static, String>> {
        let coin = text(j, "coin").to_string();
        Some(match text(j, "do") {
            "best" => Box::pin(async move {
                match hub.best(&coin).await {
                    Ok(b) => Row::default().num("bid", b.bid).num("ask", b.ask).end(),
                    Err(why) => error(&why),
                }
            }),
            "candles" => {
                let (tf, count) = (text(j, "tf").into(), num(j, "count") as usize);
                Box::pin(async move {
                    match hub.candles(&coin, tf, count).await {
                        Ok(list) => rows(list.iter().map(Candle::row)),
                        Err(why) => error(&why),
                    }
                })
            }
            _ => return None,
        })
    }

    pub fn of_account(a: Rc<Account>, j: &Json) -> Option<Soon<'static, String>> {
        let what = || there(j, "what").map(|w| w.text().to_string());
        let kids = || j.get("children")?.list().iter().map(Child::read).collect::<Option<Vec<Child>>>();
        Some(match text(j, "do") {
            "readAll" => Box::pin(async move { a.desk.read_all(&a).await.to_string() }),
            "readAccount" => Box::pin(async move { a.desk.read_account(&a).await.to_string() }),
            "snapshot" => Box::pin(async move {
                a.read_whole().await;
                "null".into()
            }),
            "childPlace" => {
                let (list, what) = (kids()?, what());
                said(Box::pin(async move { a.child_place(list, what).await }))
            }
            "childMove" => {
                let (c, what) = (Child::read(j.get("child")?)?, what());
                said(Box::pin(async move { a.child_move(c, what).await }))
            }
            "childCancel" => {
                let (list, what) = (kids()?, what());
                said(Box::pin(async move { a.child_cancel(&list, what).await }))
            }
            "childLook" => {
                let c = Child::read(j.get("child")?)?;
                Box::pin(async move { format!("\"{}\"", a.child_look(c).await.word()) })
            }
            _ => return None,
        })
    }

    pub fn look(a: &Account, j: &Json) -> String {
        match text(j, "of") {
            "child" => {
                let s = a.child_state(text(j, "id"));
                Row::default().yes("open", s.open).num("remaining", s.remaining).num("filled", s.filled).num("avg", s.avg).yes("known", s.known).yes("sure", s.sure).end()
            }
            "id" => {
                let mut out = String::new();
                quote(&mut out, &a.id_for(yes(j, "spot"), yes(j, "market")));
                out
            }
            "anew" => a.desk.anew().to_string(),
            "inner" => a.inner(),
            _ => String::new(),
        }
    }
}

/// What the host is to do, as JSON.
fn act(a: &Act) -> Row {
    let of = |what: &str| Row::default().text("do", what);
    let n = |v: u32| f64::from(v);
    match a {
        Act::Say(m) => of("say").raw("m", m),
        Act::Fresh { account } => of("fresh").text("account", account),
        Act::Unlock { id, account } => of("unlock").num("id", n(*id)).text("account", account),
        Act::Rest { id, account, method, path, query, body, quiet } => of("rest").num("id", n(*id)).text("account", account).text("method", method.word()).text("path", path).text("query", query).text("body", body).yes("quiet", *quiet),
        Act::Read { id, path, body } => of("read").num("id", n(*id)).text("path", path).text("body", body),
        Act::Afresh { id } => of("afresh").num("id", n(*id)),
        Act::Lines { account, on } => of("lines").text("account", account).yes("on", *on),
        Act::Reopen { account, line } => of("reopen").text("account", account).num("line", *line as f64),
        Act::Ready { id, account, line } => of("ready").num("id", n(*id)).text("account", account).num("line", *line as f64),
        Act::Ask { id, account, line, op, text } => of("ask").num("id", n(*id)).text("account", account).num("line", *line as f64).text("op", op).text("text", text),
        Act::Tell { account, line, text } => of("tell").text("account", account).num("line", *line as f64).text("text", text),
        Act::Follow { feed, topics } => {
            let mut list = String::from("[");
            for (i, t) in topics.iter().enumerate() {
                if i > 0 {
                    list.push(',');
                }
                quote(&mut list, t);
            }
            list.push(']');
            of("follow").num("feed", *feed as f64).raw("topics", &list)
        }
        Act::Note { n: which, account, what, state, detail, late } => of("note").num("n", n(*which)).text("account", account).maybe("what", what.as_deref()).text("state", state).text("detail", detail).yes("late", *late),
        #[cfg(feature = "checks")]
        Act::Sent { id, no } => of("sent").text("id", id).raw("no", &no_json(no)),
        Act::Expires { account, until } => of("expires").text("account", account).num("until", *until),
        Act::Done { id, answer } => of("done").num("id", n(*id)).raw("answer", answer),
    }
}
