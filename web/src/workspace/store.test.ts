// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { assert, assertEquals } from 'jsr:@std/assert';
import { presetsOf } from '../lib/presets.ts';
import { readStudyPreset } from '../lib/study-schema.ts';
import { merge3, sameDoc } from './desktops.ts';
import { validate } from './model.ts';
import { doc, localIsOurs, resetWorkspace, saveNow, saveState, syncWithServer, update } from './store.ts';

Deno.test('a layout kept in this browser is only opened with when it is this browser’s', () => {
  assert(localIsOurs('abc123', 'abc123'), 'the copy this browser saved');
  assert(localIsOurs(null, 'abc123'), 'a copy from before the stamp existed is this browser’s own');
  assert(
    !localIsOurs('abc123', 'def456'),
    'pasting another browser’s id asks for their layout: opening with this one would save it over theirs',
  );
});

const PRESETS = { 'study:vwap': [{ name: 'Weekly', params: [1], styles: {} }] };

// Each change sets the timers that save it, which outlast the test.
Deno.test({ name: 'a reset brings the first layout back and keeps the presets', sanitizeOps: false, sanitizeResources: false }, () => {
  update((d) => {
    d.name = 'Mine';
    d.studyDefaults = { vwap: { params: [2], styles: {} }, '~presets': structuredClone(PRESETS) };
  });
  resetWorkspace();
  assert(doc.name !== 'Mine');
  assertEquals(JSON.parse(JSON.stringify(doc.studyDefaults)), { '~presets': PRESETS });
});

/** A copy as stored, with these VWAP presets: `A` or `A=2`, the name and what it is set to. */
const copy = (savedAt: number, names: string, change: object = {}) => {
  const list = names.split(' ').filter(Boolean).map((n) => ({ name: n.split('=')[0]!, params: [Number(n.split('=')[1] ?? 1)], styles: {} }));
  return validate(JSON.parse(JSON.stringify({ ...doc, savedAt, studyDefaults: list.length ? { '~presets': { 'study:vwap': list } } : {}, ...change })))!;
};
const copyOf = (d: unknown) => validate(JSON.parse(JSON.stringify(d)))!;
const names = (d: ReturnType<typeof copy>) => ((d.studyDefaults['~presets'] as Record<string, { name: string; params: number[] }[]>)?.['study:vwap'] ?? []).map((p) => (p.params[0] === 1 ? p.name : `${p.name}=${p.params[0]}`)).join(' ');

Deno.test('presets saved here stand beside what another device changed meanwhile', () => {
  const merged = merge3(copy(5, 'Weekly'), copy(9, '', { timeframes: ['1h'] }), copy(1, ''));
  assertEquals([names(merged), merged.timeframes], ['Weekly', ['1h']]);
});

Deno.test('two devices saving at once both keep theirs, and end with the same list', () => {
  const base = copy(1, 'Old');
  const server = copy(5, 'B Old');
  const a = merge3(copy(6, 'A Old'), server, base);
  assertEquals(names(a), 'B Old A');
  // The other device, with nothing new since, takes it as it is: nothing left to send, so the two do not go on correcting each other.
  assert(sameDoc(merge3(server, a, server), a));
});

Deno.test('a preset deleted or replaced on one device is so on the other', () => {
  const base = copy(1, 'A B C');
  assertEquals(names(merge3(copy(5, 'B C'), copy(9, 'A B C D'), base)), 'B C D', 'deleted here, one more there');
  assertEquals(names(merge3(copy(5, 'A=7 B C'), copy(9, 'A B'), base)), 'A=7 B', 'replaced here, another deleted there');
  assertEquals(names(merge3(copy(5, 'A=7 B C'), copy(9, 'A=8 B C'), base)), 'A=8 B C', 'replaced on both: the later');
});

Deno.test('a device opened again takes the server’s presets, and adds what it had not sent', () => {
  assertEquals(names(merge3(copy(5, 'A Gone'), copy(9, 'A New'), null, true)), 'A New', 'nothing unsent here: one deleted elsewhere stays deleted');
  assertEquals(names(merge3(copy(12, 'A Unsent'), copy(9, 'A New'), null)), 'A New Unsent', 'changed here before it could be sent: none is lost');
  assertEquals(names(merge3(copy(0, ''), copy(9, 'A New'), null)), 'A New', 'a new device');
});

