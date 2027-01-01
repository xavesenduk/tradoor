// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! The Order Book panel (web/src/panels/BookPanel.tsx), all but its toolbar: the books of several exchanges held and
//! merged into rows, what traded in them, and each frame as quads for the graphics chip. In a worker of its own
//! (web/src/engine/book-worker.ts), so neither the page nor the charts wait for it.
//!
//! It imports nothing. Numbers come in through one buffer:
//!
//! ```text
//! input(n) -> ptr                       room for n numbers, written before a call that reads them
//! book_new(keep) -> id                  a market's book, its best `keep` levels a side (0: all of them)
//! book_load(id, nb, na, changes, now)   the whole of it: nb bids then na asks, `price, size` each;
//!                                       `changes`: in place of the one held, read as what changed
//! book_apply(id, nb, na, now)           changes, a size of 0 being a level gone
//! book_far(id, nb, na)                  a deeper picture, read only past where the live book ends
//! book_trade(id, time, price, qty, buy)
//! book_sync(id, on)  book_clear(id)  book_free(id)
//! book_tick(id) -> step                 between its prices; 0 until known
//! book_version(id) -> n                 another number after every change
//! view_sheet(id, phases, n)             its letters: four cap heights, then n glyphs of seven numbers
//! view_new() -> id  view_free(id)
//! view_books(id, n)                     its books, the first the one whose price is in the middle
//! view_size(id, w, h, dpr)              in the canvas's own pixels
//! view_set(id)                          the settings (view.rs, `Cfg`)
//! view_columns(id, n)                   n columns of five numbers
//! view_colors(id)                       8 colours, then 256 of how much rests: red in the low byte
//! view_read(id, now)                    reads its books
//! view_draw(id, ms) -> n                a frame, `ms` after the last: twice its quads, one more while
//!                                       anything still moves; the quads at view_quads(id)
//! view_info(id) -> ptr                  mid, tick, step, spread, last, whether it follows the price, how
//!                                       far down and up every book reaches, as shares of the price
//! view_scroll(id, rows)  view_centre(id)  view_pointer(id, x, y)  view_focus(id, market)
//! view_price(id, x, y) -> price         of the row there; not a number where there is none
//! ```

pub mod book;
pub mod merge;
pub mod paint;
pub mod side;
pub mod view;

use std::cell::RefCell;

use book::Book;
use paint::{Color, Glyph, Paint, FONTS};
use view::{Cfg, Colors, View, CFG, COLORS, HEAT};

