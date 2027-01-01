// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Trades picked in the diary to be deleted together: the bar over the list
 * while they are picked, and what is asked before they go, since a trade
 * deleted is gone for good.
 */
import { createSignal, onMount, Show } from 'solid-js';
import { errorText } from '../lib/api';
import { tl, tlf } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { journalApi, type Trade } from './model';

/** A box ticked, half of what it stands for ticked, or empty. */
export const Tick = (props: { on: boolean; part?: boolean }) => (
  <i class="jy-box-tick" classList={{ on: props.on || props.part }}>
    <Show when={props.on} fallback={<Show when={props.part}><b /></Show>}>
      <Icon name="check" size={11} />
    </Show>
  </i>
);

/** Every trade listed at a tick, how many are picked, and what to do with them. */
export function PickBar(props: { picked: number; of: number; onAll: () => void; onDelete: () => void; onDone: () => void }) {
  const all = () => props.of > 0 && props.picked === props.of;
  return (
    <div class="jy-picking" role="toolbar" aria-label={tl('Trades picked')}>
      <button class="all" role="checkbox" aria-checked={all() ? 'true' : props.picked > 0 ? 'mixed' : 'false'} disabled={props.of === 0} onClick={() => props.onAll()}>
        <Tick on={all()} part={props.picked > 0} />
        <span>{tl('Select all')}</span>
      </button>
      <span class="count num">{tlf('{0} of {1}', props.picked, props.of)}</span>
      <button class="jx-btn jr-delete go" disabled={props.picked === 0} onClick={() => props.onDelete()}>
        <Icon name="trash" size={12} />
        <span>{tl('Delete')}</span>
      </button>
      <button class="jx-btn done" aria-label={tl('Cancel')} onClick={() => props.onDone()}>
        <Icon name="close" size={12} />
        <span>{tl('Cancel')}</span>
      </button>
    </div>
  );
}

/** The last word before they go: how many, what goes with them, and what stays. */
export function DeleteTrades(props: { trades: Trade[]; onClose: () => void; onGone: (ids: number[]) => void }) {
  let keep: HTMLButtonElement | undefined;
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const many = () => props.trades.length;
  onMount(() => keep?.focus());
  const go = async () => {
    const ids = props.trades.map((t) => t.id);
    setBusy(true);
    setError(null);
    try {
      await journalApi.removeMany(ids);
      props.onGone(ids);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <div class="backdrop" onPointerDown={() => !busy() && props.onClose()}>
      <div class="dialog jy-sure" role="alertdialog" aria-modal="true" aria-labelledby="jy-sure" onPointerDown={(e) => e.stopPropagation()}>
        <h2 id="jy-sure">
          <span>{many() === 1 ? tl('Delete 1 trade for good?') : tlf('Delete {0} trades for good?', many())}</span>
        </h2>
        <p>{tl('Out of your journal and its figures, with everything written on it. This cannot be undone.')}</p>
        <Show when={props.trades.some((t) => t.synced)}>
          <p class="muted">{tl('A trade from an exchange is not synced again.')}</p>
        </Show>
        <Show when={props.trades.some((t) => t.drawingId !== null)}>
          <p class="muted">{tl('A position drawn on a chart stays there, out of the journal.')}</p>
        </Show>
        <Show when={error()}>{(e) => <p class="bear">{tl(e())}</p>}</Show>
        <footer>
          <button class="jx-btn" ref={keep} disabled={busy()} onClick={() => props.onClose()}>
            <span>{tl('Cancel')}</span>
          </button>
          <button class="jx-btn jr-delete go" disabled={busy()} onClick={() => void go()}>
            <Icon name="trash" size={12} />
            <span>{busy() ? tl('Deleting…') : tl('Delete for good')}</span>
          </button>
        </footer>
      </div>
    </div>
  );
}
