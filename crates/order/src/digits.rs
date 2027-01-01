// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! A number read from its digits, and the fewest digits that read back as it,
//! both exact to the last bit. The standard library's own bring tables along
//! that weigh some fifteen kB in every module; these have none.

use std::cmp::Ordering;

use crate::figures::{over_ten, parts};

/// A whole number of any length, its lowest 32 bits first, no empty ones on top.
#[derive(Clone)]
struct Big(Vec<u32>);

impl Big {
    fn of(n: u64) -> Big {
        let mut b = Big(vec![n as u32, (n >> 32) as u32]);
        b.trim();
        b
    }

    fn trim(&mut self) {
        while self.0.last() == Some(&0) {
            self.0.pop();
        }
    }

    /// Itself times `by`, and `plus`.
    fn times(&mut self, by: u32, plus: u32) {
        let mut over = u64::from(plus);
        for part in &mut self.0 {
            over += u64::from(*part) * u64::from(by);
            *part = over as u32;
            over >>= 32;
        }
        if over > 0 {
            self.0.push(over as u32);
        }
    }

    /// Times ten so often.
    fn tens(&mut self, n: i32) {
        for _ in 0..n / 9 {
            self.times(1_000_000_000, 0);
        }
        self.times(10u32.pow((n.max(0) % 9) as u32), 0);
    }

    /// Doubled so often.
    fn twos(&mut self, n: i32) {
        let n = n.max(0) as usize;
        self.times(1 << (n % 32), 0);
        let mut under = vec![0; n / 32];
        under.append(&mut self.0);
        self.0 = under;
    }

    fn bits(&self) -> i32 {
        self.0.last().map_or(0, |top| self.0.len() as i32 * 32 - top.leading_zeros() as i32)
    }

    fn to(&self, other: &Big) -> Ordering {
        self.0.len().cmp(&other.0.len()).then_with(|| self.0.iter().rev().cmp(other.0.iter().rev()))
    }

    fn plus(&self, other: &Big) -> Big {
        let (long, short) = if self.0.len() < other.0.len() { (other, self) } else { (self, other) };
        let (mut sum, mut over) = (long.clone(), 0);
        for (i, part) in sum.0.iter_mut().enumerate() {
            over += u64::from(*part) + u64::from(short.0.get(i).copied().unwrap_or(0));
            *part = over as u32;
            over >>= 32;
        }
        if over > 0 {
            sum.0.push(over as u32);
        }
        sum
    }

    /// Less one no larger than itself.
    fn less(&mut self, other: &Big) {
        let mut lent = 0;
        for (i, part) in self.0.iter_mut().enumerate() {
            let left = i64::from(*part) - i64::from(other.0.get(i).copied().unwrap_or(0)) - lent;
            *part = left as u32;
            lent = i64::from(left < 0);
        }
        self.trim();
    }
}

/// So many digits decide any number; past them it only matters whether there is more.
const DECIDE: usize = 800;

/// The number nearest to what is written, an exact half to the even one, as JavaScript and Rust read it: digits with a
/// point among them, a sign, an exponent. Nothing else is one.
pub fn read(s: &str) -> Option<f64> {
    let b = s.as_bytes();
    let from = usize::from(matches!(b.first()?, b'-' | b'+'));
    let (mut n, mut e, mut point, mut any, mut end) = (0u64, 0i32, false, false, from);
    // Eighteen digits of it; more are taken in the long way.
    let mut long = false;
    for c in &b[from..] {
        match c {
            b'0'..=b'9' => {
                any = true;
                long |= n >= 100_000_000_000_000_000;
                if !long {
                    n = n * 10 + u64::from(c - b'0');
                }
                e -= i32::from(point);
            }
            b'.' if !point => point = true,
            _ => break,
        }
        end += 1;
    }
    if !any {
        return None;
    }
    if let Some(c) = b.get(end) {
        let x = b.get(end + 1..).filter(|_| matches!(c, b'e' | b'E'))?;
        let digits = &x[usize::from(matches!(x.first()?, b'-' | b'+'))..];
        if digits.is_empty() || !digits.iter().all(u8::is_ascii_digit) {
            return None;
        }
        let by = digits.iter().fold(0i32, |n, c| (n * 10 + i32::from(c - b'0')).min(100_000));
        e += if x[0] == b'-' { -by } else { by };
    }
    let v = if long {
        let mut digits = b[from..end].iter().filter(|c| **c != b'.').skip_while(|c| **c == b'0').map(|c| c - b'0');
        let mut all = Big::of(0);
        digits.by_ref().take(DECIDE).for_each(|c| all.times(10, c.into()));
        let (left, more) = digits.fold((0, false), |(n, more), c| (n + 1, more || c != 0));
        if more {
            all.times(10, 1);
        }
        near(all, e + left - i32::from(more))
    } else if n == 0 {
        0.0
    } else if n < 1 << 53 && e.abs() <= 22 {
        // Both are numbers to the last digit, so what comes of the two is the nearest there is.
        if e < 0 { n as f64 / ten(-e) } else { n as f64 * ten(e) }
    } else if (-31..=0).contains(&e) {
        over_ten(n.into(), -e as u32)
    } else {
        near(Big::of(n), e)
    };
    Some(if b[0] == b'-' { -v } else { v })
}

