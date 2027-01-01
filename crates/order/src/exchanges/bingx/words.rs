// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! BingX's refusals in words, by its number for each; and what it says where it
//! gives none of its own.

use crate::digits::read;
use crate::json::{at, Json};
use crate::pace::asked_less;
use crate::words::{no_such, own_fault, says, PAST};

const NAME: &str = "BingX";
const POOR: &str = "Not enough free in your BingX futures account";
const SMALL: &str = "Too small for BingX: make the order larger";
const LARGE: &str = "Larger than BingX allows at this leverage: lower the leverage or the size";
const NONE: &str = "There is no position left for this order to reduce";
const PAUSED: &str = "BingX has trading in this market stopped now";
const KYC: &str = "BingX wants this account verified first (KYC)";
const NOT_SERVED: &str = "BingX does not serve this account for this market";
const TWICE: &str = "BingX has an order under this id already";
const MANY: &str = "Too many orders and stops open on this account";
const FAR: &str = "Further from the price than BingX allows";
const CROSSED: &str = "Post only, and it would have crossed the book";
pub const GONE: &str = "BingX has no such order open: it filled, or was cancelled";
/// A TP or SL for the whole position is there, and BingX keeps the one.
pub const TAKEN: &str = "BingX keeps one TP and one SL for a whole position: cancel the one there first";
pub const MODE: &str = "The account is in the other position mode, one-way or hedge";
const NOT_FLAT: &str = "BingX changes this only with no position and no order open: close and cancel them first";

/// Asked too often: the one kind of request, for five minutes; and all of them.
const SHUT: &str = "100410";
const BUSY: &str = "109429";

fn word(code: &str) -> Option<&'static str> {
    Some(match code {
        "100001" | "100412" => "Wrong secret for this API key",
        "100004" => "This API key may not do this: on BingX, turn on Perpetual Futures Trading for it (Spot Trading too, for spot)",
        "100413" => "BingX does not know this API key",
        "100419" => "BingX refused this API key: it is bound to other IP addresses",
        "100421" => "This device's clock is off: set it to update by itself, then try again",
        "100202" => "Not enough free in your BingX spot wallet: it is apart from the futures one",
        "100404" | "101425" | "109421" => GONE,
        "100440" | "101211" => FAR,
        "100441" | "101483" => KYC,
        "100490" | "101280" | "101413" | "101415" | "109415" | "110280" => PAUSED,
        "101202" | "101485" | "110422" => SMALL,
        "101204" | "101206" | "101212" | "101253" | "110424" => POOR,
        "101205" | "109420" => NONE,
        "101209" | "101222" | "101429" | "110287" => LARGE,
        "101210" | "101484" | "112605" => NOT_SERVED,
        "101215" => CROSSED,
        "101243" => "Too many orders open on this account",
        "101290" => "Reduce only, and there is nothing for it to reduce",
        "101414" => "BingX does not take this leverage here; and its stocks, metals and currencies trade over the API in hedge mode alone",
        "101419" | "110206" => MANY,
        "101481" | "109201" => TWICE,
        "101487" => "BingX has an agreement for you to accept first: open the market on BingX",
        "102202" => "BingX stopped it for its slippage",
        "104103" => NOT_FLAT,
        "109403" => "BingX has restricted this account for now: see your messages on BingX",
        "109425" => "BingX has no such market",
        "110406" | "110407" => TAKEN,
        "110411" | "110412" | "110413" | "110414" => PAST,
        _ => return None,
    })
}

/// Its own faults: the order may stand all the same.
fn faulty(code: &str) -> bool {
    matches!(code, "100500" | "101500" | "101505" | "104500" | "106500" | "109500" | "109501" | "109702" | "110200" | "110500" | "118500")
}

/// What a refusal says in words alone, where BingX gives no number of its own for it.
fn said(msg: &str) -> Option<&'static str> {
    if says(msg, &["position side", "positionside"]) && says(msg, &["mode"]) {
        return Some(MODE);
    }
    if says(msg, &["post only", "postonly"]) {
        return Some(CROSSED);
    }
    no_such(msg).then_some(GONE)
}

/// When BingX takes a kind of request again, for one asked too often: it says so to the millisecond, or it is five minutes.
pub fn shut_until(now: f64, code: &str, msg: &str) -> Option<f64> {
    if code != SHUT && code != BUSY {
        return None;
    }
    let at = msg.as_bytes().windows(13).position(|w| w.iter().all(u8::is_ascii_digit)).and_then(|i| read(msg.get(i..i + 13)?));
    Some(at.filter(|at| *at > now).unwrap_or(now + if code == SHUT { 300_000.0 } else { 60_000.0 }))
}

pub fn refusal(now: f64, code: &str, msg: &str) -> String {
    if let Some(until) = shut_until(now, code, msg) {
        return asked_less(NAME, now, until);
    }
    if faulty(code) {
        return own_fault(NAME);
    }
    match (word(code).or_else(|| said(msg)), code, msg) {
        (Some(word), ..) => word.into(),
        (None, "", "") => "BingX refused it (no reason given)".into(),
        (None, code, "") => format!("BingX refused it ({code})"),
        (None, "", msg) => msg.into(),
        (None, code, msg) => format!("{msg} ({code})"),
    }
}

/// Why it gave an account's stream no key.
pub fn login(code: &str, msg: &str) -> String {
    if code == SHUT || code == BUSY { "BingX asks for fewer requests: it takes them again in a few minutes".into() } else { refusal(0.0, code, msg) }
}

/// The refusal in a row of an answer: its number and its words go by one name or another, by the request.
pub fn refused(now: f64, e: &Json) -> String {
    let of = |names: &[&str]| names.iter().map(|k| at(e, k).text()).find(|t| !t.is_empty()).unwrap_or("").to_string();
    refusal(now, &of(&["code", "errorCode"]), &of(&["msg", "errorMsg", "errorMessage"]))
}

/// The leverage and the margin mode of a coin change by requests of their own, refused with the one number.
pub fn margin_mode(no: String) -> String {
    if no == NOT_FLAT { "The margin mode cannot change while the coin has a position or an order open".into() } else { no }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refusal_is_told_in_words() {
        let now = 1_700_000_000_000.0;
        assert_eq!(refusal(now, "101204", "x"), POOR);
        assert_eq!(refusal(now, "109400", "In this mode, the 'PositionSide' field can not be this one: position mode"), MODE);
        assert_eq!(refusal(now, "99999", "refused by chance"), "refused by chance (99999)");
        assert_eq!(refusal(now, "100400", "order not exist"), GONE);
        assert_eq!((refusal(now, "", ""), refusal(now, "7", "")), ("BingX refused it (no reason given)".into(), "BingX refused it (7)".into()));
        assert!(crate::words::unanswered(&refusal(now, "109500", "x")));
        // To the millisecond where it says so, and else five minutes.
        assert_eq!(shut_until(now, "100410", "rate limited, unblocked after 1700000200000"), Some(1_700_000_200_000.0));
        assert_eq!(shut_until(now, "100410", "unblocked after 1600000200000"), Some(now + 300_000.0));
        assert_eq!((shut_until(now, "109429", ""), shut_until(now, "0", "")), (Some(now + 60_000.0), None));
        assert!(refusal(now, "100410", "").ends_with("again in 300 s"));
        assert_eq!(refused(now, &Json::read(r#"{"errorCode":109421,"errorMsg":"gone"}"#).unwrap()), GONE);
    }
}
