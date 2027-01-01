// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Numbers rounded and written as JavaScript does it. An order's size and price
//! go to an exchange as text, and a digit off is another order: Rust's own
//! formatting takes an exact half to the even digit where JavaScript's
//! `toFixed` takes it up, so it is worked out here in whole numbers, exactly.

use crate::digits::shortest;

/// The most decimals a number is written with.
pub const MOST: i32 = 20;

const fn ten(d: u32) -> u128 {
    10u128.pow(d)
}

/// `|v|` as `m · 2^e`, exactly.
pub fn parts(v: f64) -> (u128, i32) {
    let bits = v.to_bits();
    let (e, m) = (((bits >> 52) & 0x7ff) as i32, u128::from(bits & ((1 << 52) - 1)));
    if e == 0 { (m, -1074) } else { (m | 1 << 52, e - 1075) }
}

/// The whole number nearest `|v| · 10^d`, an exact half upwards; for a `v` with a fraction, or none, below 1e21.
fn scaled(v: f64, d: u32) -> u128 {
    let (m, e) = parts(v);
    // Under 2^120: a mantissa of 53 bits by 10^20 at most.
    let n = m * ten(d);
    match -e {
        s @ 1..=126 => (n + (1 << (s - 1))) >> s,
        // Less than a hundredth of one.
        127.. => 0,
        // A whole number: `fixed` and `round_to` do not come here.
        _ => n << e,
    }
}

/// How often `by` goes into `n`, and what is left: a bit at a time, for the few numbers this long. The compiler's own
/// division of 128 bits is a kilobyte.
fn divided(n: u128, by: u128) -> (u128, u128) {
    let (mut q, mut rest) = (n, 0u128);
    for _ in 0..128 {
        // Under twice `by`, itself under 2^127.
        rest = rest << 1 | q >> 127;
        q <<= 1;
        if rest >= by {
            rest -= by;
            q |= 1;
        }
    }
    (q, rest)
}

/// A whole number's digits.
fn written(n: u128) -> String {
    if let Ok(n) = u64::try_from(n) {
        return n.to_string();
    }
    let (high, low) = divided(n, ten(19));
    format!("{}{:019}", written(high), low as u64)
}

/// `v` has no fraction for certain: past 2^52 none has.
fn whole(v: f64) -> bool {
    parts(v).1 >= 0
}

/// `v.toFixed(d)`, the decimals held to what a number can have.
pub fn fixed(v: f64, d: i32) -> String {
    let d = d.clamp(0, MOST) as u32;
    if !(v.abs() < 1e21) {
        return print(v);
    }
    let mut out = String::new();
    if v < 0.0 {
        out.push('-');
    }
    if whole(v) {
        let (m, e) = parts(v);
        out.push_str(&written(m << e));
        if d > 0 {
            out.push('.');
            (0..d).for_each(|_| out.push('0'));
        }
        return out;
    }
    let digits = written(scaled(v, d));
    let d = d as usize;
    let left = digits.len().saturating_sub(d);
    let (int, frac) = digits.split_at_checked(left).unwrap_or(("", &digits));
    out.push_str(if int.is_empty() { "0" } else { int });
    if d > 0 {
        out.push('.');
        (digits.len()..d).for_each(|_| out.push('0'));
        out.push_str(frac);
    }
    out
}

/// `Number(v.toFixed(d))`: the number nearest to `v` written with `d` decimals.
pub fn round_to(v: f64, d: i32) -> f64 {
    if !(v.abs() < 1e21) || whole(v) {
        return v;
    }
    let d = d.clamp(0, MOST) as u32;
    let near = over_ten(scaled(v, d), d);
    if v < 0.0 { -near } else { near }
}

/// The number nearest to `n / 10^d`, as reading its digits gives it; `d` at most 31.
pub fn over_ten(n: u128, d: u32) -> f64 {
    if n < 1 << 53 && d <= 22 {
        // Both are numbers to the last digit, so what comes of the two is the nearest there is.
        return n as u64 as f64 / 10f64.powi(d as i32);
    }
    // By 5^d, the twos of it left to the exponent. As far left as it goes: at least 55 bits are left of it after the
    // division, 53 of them the number's.
    let shift = n.leading_zeros() as i32;
    let (n, by) = (n << shift, 5u128.pow(d));
    let (q, rest) = divided(n, by);
    let drop = 128 - q.leading_zeros() as i32 - 53;
    let (kept, low, half) = (q >> drop, q & ((1 << drop) - 1), 1 << (drop - 1));
    let up = low > half || (low == half && (rest != 0 || kept & 1 == 1));
    (kept + u128::from(up)) as f64 * f64::from_bits(((1023 + drop - shift - d as i32) as u64) << 52)
}

