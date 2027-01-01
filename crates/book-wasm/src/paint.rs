// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! What a frame is made of: quads in the canvas's own pixels, each plain or a letter cut from the worker's sheet
//! of them, and the numbers written with those letters.

use tradoor_core::num::{magnitude, Within};

/// As the graphics chip takes it: 24 bytes. `u` of `PLAIN` is a quad with nothing on it.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Quad {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub u: u16,
    pub v: u16,
    pub color: Color,
}

pub const PLAIN: u16 = u16::MAX;

/// Red, green, blue and how solid.
pub type Color = [u8; 4];

/// The same colour, `alpha` as solid.
pub fn faint(c: Color, alpha: f32) -> Color {
    [c[0], c[1], c[2], (f32::from(c[3]) * alpha.within(0.0, 1.0) + 0.5) as u8]
}

/// `a` brought `by` of the way to `b`, its own opacity kept.
pub fn mixed(a: Color, b: Color, by: f32) -> Color {
    let part = |i: usize| (f32::from(a[i]) + (f32::from(b[i]) - f32::from(a[i])) * by) as u8;
    [part(0), part(1), part(2), a[3]]
}

/// Where a letter is on the sheet, its size there, how far the next one starts, and where it sits: `dx` from the
/// pen, `dy` from the line it stands on.
#[derive(Clone, Copy, Default)]
pub struct Glyph {
    pub u: u16,
    pub v: u16,
    pub w: f32,
    pub h: f32,
    pub step: f32,
    pub dx: f32,
    pub dy: f32,
}

/// Letters of a font: ASCII from the space on, and before it these.
pub const MINUS: u8 = 1;
pub const UP: u8 = 2;
pub const DOWN: u8 = 3;
pub const DOT: u8 = 4;
pub const LEAST: u8 = 5;
pub const SUM: u8 = 6;
pub const EITHER: u8 = 7;
pub const LETTERS: usize = 128;

#[derive(Clone, Copy)]
pub enum Font {
    Small = 0,
    Plain = 1,
    Bold = 2,
    Large = 3,
}
pub const FONTS: usize = 4;

/// Numbers written by a reader's settings.
#[derive(Clone, Copy)]
pub struct Style {
    /// Decimals of a size, or below zero as many as its size calls for.
    pub digits: i32,
    pub commas: bool,
}

/// A short text, held in place.
#[derive(Clone, Copy)]
pub struct Text {
    b: [u8; 64],
    n: usize,
}

impl Default for Text {
    fn default() -> Self {
        Text { b: [0; 64], n: 0 }
    }
}

impl Text {
    pub fn bytes(&self) -> &[u8] {
        &self.b[..self.n]
    }

    pub fn push(&mut self, c: u8) -> &mut Self {
        if self.n < self.b.len() {
            self.b[self.n] = c;
            self.n += 1;
        }
        self
    }

    pub fn say(&mut self, s: &[u8]) -> &mut Self {
        for &c in s {
            self.push(c);
        }
        self
    }

    /// `v` to `decimals` places.
    pub fn fixed(&mut self, v: f64, decimals: usize, commas: bool) -> &mut Self {
        if !v.is_finite() {
            return self.push(b'-');
        }
        let places = decimals.min(16);
        let n = (v.abs() * 10f64.powi(places as i32)).round() as u64;
        if v < 0.0 && n > 0 {
            self.push(MINUS);
        }
        let (mut digits, mut left, mut len) = ([0u8; 20], n, 0);
        while left > 0 || len <= places {
            digits[len] = b'0' + (left % 10) as u8;
            left /= 10;
            len += 1;
            if len == 20 {
                break;
            }
        }
        for i in (0..len).rev() {
            self.push(digits[i]);
            if i == places && i > 0 {
                self.push(b'.');
            } else if commas && i > places && (i - places) % 3 == 0 {
                self.push(b',');
            }
        }
        self
    }

