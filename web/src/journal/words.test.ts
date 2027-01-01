// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
import { assertEquals } from 'jsr:@std/assert';
import type { Trade } from './model.ts';
import { createWords, type Words } from './words.ts';

/** A server that answers when told to, and what it was sent. */
function server() {
  const sent: [number, Words][] = [];
  const answers: { ok: () => void; no: () => void }[] = [];
  let row = { id: 1, strategy: '', notes: '', tags: [] as string[] } as unknown as Trade;
  const states: string[] = [];
  const kept: Trade[] = [];
  const words = createWords(
    (id, w) => {
      sent.push([id, w]);
      return new Promise((resolve, reject) => answers.push({ ok: () => resolve((row = { ...row, ...w })), no: () => reject(new Error('offline')) }));
    },
    { said: (_, s) => states.push(s.state), kept: (t) => kept.push(t) },
  );
  return { words, sent, answers, states, kept, row: () => row };
}

Deno.test('taps while one is on its way go together after it, and the page never steps back', async () => {
  const s = server();
  const first = s.words.say(1, { strategy: 'Scalp' });
  void s.words.say(1, { tags: ['fomo'] });
  void s.words.say(1, { tags: ['fomo', 'size'], notes: 'late' });
  assertEquals(s.sent, [[1, { strategy: 'Scalp' }]]);
  const shown = s.words.over({ ...s.row() });
  assertEquals([shown.strategy, shown.tags, shown.notes], ['Scalp', ['fomo', 'size'], 'late'], 'all of it shown before any of it is kept');
  s.answers[0]!.ok();
  await Promise.resolve().then(() => {});
  await new Promise((r) => setTimeout(r));
  assertEquals(s.kept[0]!.tags, ['fomo', 'size'], 'the first answer does not take the later taps away');
  assertEquals(s.sent[1], [1, { tags: ['fomo', 'size'], notes: 'late' }]);
  s.answers[1]!.ok();
  await first;
  assertEquals(s.states, ['saving', 'saving', 'saved']);
  assertEquals(s.row().notes, 'late');
});

Deno.test('what could not be sent is kept, the later words over the earlier, and sent again', async () => {
  const s = server();
  const first = s.words.say(1, { notes: 'a', strategy: 'Scalp' });
  void s.words.say(1, { notes: 'ab' });
  s.answers[0]!.no();
  await first;
  assertEquals(s.states, ['saving', 'failed']);
  assertEquals(s.words.over(s.row()).notes, 'ab');
  const again = s.words.again();
  assertEquals(s.sent[1], [1, { notes: 'ab', strategy: 'Scalp' }]);
  s.answers[1]!.ok();
  await again;
  assertEquals(s.states.at(-1), 'saved');
  assertEquals(s.words.over(s.row()) === s.row(), true, 'nothing left over it');
});

Deno.test('a trade deleted is not written to again', async () => {
  const s = server();
  const first = s.words.say(1, { notes: 'a' });
  s.answers[0]!.no();
  await first;
  s.words.drop(1);
  await s.words.again();
  assertEquals(s.sent.length, 1);
});