Deno.test('saved defaults merge indicator by indicator, each whole', () => {
  const d = (at: number, studyDefaults: object) => copy(at, '', { studyDefaults });
  const [x, y, z] = [{ params: [1], styles: {} }, { params: [2], styles: {} }, { params: [3], styles: {} }];
  assertEquals(merge3(d(5, { ema: x, vwap: y }), d(9, { ema: x, rsi: z }), d(1, { ema: x })).studyDefaults, { ema: x, rsi: z, vwap: y });
  assertEquals(merge3(d(5, {}), d(9, { ema: x, rsi: z }), d(1, { ema: x })).studyDefaults, { rsi: z });
});

Deno.test('presets that do not read as such never stop two copies from merging', () => {
  for (const bad of [null, 'x', [], { 'study:vwap': [null, 3] }, { 'study:vwap': 'x' }]) {
    const merged = merge3(copy(5, '', { studyDefaults: { '~presets': bad } }), copy(9, 'A'), copy(1, ''));
    assertEquals(presetsOf(merged.studyDefaults, 'study:vwap', readStudyPreset).map((p) => p.name), ['A'], JSON.stringify(bad));
  }
});

// With the page's own store library (`--conditions=browser`): the server's keeps no copy in place, and missed what this is for.
Deno.test({ name: 'saved here and on another device at once, on the page itself: nothing is lost, nothing is there twice', sanitizeOps: false, sanitizeResources: false }, async () => {
  // The server, as bins/server keeps a workspace: a save on an old version is refused, with the copy it has.
  let [stored, version] = [null as string | null, 0];
  const real = globalThis.fetch;
  globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
    const answer = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
    if (!init?.method || init.method === 'GET') return stored ? answer(200, { version, doc: JSON.parse(stored) }) : answer(404, { error: 'none' });
    const sent = JSON.parse(String(init.body)) as { doc: unknown; version: number };
    if (sent.version !== version) return answer(409, { conflict: true, version, doc: JSON.parse(stored!) });
    [stored, version] = [JSON.stringify(sent.doc), version + 1];
    return answer(200, { version });
  }) as typeof fetch;
  const settled = async () => {
    saveNow();
    do await new Promise((r) => setTimeout(r, 5));
    while (saveState() !== 'saved');
  };
  const add = (d: { studyDefaults: Record<string, unknown> }, name: string) => {
    const all = (d.studyDefaults['~presets'] ??= {}) as Record<string, unknown[]>;
    all['study:vwap'] = [{ name, params: [1], styles: {} }, ...(all['study:vwap'] ?? [])];
  };
  // deno-lint-ignore no-explicit-any
  const elsewhere = (change: (d: any) => void) => {
    const d = JSON.parse(stored!);
    change(d);
    [stored, version] = [JSON.stringify(d), version + 1];
  };
  try {
    update((d) => (resetWorkspace(), (d.studyDefaults = {})));
    await syncWithServer();
    for (const n of [1, 2, 3]) {
      update((d) => add(d, `Here${n}`));
      elsewhere((d) => add(d, `There${n}`));
      await settled();
      const all = [1, 2, 3].slice(0, n).flatMap((i) => [`Here${i}`, `There${i}`]).sort();
      assertEquals(names(copyOf(doc)).split(' ').sort(), all, `on the page, ${n}`);
      assertEquals(names(copyOf(JSON.parse(stored!))), names(copyOf(doc)), `on the server, ${n}`);
    }
    // The layout too: a chart changed here after a save, another panel changed there.
    const [a, b] = Object.values(doc.panels).filter((p) => p.type === 'chart').map((p) => p.id) as [string, string];
    const studies = (id: string) => (doc.panels[id] as unknown as { studies: string }).studies;
    // deno-lint-ignore no-explicit-any
    update((d) => void ((d.panels[a] as any).studies = 'here'));
    elsewhere((d) => void (d.panels[b].studies = d.desktops[0].panels[b].studies = 'there'));
    await settled();
    assertEquals([studies(a), studies(b)], ['here', 'there']);
  } finally {
    globalThis.fetch = real;
  }
});
