// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * One indicator's settings, under Inputs, Style and Source tabs, beside the
 * chart rather than over it: every change shows at once. Ok keeps them, Cancel
 * puts the chart back as it was; Presets keeps what is set under a name, or puts
 * one on; Defaults starts over, or saves what is set as what the indicator
 * starts with when added. A study's identity is its
 * parameters, so a new length swaps it for the study of that length, its style
 * and its place in the legend kept.
 */
import { createEffect, createMemo, createResource, createSignal, For, onCleanup, onMount, Show, untrack, type JSX } from 'solid-js';
import { pointerDrag } from '../lib/drag';
import { readUsd, typedSize } from '../lib/flow';
import { Portal } from 'solid-js/web';
import { studyCatalog } from '../engine/client';
import type { StudyMeta, StudyParam } from '../engine/protocol';
import { currentDefault, entries, LAYER_DEFS, NOTES, otherOwners, paramOrder, paramUi, readStudyPreset, savedDefault, startingStyles, startingValues, studyId, studyNumbers, studyPlots, toHex, withValueRows, withDefault, type NumberInput, type ParamUi, type StudyDefault, type StylePlot } from '../lib/study-schema';
import { toast } from '../lib/toasts';
import { dropOwner, numberOf, plotStyle, replaceStudy, splitList, withNumber, withPlot } from '../lib/study-style';
import { CHART_THEME } from '../lib/theme';
import type { ChartPanelState } from '../workspace/model';
import { sameDoc } from '../workspace/desktops';
import { doc, patchPanel, update } from '../workspace/store';
import { formulaDefinition, formulaLabels, formulaOf, isFormulaKind, isOurs, setEditing } from '../lib/formulas';
import { SOURCES, UNWRITTEN } from '../lib/formula-sources';
import { ColorField } from './ColorField';
import { PresetMenu } from './PresetMenu';
import { NumField, SettingRow, Tabs } from './controls';
import { tl, tlf, tlx } from '../lib/i18n';

const WIDTHS = [1, 1.5, 2, 3, 4];
const PATTERNS = [
  ['0', 'Solid'],
  ['1', 'Dashed'],
  ['2', 'Dotted'],
  ['3', 'Step line'],
  ['5', 'Area'],
] as const;
const DIALOG_WIDTH = 390;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
/** The last price line's colours, left empty, are the candles' own. */
const UNSET: Record<string, string> = { lastUp: 'bull', lastDown: 'bear' };
const theme = (name: string): string => doc.theme[name] || (UNSET[name] ? theme(UNSET[name]!) : CHART_THEME.find((t) => t.name === name)?.value ?? '#000000');

