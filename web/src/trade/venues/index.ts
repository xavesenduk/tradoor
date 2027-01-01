// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Every venue the trade worker can trade on, by name: how its hub (one per
 * network) and an account's connection on it are made. The worker knows no
 * venue but through this table.
 *
 * The exchanges are the order core's (`../core`, in Rust), each with a module
 * of its own, fetched the first time an account of it attaches: training opens
 * with the paper venue alone, none of the exchanges' code.
 */
import type { BybitSite } from '../bybit-sites';
import type { AccountRef, KeptWith, Network, Venue } from '../protocol';
import type { LighterSign } from '../lighter-signer';
import type { Signer } from '../signer';
import type { Conn, Env, Hub } from './common';
import type { Creds } from './rest';

/** What some venues need from the worker: the signers, loaded once. */
export interface VenueDeps {
  hlSigner: () => Promise<Signer>;
  lighterSigner: () => Promise<LighterSign>;
}

export interface VenueModule {
  hub(network: Network, env: Env, deps: VenueDeps): Hub;
  conn(ref: AccountRef, hub: Hub): Conn;
  /** An API key tried before it is kept: throws why it will not do, says what is kept with it. */
  tried?(network: Network, env: Env, key: Creds, bound: boolean, site?: BybitSite): Promise<KeptWith>;
}

async function paper(): Promise<VenueModule> {
  const { PaperConn, PaperHub } = await import('./paper');
  return { hub: (n, env) => new PaperHub(n, env), conn: (ref, hub) => new PaperConn(ref, hub as InstanceType<typeof PaperHub>) };
}

const loaded = new Map<Venue, Promise<VenueModule>>();

/** A venue's module, loaded once. */
export function moduleOf(venue: Venue): Promise<VenueModule> {
  let m = loaded.get(venue);
  if (!m) {
    m = venue === 'paper' ? paper() : import('../core/index').then((core) => core.EXCHANGES[venue]);
    loaded.set(venue, m);
    // A failed load (a deploy in between) is tried again next time.
    m.catch(() => loaded.delete(venue));
  }
  return m;
}
