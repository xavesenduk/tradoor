// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Gate's refusals, in words for the person. It names each by a label; the
//! perpetuals and spot share some, and mean them for their own keys.

use crate::digits;
use crate::json::{at, Json};
use crate::run::Reply;
use crate::words::{find, has, own_fault, says, PAST};

pub const NO_MARGIN: &str = "Adding margin is not available on this exchange in tradoor yet";
/// Its TP / SL and stops are orders on the position: no entry carries one.
pub const ON_POSITION: &str = "Gate keeps a TP / SL on the position: place it from the position once the entry fills";
/// It keeps one TP and one SL of the whole position a side.
pub const THERE: &str = "Gate has one for the whole position already";
pub const NO_FUTURES: &str = "This account has no futures account on Gate yet: open one there first";
pub const NO_ORDER: &str = "Gate has no such order";
pub const NOT_OPEN: &str = "That order is no longer open";
/// Its lists may be a moment behind: one not found is asked for once more before it is taken as never there.
pub const NOT_YET: &str = "Gate does not show this order yet: try again in a moment";
pub const NO_WORD: &str = "Gate does not say how this order stands";

/// Its refusals where its own words are terse.
fn word(label: &str, spot: bool) -> Option<&'static str> {
    Some(match (label, spot) {
        ("INVALID_KEY", false) => "Gate does not know this API key (a testnet key works on the testnet only, a real one on the real exchange)",
        ("INVALID_KEY", true) => "Gate does not know this API key",
        ("INVALID_SIGNATURE", _) => "Wrong secret for this API key",
        ("FORBIDDEN", false) => "This API key may not trade futures: turn Perpetual Futures on for it on Gate",
        ("FORBIDDEN", true) => "This API key may not trade spot: turn Spot and Margin Trade on for it on Gate",
        ("READ_ONLY", true) => "This API key may only read spot: give it Spot and Margin Trade, read and write, on Gate",
        ("INSUFFICIENT_AVAILABLE" | "BALANCE_NOT_ENOUGH", false) => "Not enough balance for it",
        ("BALANCE_NOT_ENOUGH", true) => "Not enough free in your Gate spot account: it is apart from the futures one",
        ("ORDER_NOT_FOUND", _) => NO_ORDER,
        ("ORDER_FINISHED", false) => "Gate has no such order open: it filled, or was cancelled",
        ("AUTO_ORDER_NOT_FOUND", false) => "Gate has no such order open: it fired, or was cancelled",
        ("ORDER_CLOSED", true) => "Gate has no such order open: it filled",
        ("ORDER_CANCELLED", true) => "Gate has no such order open: it was cancelled",
        ("AUTO_USER_EXIST_POSITION_ORDER", false) => THERE,
        ("AUTO_TRIGGER_PRICE_LESS_LAST" | "AUTO_TRIGGER_PRICE_GREATE_LAST", false) => PAST,
        ("ORDER_FOK", false) => "Fill or kill, and it could not fill at once",
        ("ORDER_POC_IMMEDIATE", false) | ("POC_FILL_IMMEDIATELY", true) => "Post only, and it would have crossed the book",
        ("REDUCE_ONLY_FAIL", false) => "Reduce only, and there is no position for it to reduce",
        ("INVALID_PRICE", false) => "Not a price Gate takes for this market",
        ("PRICE_TOO_DEVIATED", false) => "Too far from the market for Gate's price band",
        ("ORDER_SIZE_TOO_SMALL", false) => "Under Gate's smallest order for this market",
        ("TOO_MANY_ORDERS", false) => "Too many open orders on this market",
        ("POSITION_EMPTY", false) => "There is no position",
        ("USER_NOT_FOUND", false) => NO_FUTURES,
        ("INVALID_CURRENCY_PAIR", true) => "Gate does not trade this pair now",
        ("TRADING_RESTRICTED", true) => "Gate does not let this account trade the pair",
        _ => return None,
    })
}

/// What it said, in words: by its label, else its own with the label after them.
fn refusal(said: &Json, spot: bool, status: u32) -> String {
    let label = at(said, "label").text();
    let message = said.get("message").or(said.get("detail")).map_or("", Json::text);
    match word(label, spot) {
        Some(w) => w.into(),
        // It broke on the way, and does not say whether the order went in.
        None if status >= 500 => own_fault("Gate"),
        None if message.is_empty() && label.is_empty() => format!("Gate answered {status}"),
        None if message.is_empty() => format!("Refused ({label})"),
        None if label.is_empty() => message.into(),
        None => format!("{message} ({label})"),
    }
}

