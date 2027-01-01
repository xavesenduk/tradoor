// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * What is said of a trade — its strategy, tags and notes — saved as it is said,
 * with no Save to press: shown at once, sent one after another for each trade,
 * and kept here until the server has it, a lost connection or not.
 */
import type { Trade } from './model';

export type Words = Partial<Pick<Trade, 'strategy' | 'notes' | 'tags'>>;
export type Said = { state: 'saving' | 'saved' } | { state: 'failed'; error: unknown };

export function createWords(send: (id: number, words: Words) => Promise<Trade>, on: { said: (id: number, said: Said) => void; kept: (t: Trade) => void }) {
  const waiting = new Map<number, Words>();
  const sending = new Map<number, Words>();
  /** A trade with what has not reached the server yet over it. */
  const over = (t: Trade): Trade => (waiting.has(t.id) || sending.has(t.id) ? { ...t, ...sending.get(t.id), ...waiting.get(t.id) } : t);
  const run = async (id: number): Promise<void> => {
    const words = waiting.get(id);
    if (!words || sending.has(id)) return;
    waiting.delete(id);
    sending.set(id, words);
    on.said(id, { state: 'saving' });
    try {
      const t = await send(id, words);
      sending.delete(id);
      on.kept(over(t));
      if (waiting.has(id)) return run(id);
      on.said(id, { state: 'saved' });
    } catch (error) {
      sending.delete(id);
      // Said again since: the later words stand.
      waiting.set(id, { ...words, ...waiting.get(id) });
      on.said(id, { state: 'failed', error });
    }
  };
  return {
    say(id: number, words: Words): Promise<void> {
      waiting.set(id, { ...waiting.get(id), ...words });
      return run(id);
    },
    /** Whatever could not be sent, tried again. */
    again: (): Promise<void[]> => Promise.all([...waiting.keys()].map(run)),
    /** A trade deleted has nothing more to say. */
    drop: (id: number): void => void waiting.delete(id),
    over,
  };
}
