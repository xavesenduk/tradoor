// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! A day and an hour as exchanges write them.

use crate::digits::read;

/// `2023-06-21T07:12:00Z` in ms since 1970, a fraction of a second or none; what is written otherwise is no time.
/// In place of the `Z` it may say how far the clock it is by is ahead: `+0800`, `+08:00`.
pub fn iso(text: &str) -> Option<f64> {
    let (day, hour) = text.split_once('T')?;
    let (hour, ahead) = if let Some(hour) = hour.strip_suffix('Z') {
        (hour, 0.0)
    } else {
        let (hour, zone) = hour.split_at_checked(hour.find(['+', '-'])?)?;
        let digits: Vec<f64> = zone.bytes().skip(1).filter(|c| *c != b':').map(|c| f64::from(c) - 48.0).collect();
        let [a, b, c, d] = digits[..] else { return None };
        if !digits.iter().all(|d| (0.0..10.0).contains(d)) {
            return None;
        }
        let minutes = (a * 10.0 + b) * 60.0 + c * 10.0 + d;
        (hour, if zone.starts_with('-') { -minutes } else { minutes })
    };
    let parts = |s: &str, by: char| -> Option<[f64; 3]> {
        let mut out = [0.0; 3];
        let mut n = 0;
        for p in s.split(by) {
            if n == 3 || p.is_empty() || !p.bytes().all(|c| c.is_ascii_digit() || c == b'.') {
                return None;
            }
            out[n] = read(p)?;
            n += 1;
        }
        (n == 3).then_some(out)
    };
    let ([y, m, d], [h, min, s]) = (parts(day, '-')?, parts(hour, ':')?);
    if !(1.0..=12.0).contains(&m) || !(1.0..=31.0).contains(&d) || h > 24.0 || min >= 60.0 || s >= 60.0 {
        return None;
    }
    // Days since 1970, the year taken to begin in March (Hinnant's `days_from_civil`).
    let y = if m <= 2.0 { y - 1.0 } else { y };
    let era = (y / 400.0).floor();
    let of_era = y - era * 400.0;
    let of_year = ((153.0 * (if m > 2.0 { m - 3.0 } else { m + 9.0 }) + 2.0) / 5.0).floor() + d - 1.0;
    let days = era * 146_097.0 + of_era * 365.0 + (of_era / 4.0).floor() - (of_era / 100.0).floor() + of_year - 719_468.0;
    // What is past the milliseconds is left out; 8.065 times a thousand is a hair under 8065.
    Some(((days * 24.0 + h) * 60.0 + min - ahead) * 60_000.0 + (s * 1000.0 + 1e-9).floor())
}

#[cfg(test)]
mod tests {
    use super::iso;

    #[test]
    fn a_time_is_read_as_javascript_reads_it() {
        for (text, ms) in [("1970-01-01T00:00:00Z", 0.0), ("2023-06-21T07:12:00Z", 1_687_331_520_000.0), ("2024-02-29T23:59:59.123Z", 1_709_251_199_123.0), ("2026-12-27T00:00:00Z", 1_798_329_600_000.0), ("2100-03-01T00:00:00Z", 4_107_542_400_000.0), ("2023-11-15T06:13:20.000+0800", 1_700_000_000_000.0), ("2023-11-14T20:43:20-01:30", 1_700_000_000_000.0)] {
            assert_eq!(iso(text), Some(ms), "{text}");
        }
        for ms in 0..60_000 {
            let text = format!("1970-01-01T00:00:{:02}.{:03}Z", ms / 1000, ms % 1000);
            assert_eq!(iso(&text), Some(f64::from(ms)), "{text}");
        }
        assert_eq!(iso("1970-01-01T00:00:08.065999999Z"), Some(8_065.0));
        for bad in ["", "2023-06-21", "2023-06-21T07:12:00", "2023-13-21T07:12:00Z", "x-06-21T07:12:00Z", "2023-06-21T07:12Z", "2023-06-21T07:-1:00Z", "2023-06-21T07:12:00+8", "2023-06-21T07:12:00+x800"] {
            assert_eq!(iso(bad), None, "{bad}");
        }
    }
}