/// `Math.round`: a half goes up, -2.5 to -2, and what is just under zero stays under it, as -0.
pub fn round(v: f64) -> f64 {
    let f = v.floor();
    (if v - f >= 0.5 { f + 1.0 } else { f }).copysign(v)
}

/// `Math.min` and `Math.max`: no number in, no number out. Rust's own pass over it, and a limit that is no number
/// would become one nobody set.
pub fn least(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else { a.min(b) }
}
pub fn most(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else { a.max(b) }
}

/// Something JavaScript takes for true: a number, and not zero.
pub fn some(v: f64) -> bool {
    v != 0.0 && !v.is_nan()
}

/// The first of two that is something.
pub fn or(v: f64, other: f64) -> f64 {
    if some(v) { v } else { other }
}

/// `String(v)`: the fewest digits that read back as it, an exponent under 0.000001 and from 1e21.
pub fn print(v: f64) -> String {
    let a = v.abs();
    if v.is_nan() {
        return "NaN".into();
    } else if a == 0.0 {
        return "0".into();
    }
    let mut out = String::new();
    if v < 0.0 {
        out.push('-');
    }
    if a.is_infinite() {
        out.push_str("Infinity");
        return out;
    }
    let (n, x) = shortest(a);
    let digits = written(n.into());
    if (-6..21).contains(&x) {
        spread(&mut out, &digits, x);
        return out;
    }
    let (first, rest) = digits.split_at_checked(1).unwrap_or((&digits, ""));
    out.push_str(first);
    if !rest.is_empty() {
        out.push('.');
        out.push_str(rest);
    }
    out.push_str(if x < 0 { "e-" } else { "e+" });
    out.push_str(&written(x.unsigned_abs().into()));
    out
}

/// Digits written out, the first of them at `10^x`: noughts in place of an exponent.
fn spread(out: &mut String, digits: &str, x: i32) {
    if x < 0 {
        out.push_str("0.");
        (1..-x).for_each(|_| out.push('0'));
    }
    let int = (x + 1).max(0) as usize;
    let (whole, frac) = digits.split_at_checked(int).unwrap_or((digits, ""));
    out.push_str(whole);
    (digits.len()..int).for_each(|_| out.push('0'));
    if !whole.is_empty() && !frac.is_empty() {
        out.push('.');
    }
    out.push_str(frac);
}

/// `Number(v.toPrecision(n))`: so many figures of it, for a `v` above zero.
pub fn to_figures(v: f64, n: u32) -> f64 {
    let (digits, x) = shortest(v);
    let d = n as i32 - 1 - x;
    if digits < 10u64.pow(n) || v >= 1e18 {
        v
    } else if d >= 0 {
        round_to(v, d)
    } else {
        // Its last figures are before the point: 11690639 to five is 11691000.
        let by = 10u64.pow(-d as u32);
        ((v as u64 + by / 2) / by * by) as f64
    }
}

/// Six figures of it.
pub fn six(v: f64) -> f64 {
    to_figures(v, 6)
}

/// A price to read, none below zero: six figures, 50199.4, and no exponent however small it is, 0.00000000615123.
pub fn six_text(v: f64) -> String {
    if !(v > 0.0) {
        return "0.00000".into();
    }
    let v = six(v);
    let x = shortest(v).1;
    if (-6..6).contains(&x) { fixed(v, 5 - x) } else { full(v) }
}

/// A number in full, one under 0.000001 too: 0.0000000615, not 6.15e-8.
pub fn full(v: f64) -> String {
    if v.abs() < 1e-6 { fixed(v, decimals_of(v)) } else { print(v) }
}

/// The decimals a number carries, those under 0.000001 included.
pub fn decimals_of(v: f64) -> i32 {
    if !some(v) || v.is_infinite() {
        return 0;
    }
    let (n, x) = shortest(v.abs());
    (written(n.into()).len() as i32 - 1 - x).max(0)
}

