// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! What Hyperliquid says of an order, read: how each of a batch went, why one
//! was refused, and why one that was taken ended.

use crate::figures::print;
use crate::json::{at, num, Json};
use crate::kinds::{Name, Order};
use crate::words::{says, PAST};

/// How one order of an action went.
#[derive(Clone, Debug, PartialEq)]
pub enum Took {
    /// It is there, under this id.
    Resting(Name),
    /// It filled at once, so much of it at such a price.
    Filled { id: Name, size: f64, avg: f64 },
    /// Done, with nothing more said: a cancel, or a take profit that waits for its entry.
    Done,
    /// Refused, in words.
    No(String),
}

/// The answer says neither that it was taken nor that it was not.
pub const NO_ORDER: &str = "Hyperliquid has no such order";
pub const NO_WORD: &str = "Hyperliquid did not say how it went: check the order before sending it again";
/// Post only, as an order that is moved is here whatever it was.
pub const CROSSED: &str = "Post only, and it would have crossed the book";
/// What an order that is not there any more is called.
const NOT_THERE: &str = "No such order: it filled or was cancelled";

/// An action's answer: each order's, in the order they were sent, or why none of it was done.
pub fn took(text: &str) -> Result<Vec<Took>, String> {
    let Some(j) = Json::read(text) else { return Err(NO_WORD.into()) };
    let r = at(at(&j, "data"), "response");
    let j = match at(r, "type").text() {
        "error" => return Err(refused(at(r, "payload").text())),
        "action" => at(r, "payload"),
        _ => &j,
    };
    let r = at(j, "response");
    match at(j, "status").text() {
        "ok" => Ok(at(at(r, "data"), "statuses").list().iter().map(one).collect()),
        "err" => Err(refused(r.text())),
        _ => Err(NO_WORD.into()),
    }
}

fn one(s: &Json) -> Took {
    let id = |o: &Json| at(o, "oid").text().into();
    if let Some(o) = s.get("resting") {
        return Took::Resting(id(o));
    }
    if let Some(o) = s.get("filled") {
        return Took::Filled { id: id(o), size: num(o, "totalSz"), avg: num(o, "avgPx") };
    }
    s.get("error").map_or(Took::Done, |e| Took::No(refused(e.text())))
}

/// How the order at `i` of `sent` went. One refused as it was looked at stands for them all; one not named is not known of.
pub fn of(took: &[Took], i: usize, sent: usize) -> Took {
    match took {
        [Took::No(no)] if sent > 1 => Took::No(no.clone()),
        _ => took.get(i).cloned().unwrap_or_else(|| Took::No(NO_WORD.into())),
    }
}

/// Its terse refusals said plainly, its own words kept after.
pub fn refused(e: &str) -> String {
    if e.is_empty() {
        return "Refused".into();
    }
    if says(e, &["429", "too many"]) {
        return format!("Hyperliquid asks for fewer requests: wait a moment ({e})");
    }
    // The book can sit percents away from the oracle, and a price that far off is refused even at the best bid.
    if says(e, &["too far from oracle"]) {
        return format!("The price is too far from Hyperliquid's oracle price, which its book can sit away from: a limit nearer the oracle rests until it fills ({e})");
    }
    // The trading key is gone: it ran out, or the wallet approved a newer one elsewhere, which replaces it.
    if says(e, &["user or api wallet"]) && says(e, &["does not exist"]) {
        return "Hyperliquid no longer knows this account's trading key: it expired, or this wallet approved tradoor again in another browser, which replaces it. Remove the account and connect the wallet again.".into();
    }
    if says(e, &["never placed, already cancel", "cannot modify cancel"]) {
        return format!("{NOT_THERE} ({e})");
    }
    if says(e, &["reduce only order would increase"]) {
        return "Reduce only, and there is no position for it to reduce".into();
    }
    if says(e, &["post only order would have immediately matched"]) {
        return CROSSED.into();
    }
    if says(e, &["could not immediately match"]) {
        return format!("The book had nothing near enough the price to fill it at once ({e})");
    }
    if says(e, &["invalid tp/sl price"]) {
        return format!("{PAST} ({e})");
    }
    e.into()
}

/// Refused for its price or its worth: it would be refused again, whatever stands beside it.
pub fn of_price(no: &str) -> bool {
    no.starts_with(PAST) || says(no, &["price", "margin", "minimum value", "reduce only", "trading key"])
}