/// A power of ten a number holds to the last digit: 22 at most.
fn ten(n: i32) -> f64 {
    (0..n).fold(1.0, |v, _| v * 10.0)
}

/// The number nearest to `n · 10^e`.
fn near(mut n: Big, e: i32) -> f64 {
    // The powers of ten it lies between, 301 of them for each thousand of two: past all numbers, or under half the first.
    let size = n.bits() * 301 / 1000 + e;
    if size > 311 {
        return f64::INFINITY;
    }
    if size < -328 {
        return 0.0;
    }
    let mut by = Big::of(1);
    n.tens(e);
    by.tens(-e);
    // The two brought within a doubling of each other: `n / by · 2^x`, from one up to two.
    let mut x = n.bits() - by.bits();
    by.twos(x);
    n.twos(-x);
    if n.to(&by).is_lt() {
        n.times(2, 0);
        x -= 1;
    }
    if x > 1023 {
        return f64::INFINITY;
    }
    // 53 bits of it, fewer under the smallest that has them all.
    let mut bits = 0u64;
    for _ in 0..53.min(x + 1075) {
        bits <<= 1;
        if n.to(&by).is_ge() {
            n.less(&by);
            bits |= 1;
        }
        n.times(2, 0);
    }
    // What is left against a half of the last bit. One up may carry into the exponent, as it should.
    let up = x >= -1075 && match n.to(&by) {
        Ordering::Greater => true,
        Ordering::Equal => bits & 1 == 1,
        Ordering::Less => false,
    };
    f64::from_bits((((x + 1022).max(0) as u64) << 52) + bits + u64::from(up))
}

/// The fewest digits that read back as `v`, a number above zero, the nearest to it of those, of two just as near the even
/// one, and the power of ten the first of them stands at: 1250 is 125 at 3.
pub fn shortest(v: f64) -> (u64, i32) {
    if v < 9_007_199_254_740_992.0 && v.floor() == v {
        return strip(v as u64, 0);
    }
    let (m, e) = parts(v);
    let mut by = 1.0;
    for d in 0..=31 {
        if d <= 22 {
            let n = (v * by + 0.5).floor();
            // To fifteen digits no two of them are one number: those that read back as it are its own.
            if n < 1e15 {
                if n / by == v {
                    return strip(n as u64, -d);
                }
                by *= 10.0;
                continue;
            }
        }
        // More, and it is worked out in whole numbers: `v · 10^d` is `all / 2^s`, and half the way to the next number is
        // half of `five`. Under a power of two that way is shorter, and past 128 bits this does not go.
        let s = -e - d;
        if m == 1 << 52 || !(0..128).contains(&s) {
            break;
        }
        let five = 5u128.pow(d as u32);
        let (all, half) = (m * five, (1u128 << s) >> 1);
        let n = (all + half) >> s;
        let off = all.abs_diff(n << s);
        if 2 * off < five || (2 * off == five && m & 1 == 0) {
            let tie = off == half && half > 0 && n & 1 == 1;
            return strip(n as u64 - u64::from(tie), -d);
        }
    }
    longest(v)
}

/// `n · 10^e` without the noughts it ends in.
fn strip(mut n: u64, mut e: i32) -> (u64, i32) {
    while n % 10 == 0 {
        n /= 10;
        e += 1;
    }
    (n, e + (1..20).take_while(|i| n >= 10u64.pow(*i)).count() as i32)
}

