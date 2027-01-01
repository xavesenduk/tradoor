// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Many markets' closes at one bar length in one small file, for the Spaghetti Chart (`/api/closes`): each
//! market's first bar, then what each close moved by in ticks, a byte or two a bar.

use crate::varint::{put_i, put_u, Reader};

/// The first byte: another shape later is another number.
const SHAPE: u8 = 1;
/// More than these is no file of ours.
const MOST_MARKETS: u64 = 1_000;
const MOST_BARS: u64 = 10_000;

/// One market's closes, a bar after another from bar `first` (its open time over the bar's length).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Closes {
    pub symbol: String,
    /// Decimals of `ticks`.
    pub scale: u8,
    pub first: i64,
    pub ticks: Vec<i64>,
}

pub fn pack<'a>(markets: impl ExactSizeIterator<Item = &'a Closes>) -> Vec<u8> {
    let mut b = vec![SHAPE];
    put_u(&mut b, markets.len() as u64);
    for m in markets {
        put_u(&mut b, m.symbol.len() as u64);
        b.extend_from_slice(m.symbol.as_bytes());
        b.push(m.scale);
        put_i(&mut b, m.first);
        put_u(&mut b, m.ticks.len() as u64);
        let mut last = 0;
        for t in &m.ticks {
            put_i(&mut b, t - last);
            last = *t;
        }
    }
    b
}

/// Each market handed to `each` as it is read: false where the bytes are not whole.
pub fn unpack(bytes: &[u8], mut each: impl FnMut(Closes)) -> bool {
    let mut r = Reader::new(bytes);
    let mut read = || {
        if r.u8()? != SHAPE {
            return None;
        }
        let n = r.u().filter(|n| *n <= MOST_MARKETS)?;
        for _ in 0..n {
            let len = r.u().filter(|n| *n <= 64)?;
            let symbol = std::str::from_utf8(r.take(len as usize)?).ok()?.to_string();
            let scale = r.u8().filter(|s| *s <= 18)?;
            let first = r.i()?;
            let n = r.u().filter(|n| *n <= MOST_BARS)?;
            let mut last = 0i64;
            let mut ticks = Vec::with_capacity(n as usize);
            for _ in 0..n {
                last = last.checked_add(r.i()?)?;
                ticks.push(last);
            }
            each(Closes { symbol, scale, first, ticks });
        }
        Some(())
    };
    read().is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markets_come_back_as_they_went() {
        let markets = [
            Closes { symbol: "BTCUSDT".into(), scale: 1, first: 29_000_000, ticks: vec![484_289, 484_290, 484_100, 484_100] },
            Closes { symbol: "1000PEPEUSDT".into(), scale: 7, first: 29_000_002, ticks: vec![31_050] },
            Closes { symbol: "NEWUSDT".into(), scale: 4, first: 0, ticks: Vec::new() },
        ];
        let bytes = pack(markets.iter());
        let mut back = Vec::new();
        assert!(unpack(&bytes, |c| back.push(c)));
        assert_eq!(back, markets);
        assert!(!unpack(&bytes[..bytes.len() - 2], |_| ()), "cut short");
        assert!(!unpack(b"<html>", |_| ()), "another thing altogether");
    }
}
