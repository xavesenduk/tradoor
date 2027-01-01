// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The page in the language picked. `tl('English')` gives that language's
 * words for it, or the English where the language has none yet: English is
 * the source, written in place, and costs nothing. Another language's words
 * load only when it is picked (i18n/<code>.json by lib/i18n-load, one file
 * each), and everything drawn with tl() changes with them. Tooltips and
 * toasts are translated where they are shown (lib/tooltip, lib/toasts).
 */
import { createSignal } from 'solid-js';

const [words, setWords] = createSignal<Record<string, string>>({});
export { setWords };

/** Left out (an optional label) stays left out. */
export const tl = <S extends string | undefined>(s: S): S => ((s && words()[s]) || s) as S;

/** An English word that means different things in different places: its catalog key is `context|word`. */
export const tlx = (context: string, s: string): string => words()[`${context}|${s}`] || s;

/** A sentence with values in it, written {0}, {1}… in the catalog: translated, then filled in. */
export const tlf = (s: string, ...v: unknown[]): string => tl(s).replace(/\{(\d+)\}/g, (_, i: string) => String(v[+i] ?? ''));

/** Every language offered, English first: the rest have a catalog each. */
export const LANG_CODES = 'en es fr ko zh ja th ms id vi tr pt ru'.split(' ');
export const LANG_KEY = 'lang';
