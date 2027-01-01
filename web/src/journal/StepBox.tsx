// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A stop or a target in parts: each a row with its price and its share, split
 * evenly until one is typed, and the last always what is left, for it closes all
 * there is. While it is one price it is one field of the form (`TradeForm.tsx`).
 */
import { For, Index, Show } from 'solid-js';
import { tl, tlf } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { say } from './say';
import { MAX_LEGS } from './legs';
import { ShareSlider } from './parts';
import { sharesOf, sizeIn, slid, split, SPLITS, step, type Step } from './steps';

export interface StepHint {
  text: string;
  tone?: string;
}

/** One more of them: shares that already come to all of it start over even, or the new one would be left nothing. */
export function withOneMore(steps: readonly Step[]): Step[] {
  const full = steps.reduce((sum, s) => sum + (s.size.trim() === '' ? 0 : sizeIn(s)), 0) >= 99.99;
  return [...(full ? steps.map((s) => ({ ...s, size: '' })) : steps), step()];
}
/** One taken out; the last one left is all of it again. */
export function without(steps: readonly Step[], i: number): Step[] {
  const left = steps.filter((_, j) => j !== i);
  return left.length === 1 ? [{ ...left[0]!, size: '' }] : left;
}
/** A step's share as its box shows it while blank. */
export const pctOf = (steps: readonly Step[], i: number): string => String(Number((sharesOf(steps)[i] ?? 0).toFixed(1)));

/** The splits worth a tap for as many steps as there are. */
export const Splits = (props: { steps: Step[]; onSteps: (steps: Step[]) => void }) => {
  const on = (parts: readonly number[]) => parts.every((p, i) => Math.abs((sharesOf(props.steps)[i] ?? 0) - p) < 0.7);
  return (
    <Show when={SPLITS[props.steps.length]}>
      {(list) => (
        <span class="sb-splits num" role="group" aria-label={tl('Split it')}>
          <For each={list()}>
            {(parts) => (
              <button type="button" classList={{ on: on(parts) }} aria-pressed={on(parts)} data-tip={tlf('Split it {0}', parts.map((p) => `${p}%`).join(', '))} onClick={() => props.onSteps(split(props.steps, parts))}>
                <span>{parts.join('/')}</span>
              </button>
            )}
          </For>
        </span>
      )}
    </Show>
  );
};

export function StepBox(props: { title: string; tip: string; steps: Step[]; onSteps: (steps: Step[]) => void; tone: 'bull' | 'bear'; hint: (i: number) => StepHint | undefined }) {
  let box: HTMLElement | undefined;
  const set = (i: number, change: Partial<Step>) => props.onSteps(props.steps.map((s, j) => (j === i ? { ...s, ...change } : s)));
  const add = () => {
    props.onSteps(withOneMore(props.steps));
    queueMicrotask(() => box?.querySelector<HTMLInputElement>('.sb-row:last-of-type .sb-price')?.focus());
  };
  return (
    <section class={`sb ${props.tone}`} ref={box}>
      <header class="sb-head">
        <h3>{say(props.title)}</h3>
        <span class="grow" />
        <Splits steps={props.steps} onSteps={props.onSteps} />
        <Show when={props.steps.length < MAX_LEGS}>
          <button type="button" class="sb-more" data-tip={props.tip} onClick={add}>
            <Icon name="plus" size={10} />
            <span>{tl('Partial')}</span>
          </button>
        </Show>
      </header>
      {/* By place, not by item: each row keeps its fields, and the focus, as it is typed in. */}
      <Index each={props.steps}>
        {(row, i) => (
          <div class="sb-row">
            <span class="sb-n num">{i + 1}</span>
            <input
              class="jr-in num sb-price"
              inputmode="decimal"
              autocomplete="off"
              aria-label={tlf('{0} {1}: price', say(props.title), i + 1)}
              placeholder={tl('Price')}
              value={row().price}
              onInput={(e) => set(i, { price: e.currentTarget.value })}
              onFocus={(e) => e.currentTarget.select()}
            />
            <Show
              when={i < props.steps.length - 1}
              fallback={
                <span class="sb-rest num" data-tip="What the others leave: this one closes all there is">
                  <span>
                    {tl('rest')} {pctOf(props.steps, i)}%
                  </span>
                </span>
              }
            >
              <ShareSlider pct={sharesOf(props.steps)[i] ?? 0} label={tlf('{0} {1}: share in per cent', say(props.title), i + 1)} onPct={(v) => props.onSteps(slid(props.steps, i, v))} />
              <span class="sb-size pct">
                <input
                  class="jr-in num"
                  inputmode="decimal"
                  autocomplete="off"
                  aria-label={tlf('{0} {1}: share in per cent', say(props.title), i + 1)}
                  placeholder={pctOf(props.steps, i)}
                  value={row().size}
                  onInput={(e) => set(i, { size: e.currentTarget.value })}
                  onFocus={(e) => e.currentTarget.select()}
                />
              </span>
            </Show>
            <Show when={props.hint(i)}>{(h) => <span class={`sb-hint num ${h().tone || 'dim'}`}>{h().text}</span>}</Show>
            <button type="button" class="iconbtn sb-x" aria-label={tlf('Take out {0} {1}', say(props.title), i + 1)} onClick={() => props.onSteps(without(props.steps, i))}>
              <Icon name="close" size={11} />
            </button>
          </div>
        )}
      </Index>
    </section>
  );
}