    /// A size in a few characters, as the DOM writes one: `0.0042`, `12.5`, `3.4K`, `1.25M`.
    pub fn short(&mut self, v: f64) -> &mut Self {
        let a = v.abs();
        if a == 0.0 {
            return self.push(b'0');
        }
        if a < 1.0 {
            // Two figures, and past the second decimal no noughts after them: 0.10, 0.002.
            let mut places = (1 - magnitude(a)).max(0) as usize;
            let mut n = (a * 10f64.powi(places as i32)).round();
            while places > 2 && n % 10.0 == 0.0 {
                n /= 10.0;
                places -= 1;
            }
            return self.fixed(if v < 0.0 { -1.0 } else { 1.0 } * n / 10f64.powi(places as i32), places, false);
        }
        const BANDS: [(f64, f64, usize, u8); 8] = [(1e9, 1e9, 2, b'B'), (1e7, 1e6, 1, b'M'), (1e6, 1e6, 2, b'M'), (1e4, 1e3, 0, b'K'), (1e3, 1e3, 1, b'K'), (100.0, 1.0, 0, 0), (10.0, 1.0, 1, 0), (0.0, 1.0, 2, 0)];
        let mut k = BANDS.iter().position(|b| a >= b.0).unwrap_or(7);
        // 999,960 to the thousand is 1000K: written in the band above.
        while k > 0 {
            let (_, unit, places, _) = BANDS[k];
            let ten = 10f64.powi(places as i32);
            if (a / unit * ten).round() / ten * unit < BANDS[k - 1].0 {
                break;
            }
            k -= 1;
        }
        let (_, unit, places, letter) = BANDS[k];
        self.fixed(v / unit, places, false);
        if letter > 0 { self.push(letter) } else { self }
    }

    /// A size as the reader asked for it, short from a million on.
    pub fn size(&mut self, v: f64, style: Style) -> &mut Self {
        if style.digits < 0 || v.abs() >= 1e6 { self.short(v) } else { self.fixed(v, style.digits as usize, style.commas) }
    }

    /// The same, always with its sign.
    pub fn signed(&mut self, v: f64, style: Style) -> &mut Self {
        if v > 0.0 {
            self.push(b'+');
        }
        self.size(v, style)
    }

    /// A share as a percentage with its sign, and no more decimals than it has: `+0.5%`.
    pub fn share(&mut self, v: f64) -> &mut Self {
        if v > 0.0 {
            self.push(b'+');
        }
        self.percent(v)
    }

    /// The same without a plus.
    pub fn percent(&mut self, v: f64) -> &mut Self {
        let v = v * 100.0;
        let places = (0..3).find(|&n| ((v * 10f64.powi(n)).round() - v * 10f64.powi(n)).abs() < 1e-6).unwrap_or(3);
        self.fixed(v, places as usize, false).push(b'%')
    }

    /// A round sum, with no more decimals than it has: `50K`, `1.5M`, `200M`.
    pub fn round(&mut self, v: f64) -> &mut Self {
        let (unit, letter) = [(1e9, b'B'), (1e6, b'M'), (1e3, b'K')].into_iter().find(|u| v >= u.0 * 0.9999).unwrap_or((1.0, 0));
        let v = v / unit;
        let places = (0..2).find(|&n| ((v * 10f64.powi(n)).round() - v * 10f64.powi(n)).abs() < 1e-6).unwrap_or(2);
        self.fixed(v, places as usize, false);
        if letter > 0 { self.push(letter) } else { self }
    }
}

/// `side` 0: from `x` on; 1: up to it; 0.5: about it.
#[derive(Clone, Copy)]
pub struct At {
    pub x: f32,
    pub y: f32,
    pub side: f32,
}

#[derive(Default)]
pub struct Paint {
    pub quads: Vec<Quad>,
    pub glyphs: Vec<Glyph>,
    /// How tall a capital stands in each font, for the middle of a row.
    pub caps: [f32; FONTS],
    /// Copies of each letter, moved by a part of a pixel: 1 where letters keep to whole ones.
    pub phases: usize,
}

impl Paint {
    pub fn rect(&mut self, x: f32, y: f32, w: f32, h: f32, color: Color) {
        if w > 0.0 && h > 0.0 && color[3] > 0 {
            self.quads.push(Quad { x, y, w, h, u: PLAIN, v: 0, color });
        }
    }

    fn glyph(&self, font: Font, c: u8, phase: usize) -> Glyph {
        self.glyphs.get((font as usize * LETTERS + usize::from(c)) * self.phases.max(1) + phase).copied().unwrap_or_default()
    }

    pub fn width(&self, font: Font, text: &[u8]) -> f32 {
        text.iter().map(|&c| self.glyph(font, c, 0).step).sum()
    }

