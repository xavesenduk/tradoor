// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** Where Bitget is, and how it knows a request for an account's: for `../core/bitget.ts`. */
import type { Network } from '../protocol';
import { hmac256b64, type Creds } from './rest';

/** The demo is told apart on its sockets by their name, and over REST by a header tradoor's server adds. */
export const HOSTS: Record<Network, { rest: string; ws: string }> = {
  mainnet: { rest: 'https://api.bitget.com', ws: 'wss://ws.bitget.com/v3/ws' },
  testnet: { rest: 'https://api.bitget.com', ws: 'wss://wspap.bitget.com/v3/ws' },
};

/** Bitget's signature: the time, the method, the path with its query (sorted, unencoded), then the body, in base64. */
export async function signedHeaders(c: Creds, at: number, what: string): Promise<Record<string, string>> {
  return { 'ACCESS-KEY': c.k, 'ACCESS-SIGN': await hmac256b64(c.s, `${at}${what}`), 'ACCESS-TIMESTAMP': String(at), 'ACCESS-PASSPHRASE': c.p ?? '' };
}

/** Its sockets' login. Bitget's page gives the time in ms and shows it in seconds. */
export async function login(c: Creds, now: number, unit: 'ms' | 's'): Promise<object> {
  const at = String(unit === 'ms' ? now : Math.floor(now / 1000));
  return { op: 'login', args: [{ apiKey: c.k, passphrase: c.p ?? '', timestamp: at, sign: await hmac256b64(c.s, `${at}GET/user/verify`) }] };
}
/** The refusal of a key Bitget does not know: no matter of the time's unit. */
export const NO_SUCH_KEY = '30011';

/** Its ping is a bare word. It drops a socket that says nothing for two minutes. */
export const ping = (every: number) => ({ every, text: 'ping', pong: (raw: string) => raw === 'pong' });
