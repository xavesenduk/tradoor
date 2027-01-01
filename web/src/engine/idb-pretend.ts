// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * As much of a browser's database as candle-store uses, in memory, for the
 * tests: answers come a moment later, as the real one's do, and a transaction
 * is over once nothing more is asked in it.
 */
type Key = number | string | Key[];
const order = (a: Key, b: Key): number => {
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const d = order(a[i]!, b[i]!);
      if (d) return d;
    }
    return a.length - b.length;
  }
  return typeof a === typeof b ? (a < b ? -1 : a > b ? 1 : 0) : typeof a === 'number' ? -1 : 1;
};
class Range {
  constructor(
    readonly lower: Key,
    readonly upper: Key,
  ) {}
  static bound = (a: Key, b: Key) => new Range(a, b);
}
type Asked = { onsuccess?: () => void; onerror?: () => void; result?: unknown };

/** Puts it in place of the browser's; what it gives back empties it. */
export function fakeDatabase(): () => void {
  const stores = new Map<string, { path: string | string[]; rows: { key: Key; value: Record<string, unknown> }[] }>();
  const transaction = () => {
    const tx: { oncomplete?: () => void; objectStore(name: string): unknown } = { objectStore: (name) => objectStore(stores.get(name)!) };
    let waiting = 0;
    const settle = () => setTimeout(() => waiting === 0 && tx.oncomplete?.(), 0);
    const ask = (work: () => unknown): Asked => {
      const req: Asked = {};
      waiting++;
      queueMicrotask(() => {
        req.result = work();
        req.onsuccess?.();
        waiting--;
        settle();
      });
      return req;
    };
    const objectStore = (s: NonNullable<ReturnType<typeof stores.get>>) => {
      const hits = (q?: Key | Range) => s.rows.filter((r) => q === undefined || (q instanceof Range ? order(r.key, q.lower) >= 0 && order(r.key, q.upper) <= 0 : order(r.key, q) === 0));
      return {
        get: (key: Key) => ask(() => structuredClone(hits(key)[0]?.value)),
        getAll: (q?: Key | Range) => ask(() => hits(q).map((r) => structuredClone(r.value))),
        delete: (q: Key | Range) => ask(() => void hits(q).forEach((r) => s.rows.splice(s.rows.indexOf(r), 1))),
        put: (value: Record<string, unknown>) => {
          const v = structuredClone(value);
          const key = (typeof s.path === 'string' ? v[s.path] : s.path.map((p) => v[p])) as Key;
          return ask(() => {
            const at = s.rows.findIndex((r) => order(r.key, key) >= 0);
            const there = at >= 0 && order(s.rows[at]!.key, key) === 0;
            s.rows.splice(at < 0 ? s.rows.length : at, there ? 1 : 0, { key, value: v });
          });
        },
      };
    };
    settle();
    return tx;
  };
  const db = { createObjectStore: (name: string, { keyPath }: { keyPath: string | string[] }) => void stores.set(name, { path: keyPath, rows: [] }), transaction };
  const scope = globalThis as unknown as Record<string, unknown>;
  scope.IDBKeyRange = Range;
  scope.indexedDB = {
    open: () => {
      const req: Asked & { onupgradeneeded?: (e: { oldVersion: number }) => void } = { result: db };
      setTimeout(() => {
        req.onupgradeneeded?.({ oldVersion: 0 });
        req.onsuccess?.();
      }, 0);
      return req;
    },
  };
  return () => stores.forEach((s) => (s.rows = []));
}
