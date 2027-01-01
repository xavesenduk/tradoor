// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Script alerts weighed in the page: a Frost Script's `alert(…)` calls, run by
 * the formula module (crates/frost-script-wasm) here in the page, loaded only
 * for a reader with a script alert or the alert form's Script mode open. The
 * bars are the chart worker's (`marketBars`), as a rule's are (lib/rule-check).
 *
 * A rule that reads the lines of a script (`fx-k3j9a2:14/p0`, lib/rule-check)
 * has the script run here too, over the rule's own bars.
 *
 * Each alert draws a mark of its own; the bars its marks hit are where it would
 * have fired, and what its alerts said is read for the newest bar alone.
 */
import { call } from '../engine/client';
import { formulaReady, runFormula, type FormulaBars } from '../engine/formula';
import type { RuleScript } from './api';
import type { RuleCheck } from './rule-check';
import { scriptIds } from './rule-text';
import { decimalsOf, lineNumbers, readAlerts, readLines, whyNot } from './script-read';

export interface ScriptCheck extends Omit<RuleCheck, 'text' | 'title'> {
  /** What its alerts that held on the newest bar said, a line each; null where none held. */
  said: string | null;
}

/** A script over a market's last closed bars. Thrown: why it does not run, or has no alert. */
export async function checkScript(source: string, inputs: readonly number[], market: string, timeframe: string, bars = 1000): Promise<ScriptCheck> {
  const [x, k] = await Promise.all([formulaReady(), call('marketBars', { market, timeframe, bars })]);
  const n = k.time.length;
  const r = runFormula(x, source, inputs, k, decimalsOf(n ? k.close[n - 1]! : 1));
  if ('error' in r) throw new Error(r.error);
  const read = readAlerts(r.meta, r.values, n);
  if (read.alerts === 0) throw new Error('This script has no alert(condition, "Text") to be told of.');
  if (r.meta.split('\n').some((row) => row.startsWith('want\t'))) throw new Error('An alert’s script reads its own market alone.');
  const fired = [...read.hits].sort((a, b) => a - b).map((i) => k.time[i]!);
  const newest = n - 1;
  return {
    fired,
    said: read.hits.has(newest) ? read.said.filter((s) => s).join('\n') : null,
    closed: n ? k.time[newest]! : null,
    close: n ? k.close[newest]! : null,
    barMs: k.barMs,
    bars: n,
    from: n ? k.time[0]! : null,
  };
}

/**
 * The lines of each script `rule` reads, over the bars it is weighed on, as the rules
 * module takes them. Thrown: which script does not run, and why.
 */
export async function runScripts(rule: string, scripts: readonly RuleScript[], k: FormulaBars): Promise<Float64Array> {
  const x = await formulaReady();
  const n = k.time.length;
  const drawn = [];
  for (const id of scriptIds(rule)) {
    const [kind, ...settings] = id.split(':');
    const s = scripts.find((s) => s.id === kind);
    if (!s) throw new Error('A script this rule reads is gone: deleted, made private or removed.');
    const r = runFormula(x, s.source, settings.map(Number), k, decimalsOf(n ? k.close[n - 1]! : 1));
    if ('error' in r) throw new Error(`${s.name}: ${whyNot(r.error)}`);
    if (r.meta.split('\n').some((row) => row.startsWith('want\t'))) throw new Error(`${s.name}: an alert’s script reads its own market alone.`);
    drawn.push(readLines(r.meta, r.values, n));
  }
  return lineNumbers(drawn, n);
}
