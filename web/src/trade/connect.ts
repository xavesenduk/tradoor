// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * An API key on its way in: tidied, tried on its exchange by the order core's
 * own connection (`core/`, `tries`), and kept by the worker only if it will
 * do. It comes pasted, or made for tradoor by the exchange itself once its
 * owner agreed there (Bybit, Bitget); one of those is bound to tradoor's
 * server, and is tried through it alone.
 */
import type { BybitSite } from './bybit-sites';
import { VENUE_INFO, type AccountRef, type KeptWith, type Network, type Venue } from './protocol';
import { newLock } from './sealed';
import type { Creds } from './venues/rest';

export interface Ways {
  /** Tries a key: throws why it will not do, says what is kept with it. */
  tried: (venue: Venue, network: Network, key: Creds, bound: boolean, site?: BybitSite) => Promise<KeptWith>;
  keep: (ref: Omit<AccountRef, 'id' | 'created'>, secret?: Uint8Array) => Promise<string | null>;
  auth: () => Record<string, string>;
}

/** Tries a key, then keeps it: why not, in words, or null. The bytes kept are wiped here after. */
export async function connect(w: Ways, venue: Venue, network: Network, label: string, key: Creds, bound = false, site?: BybitSite): Promise<string | null> {
  const { name, passphrase } = VENUE_INFO[venue];
  const c: Creds = { k: key.k.trim(), s: key.s.trim(), ...(passphrase ? { p: key.p ?? '' } : {}) };
  if (c.p === '') return 'The API key, its secret and its passphrase are all needed';
  if (!c.k || !c.s) return `${name} needs the API key and its secret`;
  let kept: KeptWith;
  try {
    kept = await w.tried(venue, network, c, bound, site);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  const bytes = new TextEncoder().encode(JSON.stringify(c));
  try {
    return await w.keep({ venue, network, owner: c.k, label: label || name, mode: 'trade', agent: c.k, validUntil: kept.validUntil ?? 0, ...(bound || kept.bound ? { bound: true } : {}), ...(site ? { site } : {}) }, bytes);
  } finally {
    bytes.fill(0);
  }
}

/** Something of an owner's agreement asked of tradoor's server. */
const ask = (w: Ways, path: string, body: object) => fetch(path, { method: 'POST', headers: { ...w.auth(), 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
const text = (v: unknown): v is string => typeof v === 'string';
const UNOPENED = "The key tradoor's server sent did not open here: connect again";

/** Connect with Bybit: Bybit's code, traded by tradoor's server for a key Bybit makes for it. */
export async function bybitOauth(w: Ways, label: string, code: string): Promise<string | null> {
  const { lock, open } = await newLock('bybit');
  const res = await ask(w, '/api/oauth/bybit', { code, lock });
  if (!res) return "tradoor's server could not be reached";
  const j = await res.json().catch(() => null);
  if (!res.ok || !j?.sealed) return j?.error ?? `tradoor's server answered ${res.status}`;
  const key = await open(j.sealed);
  if (!text(key?.api_key) || !text(key.api_secret)) return UNOPENED;
  return connect(w, 'bybit', 'mainnet', label, { k: key.api_key, s: key.api_secret }, true);
}

/** How long the owner has to agree on Bitget's page: the server lets the try go then. */
const CONSENT_MS = 10 * 60_000;

/** Connect with Bitget: the key Bitget makes for tradoor, waited for at tradoor's server. */
export async function bitgetOauth(w: Ways, label: string, serial: string): Promise<string | null> {
  const until = Date.now() + CONSENT_MS;
  const { lock, open } = await newLock('bitget');
  while (Date.now() < until) {
    // The server holds the question for twenty seconds. A line lost meanwhile, as a phone goes to sleep, is asked again.
    const res = await ask(w, '/api/oauth/bitget/key', { serial, lock });
    if (!res || res.status === 202 || res.status === 429 || res.status >= 500) {
      if (res?.status !== 202) await new Promise((done) => setTimeout(done, 2000));
      continue;
    }
    const j = await res.json().catch(() => null);
    if (!res.ok || !j?.sealed) return j?.error ?? `tradoor's server answered ${res.status}`;
    const key = await open(j.sealed);
    if (!text(key?.api_key) || !text(key.api_secret) || !text(key.passphrase)) return UNOPENED;
    return connect(w, 'bitget', 'mainnet', label, { k: key.api_key, s: key.api_secret, p: key.passphrase }, true);
  }
  return 'Bitget gave no answer: press Connect with Bitget again';
}
