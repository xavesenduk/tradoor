// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** Where Bitunix is, and how it knows a request for an account's: for `../core/bitunix.ts`. */
import { sha256hex, type Creds } from './rest';

export const HOSTS = { rest: 'https://fapi.bitunix.com', streams: 'wss://fapi.bitunix.com/public/', account: 'wss://fapi.bitunix.com/private/' };

/** Any text, new each time: Bitunix takes it once. */
const once = (): string => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** The headers of one request. Signed over the query's names and values run together, sorted, and the body as it is sent. */
export async function signedHeaders(c: Creds, query: string, body: string, at: number, nonce = once()): Promise<Record<string, string>> {
  const timestamp = String(at);
  return { 'api-key': c.k, nonce, timestamp, sign: await sha256hex((await sha256hex(`${nonce}${timestamp}${c.k}${query}${body}`)) + c.s) };
}

/** The login of an account's stream, whose clock is in seconds. */
export async function login(c: Creds, at: number, nonce = once()): Promise<unknown> {
  const timestamp = Math.floor(at / 1000);
  return { op: 'login', args: [{ apiKey: c.k, timestamp, nonce, sign: await sha256hex((await sha256hex(`${nonce}${timestamp}${c.k}`)) + c.s) }] };
}
