// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! What Lighter says, read: whether a transaction was taken, why it was not,
//! and why an order that was taken ended.

use crate::figures::print;
use crate::json::{at, num, Json};
use crate::kinds::{Name, Order};
use crate::words::{says, PAST};

/// The answer says neither that it was taken nor that it was not.
pub const NO_WORD: &str = "Lighter did not say how it went: check the order before sending it again";
/// What an order that is not there any more is called.
pub const NO_ORDER: &str = "No such order: it filled or was cancelled";
pub const CROSSED: &str = "Post only, and it would have crossed the book";

/// Why a transaction was not taken.
#[derive(Debug, PartialEq)]
pub enum Not {
    /// Its number was not the key's next: it goes again under the one that is.
    Numbered(String),
    No(String),
}

/// What sending came to: each transaction's hash there, where it says them, or why none was taken.
pub fn took(text: &str) -> Result<Vec<Name>, Not> {
    let none = || Not::No(NO_WORD.into());
    let j = Json::read(text).ok_or_else(none)?;
    if let Some((code, said)) = error(&j) {
        return Err(not(code, &said));
    }
    let said = inner(&j);
    match (num(said, "code"), said.get("tx_hash")) {
        (200.0, hash) | (0.0, hash @ Some(_)) => Ok(match hash {
            Some(Json::List(all)) => all.iter().map(|h| h.text().into()).collect(),
            Some(one) => vec![one.text().into()],
            None => Vec::new(),
        }),
        (0.0, None) => Err(none()),
        (code, _) => Err(not(code, at(said, "message").text())),
    }
}

/// An answer over the line may be wrapped.
fn inner<'j, 'a>(j: &'j Json<'a>) -> &'j Json<'a> {
    j.get("data").filter(|d| matches!(d, Json::Map(_))).unwrap_or(j)
}

/// A refusal over the line: its number and its words.
pub fn error(j: &Json) -> Option<(f64, String)> {
    let e = inner(j).get("error").or(j.get("error"))?;
    let words = if matches!(e, Json::Str(_)) { e } else { at(e, "message") };
    Some((num(e, "code"), words.text().into()))
}

fn not(code: f64, said: &str) -> Not {
    match code {
        21104.0 | 21105.0 => Not::Numbered(refused(code, said)),
        _ => Not::No(refused(code, said)),
    }
}

/// Its terse refusals said plainly, its own words kept after.
pub fn refused(code: f64, said: &str) -> String {
    let own = if said.is_empty() { format!("refused ({})", print(code)) } else { said.to_string() };
    let with = |plain: &str| format!("{plain} ({own})");
    if code == 429.0 || code == 23000.0 || says(said, &["too many", "rate limit"]) {
        return with("Lighter asks for fewer requests: wait a moment");
    }
    // The key's own faults: it does nothing more until it is replaced.
    if matches!(code, 21108.0 | 21109.0 | 21120.0) || says(said, &["api key not found", "invalid signature", "invalid apikey"]) {
        return with("Lighter does not take this account's API key: it was replaced or removed there. Remove the account and connect it again");
    }
    let plain = match code {
        21700.0 | 21708.0 | 21709.0 | 21715.0 => return format!("{NO_ORDER} ({own})"),
        21739.0 | 21301.0 => "There is not enough margin free for it",
        21733.0 | 21734.0 => "The price is too far from the market's",
        21735.0 => "The stop's limit is too far from its trigger",
        21738.0 | 21740.0 => "Reduce only, and there is no position for it to reduce",
        21706.0 => "It is under the smallest order Lighter takes there",
        21719.0 | 21720.0 => "Lighter takes no more TP / SL and stops there: cancel one first",
        21132.0 | 21133.0 => "Lighter changes this only with no position and no order open there",
        _ => return own,
    };
    with(plain)
}

/// What became of a transaction as it was carried out: nothing against it, or why it was not done.
pub fn fault(event: &str) -> Option<String> {
    let j = Json::read(event)?;
    let e = at(&j, "ae").text();
    if e.is_empty() {
        return None;
    }
    // In words, or an error as it is answered with.
    let said = Json::read(e).unwrap_or(Json::Null);
    let words = at(&said, "message").text();
    Some(if words.is_empty() { by_words(e) } else { refused(num(&said, "code"), words) })
}

