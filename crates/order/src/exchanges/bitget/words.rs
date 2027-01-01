// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Bitget's refusals, in words for the person.

use crate::json::{at, Json};
use crate::words::{has, own_fault, says};

pub const NO_STOPS: &str = "Stop orders on Bitget are not in tradoor yet: place the entry with its TP / SL, or set the stop from the position";
pub const NO_MARGIN: &str = "Adding margin is not available on this exchange in tradoor yet";
/// The account is in the other position mode.
pub const MODE: &str = "The account is in hedge mode and the order is not, or the other way round: switch it on Bitget";
/// Bitget takes a run of orders in parts: after one is refused, or not answered, those after it are not sent.
pub const NOT_SENT: &str = "It was not sent, as an order before it was not taken";
const KEY: &str = "Bitget no longer knows this API key: it was deleted or has expired. Make a new key on Bitget, then remove this account and add it again";
const UNKNOWN_KEY: &str = "Bitget does not know this API key (a demo key works on Demo only, a real one on the real exchange)";
const SMALL: &str = "Under Bitget's smallest order for this market";
/// A TP / SL: it fired, was cancelled, or went with its position.
const NO_EXIT: &str = "Bitget has no such order: this TP or SL fired, or is off already";

/// Its refusals where its own words are terse.
fn word(code: &str) -> Option<&'static str> {
    Some(match code {
        "12001" => "Not enough balance for it",
        "40762" => "Larger than the balance allows",
        "45110" | "43027" => SMALL,
        "40774" => MODE,
        "40014" => "The API key lacks a permission this needs: on Bitget's API page give it UTA trade and UTA management, read-write",
        "25232" => "Reduce only, and there is no position for it to reduce",
        "25212" => "That order id is in use",
        "22046" => "Past Bitget's lowest price for now",
        "22047" => "Past Bitget's highest price for now",
        "40815" => "A buy above the best bid is refused here",
        "40816" => "A sell under the best ask is refused here",
        "45118" => "Too many open orders on this market",
        "22001" | "25204" => "Bitget has no such order",
        "25575" | "25576" | "25577" | "25578" | "25597" => NO_EXIT,
        "30004" => "Not logged in yet: try again",
        "40037" | "40006" => KEY,
        _ => return None,
    })
}

fn refusal(code: &str, msg: &str) -> String {
    match word(code) {
        Some(w) => w.into(),
        // Without a number it says nothing of what became of the request.
        None if matches!(code, "" | "25000" | "25001") => own_fault("Bitget"),
        None if msg.is_empty() => format!("Refused ({code})"),
        None => format!("{msg} ({code})"),
    }
}

/// What an answer, or one order's part of it, says: none where it was taken.
pub fn answer(m: &Json) -> Option<String> {
    let code = at(m, "code").text();
    (at(m, "event").text() == "error" || !matches!(code, "0" | "00000")).then(|| refusal(code, at(m, "msg").text()))
}

/// Why it refused a login.
pub fn login(code: &str, said: &str) -> String {
    match code {
        "30011" => UNKNOWN_KEY.into(),
        "30012" => "Wrong passphrase for this API key".into(),
        "30013" => "Wrong secret for this API key".into(),
        _ if says(said, &["passphrase"]) => "Wrong passphrase for this API key".into(),
        _ if says(said, &["sign"]) => "Wrong secret for this API key".into(),
        _ => format!("Bitget refused the login: {}", if said.is_empty() { code } else { said }),
    }
}

/// The key itself refused: asking again changes nothing.
pub fn key_refused(why: &str) -> bool {
    ["does not know this API key", "Wrong secret", "Wrong passphrase"].iter().any(|w| has(why, w))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_what_says_it_was_taken_was_taken() {
        let of = |text: &str| answer(&Json::read(text).unwrap());
        assert_eq!((of(r#"{"code":"00000","msg":"success"}"#), of(r#"{"event":"trade","code":0}"#)), (None, None));
        for odd in ["{}", "[]", r#"{"ok":true}"#, r#"{"code":"25000","msg":"x"}"#, r#"{"event":"error"}"#] {
            assert!(crate::words::unanswered(&of(odd).unwrap()), "{odd}");
        }
        assert_eq!(of(r#"{"event":"error","code":"0","msg":"odd"}"#).unwrap(), "odd (0)");
        assert_eq!(of(r#"{"code":"99999"}"#).unwrap(), "Refused (99999)");
        assert!(crate::words::gone(&of(r#"{"code":"25577"}"#).unwrap()));
    }
}