export function StudySettings(props: { panel: ChartPanelState; target: string; meta(id: string): StudyMeta | undefined; anchor: HTMLElement; onClose(): void }) {
  const originalStyles = untrack(() => props.panel.studyStyles ?? {});
  const kind = props.target.split(':')[0]!;
  const layer = LAYER_DEFS.find((l) => l.id === kind);
  const formula = isFormulaKind(kind);
  // A formula's settings are the ones it writes, read by the formula module.
  const [defs] = createResource(() => (layer ? Promise.resolve([]) : formula ? formulaDefinition(kind).then((d) => (d ? [d] : [])) : studyCatalog()));
  const [labels] = createResource(() => (formula ? formulaLabels(kind) : Promise.resolve({} as Record<string, string>)));
  /** How it is worked out, as a formula: a built-in's own, or the formula itself. */
  const source = () => (formula ? formulaOf(kind)?.source : SOURCES[kind]?.source);
  /** Why a built-in has no script: what it reads that a script is not given. */
  const unwritten = () => (formula ? undefined : UNWRITTEN[kind]);
  const def = () => defs()?.find((d) => d.kind === kind);
  const about = createMemo(() => (layer ?? entries(defs() ?? []).find((e) => e.id === kind)));

  /** The study as it stands: its id moves as its parameters do. */
  const [current, setCurrent] = createSignal(props.target);
  const [problem, setProblem] = createSignal<string | null>(null);
  const styles = () => props.panel.studyStyles;
  const owner = (o?: string) => o ?? current();
  const patch = (next: Partial<ChartPanelState>) => patchPanel(props.panel.id, next);

  const values = (): number[] => {
    const given = current().split(':').slice(1).map(Number);
    return (def()?.params ?? []).map((p, i) => (Number.isFinite(given[i]) ? given[i]! : p.default));
  };
  const setValue = (i: number, param: StudyParam, ui: ParamUi, value: number) => {
    if (!(value >= param.min && value <= param.max)) {
      setProblem(tlf('{0} runs from {1} to {2}.', tl(ui.label), param.min, param.max));
      return;
    }
    const next = values();
    next[i] = param.step >= 1 ? Math.round(value) : Math.round(value * 100) / 100;
    const id = studyId({ kind, params: def()?.params ?? [] }, next);
    if (id === current()) {
      setProblem(null);
    } else if (splitList(props.panel.studies).includes(id)) {
      setProblem('The same one is already on this chart.');
    } else {
      setProblem(null);
      patch(replaceStudy(props.panel, current(), id));
      setCurrent(id);
    }
  };

  /** What was saved as its default; a layer, on every chart already, has none. */
  const saved = () => (layer ? null : savedDefault(doc.studyDefaults, kind));
  const saveDefault = (next: StudyDefault | null) => update((d) => void (d.studyDefaults = withDefault(d.studyDefaults, kind, next)));
  const [menu, setMenu] = createSignal<'defaults' | 'presets' | null>(null);
  const toggle = (which: 'defaults' | 'presets') => setMenu(menu() === which ? null : which);
  /** Whole: to what was saved as its default, or tradoor's own where none was or `own` says so; a layer's own numbers and styles forgotten. */
  const reset = (own: boolean) => startOver(own ? null : saved(), 'The same one with its usual inputs is already on this chart, so the inputs stay.');
  const startOver = (start: StudyDefault | null, twice: string) => {
    setMenu(null);
    setProblem(null);
    const d = def();
    const id = d && d.params.length > 0 ? studyId(d, startingValues(d, start)) : current();
    const taken = id !== current() && splitList(props.panel.studies).includes(id);
    let next = dropOwner(props.panel.studyStyles, current());
    for (const other of otherOwners(kind)) next = dropOwner(next, other);
    if (taken) setProblem(twice);
    const at = id !== current() && !taken ? id : current();
    if (start) next = startingStyles(next, kind, at, start);
    if (at !== current()) {
      patch({ ...replaceStudy(props.panel, current(), id), studyStyles: next });
      setCurrent(id);
    } else {
      patch({ studyStyles: next });
    }
  };
  const asSet = () => currentDefault(kind, current(), values(), props.panel.studyStyles, otherOwners(kind));
  /** Whether it is set as a preset has it. */
  const isSet = (p: StudyDefault) => sameDoc({ params: def() ? startingValues(def()!, p) : [], styles: p.styles }, asSet());
  /** What is set now, as what it starts with when added to a chart; tradoor's own again is nothing to keep. */
  const saveAsDefault = () => {
    setMenu(null);
    const now = values();
    const mine = asSet();
    const usual = (def()?.params ?? []).every((p, i) => now[i] === p.default) && Object.keys(mine.styles).length === 0;
    saveDefault(usual ? null : mine);
    toast({ tone: 'info', title: tlf('Saved as the default for {0}', about()?.name ?? kind), body: 'Added to a chart from now on, it starts with these inputs and styles' });
  };
  /** tradoor's own inputs and styles, and the saved default forgotten. */
  const forget = () => {
    saveDefault(null);
    reset(true);
  };
  /** This one back as it was: the legend stays in use meanwhile, and what was done there stands. */
  const cancel = () => {
    const swapped = replaceStudy(props.panel, current(), props.target);
    const mine = (key: string) => [props.target, ...otherOwners(kind)].some((owner) => key.startsWith(`${owner}/`));
    let styles = dropOwner(swapped.studyStyles, props.target);
    for (const other of otherOwners(kind)) styles = dropOwner(styles, other);
    patch({ ...swapped, studyStyles: { ...styles, ...Object.fromEntries(Object.entries(originalStyles).filter(([key]) => mine(key))) } });
    props.onClose();
  };

  /** Its pane; as it was while the engine works out one just swapped in. */
  const group = createMemo<string | undefined>((was) => props.meta(current())?.group ?? was);
  const numbers = createMemo((): readonly NumberInput[] => layer?.inputs ?? studyNumbers(kind, group()));
  /** Drawn on the price pane by the engine's studies, it can go under the candles (volume and the ribbon are already). */
  const overCandles = () => !layer && kind !== 'flow' && (group() ?? 'price') === 'price' && plotKeys().length > 0;
  /** Where it stands until its reader says: behind them where its script asks for it. */
  const under = () => Number(def()?.behind ?? false);
  const hasInputs = () => numbers().length > 0 || (def()?.params.length ?? 0) > 0;
  const plots = createMemo((): readonly StylePlot[] => layer?.plots ?? withValueRows(current(), studyPlots(current(), props.meta(current())?.lines ?? [], group())));
  /** Keyed by plot, not by the row built from each new reading: a row made anew would shut the colour palette open on it. */
  const plotKeys = createMemo(() => plots().map((p) => p.key), undefined, { equals: (a, b) => a.length === b.length && a.every((k, i) => k === b[i]) });
  const [tab, setTab] = createSignal<'inputs' | 'style' | 'source'>('inputs');
  const showing = () => (tab() === 'source' && (source() || unwritten()) ? 'source' : tab() === 'inputs' && (hasInputs() || defs.loading) ? 'inputs' : 'style');
  const openSource = () => {
    const text = source();
    if (!text) return;
    props.onClose();
    const f = formula ? formulaOf(kind) : undefined;
    // Someone else's public script opens as a copy of one's own, as a built-in's source does.
    if (f && !f.by) setEditing({ id: f.id, panelId: props.panel.id });
    else setEditing({ seed: { name: f ? `My ${f.name}`.slice(0, 40) : `My ${SOURCES[kind]?.name ?? 'script'}`, source: text }, panelId: props.panel.id });
  };

  // ---------------------------------------------------------------- where it stands

  const [at, setAt] = createSignal(
    untrack(() => {
      const r = props.anchor.getBoundingClientRect();
      return { left: clamp(r.right - DIALOG_WIDTH - 76, 8, Math.max(8, innerWidth - DIALOG_WIDTH - 8)), top: clamp(r.top + 34, 8, Math.max(8, innerHeight - 240)) };
    }),
  );
  const startDrag = (e: PointerEvent) => {
    if ((e.target as Element).closest('button')) return;
    const [x0, y0, from] = [e.clientX, e.clientY, at()];
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const onMove = (m: PointerEvent) => setAt({ left: clamp(from.left + m.clientX - x0, 8 - DIALOG_WIDTH + 80, innerWidth - 80), top: clamp(from.top + m.clientY - y0, 0, innerHeight - 40) });
    pointerDrag(onMove, undefined, el);
  };

  let box!: HTMLDivElement;
  onMount(() => {
    // The dialog keeps the keyboard: a letter typed here must not open the symbol search.
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        if (menu()) setMenu(null);
        else cancel();
      }
      else if (e.key === 'Enter' && e.target instanceof HTMLInputElement) props.onClose();
    };
    box.addEventListener('keydown', onKey);
    onCleanup(() => box.removeEventListener('keydown', onKey));
  });
  // Ready to type a new length in, but for a finger: a keyboard over the chart would hide the change.
  createEffect(() => {
    if (defs.state !== 'ready') return;
    // After the fields' own effects: a number field writes its value only while it has no focus.
    queueMicrotask(() => {
      const field = matchMedia('(pointer: coarse)').matches ? null : box.querySelector<HTMLInputElement>('input.num');
      if (field) field.focus();
      else box.focus();
    });
  });

  // ---------------------------------------------------------------- controls

  const Param = (p: { param: StudyParam; index: number }) => {
    const label = labels()?.[p.param.name];
    const ui = label ? { ...paramUi(kind, p.param), label } : paramUi(kind, p.param);
    const value = () => values()[p.index] ?? p.param.default;
    const set = (v: number) => setValue(p.index, p.param, ui, v);
    // A Frost Script's setting of its own kind: a tick, a colour, one of a list, a moment.
    const row = (control: JSX.Element) => (
      <SettingRow label={ui.label} tip={ui.hint}>
        {control}
      </SettingRow>
    );
    if (p.param.kind === 'bool' || ui.toggle) return row(<input type="checkbox" aria-label={tl(ui.label)} checked={value() !== 0} onChange={(e) => set(e.currentTarget.checked ? 1 : 0)} />);
    if (p.param.kind === 'colour') {
      // The colour's own opacity kept: the picker gives red, green and blue alone.
      const hex = () => `#${(Math.floor(value() / 256) >>> 0).toString(16).padStart(6, '0')}`;
      return row(<input class="dswatch" type="color" aria-label={tl(ui.label)} value={hex()} onInput={(e) => set((parseInt(e.currentTarget.value.slice(1), 16) * 256 + (value() % 256)) >>> 0)} />);
    }
    if (p.param.kind === 'choice') {
      return row(
        <select class="dinput" aria-label={tl(ui.label)} onChange={(e) => set(Number(e.currentTarget.value))}>
          <For each={p.param.options ?? []}>
            {(o, i) => (
              <option value={i()} selected={value() === i()}>
                {o}
              </option>
            )}
          </For>
        </select>,
      );
    }
    if (p.param.kind === 'time') {
      const at = () => (Number.isFinite(value()) ? new Date(value()).toISOString().slice(0, 16) : '');
      return row(
        <>
          <input
            class="dinput when"
            type="datetime-local"
            aria-label={tl(ui.label)}
            value={at()}
            onChange={(e) => {
              const t = Date.parse(`${e.currentTarget.value}:00Z`);
              if (Number.isFinite(t)) set(t);
            }}
          />
          <span class="dim">UTC</span>
        </>,
      );
    }
    if (ui.bits) {
      const bits = ui.bits;
      const ticked = () => ui.read?.(value()) ?? value();
      return (
        <div class="dbits">
          <For each={bits}>
            {(name, i) => (
              <label class="dcheck">
                <input
                  type="checkbox"
                  checked={(ticked() & (1 << i())) !== 0}
                  onChange={(e) => {
                    const next = e.currentTarget.checked ? ticked() | (1 << i()) : ticked() & ~(1 << i());
                    // At least one: an empty sum is not a study.
                    if (next === 0) e.currentTarget.checked = true;
                    else set(next);
                  }}
                />
                {name}
              </label>
            )}
          </For>
        </div>
      );
    }
    return (
      <SettingRow label={ui.label} tip={ui.hint}>
        <Show
          when={ui.options}
          fallback={
            <>
              <Show when={ui.band !== undefined}>
                <input type="checkbox" aria-label={tlf('{0} on', tl(ui.label))} checked={value() > 0} onChange={(e) => set(e.currentTarget.checked ? ui.band! : 0)} />
              </Show>
              <Show when={ui.band === undefined || value() > 0} fallback={<span class="dim">{tl('off')}</span>}>
                {/* A 0 typed on the way to 0.5 must not turn the band off under the fingers. */}
                <NumField class="dinput narrow num" value={value()} step={p.param.step} label={tl(ui.label)} onValue={(v) => (ui.band !== undefined && v <= 0 ? undefined : set(v))} />
              </Show>
            </>
          }
        >
          {(options) => (
            <select class="dinput" aria-label={tl(ui.label)} onChange={(e) => set(Number(e.currentTarget.value))}>
              <For each={ui.order ?? options().map((_, i) => i)}>
                {(i) => (
                  <option value={i} selected={value() === i}>
                    {tl(options()[i]!)}
                  </option>
                )}
              </For>
            </select>
          )}
        </Show>
      </SettingRow>
    );
  };

  const Num = (p: { input: NumberInput }) => {
    const i = p.input;
    /** May be left empty: a level in whatever the indicator counts, to any decimal. */
    const free = Number.isNaN(i.default);
    const put = (v: number) => patch({ studyStyles: withNumber(styles(), owner(i.owner), i.key, v, i.default) });
    const value = () => numberOf(styles(), owner(i.owner), i.key, i.default);
    const Size = () => (
      <input
        class="dinput narrow num"
        inputmode="text"
        aria-label={tl(i.label)}
        placeholder={tl('auto')}
        value={Number.isNaN(value()) ? '' : typedSize(value())}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          const text = e.currentTarget.value.trim();
          const typed = text === '' ? NaN : readUsd(text);
          const wrong = typed === null || typed < i.min || typed > i.max;
          setProblem(wrong ? 'A size is typed as 750K, 5M or 12.5' : null);
          if (!wrong) put(typed);
          // As it now is: 5000000 becomes 5M, and what does not read goes.
          e.currentTarget.value = Number.isNaN(value()) ? '' : typedSize(value());
        }}
      />
    );
    if (i.options || i.toggle || i.size) {
      return (
        <Show when={!i.when || numberOf(styles(), owner(i.owner), i.when[0], i.when[2]) === i.when[1]}>
          <SettingRow label={i.label} tip={i.hint}>
            <Show when={!i.size} fallback={<Size />}>
              <Show when={i.options} fallback={<input type="checkbox" aria-label={tl(i.label)} checked={value() !== 0} onChange={(e) => put(+e.currentTarget.checked)} />}>
                <select class="dinput" aria-label={tl(i.label)} onChange={(e) => put(Number(e.currentTarget.value))}>
                  <For each={i.options}>
                    {(name, at) => (
                      <option value={at()} selected={value() === at()}>
                        {tl(name)}
                      </option>
                    )}
                  </For>
                </select>
              </Show>
            </Show>
          </SettingRow>
        </Show>
      );
    }
    return (
      <SettingRow label={i.label} tip={i.hint}>
        <NumField
          class="dinput narrow num"
          value={value()}
          step={free ? 'any' : i.step ?? 1}
          label={tl(i.label)}
          onEmpty={free ? () => put(NaN) : undefined}
          onValue={(v) => {
            if (v >= i.min && v <= i.max) {
              setProblem(null);
              put(free ? v : Math.round(v));
            } else {
              setProblem(tlf('{0} runs from {1} to {2}.', tl(i.label), i.min, i.max));
            }
          }}
        />
      </SettingRow>
    );
  };

  const Plot = (p: { plotKey: string }) => {
    const row = () => plots().find((x) => x.key === p.plotKey);
    const own = () => plotStyle(styles(), owner(row()?.owner), p.plotKey);
    const set = (patchStyle: Parameters<typeof withPlot>[3]) => patch({ studyStyles: withPlot(styles(), owner(row()?.owner), p.plotKey, patchStyle) });
    const color = () => {
      const r = row();
      if (own().color) return own().color;
      if (r?.theme) return `${theme(r.theme).slice(0, 7)}${r.alpha ?? ''}`;
      return toHex(r?.color ?? '#000000');
    };
    const width = () => own().width || String(row()?.width ?? 1);
    /** A value's label: as every indicator's is, but off where this one was told to keep off the scale before all had a switch. */
    const all = (follows: string) => +(doc.theme[follows] === '1' && !plotStyle(styles(), current(), 'scale').off);
    const shown = () => {
      const r = row();
      return r?.follows ? numberOf(styles(), current(), r.key, all(r.follows)) > 0.5 : !own().off;
    };
    const show = (on: boolean) => {
      const r = row();
      if (r?.follows) patch({ studyStyles: withNumber(styles(), current(), r.key, +on, all(r.follows)) });
      else set({ off: !on });
    };
    /** A guide's, while there is no level to draw one at. */
    const idle = () => !!row()?.guides && numbers().every((n) => Number.isNaN(numberOf(styles(), owner(n.owner), n.key, n.default)));
    return (
      <Show when={row()}>
        {(r) => (
          <div class="dplot">
            <Show when={!r().noToggle} fallback={<span class="dplot-name" classList={{ indent: r().indent }}>{tl(r().label)}</span>}>
              <label class="dcheck dplot-name" classList={{ off: idle() }}>
                <input type="checkbox" disabled={idle()} checked={shown() && !idle()} onChange={(e) => show(e.currentTarget.checked)} />
                {tl(r().label)}
              </label>
            </Show>
            <span class="spacer" />
            <Show when={idle() && !r().onlyToggle}>
              <span class="dim">{tl('Set a level under Inputs')}</span>
            </Show>
            <Show when={!r().onlyToggle && !idle()}>
              <ColorField value={color()} onChange={(c) => set({ color: c })} title={tlf('{0} colour', tl(r().label))} />
              <Show when={!r().noWidth}>
                <Show when={!r().noPattern}>
                  <select class="dinput dpattern" aria-label={tlf('{0} line style', tl(r().label))} onChange={(e) => set({ pattern: e.currentTarget.value })}>
                    <For each={r().level ? PATTERNS.slice(0, 3) : PATTERNS}>
                      {([value, name]) => (
                        <option value={value} selected={(own().pattern || r().pattern || '0') === value}>
                          {value === '0' ? tlx('line', name) : tl(name)}
                        </option>
                      )}
                    </For>
                  </select>
                </Show>
                <select class="dinput dwidth" aria-label={tlf('{0} width', tl(r().label))} onChange={(e) => set({ width: e.currentTarget.value })}>
                  <For each={WIDTHS}>
                    {(w) => (
                      <option value={w} selected={width() === String(w)}>
                        {w} {tl('px')}
                      </option>
                    )}
                  </For>
                </select>
              </Show>
            </Show>
          </div>
        )}
      </Show>
    );
  };

  return (
    <Portal>
      <div
        ref={box}
        class="dsettings study-settings"
        tabIndex={-1}
        style={{ left: `${at().left}px`, top: `${at().top}px`, 'max-height': `calc(100dvh - ${at().top + 8}px)` }}
        onPointerDown={(e) => {
          e.stopPropagation();
          if (!(e.target as Element).closest('.dmenu-at')) setMenu(null);
        }}
        onWheel={(e) => e.stopPropagation()}
      >
        <header onPointerDown={startDrag}>
          <span class="title">{about()?.name ?? ''}</span>
          <span class="spacer" />
          <button class="x" data-tip="Cancel (esc)" aria-label={tl('Cancel')} onClick={cancel}>
            ✕
          </button>
        </header>
        <Tabs
          items={[
            ...(hasInputs() ? [{ id: 'inputs' as const, label: tl('Inputs') }] : []),
            { id: 'style' as const, label: tl('Style') },
            ...(source() || unwritten() ? [{ id: 'source' as const, label: tl('Source') }] : []),
          ]}
          value={showing()}
          onChange={setTab}
        />
        <div class="dbody">
          <Show when={showing() === 'source' && !source()}>
            <p class="dnote">{tl('This one is not written in Frost Script.')} {unwritten()}</p>
          </Show>
          <Show when={showing() === 'source' && source()}>
            <p class="dnote">
              {(() => {
                const by = formula && !isOurs(kind) ? formulaOf(kind)?.by : undefined;
                return by ? tlf("@{0}'s script from the Community, as it is written. Read it before you trade on it; open a copy to make one of your own.", by) : formula && !isOurs(kind) ? tl('Your script, as it is written.') : tl('How tradoor works it out, written in Frost Script with its usual settings. Open a copy to make a script of your own.');
              })()}
            </p>
            <Show when={formula ? formulaOf(kind)?.about : undefined}>{(a) => <p class="fx-described">{a()}</p>}</Show>
            <pre class="fx-source">{source()}</pre>
            <button class="dbtn" onClick={openSource}>
              {formula && !formulaOf(kind)?.by ? tl('Edit the script') : tl('Open a copy in Frost Script')}
            </button>
          </Show>
          <Show when={showing() !== 'source'}>
          <Show
            when={showing() === 'inputs'}
            fallback={
              <>
                <For each={plotKeys()} fallback={<p class="dnote">{tl('Nothing to style while it draws nothing.')}</p>}>
                  {(key) => <Plot plotKey={key} />}
                </For>
                <Show when={overCandles()}>
                  <SettingRow label="Visual order" tip="Behind the candles, its lines and labels no longer cover them">
                    <select class="dinput fit" aria-label={tl('Visual order')} onChange={(e) => patch({ studyStyles: withNumber(styles(), current(), 'behind', Number(e.currentTarget.value), under()) })}>
                      <For each={['Over the candles', 'Behind the candles']}>
                        {(name, i) => (
                          <option value={i()} selected={numberOf(styles(), current(), 'behind', under()) === i()}>
                            {tl(name)}
                          </option>
                        )}
                      </For>
                    </select>
                  </SettingRow>
                </Show>
              </>
            }
          >
            <For each={paramOrder(kind, def()?.params.length ?? 0)}>{(i) => <Param param={def()!.params[i]!} index={i} />}</For>
            <For each={numbers()}>{(input) => <Num input={input} />}</For>
            <p class="dnote">{tl(NOTES[kind] ?? about()?.about)}</p>
          </Show>
          </Show>
          <Show when={problem()}>
            <p class="dnote warn">▲ {tl(problem()!)}</p>
          </Show>
        </div>
        <footer>
          <div class="dmenu-at">
            <button class="dbtn" disabled={defs.loading} aria-expanded={menu() === 'presets'} onClick={() => toggle('presets')}>
              {tl('Presets')} ▾
            </button>
            <Show when={menu() === 'presets'}>
              <div class="menu dmenu">
                <PresetMenu of={`study:${kind}`} read={readStudyPreset} now={asSet} on={isSet} onApply={(p) => startOver(p, 'The same one is already on this chart.')} onDone={() => setMenu(null)} />
              </div>
            </Show>
          </div>
          <div class="dmenu-at">
            <button class="dbtn" aria-haspopup="menu" aria-expanded={menu() === 'defaults'} onClick={() => toggle('defaults')}>
              {tl('Defaults')} ▾
            </button>
            <Show when={menu() === 'defaults'}>
              <div class="menu dmenu" role="menu">
                <button role="menuitem" data-tip={saved() ? 'Back to the inputs and styles saved as its default' : 'Its usual inputs and colours'} onClick={() => reset(false)}>
                  {tl('Reset settings')}
                </button>
                <Show when={!layer}>
                  <button role="menuitem" data-tip="Added to a chart from now on, it starts with these inputs and styles" onClick={saveAsDefault}>
                    {tl('Save as default')}
                  </button>
                </Show>
                <Show when={saved()}>
                  <button role="menuitem" data-tip="Forgets the saved default: its usual inputs and colours again" onClick={forget}>
                    {tl('Back to tradoor’s defaults')}
                  </button>
                </Show>
              </div>
            </Show>
          </div>
          <div class="dend">
            <button class="dbtn" onClick={cancel}>
              {tl('Cancel')}
            </button>
            <button class="dbtn primary" onClick={() => props.onClose()}>
              {tl('Ok')}
            </button>
          </div>
        </footer>
      </div>
    </Portal>
  );
}
