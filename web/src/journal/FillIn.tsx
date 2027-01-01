// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The part of a trade that is the reader's to say, in three answers: why it was
 * taken, how it was traded, and what came of it in words. A tap each, the notes
 * as they are typed; every one is saved by itself (`words.ts`). The setups and
 * the ways are the form's and the diary's cards' too.
 */
import { createSignal, For, onCleanup, onMount, Show, untrack } from 'solid-js';
import { errorText } from '../lib/api';
import { tl, tlf } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { PLAN, strategiesOf, TAGS, tapTag, type Trade } from './model';
import { Chip } from './parts';
import { say as word } from './say';
import { STRATEGY_CARDS } from './strategies';
import type { Said, Words } from './words';

const CARDS = new Map(STRATEGY_CARDS.map((c) => [c.id, c]));
/** The setups offered, in the order of their use: read once as the journal opens, so none moves under the finger. */
export type Setups = ReturnType<typeof strategiesOf>;
export const setupsOf = (trades: Trade[]): Setups => strategiesOf(trades, STRATEGY_CARDS.map((c) => c.id));
/** A setup as its card is named; one's own as it was written. */
export const setupLabel = (s: string): string => (CARDS.has(s) ? tl(CARDS.get(s)!.label) : s);
/** Its sketch; a pencil for one's own. */
export const SetupSketch = (props: { of: string }) => <Show when={CARDS.get(props.of)} fallback={<Icon name="pencil" size={13} />}>{(c) => c().sketch()}</Show>;
/** The pause in typing after which the notes are saved. */
const PAUSE_MS = 700;

/** Every setup with its sketch, one's own first, and Other to name a new one. */
export function SetupChips(props: { value: string; setups: Setups; onPick: (setup: string) => void }) {
  /** The reader's own ones offered, the one picked among them. */
  const own = () => (props.value && !CARDS.has(props.value) && !props.setups.own.includes(props.value) ? [...props.setups.own, props.value] : props.setups.own);
  const [naming, setNaming] = createSignal(false);
  const pick = (s: string) => props.onPick(props.value === s ? '' : s);
  const name = (v: string) => {
    setNaming(false);
    if (v.trim()) props.onPick(v.trim());
  };
  return (
    <div class="jf-chips setups">
      <For each={[...own(), ...props.setups.known]}>{(s) => <SetupChip setup={s} on={props.value === s} onPick={pick} />}</For>
      <Show when={naming()} fallback={<Chip on={false} label="Other…" tip="Name a setup of your own: it is offered from then on" onClick={() => setNaming(true)}><Icon name="plus" size={14} /></Chip>}>
        <input
          class="jr-in jf-own"
          placeholder={tl('Name your setup')}
          maxLength={60}
          onBlur={(e) => name(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              // The name is given, not the form around it sent.
              e.preventDefault();
              e.currentTarget.blur();
            } else if (e.key === 'Escape') {
              e.stopPropagation();
              e.currentTarget.value = '';
              setNaming(false);
            }
          }}
          ref={(el) => queueMicrotask(() => el.focus())}
        />
      </Show>
    </div>
  );
}
export const SetupChip = (props: { setup: string; on: boolean; onPick: (setup: string) => void }) => (
  <Chip on={props.on} label={CARDS.get(props.setup)?.label ?? props.setup} tip={CARDS.has(props.setup) ? undefined : props.setup} kind={CARDS.has(props.setup) ? undefined : 'own'} onClick={() => props.onPick(props.setup)}>
    <SetupSketch of={props.setup} />
  </Chip>
);
/** How a trade was taken: by the plan, or its slips, a tap each. */
export const TagChips = (props: { value: readonly string[]; only?: readonly string[]; onPick: (tags: string[]) => void }) => (
  <For each={props.only ? TAGS.filter((t) => props.only!.includes(t.id)) : TAGS}>{(t) => <Chip on={props.value.includes(t.id)} label={t.label} tip={t.tip} kind={t.id === PLAN ? 'good' : 'slip'} onClick={() => props.onPick(tapTag(props.value, t.id))} />}</For>
);

/** One trade's: made anew for each, so nothing typed on one is ever saved on the next. */
export function FillIn(props: { trade: Trade; setups: Setups; said: Said | undefined; left: number; notes?: boolean; onSay: (id: number, words: Words) => void; onAgain: () => void; onNext: () => void }) {
  const id = props.trade.id;
  const say = (words: Words) => props.onSay(id, words);

  // What is typed stands in the box until it is left: the kept text has its ends trimmed, and may be a word behind.
  const [draft, setDraft] = createSignal<string | null>(null);
  let sent = props.trade.notes;
  let pause: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(pause);
    const text = untrack(draft);
    if (text === null || text === sent) return;
    sent = text;
    say({ notes: text });
  };
  const type = (v: string) => {
    setDraft(v);
    clearTimeout(pause);
    pause = setTimeout(flush, PAUSE_MS);
  };
  const hidden = () => document.hidden && flush();
  onMount(() => document.addEventListener('visibilitychange', hidden));
  onCleanup(() => {
    document.removeEventListener('visibilitychange', hidden);
    flush();
  });

  return (
    <section class="jf">
      <div class="jf-ask">
        <h3>{tl('What was the setup?')}</h3>
        <SetupChips value={props.trade.strategy} setups={props.setups} onPick={(strategy) => say({ strategy })} />
      </div>
      <div class="jf-ask">
        <h3>{tl('How did you trade it?')}</h3>
        <div class="jf-chips">
          <TagChips value={props.trade.tags} onPick={(tags) => say({ tags })} />
        </div>
      </div>
      <label class="jf-ask">
        <h3>{tl('Notes')}</h3>
        <textarea
          class="jr-in jf-notes"
          rows={3}
          maxLength={3000}
          placeholder={tl('What did you see, and what would you do again?')}
          value={draft() ?? props.trade.notes}
          ref={(el) => props.notes && requestAnimationFrame(() => el.focus({ preventScroll: true }))}
          onInput={(e) => type(e.currentTarget.value)}
          onBlur={() => {
            flush();
            setDraft(null);
          }}
        />
      </label>
      <footer class="jf-foot">
        <span class="jf-said" classList={{ bad: props.said?.state === 'failed' }} aria-live="polite">
          <Show when={props.said?.state === 'saved'}>
            <Icon name="check" size={12} />
          </Show>
          <span>{props.said?.state === 'saving' ? tl('Saving…') : props.said?.state === 'saved' ? word('Saved') : props.said?.state === 'failed' ? tlf('Not saved: {0}', errorText(props.said.error)) : tl('Saves by itself')}</span>
          <Show when={props.said?.state === 'failed'}>
            <button type="button" class="jx-link" onClick={() => props.onAgain()}>
              <span>{tl('Try again')}</span>
            </button>
          </Show>
        </span>
        <Show when={props.left > 0}>
          <button type="button" class="jx-go jf-next" onClick={() => props.onNext()}>
            <span>{tl('Next to fill in')}</span>
            <span class="num">{props.left}</span>
            <Icon name="chevron" size={12} />
          </button>
        </Show>
      </footer>
    </section>
  );
}
