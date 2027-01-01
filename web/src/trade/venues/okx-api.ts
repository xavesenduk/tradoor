// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** Where OKX is, and how it knows a request for an account's: for `../core/okx.ts`. */
import type { Network } from '../protocol';
import { hmac256b64, type Creds } from './rest';

/** One address for both: a demo request says that it is one (`x-simulated-trading`). */
export const REST = 'https://openapi.okx.com';
export const WS: Record<Network, string> = { mainnet: 'wss://ws.okx.com/ws/v5', testnet: 'wss://wspap.okx.com/ws/v5' };

/** OKX's signature: the time, the method, the path with its query, and the body as sent. */
export async function signedHeaders(c: Creds, at: number, method: string, path: string, body = ''): Promise<Record<string, string>> {
  const ts = new Date(at).toISOString();
  return { 'OK-ACCESS-KEY': c.k, 'OK-ACCESS-PASSPHRASE': c.p ?? '', 'OK-ACCESS-TIMESTAMP': ts, 'OK-ACCESS-SIGN': await hmac256b64(c.s, `${ts}${method}${path}${body}`) };
}
/** Its sockets' login, the time in seconds. */
export async function login(c: Creds, now: number) {
  const timestamp = String(Math.floor(now / 1000));
  return { op: 'login', args: [{ apiKey: c.k, passphrase: c.p ?? '', timestamp, sign: await hmac256b64(c.s, `${timestamp}GET/users/self/verify`) }] };
}

/** OKX closes a socket silent for 30 s. */
export const ping = { every: 15_000, text: 'ping', pong: (raw: string) => raw === 'pong' };

/** How long an order may take to reach OKX, ms: as long as its answer is waited for. */
export const LATE_MS = 10_000;
