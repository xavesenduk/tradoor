// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Alert rules (`tradoor_core::rules`) weighed over a market's closed bars, in
//! the page, for its rule alerts and the alert form's look back
//! (web/src/lib/rule-check.ts).
//!
//! A module of its own rather than part of the chart engine: the rules and the
//! studies they read weigh some eight kilobytes the engine would make every
//! chart wait for, and only a reader with a rule alert needs them. Like the
//! footprint and Frost Script modules, it imports nothing: bytes in, numbers out.
//! A script whose lines a rule reads is run by the page in the Frost Script
//! module, and its lines are handed over here with the bars.
//!
//! ```text
//! rl_alloc(len) -> ptr            room for `len` bytes, then
//! rl_check(rule, rule_len, bars, n, lines, len) -> fired
//!                                 the rule's text (UTF-8) over `n` bars given as seven
//!                                 columns of `n` numbers: time, open, high, low, close,
//!                                 volume, bought (-1 where not known); `lines` is `len`
//!                                 numbers: for each script the rule reads, in the order it
//!                                 names them, how many lines it draws, then a line at a
//!                                 time the bars it is moved by and `n` numbers, NaN for
//!                                 nothing; how many bars it fired on, -1 when the rule
//!                                 does not read
//! rl_fired() -> ptr               those bars' open times
//! rl_text(which) -> ptr           0 the rule as it is keyed, 1 its title, 2 why it did
//! rl_text_len(which) -> len       not read
//! rl_free(ptr, len)
//! ```
use std::cell::RefCell;

use tradoor_core::rules::{script_study, Rule};
use tradoor_core::Candle;

thread_local! {
    static FIRED: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
    static TEXT: RefCell<[String; 3]> = const { RefCell::new([String::new(), String::new(), String::new()]) };
}

/// The rule over the bars, with its scripts' lines as `rl_check` has them: the open times it fired
/// on, or why it does not read.
pub fn check(rule: &str, bars: &[Candle], mut lines: &[f64]) -> Result<(Rule, Vec<f64>), String> {
    let failed = |e: tradoor_core::rules::RuleError| format!("{}: {}", e.what, e.token);
    let rule = Rule::parse(rule).map_err(failed)?;
    let mut studies = rule.compute(bars, &Default::default());
    let row = bars.len() + 1;
    for id in rule.scripts() {
        let Some((count, rest)) = lines.split_first() else { break };
        let held = rest.get(..*count as usize * row).unwrap_or(&[]);
        lines = &rest[held.len()..];
        studies.push(script_study(id, &held.chunks_exact(row).map(|l| (&l[1..], l[0] as i32)).collect::<Vec<_>>()));
    }
    let fired = rule.evaluate(bars, &studies).map_err(failed)?.iter().zip(bars).filter(|(f, _)| **f).map(|(_, c)| c.open_time as f64).collect();
    Ok((rule, fired))
}

/// Bars off seven columns of `n`.
pub fn bars_of(f: &[f64], n: usize) -> Vec<Candle> {
    let col = |k: usize, i: usize| f[k * n + i];
    (0..n)
        .map(|i| {
            let bought = col(6, i);
            Candle {
                open_time: col(0, i) as i64,
                open: col(1, i),
                high: col(2, i),
                low: col(3, i),
                close: col(4, i),
                volume: col(5, i),
                quote_volume: None,
                taker_buy: (bought >= 0.0).then_some(bought),
            }
        })
        .collect()
}

/// Room for `len` bytes, on an eight-byte boundary; freed with `rl_free`.
#[unsafe(no_mangle)]
pub extern "C" fn rl_alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<f64>::with_capacity(len.div_ceil(8).max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p.cast()
}

/// # Safety
/// `ptr` came from `rl_alloc(len)` and is freed once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn rl_free(ptr: *mut u8, len: usize) {
    if !ptr.is_null() {
        drop(unsafe { Vec::<f64>::from_raw_parts(ptr.cast(), 0, len.div_ceil(8).max(1)) });
    }
}

