// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** Settings saved by name: put one on, keep what is set now under a name, or
 *  let one go. An indicator's in its settings; a drawing's in its settings and
 *  its toolbar. Kept in the workspace, so they are on every device. */
import { createMemo, createSignal, For, onMount, Show } from 'solid-js';
import { tl, tlf } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { forgetOldPresets, oldPresets, presetsFor, presetStyle, readDrawingPreset, withPreset, type DrawingPreset } from '../lib/drawing-options';
import type { Style } from '../lib/drawing-style';
import { addPreset, MOST_PRESETS, NAME_LENGTH, presetsFit, presetsOf, withPresets, type Named } from '../lib/presets';
import { toast } from '../lib/toasts';
import { sameDoc } from '../workspace/desktops';
import { doc, update } from '../workspace/store';

export function PresetMenu<T extends object>(props: {
  /** Whose they are: `study:vwap`, `drawing:fib`. */
  of: string;
  read(raw: Record<string, unknown>): T | null;
  /** From before these were kept in the workspace: moved there when the menu opens. */
  old?: { list: Named<T>[]; moved(): void };
  /** What is set now, as a preset would keep it. */
  now(): T;
  /** Whether what is set now is this one. */
  on(preset: T): boolean;
  color?(preset: T): string;
  onApply(preset: T): void;
  onDone(): void;
}) {
  const [name, setName] = createSignal('');
  const [problem, setProblem] = createSignal('');
  const list = createMemo((): Named<T>[] => {
    const kept = presetsOf(doc.studyDefaults, props.of, props.read);
    return [...kept, ...(props.old?.list ?? []).filter((o, i, all) => ![...kept, ...all.slice(0, i)].some((k) => k.name === o.name))];
  });
  const typed = () => name().trim();
  const taken = () => list().some((p) => p.name === typed());
  const full = () => list().length >= MOST_PRESETS;

  const keep = (next: Named<T>[]): boolean => {
    const all = withPresets(doc.studyDefaults, props.of, next);
    // Fewer than before always goes: that is how room is made.
    if (next.length >= list().length && !presetsFit(all)) return false;
    props.old?.moved();
    update((d) => void (d.studyDefaults = withPresets(d.studyDefaults, props.of, next)));
    return true;
  };
  const save = () => {
    if (!typed()) return;
    const next = addPreset(list(), { ...props.now(), name: typed() });
    if (next && keep(next)) {
      setName('');
      setProblem('');
    } else if (next) setProblem('Your presets take up all the room there is. Delete some to save another.');
  };
  const remove = (preset: Named<T>) => {
    const at = list().indexOf(preset);
    const { of, read } = props;
    keep(list().filter((p) => p !== preset));
    setProblem('');
    toast({
      tone: 'info',
      title: tlf('Preset {0} deleted', preset.name),
      body: 'Click here to put it back',
      action: () =>
        update((d) => {
          const now = presetsOf(d.studyDefaults, of, read);
          if (!now.some((p) => p.name === preset.name)) d.studyDefaults = withPresets(d.studyDefaults, of, [...now.slice(0, at), preset, ...now.slice(at)]);
        }),
    });
  };

  // As tall as the window leaves it, whichever way it opens; the list scrolls.
  let box!: HTMLDivElement;
  onMount(() => {
    // Into the workspace as soon as they are seen, so the other devices have them too.
    if (props.old?.list.length) keep(list());
    const menu = box.parentElement!;
    const r = menu.getBoundingClientRect();
    const up = r.top < menu.parentElement!.getBoundingClientRect().top;
    box.style.maxHeight = `${Math.max(150, Math.min(400, (up ? r.bottom : innerHeight - r.top) - 12))}px`;
  });

  return (
    // Its keys are its own: Enter here saves or picks a preset, and must not close the settings around it.
    <div ref={box} class="presets" on:keydown={(e: KeyboardEvent) => e.key !== 'Escape' && e.stopPropagation()}>
      <div class="cap">
        <span>{tl('Presets')}</span>
        <span class="num">
          {list().length}/{MOST_PRESETS}
        </span>
      </div>
      <div class="plist">
        <For each={list()} fallback={<p class="none">{tl('None saved yet')}</p>}>
          {(p) => (
            <div class="prow">
              <button
                class="papply"
                classList={{ cur: props.on(p) }}
                aria-pressed={props.on(p)}
                onClick={() => {
                  props.onApply(p);
                  props.onDone();
                }}
              >
                <Show when={props.color}>{(color) => <span class="swatch-dot" style={{ background: color()(p) }} />}</Show>
                <span class="grow">{p.name}</span>
              </button>
              <button class="pdel" aria-label={tlf('Delete {0}', p.name)} onClick={() => remove(p)}>
                <Icon name="close" size={11} />
              </button>
            </div>
          )}
        </For>
      </div>
      <Show when={problem() || (full() && !taken())}>
        <p class="none warn">{problem() ? tl(problem()) : tlf('{0} is the most. Delete one, or type a saved name to replace it.', MOST_PRESETS)}</p>
      </Show>
      <form
        class="psave"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <input class="dinput" value={name()} maxLength={NAME_LENGTH} placeholder={tl('Name this preset')} aria-label={tl('Name this preset')} autocomplete="off" enterkeyhint="done" onInput={(e) => (setName(e.currentTarget.value), setProblem(''))} />
        <button type="submit" class="dbtn" disabled={!typed() || (full() && !taken())}>
          <span>{tl(taken() ? 'Replace' : 'Save')}</span>
        </button>
      </form>
    </div>
  );
}

/** A drawing's: `onApply` is given its whole style, what is its own kept. */
export function DrawingPresets(props: { kind: string; style: Style; onApply(style: Style): void; onDone(): void }) {
  const kind = props.kind;
  return (
    <PresetMenu<DrawingPreset>
      of={presetsFor(kind)}
      read={readDrawingPreset}
      old={{ list: oldPresets(kind), moved: () => forgetOldPresets(kind) }}
      now={() => ({ style: presetStyle(kind, props.style) })}
      on={(p) => sameDoc(presetStyle(kind, withPreset(kind, props.style, p)), presetStyle(kind, props.style))}
      color={(p) => String(p.style.color ?? p.style.profitLine ?? p.style.textColor ?? p.style.fill ?? 'var(--muted)')}
      onApply={(p) => props.onApply(withPreset(kind, props.style, p))}
      onDone={props.onDone}
    />
  );
}
