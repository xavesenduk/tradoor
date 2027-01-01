// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! The Spaghetti Chart (a script's `compare(…)`): many markets' closes on one scale of per cent, in a worker of its
//! own (web/src/engine/spaghetti-worker.ts), so that the chart it lies on works out none of it.
//!
//! It imports nothing. Numbers come in through one buffer, bytes through another:
//!
//! ```text
//! input(n) -> ptr                    room for n numbers, written before a call that reads them
//! bytes(n) -> ptr                    room for n bytes
//! bars() -> n                        bars held a market: the picture's width on the graphics chip
//! field_new() -> id  field_free(id)  the closes of many markets at one bar length
//! field_row(id) -> row               a market more
//! field_put(id, row, n)              n bars: `number, close` each
//! field_live(id, row, bar, price)    the price now
//! field_cells(id) -> ptr             rows of bars() closes, single precision
//! field_column(id, bar) -> ptr       one bar's, a number a row
//! field_newest(id)  field_oldest(id, row)
//! file_open(n) -> markets            the server's file, from the bytes; 0 where it is not whole
//! file_name(i) -> ptr                a market's symbol, its length first
//! file_last() -> bar                 its newest bar, in the file's own
//! file_put(i, id, row, by, shift)    its closes into a row, `by` of the file's bars to one of the field's, the first
//!                                    of them `shift` of the file's bars on from 1970
//! chart_new(field) -> id  chart_free(id)  chart_field(id, field)
//! chart_lines(id, n, names)          n lines: row, red, green, blue (0 to 1), width, counted from, bold
//! chart_back(id, r, g, b)            what a dimmed line fades into
//! chart_view(id) -> 1 or 0           eleven numbers: see chart.rs, `View::read`
//! chart_pointer(id, x, y)            not a number: none
//! chart_stretch(id, by) -> 1 or 0    the scale's range `by` times what it was, 0 to fit the lines; whether by hand
//! chart_slide(id, down)              its lines moved down as many pixels, where it is by hand
//! chart_wants(id) -> bar             the oldest bar its lines need
//! chart_draw(id, dpr) -> n           lines drawn, at chart_out(id, 0); figures 1, names 2, places 3
//! chart_out(id, k) -> ptr  chart_len(id, k) -> n
//! ```

pub mod chart;
pub mod field;

use std::cell::RefCell;

use chart::{Chart, From, Line, View};
use field::{Field, BARS};
use tradoor_codec::closes::{unpack, Closes};

#[derive(Default)]
struct State {
    input: Vec<f64>,
    bytes: Vec<u8>,
    column: Vec<f32>,
    fields: Vec<Option<Field>>,
    charts: Vec<Option<Chart>>,
    file: Vec<Closes>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
}

fn with<T>(f: impl FnOnce(&mut State) -> T) -> T {
    STATE.with(|s| f(&mut s.borrow_mut()))
}

/// Into the first free place, or a new one.
fn keep<T>(list: &mut Vec<Option<T>>, v: T) -> u32 {
    let at = list.iter().position(Option::is_none).unwrap_or(list.len());
    if at == list.len() {
        list.push(None);
    }
    list[at] = Some(v);
    at as u32
}

fn field<T: Default>(id: u32, f: impl FnOnce(&mut Field, &[f64]) -> T) -> T {
    with(|s| s.fields.get_mut(id as usize).and_then(Option::as_mut).map(|x| f(x, &s.input)).unwrap_or_default())
}

fn chart<T: Default>(id: u32, f: impl FnOnce(&mut Chart, &[f64]) -> T) -> T {
    with(|s| s.charts.get_mut(id as usize).and_then(Option::as_mut).map(|x| f(x, &s.input)).unwrap_or_default())
}

