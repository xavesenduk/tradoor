// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Settings saved under a name, up to twenty of each indicator's and of each
 * drawing tool's. They stand in the workspace's `studyDefaults` under a key no
 * indicator can have, so they go where it is synced, and a page still open from
 * before there were any hands them on untouched.
 */

export const MOST_PRESETS = 20;
export const NAME_LENGTH = 40;
/** As store.ts writes it out too, to keep them through a reset. */
export const PRESETS_KEY = '~presets';
/** All of them together: the server takes a workspace of 512 kB, its layouts included. */
const MOST_CHARS = 160_000;

export type Named<T> = T & { name: string };
type Kept = Record<string, unknown> | undefined;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const every = (kept: Kept): Record<string, unknown> => (isObj(kept?.[PRESETS_KEY]) ? (kept[PRESETS_KEY] as Record<string, unknown>) : {});

/** The ones saved for `of` (`study:vwap`, `drawing:fib`), each as `read` makes it safe; what reads as none is left out. */
export function presetsOf<T>(kept: Kept, of: string, read: (raw: Record<string, unknown>) => T | null): Named<T>[] {
  const list = every(kept)[of];
  if (!Array.isArray(list)) return [];
  return list.flatMap((raw: unknown) => {
    const value = isObj(raw) && typeof raw.name === 'string' && raw.name !== '' ? read(raw) : null;
    return value ? [{ ...value, name: (raw as { name: string }).name.slice(0, NAME_LENGTH) }] : [];
  });
}

/** The workspace's `studyDefaults` with this list for `of`. */
export function withPresets(kept: Kept, of: string, list: readonly Named<unknown>[]): Record<string, unknown> {
  const all = { ...every(kept) };
  if (list.length > 0) all[of] = list;
  else delete all[of];
  return { ...kept, [PRESETS_KEY]: all };
}

/** One more in the list, the newest first; under a name already there it takes that one's place. Null when the list is full. */
export function addPreset<T>(list: readonly Named<T>[], entry: Named<T>): Named<T>[] | null {
  if (list.some((p) => p.name === entry.name)) return list.map((p) => (p.name === entry.name ? entry : p));
  return list.length < MOST_PRESETS ? [entry, ...list] : null;
}

/** Whether these still fit in what a workspace may hold. */
export const presetsFit = (kept: Kept): boolean => JSON.stringify(every(kept)).length <= MOST_CHARS;
