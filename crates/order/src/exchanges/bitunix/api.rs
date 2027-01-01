// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Every request Bitunix is asked, and how often: a little under what it takes
//! of each kind.
//!
//! An answer of "Success" says that a request was taken, not what became of
//! the order: that comes on the account's stream.

use super::desk::BitunixDesk;
use super::words::{again, refused};
use super::FUTURES;
use crate::account::Account;
use crate::json::{at, Json, Query, Row};
use crate::kinds::No;
use crate::run::{Method, Reply};
use crate::words::HALTED;

#[derive(Clone, Copy)]
pub enum Op {
    Account,
    SetUp,
    Leverage,
    MarginMode,
    AddMargin,
    Positions,
    PastPositions,
    Order,
    Move,
    Cancel,
    Open,
    Detail,
    Past,
    Fills,
    Exits,
    Exit,
    MoveExit,
    Whole,
    MoveWhole,
    DropExit,
}

impl Op {
    /// How it is asked, and how many of its kind go in a second.
    fn at(self) -> (Method, &'static str, usize) {
        use Method::{Get, Post};
        match self {
            Op::Account => (Get, "account", 8),
            Op::SetUp => (Get, "account/trading_settings", 16),
            Op::Leverage => (Post, "account/change_leverage", 8),
            Op::MarginMode => (Post, "account/change_margin_mode", 8),
            Op::AddMargin => (Post, "account/adjust_position_margin", 4),
            Op::Positions => (Get, "position/get_pending_positions", 8),
            Op::PastPositions => (Get, "position/get_history_positions", 8),
            Op::Order => (Post, "trade/place_order", 18),
            Op::Move => (Post, "trade/modify_order", 18),
            Op::Cancel => (Post, "trade/cancel_orders", 8),
            Op::Open => (Get, "trade/get_pending_orders", 8),
            Op::Detail => (Get, "trade/get_order_detail", 8),
            Op::Past => (Get, "trade/get_history_orders", 8),
            Op::Fills => (Get, "trade/get_history_trades", 8),
            Op::Exits => (Get, "tpsl/get_pending_orders", 8),
            Op::Exit => (Post, "tpsl/place_order", 18),
            Op::MoveExit => (Post, "tpsl/modify_order", 18),
            Op::Whole => (Post, "tpsl/position/place_order", 18),
            Op::MoveWhole => (Post, "tpsl/position/modify_order", 18),
            Op::DropExit => (Post, "tpsl/cancel_order", 8),
        }
    }
}

/// An answer: its refusal, or none; and its text, to be read by whoever asked.
pub struct Got {
    pub no: No,
    text: String,
}

impl Got {
    pub fn data(&self) -> Json<'_> {
        Json::read(&self.text).map_or(Json::Null, data_of)
    }
}

pub fn data_of(m: Json) -> Json {
    let Json::Map(mut fields) = m else { return Json::Null };
    fields.iter().position(|(k, _)| k == "data").map_or(Json::Null, |i| fields.swap_remove(i).1)
}

/// The rows of a page: `data` itself, or the list it has them under.
pub fn rows<'j, 'a>(d: &'j Json<'a>, under: &str) -> &'j [Json<'a>] {
    if under.is_empty() { d.list() } else { at(d, under).list() }
}

/// Why a list did not come, or none.
pub fn no_in(pages: &[Got]) -> Option<&String> {
    pages.iter().find_map(|g| g.no.as_ref())
}

/// The rows in a page of any of its lists.
const PAGE: usize = 100;
/// So many pages of one are read.
const PAGES: usize = 10;

impl BitunixDesk {
    /// Something read. Its parameters are given sorted, as they are signed.
    pub async fn get(&self, a: &Account, op: Op, q: Query) -> Got {
        self.enter(a, op, q, String::new(), None).await
    }

    /// Something done.
    pub async fn post(&self, a: &Account, op: Op, body: Row) -> No {
        self.enter(a, op, Query::default(), body.end(), None).await.no
    }

    /// One that opens a position does not go once the kill switch was pressed, however long it waited for its turn:
    /// `halts`, how often it had been when that was asked for.
    pub async fn enter(&self, a: &Account, op: Op, q: Query, body: String, halts: Option<u32>) -> Got {
        let none = |no: String| Got { no: Some(no), text: String::new() };
        let (method, path, each) = op.at();
        let mut tried = 0;
        loop {
            // Never shut: Bitunix has a request wait a second, and says no more.
            let _ = self.0.pace.turn(&a.hub.run, op as usize, each).await;
            if a.halted(halts) {
                return none(HALTED.into());
            }
            let Reply { ok, status, text } = a.rest(method, &format!("{FUTURES}/{path}"), q.clone(), body.clone()).await;
            if !ok {
                return none(text);
            }
            // A long list is read once, by whoever asked.
            if text.starts_with(r#"{"code":0,"#) {
                return Got { no: None, text };
            }
            let Some(m) = Json::read(&text) else { return none(format!("Bitunix answered {status}")) };
            let code = at(&m, "code").text();
            if let Some((ms, most)) = again(code)
                && tried < most
            {
                tried += 1;
                a.hub.run.sleep(ms * f64::from(tried)).await;
                continue;
            }
            let no = if matches!(code, "" | "0") { None } else { Some(refused(&m)) };
            return Got { no, text };
        }
    }

    /// Every page of a list, its rows `under` that name in each; or the one refused (`no_in`). `since`: from then on.
    pub async fn pages(&self, a: &Account, op: Op, since: &str, under: &str) -> Vec<Got> {
        let mut out: Vec<Got> = Vec::new();
        for page in 0..PAGES {
            let q = Query::default().with("limit", &PAGE.to_string()).with("skip", &(page * PAGE).to_string()).with("startTime", since);
            let got = self.get(a, op, q).await;
            if got.no.is_some() {
                return vec![got];
            }
            let full = rows(&got.data(), under).len() >= PAGE;
            out.push(got);
            if !full {
                break;
            }
        }
        out
    }
}
