// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** Zoom in: a box dragged over a chart's plot, which then fills with what is in it, time and prices both. Over the chart while the tool is armed; the chart's crosshair goes on under it. */
import { createSignal, Show } from 'solid-js';
import './stamps.css';

/** A drag shorter than this either way is a click that slipped: nothing to zoom in on. */
const LEAST = 6;

export type Box = readonly [x0: number, y0: number, x1: number, y1: number];

/** The box between two corners, top left first, kept inside the pane its drag began in (`tops`: where each pane under the first begins) and the plot; none where it is too small. */
export function boxOf(from: { x: number; y: number }, to: { x: number; y: number }, plot: { left: number; right: number; bottom: number }, tops: readonly number[]): Box | null {
  const edges = [0, ...tops, plot.bottom];
  const i = Math.max(0, edges.findIndex((y, n) => n > 0 && from.y < y) - 1);
  const within = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const [x, y] = [within(to.x, plot.left, plot.right), within(to.y, edges[i]!, edges[i + 1]!)];
  const box = [Math.min(from.x, x), Math.min(from.y, y), Math.max(from.x, x), Math.max(from.y, y)] as const;
  return box[2] - box[0] >= LEAST && box[3] - box[1] >= LEAST ? box : null;
}

export default function ZoomBox(props: { left: number; right: number; bottom: number; tops: number[]; onZoom(box: Box): void }) {
  const [drag, setDrag] = createSignal<{ from: { x: number; y: number }; to: { x: number; y: number } } | null>(null);
  const box = () => drag() && boxOf(drag()!.from, drag()!.to, props, props.tops);
  let el!: HTMLDivElement;
  const at = (e: PointerEvent) => {
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left + props.left, y: e.clientY - r.top };
  };
  return (
    <div
      ref={el}
      class="zoombox"
      style={{ left: `${props.left}px`, top: '0', width: `${props.right - props.left}px`, height: `${props.bottom}px` }}
      onPointerDown={(e) => {
        e.stopPropagation();
        if (e.button !== 0 || !e.isPrimary) return setDrag(null);
        el.setPointerCapture(e.pointerId);
        setDrag({ from: at(e), to: at(e) });
      }}
      onPointerMove={(e) => {
        const d = drag();
        if (!d || !e.isPrimary) return;
        // A release that went unheard (another window, a system menu): the box is let go with it.
        setDrag(e.buttons ? { ...d, to: at(e) } : null);
      }}
      onPointerUp={(e) => {
        e.stopPropagation();
        const b = e.isPrimary && box();
        setDrag(null);
        if (b) props.onZoom(b);
      }}
      onPointerCancel={() => setDrag(null)}
    >
      <Show when={box()}>{(b) => <div style={{ left: `${b()[0] - props.left}px`, top: `${b()[1]}px`, width: `${b()[2] - b()[0]}px`, height: `${b()[3] - b()[1]}px` }} />}</Show>
    </div>
  );
}
