// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! OKX's refusals and endings, in words for the person.

use crate::words::{own_fault, says};

pub const NOT_ALLOWED: &str = "This API key may not do this: give it Trade on OKX";
pub const SPOT_MODE: &str = "Your OKX account is in Spot mode, which trades no perpetuals: change it to Futures mode on OKX";
const UNKNOWN_KEY: &str = "OKX does not know this API key";
const CLOCK: &str = "This device's clock is off: set it to update by itself, then try again";
const SHORT: &str = "Not enough free in your OKX account";
const GONE: &str = "OKX has no such order open: it filled, or was cancelled";
const NOTHING: &str = "Reduce only, and there is nothing for it to reduce";

/// Its refusals by number.
fn word(code: &str) -> Option<&'static str> {
    Some(match code {
        "50001" => "OKX is being worked on: try again in a while",
        "50011" => "Too many requests at once for OKX: wait a moment",
        "50013" => "OKX is overloaded now: try again in a moment",
        "50036" => "It reached OKX too late to be taken: send it again",
        "50061" => "Too many orders at once for OKX: wait a moment",
        "50101" => "This API key is for OKX's other environment, demo or live",
        "50102" | "50112" => CLOCK,
        "50105" => "Wrong passphrase for this API key",
        "50110" => "This API key is bound to another IP address",
        "50111" | "50119" | "60005" => UNKNOWN_KEY,
        "50113" => "Wrong secret for this API key",
        "50120" => NOT_ALLOWED,
        "51006" => "The price is past what OKX takes now",
        "51008" | "51131" => SHORT,
        "51010" => "The OKX account's mode does not take this: change its mode on OKX",
        "51020" => "Below OKX's smallest order",
        "51024" => "OKX has blocked this account from trading",
        "51088" => "OKX keeps one TP / SL order for a whole position: change or cancel the one there first",
        "51112" => "Larger than the position there is to close",
        "51121" => "Not a size OKX takes for this market",
        "51169" | "51205" => NOTHING,
        "51277" | "51279" => "The take profit is on the wrong side of the price: it would fire at once",
        "51278" | "51280" => "The stop is on the wrong side of the price: it would fire at once",
        "51400" | "51503" => GONE,
        "51410" => "OKX is cancelling this order already",
        "51509" => "OKX has no such order open: it was cancelled",
        "51510" => "OKX has no such order open: it filled",
        "51511" => "Post only, and it would have crossed the book",
        "51513" => "This order has three changes waiting at OKX: try again in a moment",
        "51603" => "OKX has no such order",
        "59102" => "OKX does not allow this leverage here",
        "59301" => "More margin than this position can take",
        "60009" => "OKX refused the login: check the API key, its secret and its passphrase",
        _ => return None,
    })
}

/// What a number says. With none there it says nothing of what became of the request.
pub fn refusal(code: &str, said: &str) -> String {
    match (word(code), said) {
        (Some(w), _) => w.into(),
        (None, _) if matches!(code, "" | "50004" | "50026" | "51149") => own_fault("OKX"),
        (None, "") => format!("OKX refused it ({code})"),
        (None, said) => format!("{said} ({code})"),
    }
}

/// The key itself refused: asking again changes nothing.
pub fn key_refused(why: &str) -> bool {
    says(why, &["does not know this API key", "Wrong secret", "Wrong passphrase", "other environment", "bound to another IP", "refused the login"])
}

/// Why OKX ended an order, by its number for it; the person's own (1) and what goes with a closed position left out.
pub fn ending(why: &str) -> Option<&'static str> {
    Some(match why {
        "0" => "OKX took it off itself",
        "2" | "34" | "35" => "not enough margin for it any more",
        "3" | "6" => "the account was near liquidation",
        "4" => "OKX has no more to lend of this coin",
        "7" => "the contract was delivered",
        "9" => "not enough free after funding was paid",
        "13" => "the book had too little to fill it",
        "14" => "what did not fill at once was cancelled",
        "15" => "its price was past what OKX takes now",
        "20" => "the cancel-all timer set on the account ran out",
        "27" => "its price was too far from the other side",
        "31" => "post only, and it would have crossed the book",
        "32" => "it would have traded with your own order",
        "33" => "it met too many orders at once",
        "50" => "the market is being delisted",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::words::{gone, no_such, not_now, unanswered};

    #[test]
    fn what_a_refusal_means() {
        assert!(["", "50004", "50026", "51149"].iter().all(|c| unanswered(&refusal(c, "")) && unanswered(&refusal(c, "Busy"))));
        assert!(["51400", "51503", "51509", "51510", "51603"].iter().all(|c| gone(&refusal(c, "")) && no_such(&refusal(c, ""))));
        assert!(["50011", "50013", "50036", "50061", "51513"].iter().filter(|c| not_now(&refusal(c, ""))).count() == 4);
        assert_eq!((refusal("51999", ""), refusal("51999", "What")), ("OKX refused it (51999)".into(), "What (51999)".into()));
        assert!(key_refused(&refusal("60009", "")) && key_refused(&refusal("50105", "")) && !key_refused(&refusal("50011", "")));
    }
}
