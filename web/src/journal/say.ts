// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** The journal's words and dates in the page's language, where the plain catalog would say something else. */
import { tl, tlx } from '../lib/i18n';
import type { Wall } from './clock';

/** What means another thing elsewhere in the terminal: `Open` is a price there, `Market` and `When` an order, `Stop` a button; `Take profit` and `Break-even` are said the short way, for a small box. Kept in the catalog as `trade|Open`. */
const OWN: ReadonlySet<string> = new Set(['Open', 'Closed', 'Held', 'Market', 'Change', 'Saved', 'Take profit', 'Break-even', 'When', 'Stop', 'Target']);
export const say = (s: string): string => (OWN.has(s) ? tlx('trade', s) : tl(s));

const FORMS = {
  /** `28 Dec` */
  short: { day: 'numeric', month: 'short' },
  /** `Monday 28 December` */
  day: { weekday: 'long', day: 'numeric', month: 'long' },
  /** `Sunday, 28 December 2025` */
  full: { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' },
  /** `December 2026` */
  month: { month: 'long', year: 'numeric' },
  /** `Monday` */
  weekday: { weekday: 'long' },
  /** `December` */
  alone: { month: 'long' },
  /** `Dec`; `Sep`, where British English has four letters for it. */
  brief: { month: 'short' },
} as const;
const made = new Map<string, Intl.DateTimeFormat>();

/** A date as the page's language writes it: its order, its months. After other words (`led` false) it has no capital the language does not give it. */
export function dateText(form: keyof typeof FORMS, day: Wall, led = true): string {
  // Read, so that what shows a date changes with the language; the page's `lang` is set before its words are.
  tl('Today');
  const lang = document.documentElement.lang || 'en';
  const key = `${lang} ${form}`;
  let f = made.get(key);
  // Thai counts years from another start unless told, and a trade's time says 2026 beside it.
  if (!f) made.set(key, (f = new Intl.DateTimeFormat(lang === 'en' ? (form === 'brief' ? 'en-US' : 'en-GB') : `${lang}-u-ca-gregory-nu-latn`, { ...FORMS[form], timeZone: 'UTC' })));
  let text = f.format(day);
  // `28 dez` for `28 de dez.`: short is for narrow places. Thai's own dots stay.
  if ((form === 'short' || form === 'brief') && !lang.startsWith('th')) text = text.replace(' de ', ' ').replace(/\.$/, '');
  // `28/12` for `28 thg 12`, as a short date is written there.
  if (form === 'short' && lang.startsWith('vi')) text = text.replace(' thg ', '/');
  // `Segunda, 28 de dezembro`, as it is said: the day's full name takes a phone's whole line.
  if ((form === 'day' || form === 'weekday') && lang.startsWith('pt')) text = text.replace('-feira', '');
  return led ? text[0]!.toLocaleUpperCase(lang) + text.slice(1) : text;
}
