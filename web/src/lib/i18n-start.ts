// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** The language a page starts in: apart from the words themselves (lib/i18n), so what only says something loads nothing else. */
import { LANG_CODES, LANG_KEY } from './i18n';
import { readPref } from './prefs';

/** The language picked, else the browser's own where offered, else English. */
export function startLang(): string {
  const picked = readPref(LANG_KEY);
  const asked = picked ?? navigator.languages.map((l) => l.slice(0, 2).toLowerCase()).find((l) => LANG_CODES.includes(l)) ?? 'en';
  const code = LANG_CODES.includes(asked) ? asked : 'en';
  if (code !== 'en') void import('./i18n-load').then((m) => m.useLang(code));
  return code;
}
