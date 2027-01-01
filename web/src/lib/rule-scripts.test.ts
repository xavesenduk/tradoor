// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A rule on the lines of two scripts, as the page weighs it: the scripts run in
 * the Frost Script module, their lines read off its answer (script-read) and
 * given to the rules module (crates/rules-wasm `rl_check`). On the modules
 * themselves, which import nothing.
 */
/// <reference lib="deno.ns" />
import { assertEquals } from 'jsr:@std/assert@1';
import type { StudyMeta } from '../engine/protocol.ts';
import { readRuleText, scriptIds, scriptKinds, sourceLabel, studySources, writeRule } from './rule-text.ts';
import { lineNumbers, readLines, whyNot, type ScriptLine } from './script-read.ts';

interface Fx {
  memory: WebAssembly.Memory;
  fx_alloc(len: number): number;
  fx_run(src: number, srcLen: number, inputs: number, inputsLen: number, bars: number, n: number, decimals: number, names: number, namesLen: number, others: number): number;
  fx_text_ptr(): number;
  fx_text_len(): number;
  fx_values_ptr(): number;
  fx_values_len(): number;
}
interface Rl {
  memory: WebAssembly.Memory;
  rl_alloc(len: number): number;
  rl_check(rule: number, ruleLen: number, bars: number, n: number, lines: number, len: number): number;
  rl_fired(): number;
  rl_text(which: number): number;
  rl_text_len(which: number): number;
}
const load = async <T>(path: string): Promise<T> => (await WebAssembly.instantiate(await Deno.readFile(new URL(path, import.meta.url)), {})).instance.exports as unknown as T;
const fx = await load<Fx>('../wasm/frost-script/frost-script.wasm');
const rl = await load<Rl>('../wasm/rules/rules.wasm');

/** Bytes or numbers written where the module gives room, read by it right after. */
function put(m: { memory: WebAssembly.Memory }, alloc: (len: number) => number, data: Uint8Array | Float64Array): number {
  const at = alloc(data.byteLength);
  new Uint8Array(m.memory.buffer, at, data.byteLength).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  return at;
}
const utf8 = (s: string) => new TextEncoder().encode(s);
const said = (m: { memory: WebAssembly.Memory }, ptr: number, len: number) => new TextDecoder().decode(new Uint8Array(m.memory.buffer, ptr, len));

const closes = Array.from({ length: 300 }, (_, i) => 100 + 10 * Math.sin(i / 9) + 4 * Math.sin(i / 2.3));
const n = closes.length;
const bars = new Float64Array([...closes.map((_, i) => i * 900_000), ...closes, ...closes.map((c) => c + 1), ...closes.map((c) => c - 1), ...closes, ...closes.map(() => 5), ...closes.map(() => -1)]);

function run(source: string, inputs: number[]): ScriptLine[] {
  const src = utf8(source);
  const ok = fx.fx_run(put(fx, fx.fx_alloc, src), src.length, put(fx, fx.fx_alloc, new Float64Array(inputs)), inputs.length, put(fx, fx.fx_alloc, bars), n, 2, fx.fx_alloc(0), 0, fx.fx_alloc(0));
  const meta = said(fx, fx.fx_text_ptr(), fx.fx_text_len());
  assertEquals(ok, 1, meta);
  return readLines(meta, new Float64Array(fx.memory.buffer, fx.fx_values_ptr(), fx.fx_values_len()).slice(), n);
}

function check(rule: string, sources: Record<string, string>): { fired: number[]; why: string } {
  const lines = lineNumbers(scriptIds(rule).map((id) => {
    const [kind, ...settings] = id.split(':');
    return run(sources[kind!]!, settings.map(Number));
  }), n);
  const text = utf8(rule);
  const count = rl.rl_check(put(rl, rl.rl_alloc, text), text.length, put(rl, rl.rl_alloc, bars), n, put(rl, rl.rl_alloc, lines), lines.length);
  return { fired: count < 0 ? [] : [...new Float64Array(rl.memory.buffer, rl.rl_fired(), count)].map((t) => t / 900_000), why: said(rl, rl.rl_text(2), rl.rl_text_len(2)) };
}

