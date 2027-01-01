// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { assertEquals } from 'jsr:@std/assert';
import { forgetOldPresets, oldPresets, presetsFor, presetStyle, readDrawingPreset, withPreset } from './drawing-options.ts';
import { addPreset, MOST_PRESETS, presetsFit, presetsOf, withPresets, type Named } from './presets.ts';
import { readStudyPreset, savedDefault, startingStyles, startingValues, type StudyDefault } from './study-schema.ts';

const vwap = (name: string, n = 1): Named<StudyDefault> => ({ name, params: [n], styles: { 'vwap/line': '#ff0000' } });

Deno.test('presets stand beside the saved defaults, by indicator, and come back as saved', () => {
  const kept = withPresets({ vwap: { params: [2], styles: {} } }, 'study:vwap', [vwap('Weekly'), vwap('Session', 3)]);
  // As the server hands it back.
  const back = JSON.parse(JSON.stringify(kept));
  assertEquals(presetsOf(back, 'study:vwap', readStudyPreset), [vwap('Weekly'), vwap('Session', 3)]);
  assertEquals(presetsOf(back, 'study:ema', readStudyPreset), []);
  assertEquals(savedDefault(back, 'vwap')?.params, [2], 'the default stays');
  assertEquals(savedDefault(back, '~presets'), null, 'and the presets are no indicator’s default');
  assertEquals(presetsOf(withPresets(back, 'study:vwap', []), 'study:vwap', readStudyPreset), []);
});

Deno.test('twenty at most; a name used again replaces its own', () => {
  let list: Named<StudyDefault>[] = [];
  for (let i = 0; i < MOST_PRESETS; i += 1) list = addPreset(list, vwap(`p${i}`, i))!;
  assertEquals([list.length, list[0]!.name], [20, 'p19']);
  assertEquals(addPreset(list, vwap('one more')), null);
  const replaced = addPreset(list, vwap('p4', 99))!;
  assertEquals([replaced.length, replaced.find((p) => p.name === 'p4')!.params], [20, [99]]);
});

Deno.test('what does not read as a preset is left out, and a number that did not keep takes the default', () => {
  const raw = { '~presets': { 'study:x': [null, 4, { name: '', params: [1] }, { name: 'a' }, { name: 'b', params: [null, 7], styles: { bad: 3 } }] } };
  const [only, ...rest] = presetsOf(raw, 'study:x', readStudyPreset);
  assertEquals([only!.name, only!.styles, rest.length], ['b', {}, 0]);
  const p = { name: 'n', min: 0, max: 10, default: 5, step: 1 };
  assertEquals(startingValues({ params: [p, p] }, only!), [5, 7]);
  assertEquals(presetsOf({ '~presets': 'no' }, 'study:x', readStudyPreset), []);
  assertEquals(startingStyles({}, 'vwap', 'vwap:1', vwap('a')), { 'vwap:1/line': '#ff0000' });
});

Deno.test('presets stop before they crowd the workspace out', () => {
  const heavy = Array.from({ length: 20 }, (_, i) => ({ name: `p${i}`, style: { levels: 'x'.repeat(10_000) } }));
  assertEquals(presetsFit(withPresets({}, 'drawing:fib', heavy)), false);
  assertEquals(presetsFit(withPresets({}, 'drawing:fib', heavy.slice(0, 10))), true);
});

Deno.test('a drawing takes every setting of a preset and keeps what is its own', () => {
  const saved = presetStyle('trendline', { color: '#ff0000', extendRight: true, stats: true, hideOn: 'm', pane: 'rsi', locked: true, group: 'g', order: 3, tool: 'trendray' });
  assertEquals(saved, { color: '#ff0000', width: 1.5, extendRight: true, stats: true, hideOn: 'm' });
  const on = withPreset('trendline', { color: '#00ff00', rightArrow: true, group: 'mine', order: 1 }, { style: saved });
  assertEquals(on, { ...saved, group: 'mine', order: 1 }, 'the arrow the preset has not goes');
});

Deno.test('a long and a short share presets, never a trade or its targets', () => {
  assertEquals(presetsFor('long'), presetsFor('short'));
  const saved = presetStyle('long', { margin: 250, leverage: 20, legs: '100,50', ofTrade: 7, journal: false });
  assertEquals([saved.margin, saved.leverage, saved.sizeBy, saved.legs, saved.ofTrade, saved.journal], [250, 20, 'risk', undefined, undefined, undefined]);
  const on = withPreset('short', { legs: '90,100', journal: false }, { style: saved });
  assertEquals([on.margin, on.legs, on.journal], [250, '90,100', false]);
  assertEquals(readDrawingPreset({ style: { width: 2, legs: '1,2', deep: {} } }), { style: { width: 2 } });
});

Deno.test('styles saved in this browser before are still there, over the drawing’s own settings', () => {
  localStorage.setItem('tradoor:drawingStyles', JSON.stringify({ fib: [{ name: 'Old', style: { color: '#ff0000', extendRight: true } }], rect: [{ name: 'Box', style: { width: 2 } }] }));
  const [old] = oldPresets('fib');
  assertEquals(old, { name: 'Old', style: { color: '#ff0000' }, look: true });
  assertEquals(withPreset('fib', { extendRight: true, width: 3 }, old!), { extendRight: true, width: 3, color: '#ff0000' });
  forgetOldPresets('fib');
  assertEquals([oldPresets('fib').length, oldPresets('rect').length], [0, 1]);
  localStorage.removeItem('tradoor:drawingStyles');
});
