// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Binance's refusals and endings, in words for the person.

use crate::json::{at, Json};
use crate::words::{has, own_fault, says, PAST};

pub const NAME: &str = "Binance";
const POOR: &str = "Not enough free in your Binance futures account";
const POOR_SPOT: &str = "Not enough free in your Binance spot wallet: it is apart from the futures one";
const CROSSED: &str = "Post only, and it would have crossed the book";
const UNKNOWN_KEY: &str = "Binance does not know this API key";
pub const NO_ORDER: &str = "Binance has no such order";
pub const MODE: &str = "The account is in the other position mode, one-way or hedge";
/// A TP or SL for the whole position is there, and Binance keeps the one.
pub const TAKEN: &str = "Binance keeps one TP and one SL for a whole position: cancel the one there first";
/// Asked for what is so already.
pub const SO: &str = "It is so on Binance already";
/// The key refused: by the one number for the perpetuals and for spot, each its own.
pub const KEY: &str = "Binance refused this API key: it is not right, may not trade here, or is bound to another IP address";
pub const SPOT_KEY: &str = "Binance refused this API key for spot: turn Spot trading on for it, and check the IP addresses it is bound to";
pub const NO_SPOT_LINE: &str = "The line to Binance spot is not up: try again in a moment";
pub const MOVED_ACROSS: &str = "Binance cancelled the order as it moved: post only, and it would have crossed the book";
pub const NO_ENTRY_EXITS: &str = "Binance keeps a TP / SL on the position: place it from the position once the entry fills";
pub const MARGIN_LOW: &str = "Binance warns that the margin is running low: positions may be liquidated";

/// Its refusals by number.
fn word(code: &str) -> Option<&'static str> {
    Some(match code {
        "-1003" => "Binance asks for fewer requests: wait a minute",
        "-1008" => "Binance is overloaded now: try again in a moment",
        "-1015" => "Too many orders at once for Binance: wait a few seconds",
        "-1021" => "This device's clock is off: set it to update by itself, then try again",
        "-1022" => "Wrong secret for this API key",
        "-2011" => "Binance has no such order open: it filled, or was cancelled",
        "-2013" => NO_ORDER,
        "-2014" => UNKNOWN_KEY,
        "-2015" => KEY,
        "-2018" | "-2019" => POOR,
        "-2021" => PAST,
        "-2022" => "Reduce only, and there is nothing for it to reduce",
        "-2025" => "Too many open orders on this account",
        "-2027" => "Larger than Binance allows at this leverage: lower the leverage or the size",
        "-2028" => "Not enough margin for this leverage",
        "-4028" => "Binance does not allow this leverage here",
        "-4045" => "Too many stops and TP / SL open on this account",
        "-4046" | "-5027" => SO,
        "-4047" => "The margin mode cannot change while the coin has open orders: cancel them first",
        "-4048" => "The margin mode cannot change while the coin has a position",
        "-4061" => MODE,
        "-4130" => TAKEN,
        "-4168" => "Isolated margin is not for an account in multi-assets mode: change that on Binance first",
        "-4509" => "There is no position on that side for it to guard",
        "-5021" => "The book had too little to fill it at this price",
        "-5022" => CROSSED,
        _ => return None,
    })
}

pub fn refusal(code: &str, msg: &str, spot: bool) -> String {
    match code {
        // Its own faults: the order may stand all the same.
        "-1000" | "-1006" | "-1007" => return own_fault(NAME),
        // It covers everything the matching engine refuses: Binance's own words say which.
        "-2010" if says(msg, &["insufficient balance"]) => return POOR_SPOT.into(),
        "-2010" if says(msg, &["immediately match"]) => return CROSSED.into(),
        "-2010" => return if msg.is_empty() { "Binance refused the order".into() } else { msg.into() },
        "-2015" if spot => return SPOT_KEY.into(),
        // A key that is not even in the shape of one.
        "-1100" if has(msg, "apiKey") => return UNKNOWN_KEY.into(),
        _ => {}
    }
    match word(code) {
        Some(w) => w.into(),
        None if !msg.is_empty() => format!("{msg} ({code})"),
        None => format!("Binance refused it ({})", if code.is_empty() { "no reason given" } else { code }),
    }
}

/// A refusal as it comes, `{code, msg}`.
pub fn refused(e: &Json, spot: bool) -> String {
    refusal(at(e, "code").text(), at(e, "msg").text(), spot)
}

/// Why a perpetual's order expired, by Binance's number for it.
pub fn expired(reason: &str, post_only: bool) -> &'static str {
    match reason {
        "1" | "3" => "it would have traded with your own order",
        "2" => "what did not fill at once was cancelled",
        "4" => "there was nothing left for it to reduce",
        "5" => "the account was liquidated",
        "6" => "its position is closed",
        "7" => "the market is being delisted",
        "9" => "the book had too little to fill it",
        _ if post_only => "post only, and it would have crossed the book",
        _ => "it expired",
    }
}

/// Why spot ended an order, where nobody asked it to.
pub fn ended(status: &str, expiry: &str, reject: &str) -> Option<&'static str> {
    let word = |why: &str| {
        Some(match why {
            "INSUFFICIENT_LIQUIDITY" => "the book had too little to fill it",
            "WOULD_MATCH_IMMEDIATELY" => "post only, and it would have crossed the book",
            "INSUFFICIENT_BALANCES" => "not enough free in the spot wallet",
            _ => return None,
        })
    };
    match status {
        "EXPIRED_IN_MATCH" => word(expiry).or(Some("it would have traded with your own order")),
        "EXPIRED" => word(expiry).or(Some("what did not fill at once was cancelled")),
        "REJECTED" => word(reject).or(Some("Binance refused it")),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refusal_is_told_in_words() {
        assert_eq!(refusal("-2019", "x", false), POOR);
        // The one number for the matching engine's every no: its words say which.
        assert_eq!(refusal("-2010", "Account has insufficient balance for requested action.", true), POOR_SPOT);
        assert_eq!(refusal("-2010", "Order would immediately match and take.", true), CROSSED);
        assert_eq!(refusal("-2010", "Market is closed.", true), "Market is closed.");
        assert_eq!((refusal("-2015", "", false), refusal("-2015", "", true)), (KEY.into(), SPOT_KEY.into()));
        // A key in no key's shape is a key it does not know.
        assert_eq!(refusal("-1100", "Illegal characters found in parameter 'apiKey'; legal range is '^[a-zA-Z0-9]{36,64}$'.", true), UNKNOWN_KEY);
        assert_eq!(refusal("-1100", "Illegal characters found in parameter 'price'", false), "Illegal characters found in parameter 'price' (-1100)");
        assert_eq!((refusal("", "", false), refusal("-9", "", false)), ("Binance refused it (no reason given)".into(), "Binance refused it (-9)".into()));
        assert!(crate::words::unanswered(&refusal("-1007", "Timeout waiting for response from backend server.", false)));
        assert!(crate::words::gone(&refusal("-2011", "Unknown order sent.", false)) && crate::words::no_such(NO_ORDER));
        assert!(crate::words::key_refused(KEY) && crate::words::key_refused(SPOT_KEY));
    }
}