    /// Text with the middle of its capitals on `at.y`; how wide it came.
    pub fn text(&mut self, font: Font, text: &[u8], at: At, color: Color) -> f32 {
        let width = self.width(font, text);
        let mut pen = at.x - width * at.side;
        let base = (at.y + self.caps[font as usize] / 2.0).round();
        let phases = self.phases.max(1);
        if phases == 1 {
            pen = pen.round();
        }
        for &c in text {
            let whole = pen.floor();
            let g = self.glyph(font, c, (((pen - whole) * phases as f32) as usize).min(phases - 1));
            if g.w > 0.0 && c != b' ' {
                self.quads.push(Quad { x: whole + g.dx, y: base + g.dy, w: g.w, h: g.h, u: g.u, v: g.v, color });
            }
            pen += g.step;
        }
        width
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(t: &Text) -> String {
        t.bytes().iter().map(|&c| if c == MINUS { '-' } else { c as char }).collect()
    }
    fn fixed(v: f64, d: usize, commas: bool) -> String {
        read(Text::default().fixed(v, d, commas))
    }
    fn short(v: f64) -> String {
        read(Text::default().short(v))
    }

    #[test]
    fn prices_to_their_decimals() {
        assert_eq!(fixed(48697.4, 1, true), "48,697.4");
        assert_eq!(fixed(48697.4, 1, false), "48697.4");
        assert_eq!(fixed(1_234_567.0, 0, true), "1,234,567");
        assert_eq!(fixed(0.00000285, 8, true), "0.00000285");
        assert_eq!(fixed(-0.5, 2, true), "-0.50");
        assert_eq!(fixed(-0.001, 2, true), "0.00");
        assert_eq!(fixed(0.0, 0, true), "0");
        assert_eq!(fixed(999.96, 1, true), "1,000.0");
        assert_eq!(fixed(f64::NAN, 1, true), "-");
    }

    #[test]
    fn sizes_as_the_dom_writes_them() {
        for (v, s) in [(0.0, "0"), (0.0042, "0.0042"), (0.00423, "0.0042"), (0.5, "0.50"), (0.1, "0.10"), (0.002, "0.002"), (0.25, "0.25"), (1.0, "1.00"), (12.53, "12.5"), (317.07, "317"), (3_420.0, "3.4K"), (24_500.0, "25K"), (1_250_000.0, "1.25M"), (12_500_000.0, "12.5M"), (2.5e9, "2.50B"), (999_960.0, "1.00M"), (99.96, "100"), (-12.5, "-12.5"), (-0.25, "-0.25")] {
            assert_eq!(short(v), s, "{v}");
        }
    }

    #[test]
    fn sizes_by_the_readers_settings() {
        let size = |v, digits, commas| read(Text::default().size(v, Style { digits, commas }));
        assert_eq!(size(317.07, 2, true), "317.07");
        assert_eq!(size(4_481.18, 2, true), "4,481.18");
        assert_eq!(size(4_481.18, 0, false), "4481");
        assert_eq!(size(12_500_000.0, 2, true), "12.5M");
        assert_eq!(read(Text::default().signed(5.0, Style { digits: 0, commas: true })), "+5");
        assert_eq!(read(Text::default().signed(-5.0, Style { digits: 0, commas: true })), "-5");
    }

    #[test]
    fn shares_with_no_more_decimals_than_they_have() {
        for (v, s) in [(0.005, "+0.5%"), (-0.05, "-5%"), (0.001, "+0.1%"), (0.0025, "+0.25%"), (0.01, "+1%")] {
            assert_eq!(read(Text::default().share(v)), s);
        }
    }

    /// Ten pixels a letter, eight of it drawn, eight tall.
    pub fn sheet(phases: usize) -> Paint {
        let g = Glyph { u: 1, v: 2, w: 8.0, h: 8.0, step: 10.0, dx: 1.0, dy: -8.0 };
        Paint { glyphs: vec![g; FONTS * LETTERS * phases], caps: [8.0; FONTS], phases, ..Paint::default() }
    }

    #[test]
    fn text_sits_in_the_exact_middle_and_where_its_side_says() {
        let mut p = sheet(1);
        for (side, x) in [(0.0, 101.0), (1.0, 71.0), (0.5, 86.0)] {
            p.quads.clear();
            assert_eq!(p.text(Font::Plain, b"4 5", At { x: 100.0, y: 20.0, side }, [255; 4]), 30.0);
            // The space draws nothing; each letter spans 16 to 24, about 20.
            assert_eq!(p.quads.iter().map(|q| (q.x, q.y, q.h)).collect::<Vec<_>>(), [(x, 16.0, 8.0), (x + 20.0, 16.0, 8.0)]);
        }
    }

    #[test]
    fn a_quad_is_twenty_four_bytes_as_the_worker_reads_it() {
        assert_eq!(size_of::<Quad>(), 24);
    }

    #[test]
    fn round_sums_have_no_more_decimals_than_they_need() {
        let said = |v: f64| String::from_utf8(Text::default().round(v).bytes().to_vec()).unwrap();
        assert_eq!([500.0, 20_000.0, 1_500_000.0, 200_000_000.0, 1e9, 0.5].map(said), ["500", "20K", "1.5M", "200M", "1B", "0.5"]);
        let share = |v: f64| String::from_utf8(Text::default().percent(v).bytes().to_vec()).unwrap();
        assert_eq!([0.005, 0.01, 0.0025].map(share), ["0.5%", "1%", "0.25%"]);
    }
}
