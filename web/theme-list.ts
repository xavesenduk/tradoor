// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The terminal's themes as a file of their own, `/themes.json`, written at each
 * build from `src/lib/themes.ts`. Pages on this site that are not built here, as
 * the channel's cards, colour themselves by it: a theme added to the terminal is
 * theirs with the same release.
 */
import type { Plugin } from 'vite';
import { CHART_THEME, UI_THEME } from './src/lib/theme.ts';
import { THEMES } from './src/lib/themes.ts';

export interface ThemeList {
  /** The colours and candle settings told; one a theme does not set is in `defaults`, or is mixed from the rest. */
  keys: string[];
  defaults: Record<string, string>;
  /** In the terminal's order, its own look first. */
  list: { id: string; name: string; colors: Record<string, string> }[];
}

const CHART = ['background', 'border', 'text', 'bull', 'bear'];
const CANDLES = ['candleBody', 'candleBorder', 'candleWick', 'borderUp', 'borderDown', 'wickUp', 'wickDown', 'lastUp', 'lastDown'];

export function themeList(): ThemeList {
  const page = UI_THEME.map((t) => t.name).filter((name) => name !== 'ui.warn');
  const keys = [...CHART, ...page, 'ui.muted', ...CANDLES];
  return {
    keys,
    defaults: { ...Object.fromEntries([...CHART_THEME, ...UI_THEME].filter((t) => keys.includes(t.name)).map((t) => [t.name, t.value])), candleBody: '1', candleBorder: '0', candleWick: '1' },
    list: THEMES.map((t) => ({ id: t.id, name: t.name, colors: Object.fromEntries(Object.entries(t.colors).filter(([key]) => keys.includes(key))) })),
  };
}

export function themesFile(): Plugin {
  return {
    name: 'tradoor-themes-file',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'themes.json', source: JSON.stringify(themeList()) });
    },
  };
}
