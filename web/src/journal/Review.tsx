// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The weekly review: the week's figures and what slipped in it, then what went
 * right, what did not and the one thing to do about it. The rest of rsalianto's
 * nine questions wait under a fold. Answers are saved as they are typed.
 */
import { createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack } from 'solid-js';
import { errorText } from '../lib/api';
import { tl, tlf } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { byTag, inWeek, journalApi, lastWeeks, money, PLAN, QUESTIONS, stats, tagLabel, weekOf, type AnswerKey, type Review as Answers, type Trade } from './model';
import { dayOf } from './clock';
import { tone } from './parts';
import { dateText, say } from './say';

/** Asked first: what was done right, where it went wrong, and the one thing for Monday. */
const FIRST: readonly AnswerKey[] = ['q2', 'q3', 'q9'];
const FIRSTS = FIRST.map((id) => QUESTIONS.find((q) => q.id === id)!);
const MORE = QUESTIONS.filter((q) => !FIRST.includes(q.id));
const PAUSE_MS = 900;

/** `22 Dec` of `2026-12-22`. */
const short = (day: string): string => dateText('short', dayOf(day));

export function Review(props: { trades: Trade[]; left: number; onFill: () => void }) {
  const weeks = lastWeeks(12).reverse();
  const [week, setWeek] = createSignal(weekOf(Date.now()).key);
  const [reviews, setReviews] = createSignal(new Map<string, Answers['answers']>());
  const [read, setRead] = createSignal(false);
  const [state, setState] = createSignal<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = createSignal<string | null>(null);
  /** Weeks typed in since they were last sent. */
  const unsent = new Set<string>();
  let pause: ReturnType<typeof setTimeout> | undefined;

  const save = async () => {
    clearTimeout(pause);
    const keys = [...unsent];
    if (keys.length === 0) return;
    unsent.clear();
    setState('saving');
    setError(null);
    for (const key of keys) {
      try {
        await journalApi.saveReview(key, untrack(reviews).get(key) ?? {});
      } catch (e) {
        unsent.add(key);
        setError(errorText(e));
      }
    }
    setState(unsent.size > 0 ? 'idle' : 'saved');
  };
  const load = () =>
    journalApi
      .reviews()
      .then((list) => {
        setReviews(new Map(list.map((r) => [r.week, r.answers])));
        setRead(true);
        setError(null);
      })
      .catch((e) => setError(errorText(e)));
  onMount(() => void load());
  onCleanup(() => void save());

  const type = (id: AnswerKey, v: string) => {
    setReviews((m) => new Map(m).set(week(), { ...m.get(week()), [id]: v }));
    unsent.add(week());
    setState('idle');
    clearTimeout(pause);
    pause = setTimeout(() => void save(), PAUSE_MS);
  };
  const pick = (key: string) => {
    void save();
    setWeek(key);
    setState('idle');
  };
  const answered = (key: string) => Object.values(reviews().get(key) ?? {}).some((v) => v.trim() !== '');
  const current = () => weeks.find((w) => w.key === week()) ?? weeks[0]!;
  const list = createMemo(() => inWeek(props.trades, current()));
  const s = createMemo(() => stats(list()));
  const slips = createMemo(() => byTag(list()).slips);
  const plan = createMemo(() => list().filter((t) => t.tags.includes(PLAN)).length);
  /** The rest of the questions open where a week answered some; not while one is being typed. */
  const more = createMemo(on([week, read], () => MORE.some((q) => reviews().get(week())?.[q.id]?.trim())));
  const ask = (q: (typeof QUESTIONS)[number]) => (
    <label class="jr-q">
      <span>{tl(q.question)}</span>
      <span class="dim">{tl(q.prompt)}</span>
      <textarea class="jr-in" rows={2} maxLength={3000} disabled={!read()} value={reviews().get(week())?.[q.id] ?? ''} onInput={(e) => type(q.id, e.currentTarget.value)} onBlur={() => void save()} />
    </label>
  );
  return (
    <div class="jr-review">
      <nav class="jr-weeks" aria-label={tl('Weeks')}>
        <For each={weeks}>
          {(w, i) => (
            <button classList={{ cur: w.key === week() }} onClick={() => pick(w.key)}>
              <span class="grow">{i() === 0 ? tl('This week') : i() === 1 ? tl('Last week') : `${short(w.start)} – ${short(w.end)}`}</span>
              <Show when={answered(w.key)}>
                <span class="bull" role="img" aria-label={tl('reviewed')}>
                  <Icon name="check" size={12} />
                </span>
              </Show>
            </button>
          )}
        </For>
      </nav>
      <div class="jr-review-body">
        <header class="jr-review-head">
          <h2>
            {short(current().start)} – {short(current().end)}
          </h2>
          <span class="jf-said" classList={{ bad: error() !== null }} aria-live="polite">
            <Show when={state() === 'saved'}>
              <Icon name="check" size={12} />
            </Show>
            <span>{error() ?? (state() === 'saving' ? tl('Saving…') : state() === 'saved' ? say('Saved') : tl('Saves by itself'))}</span>
            <Show when={error()}>
              <button class="jx-link" onClick={() => void (read() ? save() : load())}>
                <span>{tl('Try again')}</span>
              </button>
            </Show>
          </span>
        </header>
        <Show when={s().closed > 0} fallback={<p class="jr-quiet dim">{tl('Nothing closed this week.')}</p>}>
          <div class="jt-sum num">
            <dl>
              <div>
                <dt>{tl('Net P&L')}</dt>
                <dd class={tone(s().totalPnl)}>{money(s().totalPnl)}</dd>
              </div>
              <div>
                <dt>{tl('Trades')}</dt>
                <dd>{s().closed}</dd>
              </div>
              <div>
                <dt>{tl('Win rate')}</dt>
                <dd>{s().winRate.toFixed(0)}%</dd>
              </div>
              <div>
                <dt>{tl('By the plan')}</dt>
                <dd>{plan()}</dd>
              </div>
            </dl>
          </div>
          <Show when={slips().length > 0 || props.left > 0}>
            <p class="jr-slips">
              <For each={slips()}>
                {(g) => (
                  <span class="jh-tag slip">
                    <span>{tl(tagLabel(g.key))} ×{g.trades} {money(g.pnl)}</span>
                  </span>
                )}
              </For>
              <Show when={props.left > 0}>
                <button class="jx-link" onClick={() => props.onFill()}>
                  <span>{tlf('{0} to fill in', props.left)}</span>
                </button>
              </Show>
            </p>
          </Show>
        </Show>
        <For each={FIRSTS}>{ask}</For>
        <details class="jp-fold" open={more()}>
          <summary>
            <Icon name="chevron" size={12} />
            <span>{tlf('{0} more questions', MORE.length)}</span>
          </summary>
          <For each={MORE}>{ask}</For>
        </details>
      </div>
    </div>
  );
}
