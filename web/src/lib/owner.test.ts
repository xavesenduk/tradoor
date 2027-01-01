// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
import { assertEquals } from 'jsr:@std/assert@1';
import { sessionHeader } from './owner.ts';

Deno.test('a signed-in page asks for the cookie and never holds the token', () => {
  assertEquals(sessionHeader('0123456789abcdef'), 'cookie');
});

Deno.test('a token from before the cookie is still sent, until it moves in', () => {
  const token = 'ab'.repeat(32);
  assertEquals(sessionHeader(token), token);
});