/// The same read by its words alone.
fn by_words(e: &str) -> String {
    let code = [("order is inactive", 21709.0), ("order is empty", 21708.0), ("not an active order", 21715.0), ("not enough margin", 21739.0), ("reduce only direction", 21738.0), ("pending order count", 21719.0)];
    refused(code.into_iter().find(|(words, _)| says(e, &[words])).map_or(0.0, |(_, code)| code), e)
}

/// Refused as it would fire at once, or for what no other try would change.
pub fn of_itself(no: &str) -> bool {
    no.starts_with(PAST) || says(no, &["price", "margin", "smallest", "reduce only", "api key", "no more tp"])
}

/// Why Lighter ended an order that nobody asked it to; none for one that filled, was cancelled, or went with what it guarded.
pub fn ended(status: &str, o: &Order) -> Option<String> {
    let why = match status.strip_prefix("canceled-")? {
        "oco" | "child" | "" => return None,
        // A TP or a stop goes with its position.
        "reduce-only" | "position-not-allowed" if o.trigger.is_some() => return None,
        "post-only" => "post only, and it would have crossed the book",
        "reduce-only" => "reduce only, and there was no position for it to reduce",
        "position-not-allowed" => "the position it would open is not allowed",
        "margin-not-allowed" => "not enough margin for it",
        "too-much-slippage" => "it would have slipped too far from the price",
        "not-enough-liquidity" => "not enough on the book to fill it",
        "self-trade" => "it would have traded with your own order",
        "expired" => "it expired",
        "liquidation" => "the account was being liquidated",
        // One it has begun to say since: in its own words.
        other => return Some(other.replace('-', " ")),
    };
    Some(why.into())
}

/// The same as a refusal, of an order that was over as it came.
pub fn undone(status: &str, why: &str) -> String {
    match status {
        "canceled-post-only" => CROSSED.into(),
        "canceled-margin-not-allowed" => "There is not enough margin free for it".into(),
        "canceled-too-much-slippage" | "canceled-not-enough-liquidity" => "The book had nothing near enough the price to fill it at once".into(),
        _ => format!("Lighter cancelled it: {why}"),
    }
}

/// Said with a refusal where another of its kind stands.
pub fn stays(no: &str, at: f64) -> String {
    format!("{no} (the one at {} stays)", print(at))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::words::{gone, not_now, unanswered};

    #[test]
    fn an_answer_says_whether_it_was_taken() {
        assert_eq!(took(r#"{"code":200,"message":"{\"ratelimit\":\"didn't use volume quota\"}","tx_hash":"ab12","predicted_execution_time_ms":1}"#), Ok(vec!["ab12".into()]));
        assert_eq!(took(r#"{"id":"td1","type":"jsonapi/sendtxbatch","data":{"code":200,"tx_hash":["a","b"]}}"#), Ok(vec!["a".into(), "b".into()]));
        // As its stream refuses one, and as its REST does.
        assert_eq!(took(r#"{"error":{"code":21701,"message":"invalid base amount"},"id":"tda1"}"#), Err(Not::No("invalid base amount".into())));
        assert_eq!(took(r#"{"code":21104,"message":"invalid nonce"}"#), Err(Not::Numbered("invalid nonce".into())));
        // What says nothing of it is not taken for done, nor for refused.
        for said in ["<html>", "{}", r#"{"id":"td1"}"#] {
            let Err(Not::No(no)) = took(said) else { panic!("{said}") };
            assert!(unanswered(&no), "{said}");
        }
    }

    #[test]
    fn refusals_in_words_the_core_reads() {
        assert!(gone(&refused(21709.0, "order is inactive")) && gone(&refused(21700.0, "invalid order index")));
        assert!(not_now(&refused(23000.0, "Too Many Requests!")) && !unanswered(&refused(23000.0, "Too Many Requests!")));
        assert_eq!(refused(0.0, ""), "refused (0)");
        assert_eq!(fault(r#"{"m":1,"ae":""}"#), None);
        assert!(fault(r#"{"ae":"{\"code\":21739,\"message\":\"not enough margin to create the order\"}"}"#).unwrap().starts_with("There is not enough margin"));
        assert!(gone(&fault(r#"{"ae":"order is inactive"}"#).unwrap()));
    }
}
