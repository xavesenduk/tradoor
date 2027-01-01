// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A week, a month, a year or all of it as a set of cards to share, one thing said on
 * each. What was made is in R unless money is picked, and that is asked each time:
 * it is never left on from the last one. Made in this browser: nothing is sent anywhere.
 */
import { createEffect, createMemo, createSignal, For, onMount } from 'solid-js';
import { tl, tlf } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { copyPicture, savePicture, savePictures } from '../lib/save-picture';
import { type CardId, cardsOf, hasR, periodName, spanText, STRETCHES, type Unit } from './cards';
import { setupLabel, SetupSketch } from './FillIn';
import { wall } from './clock';
import { isClosed, localDay, type Trade } from './model';
import { Pick } from './parts';
import { type Period, stretchesOf } from './period';
import { dateText } from './say';
import { fileOf, owlPicture, PickRow, ShareBox, sketchPicture } from './ShareBox';
import { drawCard } from './share-draw';

const NAMES: Record<CardId, string> = { numbers: 'Numbers', curve: 'Curve', stretches: '', setups: 'Setup', sessions: 'Session', weekdays: 'Weekday' };
const UNITS: readonly (readonly [Unit, string])[] = [
  ['r', 'R only'],
  ['usd', 'Money'],
  ['none', 'Hide amounts'],
];

export function ShareRun(props: { trades: Trade[]; period: Period; onClose: () => void }) {
  let canvas!: HTMLCanvasElement;
  let drawn!: HTMLSpanElement;
  const inR = hasR(props.trades);
  // With no stop on any there is no R: nothing is said of what was made until money is picked.
  const [unit, setUnit] = createSignal<Unit>(inR ? 'r' : 'none');
  const [id, setId] = createSignal<CardId>('numbers');
  const cards = createMemo(() => cardsOf(props.trades, props.period, unit(), setupLabel));
  /** The one picked, where there is still one: a curve in R takes two trades with a stop. */
  const at = () => (cards().ids.includes(id()) ? id() : 'numbers');
  const parts = stretchesOf(props.period, props.trades);
  const setups = [...new Set(props.trades.filter(isClosed).map((t) => t.strategy))].filter((s) => s !== '');
  const [owl, setOwl] = createSignal<HTMLImageElement | null>(null);
  const [sketches, setSketches] = createSignal<ReadonlyMap<string, HTMLImageElement>>(new Map());
  onMount(() => {
    void owlPicture().then(setOwl);
    void Promise.all([...drawn.children].map((el, i) => sketchPicture(el as HTMLElement).then((img) => [setups[i]!, img] as const))).then((all) => setSketches(new Map(all.flatMap(([s, img]) => (img ? [[s, img]] : [])))));
  });
  const year = (ms: number) => `${dateText('short', wall(ms))} ${wall(ms).getUTCFullYear()}`;
  const when = () => (props.period.reach === 'all' ? spanText(props.trades, year) : props.period.reach === 'week' ? `${periodName(props.period)} ${wall(props.period.to - 1).getUTCFullYear()}` : periodName(props.period));
  const face = createMemo(() => cards().face(at()));
  const draw = (on: HTMLCanvasElement, f = face()) => drawCard(on, f, when(), sketches(), owl());
  // Its file is made as it is drawn, so it is in hand at the press: a phone's share sheet and the clipboard are only given then.
  let file!: Promise<Blob | null>;
  createEffect(() => {
    draw(canvas);
    file = fileOf(canvas);
  });
  const name = (of: CardId) => `tradoor ${props.period.reach === 'all' ? 'journal' : `${props.period.reach} ${localDay(props.period.from)}`} ${of === 'stretches' ? `${parts[0]!.reach}s` : of}.png`;
  const save = async () => {
    const b = await file;
    if (b) savePicture(b, name(at()));
  };
  /** Every card, as they are picked to be, one file each. */
  const saveAll = async () => {
    const c = cards();
    const all = await Promise.all(
      c.ids.map(async (one) => {
        const sheet = document.createElement('canvas');
        draw(sheet, c.face(one));
        return { blob: await fileOf(sheet), name: name(one) };
      }),
    );
    savePictures(all.flatMap(({ blob, name }) => (blob ? [{ blob, name }] : [])));
  };
  return (
    <ShareBox
      says={`${face().title}, ${face().sum.text}`}
      canvas={(el) => (canvas = el)}
      onClose={props.onClose}
      picks={
        <>
          <PickRow name="Card">
            <Pick items={cards().ids.map((c) => [c, c === 'stretches' ? STRETCHES[parts[0]!.reach] : NAMES[c]] as const)} value={at()} label="Card" onChange={setId} class="wrap" />
          </PickRow>
          <PickRow name="Results in">
            <Pick items={inR ? UNITS : UNITS.slice(1)} value={unit()} label="Results in" onChange={setUnit} class="wrap" />
          </PickRow>
        </>
      }
      buttons={
        <>
          <button class="jx-btn" onClick={() => copyPicture(file)}>
            <Icon name="copy" size={12} />
            <span>{tl('Copy')}</span>
          </button>
          <button class="jx-btn" onClick={() => void saveAll()}>
            <span>{tlf('Save all {0}', cards().ids.length)}</span>
          </button>
          <button class="jx-go" onClick={() => void save()}>
            <span>{tl('Save PNG')}</span>
          </button>
        </>
      }
    >
      <span hidden class="sketch" ref={drawn}>
        <For each={setups}>
          {(s) => (
            <i>
              <SetupSketch of={s} />
            </i>
          )}
        </For>
      </span>
    </ShareBox>
  );
}
