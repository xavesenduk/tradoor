// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Bybit's own sites for some countries. An account of one is known there
 * alone: its key, its orders and its private streams go to that site's hosts
 * (https://bybit-exchange.github.io/docs/v5/guide). Perpetuals, their rules
 * and their books are the same on all of these (looked at 2027-01-01), so
 * markets and prices are read from bybit.com for every account.
 *
 * Left out: Türkiye, Hong Kong and the EU, which have no perpetuals, and
 * Japan, whose stream host has no address. Accounts of Brazil and Argentina
 * are bybit.com's. The server has the same list (`bybit_site` in trade_relay.rs).
 */
export const BYBIT_SITES = {
  id: { name: 'Indonesia (bybit.id)', domain: 'bybit.id', web: 'www.bybit.id' },
  kz: { name: 'Kazakhstan (bybit.kz)', domain: 'bybit.kz', web: 'www.bybit.kz' },
  ge: { name: 'Georgia (bybitgeorgia.ge)', domain: 'bybitgeorgia.ge', web: 'www.bybitgeorgia.ge' },
  // Its API has hosts of its own, its pages do not.
  ae: { name: 'UAE (bybit.ae)', domain: 'bybit.ae', web: 'www.bybit.com' },
} as const;
/** One of them; none is bybit.com. */
export type BybitSite = keyof typeof BYBIT_SITES;

/** Where an account of a site's is asked for. */
export const siteHosts = (site: BybitSite): { rest: string; ws: string } => ({ rest: `https://api.${BYBIT_SITES[site].domain}`, ws: `wss://stream.${BYBIT_SITES[site].domain}` });
/** The page a key is made on. */
export const keyPage = (site: BybitSite | undefined): string => `https://${site ? BYBIT_SITES[site].web : 'www.bybit.com'}/app/user/api-management`;