/// The same for any number, digit by digit (Steele and White's way).
fn longest(v: f64) -> (u64, i32) {
    let (m, e) = parts(v);
    let m = m as u64;
    // `n / by` is what is left of it, `up` and `down` how far a number may lie over and under it and still be read as it:
    // half the way to the next, which is nearer under a power of two. All in quarters of the last bit.
    let narrow = m == 1 << 52 && e > -1074;
    let (mut n, mut by) = (Big::of(m << 2), Big::of(4));
    let (mut up, mut down) = (Big::of(2), Big::of(if narrow { 1 } else { 2 }));
    [&mut n, &mut up, &mut down].into_iter().for_each(|b| b.twos(e));
    by.twos(-e);
    // Halfway belongs to the even one.
    let even = m & 1 == 0;
    let reach = |a: Ordering| a.is_gt() || (even && a.is_eq());
    // The power of ten over it, or one too few.
    let mut x = (f64::from(63 - m.leading_zeros() as i32 + e) * std::f64::consts::LOG10_2 - 1e-10).ceil() as i32;
    by.tens(x);
    [&mut n, &mut up, &mut down].into_iter().for_each(|b| b.tens(-x));
    if reach(n.plus(&up).to(&by)) {
        by.times(10, 0);
        x += 1;
    }
    let mut digits = 0u64;
    loop {
        [&mut n, &mut up, &mut down].into_iter().for_each(|b| b.times(10, 0));
        let mut digit = 0;
        while n.to(&by).is_ge() {
            n.less(&by);
            digit += 1;
        }
        digits = digits * 10 + digit;
        let (low, high) = (reach(down.to(&n)), reach(n.plus(&up).to(&by)));
        if low || high {
            // Either will do: the nearer.
            n.times(2, 0);
            let half = n.to(&by);
            let over = if low && high { half.is_gt() || (half.is_eq() && digit % 2 == 1) } else { high };
            return (digits + u64::from(over), x - 1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A number of any size, its bits by chance.
    fn chance(s: &mut u64) -> u64 {
        *s = s.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let z = (*s ^ (*s >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        let z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    /// As the standard library reads it, but for the words it takes for numbers.
    fn reads(s: &str) {
        assert_eq!(read(s).map(f64::to_bits), s.parse::<f64>().ok().map(f64::to_bits), "{s}");
    }

    /// The fewest digits there are, read back as `v`; no other as short lies nearer, nor as near and even.
    fn writes(v: f64) {
        let (n, x) = shortest(v);
        let len = n.to_string().len() as i32;
        let (text, theirs) = (format!("{n}e{}", x + 1 - len), format!("{v:e}"));
        assert_eq!(text.parse(), Ok(v), "{v:e}");
        let (digits, e) = theirs.split_once('e').unwrap();
        let digits = digits.replace('.', "");
        assert_eq!((len, x), (digits.len() as i32, e.parse().unwrap()), "{v:e}: {text}");
        // Where the two part it is halfway, and this one is even.
        let their: u64 = digits.parse().unwrap();
        assert!(n == their || (n + 1 == their && n % 2 == 0), "{v:e}: {text}");
    }

    #[test]
    fn any_number_reads_and_writes_as_the_standard_library_has_it() {
        let mut s = 11;
        let many = if cfg!(debug_assertions) { 15_000 } else { 3_000_000 };
        for i in 0..many {
            let bits = chance(&mut s) >> 1;
            // All sizes there are, then those of prices and sums.
            let v = f64::from_bits(if i % 2 == 0 { bits } else { (bits & ((1 << 52) - 1)) | ((1023 - 70 + (bits >> 52) % 150) << 52) });
            if v.is_finite() && v > 0.0 {
                writes(v);
                reads(&format!("{v:e}"));
            }
            // Of few digits, as an exchange sends them, and of more than a number holds.
            let (n, d) = (chance(&mut s) >> (chance(&mut s) % 64), chance(&mut s) % 24);
            reads(&format!("{}.{n:0w$}", n % 977, w = d as usize));
            reads(&format!("-{n}e{}", (chance(&mut s) % 700) as i32 - 350));
            writes((n % 100_000_000) as f64 / 10f64.powi(d as i32) + 0.000_000_1);
        }
    }

    #[test]
    fn halfway_and_the_ends_go_as_they_should() {
        let mut s = 5;
        for _ in 0..if cfg!(debug_assertions) { 5_000 } else { 200_000 } {
            // Halfway from one number to the next, a hair more and a hair less.
            let half = u128::from((chance(&mut s) >> 11 | 1 << 52) * 2 + 1) << (chance(&mut s) % 70);
            [half - 1, half, half + 1].into_iter().for_each(|n| reads(&n.to_string()));
            reads(&format!("{half}.{}1", "0".repeat((chance(&mut s) % 900) as usize)));
            reads(&format!("{half}{}e-{}", "0".repeat(20), 20 + chance(&mut s) % 9));
        }
        // Each power of two and the numbers beside it.
        let powers = (0..52).map(|i| 1 << i).chain((1..2047).map(|e| e << 52));
        powers.flat_map(|bits| [bits - 1, bits, bits + 1]).filter(|bits| *bits > 0).for_each(|bits| writes(f64::from_bits(bits)));
        [f64::MAX, 9_007_199_254_740_993.0, 76_967_680_697_321.125].into_iter().for_each(writes);
        let tiny = format!("{:.1100}", 5e-324);
        for text in ["1e400", "-1e400", "1e-400", "2.4703282292062327e-324", "2.4703282292062328e-324", "1.7976931348623158e308", "1.7976931348623159e308", "2.2250738585072011e-308", "0e99999999999", "1e-99999999999", &tiny, &tiny.replace("4940", "2470")] {
            reads(text);
        }
    }

    #[test]
    fn what_is_no_number_is_none() {
        for text in ["", "-", "+", ".", "-.", "e5", "1e", "1e+", "1.2.3", "1 ", " 1", "1e5.", "1,000", "0x10", "--1", "1-", "1e--1"] {
            assert_eq!(read(text), None, "{text}");
            reads(text);
        }
        for text in ["inf", "nan", "infinity", "NaN", "-inf"] {
            assert_eq!(read(text), None, "{text}");
        }
        for text in ["0", "-0", "+1.5", "1.", ".5", "-.5e1", "00012", "0.000000", "1E5", "1e+05"] {
            reads(text);
        }
    }
}
