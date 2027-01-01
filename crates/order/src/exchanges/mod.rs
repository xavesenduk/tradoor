// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! Every exchange the core trades on: one folder each, that says only how it
//! words things. Adding one is a folder beside the others and a line here, and
//! for the browser, where each is a module of its own, one in crates/order-wasm.

use crate::hub::Exchange;

mod binance;
mod bingx;
mod bitget;
mod bitunix;
mod bybit;
mod gate;
mod hyperliquid;
mod lighter;
mod okx;

pub use {binance::Binance, bingx::Bingx, bitget::Bitget, bitunix::Bitunix, bybit::Bybit, gate::Gate, hyperliquid::Hyperliquid, lighter::Lighter, okx::Okx};

/// Any of them by name: for a program that trades on them all.
pub fn exchange(id: &str) -> Option<Box<dyn Exchange>> {
    Some(match id {
        "binance" => Box::new(binance::Binance),
        "bingx" => Box::new(bingx::Bingx::default()),
        "bitget" => Box::new(bitget::Bitget),
        "bitunix" => Box::new(bitunix::Bitunix::default()),
        "bybit" => Box::new(bybit::Bybit),
        "gate" => Box::new(gate::Gate::default()),
        "hyperliquid" => Box::new(hyperliquid::Hyperliquid),
        "lighter" => Box::new(lighter::Lighter::default()),
        "okx" => Box::new(okx::Okx),
        _ => return None,
    })
}