/// Why it ended an order that nobody asked it to; none for one that filled, was cancelled, or went with its position.
pub fn ended(status: &str, o: &Order) -> Option<String> {
    let why = match status {
        "filled" | "canceled" | "triggered" | "scheduledCancel" | "siblingFilledCanceled" => return None,
        "reduceOnlyCanceled" | "reduceOnlyRejected" => {
            if o.trigger.is_some() {
                return None;
            }
            "reduce only, and the position was smaller or closed"
        }
        "marginCanceled" | "perpMarginRejected" => "not enough margin",
        "selfTradeCanceled" => "it would have traded with your own order",
        "liquidatedCanceled" => "the account was liquidated",
        "openInterestCapCanceled" => "the coin is at its most open interest",
        "delistedCanceled" => "the coin was delisted",
        "vaultWithdrawalCanceled" => "money was taken out",
        "badAloPxRejected" => "post only, and it would have crossed the book",
        "iocCancelRejected" => "nothing was there to fill it at once",
        "oracleRejected" => "its price was too far from the oracle's",
        "badTriggerPxRejected" => "its trigger was past the price already",
        "minTradeNtlRejected" => "it was worth too little",
        "tickRejected" => "its price was not one the coin takes",
        "marketOrderNoLiquidityRejected" => "the book had nothing for it",
        // One it has begun to say since: in its own words.
        other => return Some(spaced(other)),
    };
    Some(why.into())
}

/// `openInterestIncreaseRejected`, in words.
fn spaced(status: &str) -> String {
    status.chars().fold(String::new(), |mut s, c| {
        if c.is_ascii_uppercase() {
            s.push(' ');
        }
        s.push(c.to_ascii_lowercase());
        s
    })
}

/// What a fill did, as the exchange says it; `made`: it closed something, by its profit.
pub fn dir(said: &str, buy: bool, made: bool) -> &'static str {
    const KNOWN: [&str; 12] = [
        "Open Long", "Open Short", "Close Long", "Close Short", "Long > Short", "Short > Long", "Settlement", "Auto-Deleveraging", "Liquidated Cross Long",
        "Liquidated Cross Short", "Liquidated Isolated Long", "Liquidated Isolated Short",
    ];
    KNOWN.into_iter().find(|k| *k == said).unwrap_or(crate::ledger::dir_of("", buy, Some(made)))
}

/// Said with a refusal where another of its kind stands.
pub fn stays(no: &str, at: f64) -> String {
    format!("{no} (the one at {} stays)", print(at))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_is_each_orders_own() {
        let all = took(r#"{"channel":"post","data":{"id":7,"response":{"type":"action","payload":{"status":"ok","response":{"type":"order","data":{"statuses":[{"resting":{"oid":77738308}},{"filled":{"totalSz":"0.02","avgPx":"1891.4","oid":77747314}},{"error":"Order must have minimum value of $10."},"waitingForFill"]}}}}}}"#).unwrap();
        assert_eq!(all[0], Took::Resting("77738308".into()));
        assert_eq!(all[1], Took::Filled { id: "77747314".into(), size: 0.02, avg: 1891.4 });
        assert_eq!((of(&all, 2, 4), of(&all, 3, 4)), (Took::No("Order must have minimum value of $10.".into()), Took::Done));
        // One not named is not taken for done.
        assert_eq!(of(&all, 4, 5), Took::No(NO_WORD.into()));
    }

    #[test]
    fn one_refusal_stands_for_a_batch() {
        let one = took(r#"{"status":"ok","response":{"type":"order","data":{"statuses":[{"error":"Price must be divisible by tick size."}]}}}"#).unwrap();
        assert_eq!(of(&one, 1, 2), Took::No("Price must be divisible by tick size.".into()));
        assert!(took(r#"{"status":"err","response":"User or API Wallet 0xab does not exist."}"#).unwrap_err().contains("no longer knows"));
        assert_eq!(took("<html>"), Err(NO_WORD.into()));
        assert_eq!(took(r#"{"status":"ok","response":{"type":"default"}}"#), Ok(Vec::new()));
        assert!(crate::words::gone(&refused("Order was never placed, already canceled, or filled. asset=0")));
        assert!(crate::words::unanswered(NO_WORD));
    }
}
