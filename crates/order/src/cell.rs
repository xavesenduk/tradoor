// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! The cells of the standard library, but for one thing: what is borrowed twice
//! stops the module at one place for all of them. The library's own notes the
//! file and line of every borrow in the module, two kB and more of each, for a
//! message no browser shows; the tests, and any build off the browser, have it.

pub use std::cell::{Cell, Ref, RefMut};

#[derive(Default)]
pub struct RefCell<T>(std::cell::RefCell<T>);

/// Borrowed while it is being changed: a fault of the core's own, and nothing of it may run on.
#[cold]
#[inline(never)]
#[cfg_attr(any(feature = "checks", not(target_arch = "wasm32")), track_caller)]
fn taken() -> ! {
    panic!("borrowed while it is being changed")
}

impl<T> RefCell<T> {
    pub const fn new(v: T) -> RefCell<T> {
        RefCell(std::cell::RefCell::new(v))
    }

    #[cfg_attr(any(feature = "checks", not(target_arch = "wasm32")), track_caller)]
    pub fn borrow(&self) -> Ref<'_, T> {
        match self.0.try_borrow() {
            Ok(v) => v,
            Err(_) => taken(),
        }
    }

    #[cfg_attr(any(feature = "checks", not(target_arch = "wasm32")), track_caller)]
    pub fn borrow_mut(&self) -> RefMut<'_, T> {
        match self.0.try_borrow_mut() {
            Ok(v) => v,
            Err(_) => taken(),
        }
    }

    /// The new one in, the one there was out.
    #[cfg_attr(any(feature = "checks", not(target_arch = "wasm32")), track_caller)]
    pub fn replace(&self, v: T) -> T {
        std::mem::replace(&mut *self.borrow_mut(), v)
    }

    #[cfg_attr(any(feature = "checks", not(target_arch = "wasm32")), track_caller)]
    pub fn take(&self) -> T
    where
        T: Default,
    {
        self.replace(T::default())
    }

    pub fn into_inner(self) -> T {
        self.0.into_inner()
    }
}
