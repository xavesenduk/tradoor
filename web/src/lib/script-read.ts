// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A Frost Script run's alerts read from its text and numbers (crates/frost-script-wasm):
 * the bars each alert's mark hit, and what its alerts said on the newest bar.
 * And the lines it draws, for a rule that reads them. Pure, for lib/script-check.
 */

import { mostDecimals } from './format';

/** How many decimals a price near `close` is written with: as the server guesses it (rule_watch decimals_of). */
export function decimalsOf(close: number): number {
  const c = Math.abs(close);
  return c >= 1000 ? 2 : c >= 10 ? 3 : c >= 1 ? 4 : c >= 0.01 ? 6 : Math.max(8, mostDecimals(c) - 4);
}

/** One line a script draws: a value a bar, and the bars the chart moves it by. */
export interface ScriptLine {
  offset: number;
  values: Float64Array;
}

/**
 * The lines a script draws, in the order the chart keys them (`p0`, `p1`…), from a
 * run's text and numbers: its plots, then its candles' close. Each with a value a bar,
 * NaN where it has none, and the bars the chart moves it by.
 */
export function readLines(meta: string, values: Float64Array, n: number): ScriptLine[] {
  const lines: ScriptLine[] = [];
  let at = 0;
  // Plots come first, their candles next (crates/frost-script-wasm `drawing`).
  for (const row of meta.split('\n')) {
    const f = row.split('\t');
    if (f[0] === 'plot') {
      lines.push({ offset: Number(f[5]) || 0, values: values.subarray(at, at + n) });
      at += n * (f[6] === '1' ? 2 : 1);
    } else if (f[0] === 'candles') {
      lines.push({ offset: 0, values: values.subarray(at + 3 * n, at + 4 * n) });
      break;
    }
  }
  return lines;
}

/**
 * Scripts' lines as the rules module takes them (crates/rules-wasm `rl_check`), in the order the
 * rule names the scripts: how many a script draws, then for each its offset and its values.
 */
export function lineNumbers(scripts: readonly ScriptLine[][], n: number): Float64Array {
  const out = new Float64Array(scripts.reduce((size, lines) => size + 1 + lines.length * (n + 1), 0));
  let at = 0;
  for (const lines of scripts) {
    out[at++] = lines.length;
    for (const l of lines) {
      out[at] = l.offset;
      out.set(l.values, at + 1);
      at += n + 1;
    }
  }
  return out;
}

/** Why a script did not run, from the line the module writes: `error`, line, column, message. */
export function whyNot(error: string): string {
  const [, line, , message] = error.trim().split('\t');
  return message ? (Number(line) > 0 ? `line ${line}: ${message}` : message) : error;
}

/**
 * The bars an alert's marks hit, and what its alerts said on the newest bar, from
 * a run's text and numbers: each part takes its share of the numbers in order
 * (crates/frost-script-wasm), so the marks are found by walking them.
 */
export function readAlerts(meta: string, values: Float64Array, n: number): { hits: Set<number>; said: string[]; alerts: number } {
  const marks: Float64Array[] = [];
  const hits = new Set<number>();
  const said: string[] = [];
  let at = 0;
  let alerts = 0;
  for (const row of meta.split('\n')) {
    const f = row.split('\t');
    switch (f[0]) {
      case 'plot':
        at += n * (f[6] === '1' ? 2 : 1);
        break;
      case 'candles':
        at += n * (4 + [f[2], f[3], f[4]].filter((x) => x === '1').length);
        break;
      case 'mark':
        marks.push(values.subarray(at, at + n));
        at += n;
        break;
      case 'bg':
      case 'bars':
        at += n;
        break;
      case 'line':
      case 'box':
        at += 4;
        break;
      case 'label':
        at += 2;
        break;
      case 'drawing':
        at += 2 * Number(f[2]);
        break;
      case 'alert': {
        alerts += 1;
        const m = marks[Number(f[1])];
        if (m) m.forEach((v, i) => v !== 0 && hits.add(i));
        if (f[2] === '1' && f[3]?.trim()) said.push(f[3].trim());
        else if (f[2] === '1') said.push('');
        break;
      }
    }
  }
  return { hits, said, alerts };
}
