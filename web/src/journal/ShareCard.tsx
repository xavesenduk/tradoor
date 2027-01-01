// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A closed trade as a picture to share: seen as it will be, with what stands on it
 * picked under it. Saved or copied, and made in this browser: nothing of it is sent
 * anywhere.
 */
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { tl } from '../lib/i18n';
import { Icon } from '../lib/icons';
import { symbolOf, venueLabel } from '../lib/markets';
import { copyPicture, savePicture } from '../lib/save-picture';
import type { Tone } from './cards';
import { wall } from './clock';
import { setupLabel, SetupSketch } from './FillIn';
import { entryOf, localDay, money, outcome, rText, when, type Trade } from './model';
import { Chip, held, lev, Pick, type PriceText, tone } from './parts';
import { say } from './say';
import { fileOf, owlPicture, PickRow, ShareBox, sketchPicture } from './ShareBox';
import { drawShare, PLOT, type Face } from './share-draw';
import { FIGURES, figuresOfTrade, keepChoice, keptChoice, PARTS, standing, type Figure, type Part } from './share-face';
import { shapeOf, spanOf, type Trace } from './trace';
import { watchTrace } from './trace-store';

const FIGURE_LABEL: Record<Figure, string> = { pct: 'Return', r: 'R', money: 'Money' };
const PART_LABEL: Record<Part, string> = { chart: 'Chart', prices: 'Entry and exit', setup: 'Setup' };
const WHOLE = { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' } as const;
const dayText = (ms: number) => wall(ms).toLocaleDateString(document.documentElement.lang === 'en' ? 'en-GB' : document.documentElement.lang || 'en-GB', WHOLE);

export function ShareCard(props: { trade: Trade; price: PriceText; onClose: () => void }) {
  let canvas!: HTMLCanvasElement;
  let sketched!: HTMLSpanElement;
  const trade = props.trade;
  const has = figuresOfTrade(trade);
  const [choice, setChoice] = createSignal(keptChoice());
  const stand = createMemo(() => standing(choice(), has));
  const there = FIGURES.filter((f) => has[f] !== undefined);
  const parts = PARTS.filter((p) => p !== 'setup' || !!trade.strategy);
  const change = (next: Partial<ReturnType<typeof choice>>) => keepChoice(setChoice({ ...choice(), ...next }));
  const flip = (what: Figure | Part) => change({ show: choice().show.includes(what) ? choice().show.filter((x) => x !== what) : [...choice().show, what] });

  const [owl, setOwl] = createSignal<HTMLImageElement | null>(null);
  const [sketch, setSketch] = createSignal<HTMLImageElement | null>(null);
  const [trace, setTrace] = createSignal<Trace | null>(null);
  onMount(() => {
    void owlPicture().then(setOwl);
    void sketchPicture(sketched).then(setSketch);
    onCleanup(watchTrace(trade, Date.now(), setTrace));
  });

  const figure = (f: Figure): { text: string; tone: Tone } => {
    const v = has[f]!;
    const text = f === 'money' ? money(v) : f === 'r' ? rText(v) : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}%`;
    return { text, tone: outcome(trade) === 'even' ? 'even' : ((tone(v) || 'text') as Tone) };
  };
  const face = createMemo((): Face => {
    const on = (p: Part) => parts.includes(p) && choice().show.includes(p);
    const { big, small } = stand();
    const span = spanOf(trade, Date.now());
    const heldMs = trade.openedAt !== null && trade.closedAt !== null ? trade.closedAt - trade.openedAt : null;
    const o = outcome(trade);
    return {
      big: big ? figure(big) : { text: '—', tone: 'muted' },
      small: small.map(figure),
      title: symbolOf(trade.market),
      box: { text: trade.side === 'long' ? tl('Long') : tl('Short'), tone: trade.side === 'long' ? 'bull' : 'bear' },
      beside: `${lev(trade.leverage)}  ${venueLabel(trade.market)}`,
      when: dayText(when(trade)),
      facts: on('prices') ? [[tl('Entry'), props.price(trade.market, entryOf(trade))], [tl('Exit'), props.price(trade.market, trade.exit)], ...(heldMs !== null ? [[say('Held'), held(heldMs)] as [string, string]] : [])] : [],
      setup: on('setup') ? { name: setupLabel(trade.strategy), sketch: sketch() } : null,
      chart: on('chart') && span ? { shape: shapeOf(trade, trace(), span, PLOT.w, PLOT.h), bare: trace() === null, tone: o === 'win' ? 'bull' : o === 'loss' ? 'bear' : 'even' } : null,
    };
  });
  // Its file is made as it is drawn, so it is in hand at the press: a phone's share sheet and the clipboard are only given then.
  let file!: Promise<Blob | null>;
  createEffect(() => {
    drawShare(canvas, face(), owl());
    file = fileOf(canvas);
  });
  const save = async () => {
    const b = await file;
    if (b) savePicture(b, `tradoor ${symbolOf(trade.market)} ${trade.side} ${localDay(when(trade))}.png`);
  };
  return (
    <ShareBox
      says={`${face().title} ${face().big.text}`}
      canvas={(el) => (canvas = el)}
      onClose={props.onClose}
      picks={
        <>
          <Show when={there.length > 1}>
            <PickRow name="Large figure">
              <Pick items={there.map((f) => [f, FIGURE_LABEL[f]] as const)} value={stand().big ?? there[0]!} label="Large figure" onChange={(big) => change({ big })} />
            </PickRow>
          </Show>
          <PickRow name="Also on it">
            <span class="also">
              <For each={there.filter((f) => f !== stand().big)}>{(f) => <Chip on={choice().show.includes(f)} label={FIGURE_LABEL[f]} onClick={() => flip(f)} />}</For>
              <For each={parts}>{(p) => <Chip on={choice().show.includes(p)} label={PART_LABEL[p]} onClick={() => flip(p)} />}</For>
            </span>
          </PickRow>
        </>
      }
      buttons={
        <>
          <button class="jx-btn" onClick={() => copyPicture(file)}>
            <Icon name="copy" size={12} />
            <span>{tl('Copy')}</span>
          </button>
          <button class="jx-go" onClick={() => void save()}>
            <span>{tl('Save PNG')}</span>
          </button>
        </>
      }
    >
      <span hidden class="sketch" ref={sketched}>
        <Show when={trade.strategy}>
          <SetupSketch of={trade.strategy} />
        </Show>
      </span>
    </ShareBox>
  );
}
