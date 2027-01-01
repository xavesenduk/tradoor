// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Bitunix's refusals in words, by its number for each.

use crate::json::{at, Json};
use crate::words::{own_fault, says, PAST};

const NAME: &str = "Bitunix";
const POOR: &str = "Not enough free in your Bitunix futures account";
const LARGE: &str = "Larger than Bitunix allows at this leverage: lower the leverage or the size";
const SMALL: &str = "Too small for Bitunix: make the order larger";
const BAND: &str = "Further from the price than Bitunix allows";
const CLOSED: &str = "Bitunix does not let this account trade this market";
const LIQUID: &str = "At this price and leverage the position would be liquidated at once: lower the leverage";
const LATE: &str = "This stop is past the liquidation price: the position would be liquidated first";
const LESS: &str = "Bitunix asks for fewer requests: wait a moment and try again";
const NO_KEY: &str = "Bitunix does not know this API key";
const ELSEWHERE: &str = "Bitunix refused this API key: it is bound to other IP addresses";
const UNSIGNED: &str = "Wrong secret for this API key";
const CLOCK: &str = "This device's clock is off: set it to update by itself, then try again";
pub const GONE: &str = "Bitunix has no such order open: it filled, or was cancelled";
pub const NO_POSITION: &str = "There is no position for this order to close";

fn word(code: &str) -> Option<&'static str> {
    Some(match code {
        "2" => "Bitunix could not read the request",
        "403" => "This API key may not do this: on Bitunix, turn on futures trading for it",
        "10003" => NO_KEY,
        "10004" => ELSEWHERE,
        "10005" | "10006" => LESS,
        "10007" => UNSIGNED,
        "10009" => "Bitunix is still at work on another of your orders: try again in a moment",
        "10011" => CLOCK,
        "10013" | "20007" | "30011" => GONE,
        "20001" => "Bitunix has no such market",
        "20002" | "30013" | "30039" => LARGE,
        "20003" | "20008" => POOR,
        "20005" => "Bitunix does not take this leverage for this market",
        "20006" => "Bitunix changes this only with no order open in the market: cancel them first",
        "20009" => "Bitunix changes this only with no position open: close it first",
        "20011" => "Bitunix does not let this account trade",
        "20012" | "20015" => CLOSED,
        "30001" | "30002" | "30003" => LIQUID,
        "30004" => "There is no position left for this order to reduce",
        "30005" | "30020" | "30021" | "30022" | "30023" => PAST,
        "30026" | "30027" | "30028" | "30029" | "30030" | "30031" | "30032" | "30033" | "30034" => PAST,
        "30014" | "30015" => BAND,
        "30016" | "30017" => SMALL,
        "30018" => "Reduce only, and there is no position for it to reduce",
        "30019" => "Reduce only, and it is on the same side as the position",
        "30024" | "30025" => LATE,
        "30038" => "More than the position is: make it smaller",
        "30040" => "Bitunix does not let this account trade futures: ask its support",
        "30042" => "Bitunix has an order under this id already",
        _ => return None,
    })
}

/// Not taken, for the moment alone: asked again it goes through once so many ms have passed, and at most so many times.
pub fn again(code: &str) -> Option<(f64, u32)> {
    match code {
        "10009" => Some((150.0, 5)),
        "10005" | "10006" => Some((1_100.0, 1)),
        _ => None,
    }
}

pub fn refusal(code: &str, msg: &str) -> String {
    if says(msg, &["post only", "postonly", "post-only", "post_only"]) {
        return "Post only, and it would have crossed the book".into();
    }
    // Its own faults: the order may stand all the same.
    if matches!(code, "1" | "10001") {
        return own_fault(NAME);
    }
    match (word(code), code, msg) {
        (Some(word), ..) => word.into(),
        (None, "", "") => "Bitunix refused it (no reason given)".into(),
        (None, code, "") => format!("Bitunix refused it ({code})"),
        (None, "", msg) => msg.into(),
        (None, code, msg) => format!("{msg} ({code})"),
    }
}

/// The refusal in an answer, or in a row of one: its number and its words go by one name or another.
pub fn refused(e: &Json) -> String {
    let of = |names: [&str; 2]| names.iter().map(|k| at(e, k).text()).find(|t| !t.is_empty()).unwrap_or("").to_string();
    refusal(&of(["code", "errorCode"]), &of(["msg", "errorMsg"]))
}

/// Its word on a key: by its number over REST; its stream says why it takes no login and gives no number.
pub fn login(code: &str, msg: &str) -> String {
    if word(code).is_some() {
        refusal(code, msg)
    } else if says(msg, &["token invalid"]) {
        NO_KEY.into()
    } else if msg.split(|c: char| !c.is_ascii_alphanumeric()).any(|w| w.eq_ignore_ascii_case("ip")) {
        ELSEWHERE.into()
    } else if says(msg, &["sign"]) {
        UNSIGNED.into()
    } else if says(msg, &["time"]) {
        CLOCK.into()
    } else {
        refusal(if code == "0" { "" } else { code }, msg)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::words::{key_refused, unanswered};

    #[test]
    fn a_refusal_is_told_in_words() {
        assert_eq!((refusal("20003", "x"), refusal("30029", "x")), (POOR.into(), PAST.into()));
        assert_eq!((refusal("99999", "refused by chance"), refusal("", ""), refusal("7", "")), ("refused by chance (99999)".into(), "Bitunix refused it (no reason given)".into(), "Bitunix refused it (7)".into()));
        assert_eq!(refusal("30099", "POST_ONLY order would trade"), "Post only, and it would have crossed the book");
        assert!(unanswered(&refusal("10001", "")) && !unanswered(&refusal("20003", "")));
        assert_eq!(refused(&Json::read(r#"{"orderId":"1","errorCode":20007,"errorMsg":"gone"}"#).unwrap()), GONE);
    }

    #[test]
    fn why_a_login_was_refused() {
        // As its stream said it to a made-up key, 2026-12-24.
        assert_eq!(login("0", "invalid params，Authorize: Token invalid"), NO_KEY);
        assert_eq!((login("0", "IP not allowed"), login("0", "wrong sign"), login("0", "timestamp")), (ELSEWHERE.into(), UNSIGNED.into(), CLOCK.into()));
        assert_eq!(login("0", "description"), "description");
        assert_eq!((login("10007", "Token invalid"), login("10006", "too many in a short time")), (UNSIGNED.into(), LESS.into()));
        assert!([NO_KEY, ELSEWHERE, UNSIGNED].into_iter().all(key_refused) && !key_refused(CLOCK));
    }
}
