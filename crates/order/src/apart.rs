// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! A spot wallet that an exchange keeps apart from its perpetuals, and lists
//! the fills of a pair at a time: which pairs' are to be read, and one read of
//! it all at once.

use crate::cell::{Cell, RefCell};

use crate::kinds::Name;
use crate::map::Set;
use crate::run::{Over, Soon};

/// How much of its fills has been read.
#[derive(Clone, Copy, Default, PartialEq)]
enum Read {
    #[default]
    None,
    /// All until its stream was last down.
    Before,
    All,
}

/// The pairs whose fills are read at first, and those read at once.
const FIRST: usize = 10;
const MOST: usize = 20;

#[derive(Default)]
pub struct Apart {
    fills: Cell<Read>,
    /// The pairs ordered or filled since the page opened. And those of them with orders: what filled while the stream was
    /// down is among these.
    touched: RefCell<Set>,
    ordered: RefCell<Set>,
    /// A read under way, whether it is to go once more, and what the last one came to.
    reading: RefCell<Option<Over>>,
    again: Cell<bool>,
    known: Cell<bool>,
}

/// The last `n` markets put in a set.
pub fn last(of: &Set, n: usize) -> Vec<Name> {
    of.iter().skip(of.len().saturating_sub(n)).map(|(s, ())| s.clone()).collect()
}

impl Apart {
    /// Its stream is up anew: what filled while it was down is to be read.
    pub fn up(&self) {
        if self.fills.get() == Read::All {
            self.fills.set(Read::Before);
        }
    }

    /// An order of this pair was sent, or told of.
    pub fn touch(&self, symbol: &Name) {
        self.touched.borrow_mut().set(symbol, ());
        self.ordered(symbol);
    }

    /// One is listed.
    pub fn ordered(&self, symbol: &Name) {
        self.ordered.borrow_mut().set(symbol, ());
    }

    /// The pairs ordered or filled, the last `n` of them.
    pub fn last(&self, n: usize) -> Vec<Name> {
        last(&self.touched.borrow(), n)
    }

    pub fn fills_read(&self) -> bool {
        self.fills.get() == Read::All
    }

    pub fn fills_came(&self) {
        self.fills.set(Read::All);
    }

    /// The pairs whose fills are to be read: at first those owned, `own`, and those ordered; after that those ordered.
    pub fn unread(&self, own: impl Iterator<Item = Name>) -> Vec<Name> {
        let first = self.fills.get() == Read::None;
        if first {
            let mut touched = self.touched.borrow_mut();
            own.for_each(|symbol| if touched.len() < FIRST { touched.set(&symbol, ()) });
        }
        last(&if first { &self.touched } else { &self.ordered }.borrow(), MOST)
    }

    /// One read at a time: asked for during one, it is read once more, and both who asked wait for that. False: it could
    /// not be.
    pub async fn one_read<'a>(&'a self, goes_on: impl Fn() -> bool, read: impl Fn() -> Soon<'a, bool>) -> bool {
        let under_way = self.reading.borrow().clone();
        if let Some(over) = under_way {
            self.again.set(true);
            over.came().await;
            return self.known.get();
        }
        let over = Over::default();
        self.reading.replace(Some(over.clone()));
        loop {
            self.again.set(false);
            self.known.set(read().await);
            if !self.again.get() || !goes_on() {
                break;
            }
        }
        self.reading.take();
        over.set();
        self.known.get()
    }

    #[cfg(feature = "checks")]
    pub fn reads(&self) -> bool {
        self.reading.borrow().is_some()
    }
}