#[unsafe(no_mangle)]
pub extern "C" fn input(n: usize) -> *mut f64 {
    with(|s| {
        s.input.clear();
        s.input.resize(n, 0.0);
        s.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn bytes(n: usize) -> *mut u8 {
    with(|s| {
        s.bytes.clear();
        s.bytes.resize(n, 0);
        s.bytes.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn bars() -> u32 {
    BARS as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn field_new() -> u32 {
    with(|s| keep(&mut s.fields, Field::default()))
}

#[unsafe(no_mangle)]
pub extern "C" fn field_free(id: u32) {
    with(|s| {
        if let Some(f) = s.fields.get_mut(id as usize) {
            *f = None;
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn field_row(id: u32) -> u32 {
    field(id, |f, _| f.add_row() as u32)
}

#[unsafe(no_mangle)]
pub extern "C" fn field_put(id: u32, row: u32, n: usize) {
    field(id, |f, v| f.put(row as usize, v.chunks_exact(2).take(n).map(|b| (b[0] as i64, b[1]))));
}

#[unsafe(no_mangle)]
pub extern "C" fn field_live(id: u32, row: u32, bar: f64, price: f64) {
    field(id, |f, _| f.live(row as usize, bar as i64, price));
}

#[unsafe(no_mangle)]
pub extern "C" fn field_cells(id: u32) -> *const f32 {
    with(|s| s.fields.get(id as usize).and_then(Option::as_ref).map_or(std::ptr::null(), |f| f.cells.as_ptr()))
}

#[unsafe(no_mangle)]
pub extern "C" fn field_column(id: u32, bar: f64) -> *const f32 {
    with(|s| {
        s.column.clear();
        if let Some(f) = s.fields.get(id as usize).and_then(Option::as_ref) {
            s.column.extend((0..f.rows()).map(|r| f.at(r, bar as i64)));
        }
        s.column.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn field_newest(id: u32) -> f64 {
    field(id, |f, _| f.newest as f64)
}

#[unsafe(no_mangle)]
pub extern "C" fn field_oldest(id: u32, row: u32) -> f64 {
    field(id, |f, _| if (row as usize) < f.rows() { f.oldest(row as usize) as f64 } else { 0.0 })
}

#[unsafe(no_mangle)]
pub extern "C" fn file_open(n: usize) -> u32 {
    with(|s| {
        s.file.clear();
        let file = &mut s.file;
        if !unpack(&s.bytes[..n.min(s.bytes.len())], |c| file.push(c)) {
            file.clear();
        }
        file.len() as u32
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn file_name(i: u32) -> *const u8 {
    with(|s| {
        s.bytes.clear();
        let name = s.file.get(i as usize).map_or(&[][..], |c| c.symbol.as_bytes());
        s.bytes.push(name.len().min(255) as u8);
        s.bytes.extend_from_slice(name);
        s.bytes.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn file_last() -> f64 {
    with(|s| s.file.iter().map(|c| c.first + c.ticks.len() as i64 - 1).max().unwrap_or(0) as f64)
}

#[unsafe(no_mangle)]
pub extern "C" fn file_put(i: u32, id: u32, row: u32, by: u32, shift: i32) {
    with(|s| {
        let (Some(c), Some(f)) = (s.file.get(i as usize), s.fields.get_mut(id as usize).and_then(Option::as_mut)) else { return };
        let mut unit = 1.0f64;
        for _ in 0..c.scale {
            unit *= 10.0;
        }
        let bar = |k: usize| (c.first + k as i64 - i64::from(shift)).div_euclid(i64::from(by.max(1)));
        f.put(row as usize, c.ticks.iter().enumerate().map(|(k, t)| (bar(k), *t as f64 / unit)));
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn chart_new(field: u32) -> u32 {
    with(|s| keep(&mut s.charts, Chart::new(field as usize)))
}

#[unsafe(no_mangle)]
pub extern "C" fn chart_free(id: u32) {
    with(|s| {
        if let Some(c) = s.charts.get_mut(id as usize) {
            *c = None;
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn chart_field(id: u32, field: u32) {
    chart(id, |c, _| c.field = field as usize);
}

#[unsafe(no_mangle)]
pub extern "C" fn chart_lines(id: u32, n: usize, names: u32) {
    chart(id, |c, v| {
        c.names = names as usize;
        c.lines = v.chunks_exact(7).take(n).map(|l| Line { row: l[0] as usize, color: [l[1] as f32, l[2] as f32, l[3] as f32], width: l[4] as f32, from: From::read(l[5]), bold: l[6] != 0.0 }).collect();
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn chart_back(id: u32, r: f32, g: f32, b: f32) {
    chart(id, |c, _| c.back = [r, g, b]);
}

#[unsafe(no_mangle)]
pub extern "C" fn chart_view(id: u32) -> u32 {
    chart(id, |c, v| {
        c.view = View::read(v);
        u32::from(c.view.is_some())
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn chart_pointer(id: u32, x: f64, y: f64) {
    chart(id, |c, _| c.pointer = (x.is_finite() && y.is_finite()).then_some((x, y)));
}

#[unsafe(no_mangle)]
pub extern "C" fn chart_stretch(id: u32, by: f64) -> u32 {
    chart(id, |c, _| u32::from(c.stretch(by)))
}

#[unsafe(no_mangle)]
pub extern "C" fn chart_slide(id: u32, down: f64) {
    chart(id, |c, _| c.slide(down));
}

#[unsafe(no_mangle)]
pub extern "C" fn chart_wants(id: u32) -> f64 {
    chart(id, |c, _| c.wants() as f64)
}

#[unsafe(no_mangle)]
pub extern "C" fn chart_draw(id: u32, dpr: f64) -> u32 {
    with(|s| {
        let Some(c) = s.charts.get_mut(id as usize).and_then(Option::as_mut) else { return 0 };
        let Some(f) = s.fields.get(c.field).and_then(Option::as_ref) else { return 0 };
        c.draw(f, dpr) as u32
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn chart_out(id: u32, k: u32) -> *const u8 {
    with(|s| {
        let Some(c) = s.charts.get(id as usize).and_then(Option::as_ref) else { return std::ptr::null() };
        match k {
            0 => c.frame.lines.as_ptr().cast(),
            1 => c.frame.ticks.as_ptr().cast(),
            2 => c.frame.names.as_ptr().cast(),
            _ => c.frame.info.as_ptr().cast(),
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn chart_len(id: u32, k: u32) -> u32 {
    chart(id, |c, _| match k {
        0 => c.frame.lines.len(),
        1 => c.frame.ticks.len(),
        2 => c.frame.names.len(),
        _ => c.frame.info.len(),
    } as u32)
}
