// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** The strip over the chart while a drawing is selected: its colour and width
 *  at hand, its presets, its place before or behind the candles, its
 *  lock, its settings, and delete. A locked one
 *  keeps only the lock and delete: it is not moved or edited until unlocked. */
import { createSignal, For, Show } from 'solid-js';
import { useDismiss } from '../lib/dismiss';
import { OrderMenu } from './OrderMenu';
import { DrawingPresets } from './PresetMenu';
import type { Drawing } from '../lib/api';
import type { OrderMove } from '../lib/drawing-order';
import { KIND_NAMES, recolored } from '../lib/drawing-options';
import { defaultStyle, type Style } from '../lib/drawing-style';
import { Icon } from '../lib/icons';
import { ColorField } from './ColorField';
import { tl } from '../lib/i18n';

export function DrawingToolbar(props: { drawing: Drawing; onRestyle(patch: Style): void; onPreset(style: Style): void; onSettings(): void; canMove(move: OrderMove): boolean; onMove(move: OrderMove): void; onDelete(): void }) {
  const d = () => props.drawing;
  const locked = () => d().style.locked === true;
  const [styles, setStyles] = createSignal(false);
  useDismiss(styles, () => setStyles(false));
  const [order, setOrder] = createSignal(false);
  useDismiss(order, () => setOrder(false));
  return (
    <div class="dtoolbar" onPointerDown={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
      <span class="name">{tl(KIND_NAMES[d().kind] ?? d().kind)}</span>
      <Show when={!locked() && !['long', 'short', 'text', 'measure', 'emoji', 'image'].includes(d().kind)}>
        <ColorField value={String(d().style.color ?? defaultStyle(d().kind).color ?? '#2962ff')} onChange={(v) => props.onRestyle(recolored(d().kind, d().style, v))} title={tl('Line colour')} />
        <Show when={d().kind !== 'note'}>
          <select class="dinput narrow" data-tip="Thickness" value={String(d().style.width ?? defaultStyle(d().kind).width ?? 1.5)} onChange={(e) => props.onRestyle({ width: Number(e.currentTarget.value) })}>
            <For each={[1, 1.5, 2, 3, 4, 6, 8]}>{(w) => <option value={w}>{w}{tl('px')}</option>}</For>
          </select>
        </Show>
      </Show>
      <Show when={!locked() && d().id >= 0}>
        <span class="dstyles">
          <button classList={{ on: styles() }} data-tip="Presets: put one on, or save these settings" aria-expanded={styles()} onClick={() => setStyles((v) => !v)}>
            <Icon name="droplet" size={13} />
          </button>
          <Show when={styles()}>
            <div class="menu" onPointerDown={(e) => e.stopPropagation()}>
              <DrawingPresets kind={d().kind} style={d().style} onApply={props.onPreset} onDone={() => setStyles(false)} />
            </div>
          </Show>
        </span>
        <span class="dstyles">
          <button classList={{ on: order() }} data-tip="Visual order" aria-label={tl('Visual order')} aria-expanded={order()} onClick={() => setOrder((v) => !v)}>
            <Icon name="layers" size={13} />
          </button>
          <Show when={order()}>
            <div class="menu order" onPointerDown={(e) => e.stopPropagation()}>
              <OrderMenu can={props.canMove} onMove={props.onMove} />
            </div>
          </Show>
        </span>
      </Show>
      <Show when={d().id >= 0}>
        <button class="lock" classList={{ on: locked() }} aria-pressed={locked()} aria-label={tl(locked() ? 'Unlock' : 'Lock')} data-tip={locked() ? 'Unlock' : 'Lock'} onClick={() => props.onRestyle({ locked: !locked() })}>
          <Icon name={locked() ? 'lock' : 'unlock'} size={13} />
        </button>
      </Show>
      <button data-tip="Settings (double-click the drawing)" disabled={d().id < 0 || locked()} onClick={() => props.onSettings()}>
        <Icon name="settings" size={13} />
      </button>
      <button class="del" data-tip="Delete (Delete)" onClick={() => props.onDelete()}>
        <Icon name="trash" size={13} />
      </button>
    </div>
  );
}
