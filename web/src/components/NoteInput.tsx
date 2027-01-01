// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

import { createSignal, onMount } from 'solid-js';
import { KIND_NAMES } from '../lib/drawing-options';
import { tl } from '../lib/i18n';

/** The words of a text, a note or a callout (`kind`) whose anchor is already placed.
 *  Cancelling drops it — a note nobody wrote is not a drawing. */
export function NoteInput(props: { kind: string; onSave(label: string): void; onClose(): void }) {
  const [text, setText] = createSignal('');
  let input!: HTMLInputElement;
  onMount(() => input.focus());
  const save = () => {
    const label = text().trim();
    props.onClose();
    if (label) props.onSave(label);
  };
  return (
    <div class="backdrop" style={{ 'padding-top': '20vh' }} onPointerDown={() => props.onClose()}>
      <form
        class="dialog narrow"
        onPointerDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <header>
          <span class="title caps">{tl(KIND_NAMES[props.kind] ?? 'Note')}</span>
        </header>
        <input
          ref={input}
          class="q"
          style={{ padding: '8px' }}
          maxLength={500}
          value={text()}
          onInput={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            props.onClose();
          }}
          placeholder={tl('what this bar is about…')}
        />
        <footer>
          <span>{tl('↵ save · esc cancel')}</span>
          <button class="btn" type="submit" disabled={text().trim() === ''}>
            {tl('Save')}
          </button>
        </footer>
      </form>
    </div>
  );
}
