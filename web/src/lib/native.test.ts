// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="dom" />
/// <reference lib="deno.ns" />
/** Run with `deno task test`; tsc skips this file (see tsconfig exclude). */
import { assertEquals } from 'jsr:@std/assert@1';
import { nativeOf } from './native.ts';

Deno.test("a chart saved under Kraken's old Nano symbol asks for the market it always did", async () => {
  const real = globalThis.fetch;
  const wire = { updatedAt: 0, venues: [], columns: ['symbol', 'base', 'quote', 'native'], markets: { 'kraken-spot': [['XNOUSD', 'XNO', 'USD', 'NANO/USD']] } };
  globalThis.fetch = () => Promise.resolve(Response.json(wire));
  try {
    assertEquals(await Promise.all(['XNOUSD', 'NANOUSD', 'NANOEUR', 'BTCUSD'].map((s) => nativeOf(`kraken-spot:${s}`))), ['NANO/USD', 'NANO/USD', 'NANO/EUR', 'BTCUSD']);
  } finally {
    globalThis.fetch = real;
  }
});