/// # Safety
/// `rule` holds `rule_len` bytes, `bars` seven times `n` numbers and `lines` `len` numbers, all
/// from `rl_alloc`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn rl_check(rule: *const u8, rule_len: usize, bars: *const f64, n: usize, lines: *const f64, len: usize) -> i32 {
    let rule = std::str::from_utf8(unsafe { std::slice::from_raw_parts(rule, rule_len) }).unwrap_or("");
    let f = if n == 0 { &[][..] } else { unsafe { std::slice::from_raw_parts(bars, n * 7) } };
    let lines = unsafe { std::slice::from_raw_parts(lines, len) };
    match check(rule, &bars_of(f, n), lines) {
        Ok((rule, fired)) => {
            let count = fired.len() as i32;
            TEXT.with_borrow_mut(|t| *t = [rule.to_text(), rule.describe(), String::new()]);
            FIRED.with_borrow_mut(|o| *o = fired);
            count
        }
        Err(why) => {
            TEXT.with_borrow_mut(|t| *t = [String::new(), String::new(), why]);
            FIRED.with_borrow_mut(Vec::clear);
            -1
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn rl_fired() -> *const f64 {
    FIRED.with_borrow(|o| o.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn rl_text(which: usize) -> *const u8 {
    TEXT.with_borrow(|t| t.get(which).map_or(std::ptr::null(), |s| s.as_ptr()))
}

#[unsafe(no_mangle)]
pub extern "C" fn rl_text_len(which: usize) -> usize {
    TEXT.with_borrow(|t| t.get(which).map_or(0, String::len))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_bars_off_seven_columns() {
        let f = [1.0, 2.0, 10.0, 11.0, 12.0, 13.0, 9.0, 10.0, 11.0, 12.0, 5.0, 6.0, -1.0, 3.0];
        let bars = bars_of(&f, 2);
        assert_eq!(bars[1], Candle { open_time: 2, open: 11.0, high: 13.0, low: 10.0, close: 12.0, volume: 6.0, quote_volume: None, taker_buy: Some(3.0) });
        assert_eq!(bars[0].taker_buy, None);
    }

    #[test]
    fn fires_at_bar_open_times_or_says_why_not() {
        let closes = [11.0, 12.0, 9.0, 8.0, 11.0];
        let mut f = Vec::new();
        for k in 0..7 {
            f.extend(closes.iter().enumerate().map(|(i, c)| match k {
                0 => 1000.0 * i as f64,
                5 => 1.0,
                6 => -1.0,
                _ => *c,
            }));
        }
        let (rule, fired) = check("close  crossing_down 10", &bars_of(&f, 5), &[]).unwrap();
        assert_eq!(fired, [2000.0]);
        assert_eq!(rule.to_text(), "close crossing_down 10");
        assert!(check("close above 10", &bars_of(&f, 5), &[]).unwrap_err().starts_with("not a condition"));
        // Two scripts' lines beside the bars, one moved a bar to the right.
        let nan = f64::NAN;
        let a = [2.0, 0.0, nan, 1.0, 1.0, 1.0, 1.0, 1.0, nan, 5.0, 5.0, 40.0, 5.0];
        let b = [1.0, 0.0, 9.0, 9.0, 9.0, 9.0, 9.0];
        let on = |rule: &str, lines: &[f64]| check(rule, &bars_of(&f, 5), lines).map(|(_, fired)| fired);
        assert_eq!(on("fx-a:14/p1 crossing_up 30", &a), Ok(vec![4000.0]));
        assert_eq!(on("close crossing fx-b/p0 & fx-a:14/p0 greater 0", &[&b[..], &a].concat()), Ok(vec![3000.0, 4000.0]));
        assert!(on("fx-a:14/p0 greater 0", &[]).unwrap_err().starts_with("its study is not worked out"));
        assert!(on("fx-a:14/p0 greater 0", &a[..9]).unwrap_err().starts_with("the study has no such line"), "cut short");
    }
}