/// An answer over REST: what it holds, or its refusal.
pub fn read(r: &Reply, spot: bool) -> Result<Json<'_>, String> {
    if !r.ok {
        return Err(r.text.clone());
    }
    let Some(m) = Json::read(&r.text) else { return Err(format!("Gate answered {}", r.status)) };
    let refused = r.status >= 400 || !at(&m, "label").text().is_empty();
    if refused { Err(refusal(&m, spot, r.status)) } else { Ok(m) }
}

/// An answer on a line: the same, `m` read from it.
pub fn told<'j, 'a>(m: &'j Json<'a>, spot: bool) -> Result<&'j Json<'a>, String> {
    let (status, data) = (at(at(m, "header"), "status").num() as u32, at(m, "data"));
    if status == 200 { Ok(at(data, "result")) } else { Err(refusal(at(data, "errs"), spot, status)) }
}

/// Why it refused a login: `said`, its label and its words as they came.
pub fn login(said: &str) -> String {
    Json::read(said).map_or_else(|| said.into(), |m| refusal(&m, false, 400))
}

/// The most slippage a market takes, where it refused an order for asking more: `valid range: (0, 0.01] (INVALID_SLIP_RATIO)`.
pub fn slip_limit(no: &str) -> Option<f64> {
    let (_, range) = no.split_at_checked(find(no, "(0,")? + 3).filter(|_| has(no, "INVALID_SLIP_RATIO"))?;
    digits::read(range.split_once(']')?.0.trim()).filter(|v| *v > 0.0)
}

/// It is the price it does not take: refused here, it is refused again.
pub fn of_price(no: &str) -> bool {
    let no = no.to_ascii_lowercase();
    let mut rest = &*no;
    while let Some(after) = find(rest, "price").and_then(|i| rest.get(i + 5..)) {
        if !after.starts_with("_order") {
            return true;
        }
        rest = after;
    }
    false
}

/// The key has no right to spot, or is not one: nothing of spot is there to read.
pub fn no_spot(no: &str) -> bool {
    says(no, &["may not", "may only read", "invalid", "wrong secret", "does not know"])
}

/// Why Gate ended an order that did not fill, said aloud when it was not tradoor's doing.
pub fn ended(by: &str, spot: bool) -> Option<&'static str> {
    Some(match (by, spot) {
        ("ioc", _) => "what did not fill at once was cancelled",
        ("stp", _) => "it would have traded with your own order",
        ("reduce_only", false) => "reduce only, and the position was smaller",
        ("position_closed", false) => "the position it reduced closed",
        ("reduce_out", false) => "reduce only, and it would have flipped the position",
        ("liquidated", false) => "the account was liquidated",
        ("auto_deleveraged", false) => "the position was auto-deleveraged",
        ("poc", true) => "post only, and it would have crossed the book",
        ("depth_not_enough" | "trader_not_enough", true) => "the book had too little to fill it",
        ("small", true) => "what was left was too small to trade",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::words::{gone, not_now, unanswered};

    #[test]
    fn a_refusal_names_the_slippage_it_takes() {
        assert_eq!(slip_limit("valid range: (0, 0.01] (INVALID_SLIP_RATIO)"), Some(0.01));
        assert_eq!(slip_limit("valid range: (0, 0.01] (OTHER)"), None);
        assert_eq!(slip_limit("no range (INVALID_SLIP_RATIO)"), None);
    }

    #[test]
    fn a_price_refused_is_told_from_an_order_kept_by_its_price() {
        assert!(of_price("invalid argument: Trigger.Price must < last_price (AUTO_TRIGGER_PRICE_LESS_LAST)"));
        assert!(!of_price("not a trading path tradoor carries: price_orders"));
    }

    #[test]
    fn what_it_says_is_taken_for_what_it_is() {
        let of = |status, text: &str| read(&Reply { ok: true, status, text: text.into() }, false).err();
        assert_eq!(of(400, r#"{"label":"SERVER_ERROR","message":"Server busy"}"#).as_deref(), Some("Server busy (SERVER_ERROR)"));
        assert!(unanswered(&of(502, r#"{"label":"SERVER_ERROR"}"#).unwrap_or_default()));
        assert!(gone(&of(404, r#"{"label":"ORDER_FINISHED","message":"x"}"#).unwrap_or_default()));
        assert_eq!(of(200, "[]"), None);
        assert!(not_now(NOT_YET) && !unanswered(NOT_YET));
    }
}