#[derive(Default)]
struct State {
    input: Vec<f64>,
    books: Vec<Option<Book>>,
    views: Vec<Option<(View, Paint)>>,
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

fn book<T: Default>(id: u32, f: impl FnOnce(&mut Book, &[f64]) -> T) -> T {
    with(|s| s.books.get_mut(id as usize).and_then(Option::as_mut).map(|b| f(b, &s.input)).unwrap_or_default())
}

fn view(id: u32, f: impl FnOnce(&mut View, &[f64])) {
    with(|s| {
        if let Some((v, _)) = s.views.get_mut(id as usize).and_then(Option::as_mut) {
            f(v, &s.input);
        }
    });
}

/// `nb` bids and `na` asks from the buffer, each a price and a size.
fn sides(input: &[f64], nb: u32, na: u32) -> (&[f64], &[f64]) {
    let (b, a) = (nb as usize * 2, na as usize * 2);
    let all = input.get(..b + a).unwrap_or_default();
    all.split_at(b.min(all.len()))
}

#[unsafe(no_mangle)]
pub extern "C" fn input(n: u32) -> *mut f64 {
    with(|s| {
        if s.input.len() < n as usize {
            s.input.resize(n as usize, 0.0);
        }
        s.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn book_new(best: u32) -> u32 {
    with(|s| keep(&mut s.books, Book::new(best as usize)))
}

#[unsafe(no_mangle)]
pub extern "C" fn book_free(id: u32) {
    with(|s| {
        if let Some(b) = s.books.get_mut(id as usize) {
            *b = None;
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn book_load(id: u32, nb: u32, na: u32, changes: u32, now: f64) {
    book(id, |b, input| {
        let (bids, asks) = sides(input, nb, na);
        b.load(bids, asks, changes != 0, now);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn book_apply(id: u32, nb: u32, na: u32, now: f64) {
    book(id, |b, input| {
        let (bids, asks) = sides(input, nb, na);
        b.apply(bids, asks, now);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn book_far(id: u32, nb: u32, na: u32) {
    book(id, |b, input| {
        let (bids, asks) = sides(input, nb, na);
        b.far[0].load(bids);
        b.far[1].load(asks);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn book_trade(id: u32, time: f64, price: f64, qty: f64, buy: u32) {
    book(id, |b, _| b.trade(time, price, qty, buy != 0));
}

#[unsafe(no_mangle)]
pub extern "C" fn book_sync(id: u32, on: u32) {
    book(id, |b, _| b.synced = on != 0);
}

#[unsafe(no_mangle)]
pub extern "C" fn book_clear(id: u32) {
    book(id, |b, _| b.clear());
}

#[unsafe(no_mangle)]
pub extern "C" fn book_tick(id: u32) -> f64 {
    book(id, |b, _| b.tick())
}

#[unsafe(no_mangle)]
pub extern "C" fn book_version(id: u32) -> u32 {
    book(id, |b, _| b.version)
}

#[unsafe(no_mangle)]
pub extern "C" fn view_sheet(id: u32, phases: u32, n: u32) {
    with(|s| {
        let Some((_, p)) = s.views.get_mut(id as usize).and_then(Option::as_mut) else { return };
        let Some(v) = s.input.get(..FONTS + n as usize * 7) else { return };
        p.phases = phases as usize;
        for (cap, v) in p.caps.iter_mut().zip(v) {
            *cap = *v as f32;
        }
        p.glyphs = v[FONTS..].chunks_exact(7).map(|g| Glyph { u: g[0] as u16, v: g[1] as u16, w: g[2] as f32, h: g[3] as f32, step: g[4] as f32, dx: g[5] as f32, dy: g[6] as f32 }).collect();
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn view_new() -> u32 {
    with(|s| keep(&mut s.views, (View::new(), Paint::default())))
}

#[unsafe(no_mangle)]
pub extern "C" fn view_free(id: u32) {
    with(|s| {
        if let Some(v) = s.views.get_mut(id as usize) {
            *v = None;
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn view_books(id: u32, n: u32) {
    view(id, |v, input| {
        let books: Vec<u32> = input.iter().take(n as usize).map(|&b| b as u32).collect();
        v.start(&books);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn view_size(id: u32, w: f32, h: f32, dpr: f32) {
    view(id, |v, _| {
        v.size = (w, h);
        v.dpr = dpr;
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn view_set(id: u32) {
    view(id, |v, input| {
        if let Some(cfg) = input.first_chunk::<CFG>() {
            v.set(Cfg::read(cfg));
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn view_columns(id: u32, n: u32) {
    view(id, |v, input| v.columns(input.get(..n as usize * 5).unwrap_or_default()));
}

#[unsafe(no_mangle)]
pub extern "C" fn view_colors(id: u32) {
    view(id, |v, input| {
        let Some(all) = input.get(..COLORS + HEAT) else { return };
        let c = |i: usize| -> Color { (all[i] as u32).to_le_bytes() };
        v.colors = Colors { surface: c(0), text: c(1), border: c(2), bid: c(3), ask: c(4), bought: c(5), sold: c(6), mark: c(7) };
        v.heat = (COLORS..COLORS + HEAT).map(c).collect();
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn view_read(id: u32, now: f64) {
    with(|s| {
        if let Some((v, _)) = s.views.get_mut(id as usize).and_then(Option::as_mut) {
            v.read(&mut s.books, now);
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn view_draw(id: u32, ms: f64) -> u32 {
    with(|s| {
        let Some((v, p)) = s.views.get_mut(id as usize).and_then(Option::as_mut) else { return 0 };
        let moving = v.draw(p, ms);
        p.quads.len() as u32 * 2 + u32::from(moving)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn view_quads(id: u32) -> *const paint::Quad {
    with(|s| s.views.get(id as usize).and_then(Option::as_ref).map_or(std::ptr::null(), |(_, p)| p.quads.as_ptr()))
}

#[unsafe(no_mangle)]
pub extern "C" fn view_info(id: u32) -> *const f64 {
    with(|s| s.views.get(id as usize).and_then(Option::as_ref).map_or(std::ptr::null(), |(v, _)| v.info.as_ptr()))
}

#[unsafe(no_mangle)]
pub extern "C" fn view_scroll(id: u32, rows: f64) {
    view(id, |v, _| v.scroll(rows));
}

#[unsafe(no_mangle)]
pub extern "C" fn view_centre(id: u32) {
    view(id, |v, _| v.centre());
}

/// Off the panel: not a number.
#[unsafe(no_mangle)]
pub extern "C" fn view_pointer(id: u32, x: f32, y: f32) {
    view(id, |v, _| v.pointer = (x.is_finite() && y.is_finite()).then_some((x, y)));
}

#[unsafe(no_mangle)]
pub extern "C" fn view_price(id: u32, x: f32, y: f32) -> f64 {
    with(|s| s.views.get(id as usize).and_then(Option::as_ref).map_or(f64::NAN, |(v, _)| v.price_at(x, y)))
}

#[unsafe(no_mangle)]
pub extern "C" fn view_focus(id: u32, market: i32) {
    view(id, |v, _| v.focus = usize::try_from(market).ok());
}