const STRENGTH = `input len = 14 min 1 max 500 "Length"
input level = 20 min 0 max 100 "Level"
pane own
s = rsi(close, len)
barcolor(s > 50 ? green : red)
plot(s, "Strength", s > 50 ? green : red, 2)
plot(sma(s, 5), "Average", alpha(teal, 0.8), 1)
hline(level, "Level", gray, 1, dotted)
mark(crossover(s, level), "B", below, green)
table("top right")
if islast { cell(0, 0, "Now", white, navy) }
alert(crossover(s, level), "Up")`;
const BANDS = `input len = 20
r = sma(close, len)
candles(open, high, low, r)
plot(r, "Middle")
plot(r, "Ahead", offset = 3)`;

Deno.test('a rule on two scripts’ lines fires where their lines say', () => {
  const sources = { 'fx-443k': STRENGTH, 'fx-9zq2': BANDS };
  const [strength, average, level] = run(STRENGTH, [14, 45]).map((l) => l.values) as [Float64Array, Float64Array, Float64Array];
  assertEquals(run(STRENGTH, [14, 45]).length, 3, 'its colours a bar are no lines');
  assertEquals(level[200], 45, 'a level is a line too, at its setting');
  const over = (i: number, a: Float64Array, b: Float64Array) => i > 0 && a[i - 1]! <= b[i - 1]! && a[i]! > b[i]!;
  const crossed = check('fx-443k:14:45/p0 crossing_up fx-443k:14:45/p2', sources).fired;
  assertEquals(crossed, closes.flatMap((_, i) => (over(i, strength, level) ? [i] : [])));
  assertEquals(crossed.length > 3, true, 'the bars should cross it');

  const middle = run(BANDS, [20]);
  assertEquals(middle.map((l) => l.offset), [0, 3, 0], 'two plots, one moved, and the candles’ close');
  assertEquals([...middle[2]!.values.slice(30)], [...middle[0]!.values.slice(30)]);
  const both = check('fx-443k:14:45/p1 greater 50 & close greater fx-9zq2:20/p1', sources).fired;
  assertEquals(both, closes.flatMap((c, i) => (average[i]! > 50 && i >= 3 && c > middle[0]!.values[i - 3]! ? [i] : [])), 'the moved line is read where it is drawn');
  assertEquals(both.length > 0, true);
  assertEquals(check('fx-443k:14:45/p7 less 3', sources).why, 'the study has no such line: fx-443k:14:45/p7');
});

Deno.test('a script’s lines are offered, named and read back', () => {
  const line = (id: string, key: string, label: string) => ({ id: `${id}:${key}`, label, color: '#fff', width: 1 });
  const id = 'fx-443k:14:45';
  const meta: StudyMeta = { id, label: 'Strength 14 45', group: 'fx0', hidden: false, stats: [], lines: [line(id, 'p0', 'Strength'), line(id, 'p1', ' ')] };
  assertEquals(studySources([meta]).map((s) => [s.value, s.label]), [[`${id}/p0`, 'Strength 14 45 · Strength'], [`${id}/p1`, 'Strength 14 45 · Line 2']]);
  const rule = `close entering ${id}/p0..fx-tradoor.obv:-1:0.5/p1 & ${id}/p1 less 3 & fx-443k:9/p0 less rsi:14/rsi`;
  assertEquals(scriptIds(rule), [id, 'fx-tradoor.obv:-1:0.5', 'fx-443k:9']);
  assertEquals(scriptKinds(rule), ['fx-443k', 'fx-tradoor.obv']);
  assertEquals(scriptIds('rsi:14/rsi less 30'), []);
  const read = readRuleText(rule)!;
  assertEquals(writeRule(read.rows, read.any), rule);
  const kept = [{ id: 'fx-443k', name: 'Strength', source: '', lines: ['Strength', ''] }, { id: 'fx-one', name: 'One', source: '', lines: ['Only'] }];
  assertEquals([sourceLabel(`${id}/p0`, kept), sourceLabel(`${id}/p1`, kept), sourceLabel('fx-one/p0', kept), sourceLabel('fx-gone/p0', kept)], ['Strength · Strength', 'Strength · p1', 'One', 'fx-gone/p0']);
  assertEquals([whyNot('error\t3\t12\tno such name\n'), whyNot('error\t0\t0\ttook too long'), whyNot('odd')], ['line 3: no such name', 'took too long', 'odd']);
});
