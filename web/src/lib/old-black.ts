// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Whether a stored theme is on pure black, as Cobalt Night and Bybit were before they were
 * lifted off it: such a workspace is moved once (lib/black-moves, fetched only then). Small on
 * purpose: it is checked at start.
 */
export const NIGHT_KEPT = 'cobaltNight';

export const onOldBlack = (theme: Record<string, string> | undefined): boolean => !!theme && !theme[NIGHT_KEPT] && theme.background === '#000000';