/// `v.toLocaleString('en-US')`: thousands apart, three decimals at most.
pub fn grouped(v: f64) -> String {
    if !v.is_finite() {
        return if v.is_nan() { "NaN".into() } else if v > 0.0 { "∞".into() } else { "-∞".into() };
    }
    let (n, mut x) = if v == 0.0 { (0, 0) } else { shortest(v.abs()) };
    let mut digits = written(n.into());
    let over = digits.len() as i32 - 4 - x;
    if over > 0 {
        // As many of its last figures go, a half up; of one that has none before them nothing is left.
        digits = written(10u64.checked_pow(over as u32).map_or(0, |by| (n + by / 2) / by).into());
        x = digits.len() as i32 - 4;
    }
    let mut text = String::new();
    spread(&mut text, &digits, x);
    let (int, frac) = text.split_once('.').unwrap_or((&text, ""));
    let frac = frac.trim_end_matches('0');
    let mut out = String::new();
    if v.is_sign_negative() {
        out.push('-');
    }
    for (i, c) in int.chars().enumerate() {
        if i > 0 && (int.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    if !frac.is_empty() {
        out.push('.');
        out.push_str(frac);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_half_goes_up_as_in_javascript() {
        // Rust's own: 0.5 → "0", 2.5 → "2", 0.125 → "0.12".
        assert_eq!([fixed(0.5, 0), fixed(2.5, 0), fixed(0.125, 2), fixed(-2.5, 0)], ["1", "3", "0.13", "-3"]);
        // No half at all: 1.005 is a hair under it.
        assert_eq!([fixed(1.005, 2), fixed(8.345, 2), fixed(1.45, 1)], ["1.00", "8.35", "1.4"]);
    }

    #[test]
    fn numbers_are_written_whole() {
        assert_eq!(fixed(0.000001, 7), "0.0000010");
        assert_eq!(fixed(123.456, 0), "123");
        assert_eq!(fixed(1e20, 2), "100000000000000000000.00");
        assert_eq!(fixed(1e21, 2), "1e+21");
        assert_eq!(fixed(6.15e-9, 20), "0.00000000615000000000");
        assert_eq!([fixed(-0.001, 2), fixed(-0.0, 2), fixed(0.0, 0)], ["-0.00", "0.00", "0"]);
        assert_eq!([fixed(5e-324, 20), fixed(f64::NAN, 2)], ["0.00000000000000000000", "NaN"]);
    }

    #[test]
    fn so_many_figures_of_a_number_past_them_too() {
        // As JavaScript's toPrecision has them.
        assert_eq!([45_123.4, 111_234.0, 111_235.0, 11_690_639.0, 999_996.0].map(|v| to_figures(v, 5)), [45_123.0, 111_230.0, 111_240.0, 11_691_000.0, 1_000_000.0]);
        assert_eq!([0.123456, 99_999.6, 12.0].map(|v| to_figures(v, 5)), [0.12346, 100_000.0, 12.0]);
    }

    #[test]
    fn rounding_reads_back_as_its_text_does() {
        let mut s = 7u64;
        for _ in 0..200_000 {
            s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            let v = f64::from_bits((s & !(0x7ff << 52)) | ((1023 - 60 + (s >> 40) % 120) << 52));
            let d = ((s >> 20) % 21) as i32;
            assert_eq!(round_to(v, d).to_bits(), fixed(v, d).parse::<f64>().unwrap().to_bits(), "{v:e} to {d}");
        }
    }

    #[test]
    fn numbers_print_as_javascript_prints_them() {
        let said = [0.1 + 0.2, 1e21, 1.5e-7, 1e-6, 100.0, -0.0, 123456789012345680000.0].map(print);
        assert_eq!(said, ["0.30000000000000004", "1e+21", "1.5e-7", "0.000001", "100", "0", "123456789012345680000"]);
        // Two just as near: the even one, but where that is another number's, as under a power of two.
        assert_eq!([76967680697321.125, -215071406790335.125, 2f64.powi(-24)].map(print), ["76967680697321.12", "-215071406790335.12", "5.960464477539063e-8"]);
        assert_eq!([0.001, 10.0, 6.15e-9, 1e-13].map(decimals_of), [3, 0, 11, 13]);
        assert_eq!([25_000.0, 999.0, 1_234_567.891, 1234.5678, 0.9999].map(grouped), ["25,000", "999", "1,234,567.891", "1,234.568", "1"]);
        assert_eq!([2.5, -2.5, 0.49999999999999994, 7.0].map(round), [3.0, -2.0, 0.0, 7.0]);
        assert!(round(-0.2).is_sign_negative());
    }
}
