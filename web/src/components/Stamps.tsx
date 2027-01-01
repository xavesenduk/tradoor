// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The drawings that want something of the page before they stand on a chart: an emoji chosen, a picture sent, a
 * table's cells filled in, a polyline told open from closed. Fetched with the first of them.
 */
import { createSignal, For, onMount } from 'solid-js';
import { closeOverlay, setArmedTool, setOverlay, setSettingsSection, type ChartController } from '../app/ui';
import type { DrawingPoint } from '../engine/protocol';
import { firstSize, full, keep, shrink } from '../lib/chart-picture';
import type { Style } from '../lib/drawing-style';
import { EMOJI } from '../lib/emoji';
import { errorText } from '../lib/error-text';
import { tl } from '../lib/i18n';
import { session } from '../lib/owner';
import { readJson, writePref } from '../lib/prefs';
import { toast } from '../lib/toasts';
import { Tabs } from './controls';
import { NEW_TABLE, tableFit, TableGrid } from './TableGrid';
import './stamps.css';

/** What the emoji tool puts down next. */
let chosen = '';
/** What a picture being placed looks like (`addPicture`). */
let picture: Style | null = null;

/** An emoji or a picture, chosen first. */
export function choose(kind: string, chart: ChartController | undefined): void {
  if (!chart || chart.offline() !== null) return;
  if (kind === 'emoji') {
    const pick = (emoji: string) => {
      chosen = emoji;
      closeOverlay();
      setArmedTool('emoji');
    };
    return void setOverlay({ kind: 'view', view: () => <EmojiPicker onPick={pick} /> });
  }
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.onchange = () => input.files?.[0] && chart.addPicture(input.files[0]);
  if (signedIn()) input.click();
}

function signedIn(): boolean {
  if (session()) return true;
  toast({
    tone: 'info',
    title: 'Sign in to put a picture on a chart',
    body: 'It is kept under your account, and only you can see it. Click here to sign in.',
    action: () => {
      setSettingsSection('account');
      setOverlay({ kind: 'settings' });
    },
  });
  return false;
}

/** A drawing's points placed: what is left to ask is asked, and it is saved. */
export function made(kind: string, points: DrawingPoint[], save: (points: DrawingPoint[], label: string | undefined, style: Style) => void): void {
  if (kind === 'emoji') return save(points, chosen || '👍', {});
  if (kind === 'image') {
    const style = picture;
    picture = null;
    return style ? save(points, undefined, style) : undefined;
  }
  if (kind === 'table') return void setOverlay({ kind: 'view', view: () => <TableInput onSave={(label) => save(points, label, tableFit(label))} /> });
  // Closed by a click on its first corner, which then comes again as its last.
  const [first, last] = [points[0]!, points.at(-1)!];
  const closed = points.length > 3 && first.time === last.time && first.price === last.price;
  save(closed ? points.slice(0, -1) : points, undefined, { alt: closed });
}

/** A picture pasted or chosen: made small, sent, and then put down by `place`, in the plot given. */
export async function addPicture(file: Blob, held: number, plot: { w: number; h: number }, place: () => void): Promise<void> {
  if (!signedIn()) return;
  try {
    const no = full(held);
    if (no) throw new Error(no);
    const { blob, w, h } = await shrink(file);
    const image = await keep(blob);
    picture = { image, ratio: Number((h / w).toFixed(4)), size: firstSize(w, h, plot) };
    place();
  } catch (e) {
    toast({ tone: 'warn', title: 'Picture not added', body: errorText(e) });
  }
}

// ---------------------------------------------------------------- emoji

const RECENT = 'emojiRecent';
const MOST_RECENT = 32;

function EmojiPicker(props: { onPick(emoji: string): void }) {
  const stored = readJson(RECENT);
  const recent = Array.isArray(stored) ? stored.filter((e): e is string => typeof e === 'string').slice(0, MOST_RECENT) : [];
  const [tab, setTab] = createSignal(recent.length ? 'Recently used' : EMOJI[0]!.name);
  const list = () => EMOJI.find((g) => g.name === tab())?.list.split(' ') ?? recent;
  const pick = (emoji: string) => {
    writePref(RECENT, JSON.stringify([emoji, ...recent.filter((e) => e !== emoji)].slice(0, MOST_RECENT)));
    props.onPick(emoji);
  };
  let grid!: HTMLDivElement;
  return (
    <div class="backdrop" onPointerDown={closeOverlay}>
      <div class="dialog narrow emojis" role="dialog" aria-label={tl('Emoji')} onPointerDown={(e) => e.stopPropagation()}>
        <header>
          <span class="title caps">{tl('Emoji')}</span>
          <span class="spacer" />
          <button class="x" aria-label={tl('Close')} onClick={closeOverlay}>
            ✕
          </button>
        </header>
        <Tabs
          items={[...(recent.length ? [{ id: 'Recently used', label: '🕘', tip: tl('Recently used') }] : []), ...EMOJI.map((g) => ({ id: g.name, label: g.tab, tip: tl(g.name) }))]}
          value={tab()}
          onChange={(id) => {
            setTab(id);
            grid.scrollTop = 0;
          }}
        />
        <div class="emojis-name">{tl(tab())}</div>
        <div class="emojis-grid" ref={grid}>
          <For each={list()}>{(e) => <button onClick={() => pick(e)}>{e}</button>}</For>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- a new table

function TableInput(props: { onSave(label: string): void }) {
  const [label, setLabel] = createSignal(NEW_TABLE);
  const empty = () => label().trim() === '';
  let form!: HTMLFormElement;
  onMount(() => form.querySelector('input')?.focus());
  return (
    <div class="backdrop" style={{ 'padding-top': '14vh' }} onPointerDown={closeOverlay}>
      <form
        ref={form}
        class="dialog narrow"
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.preventDefault();
          e.stopPropagation();
          closeOverlay();
        }}
        onSubmit={(e) => {
          e.preventDefault();
          if (empty()) return;
          closeOverlay();
          props.onSave(label());
        }}
      >
        <header>
          <span class="title caps">{tl('Table')}</span>
        </header>
        <div class="cellgrid-body">
          <TableGrid label={label()} onChange={setLabel} />
        </div>
        <footer>
          <span>{tl('↵ save · esc cancel')}</span>
          <button class="btn" type="submit" disabled={empty()}>
            {tl('Save')}
          </button>
        </footer>
      </form>
    </div>
  );
}
