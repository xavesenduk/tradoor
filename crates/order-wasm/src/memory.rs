// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Where the core's memory comes from: blocks of a power of two, each size's freed ones kept in a list for the next of
//! that size. In place of the standard library's way, which weighs 8 kB in each of nine modules and looks for a fit each
//! time; here a block is taken or given back in a step or two. It costs room: up to half of a block may go unused.
//!
//! What is given back is never joined into larger blocks, nor returned to the browser: a module holds the most it ever
//! needed of each size, which is so for wasm memory anyway.

use std::alloc::{GlobalAlloc, Layout};
use std::cell::UnsafeCell;

/// The smallest block: 16 bytes, which every size is a multiple of, so every block is aligned to it.
const LEAST: u32 = 4;
/// What memory grows by, at least: four of wasm's pages.
const ROOM: usize = 4 << 16;

struct Lists {
    /// The first free block of each size, which holds the address of the next; or 0.
    free: [usize; 32],
    /// What is cut from next, and where that ends.
    at: usize,
    end: usize,
}

pub struct Blocks(UnsafeCell<Lists>);

// SAFETY: a module here runs on one thread, and nothing in an allocation calls for another.
unsafe impl Sync for Blocks {}

impl Blocks {
    pub const fn new() -> Blocks {
        Blocks(UnsafeCell::new(Lists { free: [0; 32], at: 0, end: 0 }))
    }
}

/// Which size a layout is kept as: `1 << size` bytes hold it.
fn size_of(l: &Layout) -> u32 {
    (l.size().max(1) - 1).checked_ilog2().map_or(0, |n| n + 1).max(LEAST)
}

/// More memory at the end of what there is: where it begins; or none.
fn grow(bytes: usize) -> Option<usize> {
    #[cfg(target_arch = "wasm32")]
    let at = std::arch::wasm32::memory_grow(0, bytes >> 16) << 16;
    // Off the browser it is only tested: the system's own, never given back.
    #[cfg(not(target_arch = "wasm32"))]
    // SAFETY: never of no bytes.
    let at = unsafe { std::alloc::GlobalAlloc::alloc(&std::alloc::System, Layout::from_size_align(bytes, 1 << 16).ok()?) } as usize;
    // Refused, wasm says -1, which its pages cannot be.
    (at != 0 && at != usize::MAX << 16).then_some(at)
}

// SAFETY: a block is handed out once until it is given back, holds at least what was asked, and lies on a multiple of 16.
unsafe impl GlobalAlloc for Blocks {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        let (lists, size) = (unsafe { &mut *self.0.get() }, size_of(&l));
        if l.align() > 1 << LEAST || size > 30 {
            return std::ptr::null_mut();
        }
        let first = &mut lists.free[size as usize];
        if *first != 0 {
            let block = *first as *mut usize;
            // SAFETY: a free block holds the address of the next.
            *first = unsafe { *block };
            return block.cast();
        }
        let bytes = 1 << size;
        if lists.end - lists.at < bytes {
            let more = bytes.next_multiple_of(ROOM);
            let Some(at) = grow(more) else { return std::ptr::null_mut() };
            // What is left before it goes on into it, where nobody else took any between.
            if at != lists.end {
                lists.at = at;
            }
            lists.end = at + more;
        }
        lists.at += bytes;
        (lists.at - bytes) as *mut u8
    }

    unsafe fn dealloc(&self, block: *mut u8, l: Layout) {
        let first = unsafe { &mut (&mut *self.0.get()).free[size_of(&l) as usize] };
        // SAFETY: it was handed out here for this layout, so it is large enough, aligned, and nobody's any more.
        unsafe { *block.cast::<usize>() = *first };
        *first = block as usize;
    }

    unsafe fn realloc(&self, block: *mut u8, l: Layout, bytes: usize) -> *mut u8 {
        // SAFETY: as the caller has it, `bytes` goes with this alignment.
        let to = unsafe { Layout::from_size_align_unchecked(bytes, l.align()) };
        if size_of(&to) == size_of(&l) {
            return block;
        }
        // SAFETY: a new block apart from the old one, both at least as long as what is copied.
        unsafe {
            let new = self.alloc(to);
            if !new.is_null() {
                std::ptr::copy_nonoverlapping(block, new, l.size().min(bytes));
                self.dealloc(block, l);
            }
            new
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Many taken, grown and given back at random: each holds what was put in it, none lies on another, and what is given
    /// back is used again.
    #[test]
    fn no_two_blocks_share_a_byte() {
        let blocks = Blocks::new();
        let mut held: Vec<(*mut u8, Layout, u8)> = Vec::new();
        let mut n = 11_u32;
        let mut chance = || {
            n ^= n << 13;
            n ^= n >> 17;
            n ^= n << 5;
            n
        };
        let filled = |(p, l, with): &(*mut u8, Layout, u8)| unsafe { std::slice::from_raw_parts(*p, l.size()) }.iter().all(|b| b == with);
        for step in 0..40_000_u32 {
            let of = |r: u32| Layout::from_size_align(1 + (r as usize >> 8) % [24, 200, 5_000, 90_000][(r % 4) as usize], 1 << (r >> 2 & 3)).unwrap();
            match chance() % 5 {
                0 | 1 if held.len() < 400 => {
                    let (l, with) = (of(chance()), step as u8);
                    let p = unsafe { blocks.alloc(l) };
                    assert!(!p.is_null() && (p as usize).is_multiple_of(16));
                    unsafe { p.write_bytes(with, l.size()) };
                    held.push((p, l, with));
                }
                2 if !held.is_empty() => {
                    let i = chance() as usize % held.len();
                    let (p, l, with) = held[i];
                    let to = Layout::from_size_align(of(chance()).size(), l.align()).unwrap();
                    let p = unsafe { blocks.realloc(p, l, to.size()) };
                    let kept = unsafe { std::slice::from_raw_parts(p, l.size().min(to.size())) };
                    assert!(kept.iter().all(|b| *b == with));
                    unsafe { p.write_bytes(with, to.size()) };
                    held[i] = (p, to, with);
                }
                _ if !held.is_empty() => {
                    let one = held.swap_remove(chance() as usize % held.len());
                    assert!(filled(&one));
                    unsafe { blocks.dealloc(one.0, one.1) };
                }
                _ => {}
            }
        }
        assert!(held.iter().all(filled));
        let (p, l) = (held[0].0, held[0].1);
        unsafe { blocks.dealloc(p, l) };
        assert_eq!(unsafe { blocks.alloc(l) }, p);
        // An alignment none here has is refused, never got wrong.
        assert!(unsafe { blocks.alloc(Layout::from_size_align(64, 64).unwrap()) }.is_null());
    }
}
