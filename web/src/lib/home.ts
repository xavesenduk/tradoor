// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** Whether this is tradoor's own site, where every way to sign in and to connect an exchange is set up. A server run elsewhere says what it has before any is shown. */
export const atHome = (): boolean => globalThis.location?.hostname === 'tradoorterminal.com';
