// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! An order moved where an exchange changes none: the old one is cancelled and
//! another placed, in one request or in two, and here it stays the same order.

use crate::figures::some;
use crate::kinds::{No, Ref};
use crate::run::Soon;
use crate::words::unanswered;

/// What became of an order put in another's place: the old one off, the new one on, and why where one was not.
#[derive(Debug, Default, PartialEq)]
pub struct Moved {
    pub off: bool,
    pub on: bool,
    pub why: No,
    /// What the old one had filled.
    pub had: f64,
}

/// Said of what is left of an order, under the least the exchange takes.
pub fn too_small(exchange: &str) -> String {
    format!("What is left of it is too small for {exchange} to place again")
}

/// An order moved in two steps: off, which says what it had filled, and on again for what is left.
pub async fn off_on<'a>(exchange: &str, r: &Ref, price: f64, off: Soon<'a, (No, f64)>, on: impl FnOnce(f64) -> Soon<'a, No>) -> Moved {
    let (no, had) = off.await;
    if no.is_some() {
        return Moved { why: no, had, ..Moved::default() };
    }
    let rest = r.order.as_ref().map_or(0.0, |o| r.m.grid.rest_of(o.whole, o.size, had, price));
    if !some(rest) {
        return Moved { off: true, why: Some(too_small(exchange)), had, ..Moved::default() };
    }
    let no = on(rest).await;
    Moved { off: true, on: no.is_none(), why: no, had }
}

/// What to tell of a move that did not go through.
pub fn unmoved(m: Moved) -> String {
    let why = m.why.unwrap_or_default();
    if m.off && !unanswered(&why) { format!("{why}. The order was cancelled to move it, and is not at its old price any more") } else { why }
}
