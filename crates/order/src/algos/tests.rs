// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! What an algo is read from, and its arithmetic. How each one trades is tested on pretend exchanges, against the
//! page's own, which training runs: `web/src/trade/venues/cex.algos.test.ts`.

use super::shot::split;
use super::spec::{Spec, Way};
use crate::json::Json;

fn read(text: &str) -> Option<Spec> {
    Spec::read(&Json::read(text)?)
}

const BASE: &str = r#""account":"a","coin":"BTC","buy":true,"size":0.5,"reduceOnly":false"#;
const TWAP: &str = r#""kind":"twap","minutes":10,"lots":5,"jitter":0,"irregular":0,"bounds":null,"slice":"market","timeout":0.5,"onTimeout":"market""#;
const SCALE: &str = r#""kind":"scale","from":100,"to":90,"count":5,"priceSkew":0,"sizeSkew":0,"postOnly":true"#;

fn of(way: &str) -> Option<Spec> {
    read(&format!("{{{BASE},{way}}}"))
}

#[test]
fn each_kind_is_read_whole() {
    let chase = r#""kind":"chase","aggressive":false,"offset":0,"stalk":{"mode":"trail","distance":0.001},"chaseTo":0,"minutes":0,"onEnd":"cancel""#;
    let when = r#""kind":"when","conditions":[{"kind":"price","coin":"ETH","above":true,"value":5}],"join":"and","then":{"kind":"order","req":{"coin":"BTC","buy":true,"size":1,"kind":"market"}}"#;
    for way in [chase, TWAP, SCALE, r#""kind":"swarm","lots":3,"irregular":0.1"#, when] {
        let s = of(way).unwrap_or_else(|| panic!("not read: {way}"));
        assert!(s.buy && s.size == 0.5 && &*s.coin == "BTC" && &*s.account == "a" && !s.reduce_only);
        assert_eq!(s.way.cannot(false), None);
    }
    let mut coins = Vec::new();
    of(when).unwrap().way.watches(&mut coins);
    assert_eq!(coins.iter().map(|c| &**c).collect::<Vec<_>>(), ["ETH"]);
}

/// A figure or a word that is not there or is none of those there are: nothing is guessed, and nothing starts.
#[test]
fn what_cannot_be_read_starts_nothing() {
    for (was, is) in [(r#""size":0.5"#, r#""size":null"#), (r#""size":0.5,"#, ""), (r#""buy":true"#, r#""buy":"yes""#), (r#""buy":true,"#, "")] {
        assert!(BASE.contains(was));
        assert!(read(&format!("{{{},{SCALE}}}", BASE.replace(was, is))).is_none(), "{was} as {is:?}");
    }
    for (way, was, is) in [
        (SCALE, r#""from":100"#, r#""from":null"#),
        (SCALE, r#""count":5,"#, ""),
        (SCALE, r#""scale""#, r#""scales""#),
        (TWAP, r#""lots":5"#, r#""lots":"many""#),
        (TWAP, r#""bounds":null"#, r#""bounds":{"low":1,"high":2,"action":"sell"}"#),
        (TWAP, r#""bounds":null"#, r#""bounds":{"low":1,"action":"pause"}"#),
    ] {
        assert!(way.contains(was));
        assert!(of(&way.replace(was, is)).is_none(), "{was} as {is:?}");
    }
}

#[test]
fn what_makes_no_sense_is_refused_in_words() {
    let no = |way: String, spot: bool| of(&way).unwrap().way.cannot(spot);
    assert_eq!(no(TWAP.replace(r#""lots":5"#, r#""lots":1"#), false), Some("A TWAP needs a time and two slices at least"));
    assert_eq!(no(TWAP.replace(r#""minutes":10"#, r#""minutes":0"#), false), Some("A TWAP needs a time and two slices at least"));
    assert_eq!(no(SCALE.replace("90", "0"), false), Some("A scale needs both ends of its range"));
    assert_eq!(no(r#""kind":"when","conditions":[],"join":"and","then":{"kind":"order","req":{"coin":"BTC","buy":true,"size":1,"kind":"market"}}"#.into(), false), Some("One to five conditions"));
    let closes = TWAP.replace("null", r#"{"low":1,"high":2,"action":"close"}"#);
    assert_eq!(no(closes.clone(), false), None);
    assert!(no(closes, true).is_some_and(|no| no.starts_with("A coin owned on spot")));
    assert!(matches!(of(SCALE).unwrap().way, Way::Scale(s) if s.top() == 100.0));
}

#[test]
fn a_size_split_by_weight_adds_up_to_the_size() {
    assert_eq!(split(0.05, &[1.0, 1.0, 1.0], 3), [0.017, 0.017, 0.016]);
    assert_eq!(split(1.0, &[0.0, 0.0], 3), [0.0, 0.0]);
    let mut n = 7_u32;
    let mut chance = || {
        n = n.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        f64::from(n >> 8) / f64::from(1 << 24)
    };
    for _ in 0..500 {
        let weights: Vec<f64> = (0..2 + (chance() * 60.0) as usize).map(|_| 0.5 + chance()).collect();
        let total = (chance() * 100_000.0).round() / 1000.0;
        let parts = split(total, &weights, 3);
        assert!((parts.iter().sum::<f64>() - total).abs() < 1e-9 && parts.len() == weights.len());
        assert!(parts.iter().all(|p| ((p * 1000.0).round() / 1000.0 - p).abs() < 1e-12), "each on the step");
    }
}
