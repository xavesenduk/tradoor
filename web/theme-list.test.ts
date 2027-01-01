// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { assert, assertEquals } from 'jsr:@std/assert';
import { THEMES } from './src/lib/themes.ts';
import { themeList } from './theme-list.ts';

Deno.test('the file of themes has every theme of the terminal, with colours a page can use as they are', () => {
  const { keys, defaults, list } = themeList();
  assertEquals(list.map((t) => [t.id, t.name]), THEMES.map((t) => [t.id, t.name]));
  assertEquals(list[0]!.id, 'tradoor-dark', 'the terminal\'s own look first: a card is drawn in it');
  for (const { id, colors } of list) {
    assert(/^[a-z0-9-]+$/.test(id), id);
    const all: Record<string, string> = { ...defaults, ...colors };
    assert(Object.keys(all).every((key) => keys.includes(key)), id);
    for (const key of ['background', 'border', 'text', 'bull', 'bear', 'ui.primary', 'ui.bg', 'ui.surface', 'ui.border', 'ui.text', 'ui.bull', 'ui.bear']) assert(/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(all[key] ?? ''), `${id} ${key}`);
  }
});
