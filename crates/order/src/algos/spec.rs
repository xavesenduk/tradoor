// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! What an algo is asked to do, as the page and a bot ask for it.

use super::chase::Chase;
use super::shot::{Scale, Swarm};
use super::twap::Twap;
use super::when::When;
use crate::figures::print;
use crate::json::{at, Json};
use crate::kinds::Name;

pub struct Spec {
    pub account: Name,
    pub coin: Name,
    pub buy: bool,
    pub size: f64,
    pub reduce_only: bool,
    /// As it was asked for, for the page to show it by; empty for a TWAP's own slice.
    pub text: String,
    pub(super) way: Way,
}

/// Which of them it is, with what is asked of it and how far it has come.
pub(super) enum Way {
    Chase(Chase),
    Twap(Twap),
    Scale(Scale),
    Swarm(Swarm),
    When(When),
}

/// A number that is one: with none, nothing starts.
pub(super) fn sure(j: &Json, key: &str) -> Option<f64> {
    Some(at(j, key)).filter(|v| **v != Json::Null).map(Json::num).filter(|v| v.is_finite())
}

/// What may be left out, and is null then.
pub(super) fn there<'j, 'a>(j: &'j Json<'a>, key: &str) -> Option<&'j Json<'a>> {
    j.get(key).filter(|v| **v != Json::Null)
}

impl Spec {
    /// None for what cannot be read whole: nothing is guessed about an order.
    pub fn read(j: &Json) -> Option<Spec> {
        let Json::Bool(buy) = *j.get("buy")? else { return None };
        let way = match j.get("kind")?.text() {
            "chase" => Way::Chase(Chase::read(j)?),
            "twap" => Way::Twap(Twap::read(j)?),
            "scale" => Way::Scale(Scale::read(j)?),
            "swarm" => Way::Swarm(Swarm::read(j)?),
            "when" => Way::When(When::read(j)?),
            _ => return None,
        };
        let mut text = String::new();
        j.write(&mut text);
        Some(Spec { account: at(j, "account").text().into(), coin: at(j, "coin").text().into(), buy, size: sure(j, "size")?, reduce_only: at(j, "reduceOnly").yes(), text, way })
    }
}

impl Way {
    /// How many lots it is, and what it says first.
    pub fn begins(&self) -> (f64, String) {
        match self {
            Way::Chase(_) => (1.0, "Starting".into()),
            Way::Twap(t) => (t.lots, format!("{} slices over {} min", print(t.lots), print(t.minutes))),
            Way::When(w) => (1.0, w.waits(&[])),
            Way::Scale(_) | Way::Swarm(_) => (1.0, String::new()),
        }
    }

    /// The coins whose prices it goes by, beside its own.
    pub fn watches(&self, coins: &mut Vec<Name>) {
        if let Way::When(w) = self {
            w.watches(coins);
        }
    }

    /// Why nothing like it is started.
    pub fn cannot(&self, spot: bool) -> Option<&'static str> {
        Some(match self {
            Way::When(_) if spot => "Orders held on a condition trade perpetuals only for now",
            Way::When(w) if !(1..=5).contains(&w.conditions.len()) => "One to five conditions",
            Way::Twap(t) if spot && t.closes() => "A coin owned on spot is no position to close: pause, abort or finish outside the bounds",
            Way::Scale(s) if !(s.from > 0.0 && s.to > 0.0) => "A scale needs both ends of its range",
            Way::Twap(t) if !(t.minutes > 0.0 && t.lots >= 2.0) => "A TWAP needs a time and two slices at least",
            _ => return None,
        })
    }
}
