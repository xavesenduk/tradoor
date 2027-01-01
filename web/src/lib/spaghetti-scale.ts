// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * What the Spaghetti Chart shows beside its lines and how its scale is moved by
 * hand, for every page it is drawn on: the app, its worker, and the Community's
 * cards and opened charts. It imports nothing, so that the Community page shares
 * it with the app without the app loading one chunk more at its start.
 */

/** The time axis under the panes, as the engine draws it. */
export const TIME_AXIS = 22;
/** Either side of a pane's edge, the engine's: a press there moves the edge. */
const EDGE = 4;
/** How far a pixel's drag of the scale, and a wheel's, takes its range: as on the chart's own (render chart.rs). */
const DRAGGED = 0.004;
const WHEELED = 0.002;
/** A wheel's step from here up is a mouse's notch, glided where that is asked for. */
const NOTCH = 40;

/** `+3.2%`, with a proper minus. */
export const percent = (v: number, decimals: number): string => {
  const p = (Math.abs(v) * 100).toFixed(decimals);
  return `${Number(p) === 0 ? '' : v < 0 ? '−' : '+'}${p}%`;
};
/** Whether dark letters read better on it. */
export const pale = (rgb: number): boolean => ((rgb >> 16) & 255) * 0.299 + ((rgb >> 8) & 255) * 0.587 + (rgb & 255) * 0.114 > 140;

// ---------------------------------------------------------------- where the lines go

/** Top and foot in CSS pixels, and whether the pane is the lines' own: over the candles, the scale is theirs. */
export interface Place {
  top: number;
  bottom: number;
  apart: boolean;
}

/** Where a study's pane stands, from the engine's `legend`: null for one folded away. */
export function placeOf(panes: readonly { group: string; top: number; over: boolean }[], group: string, height: number): Place | null {
  const pane = panes.find((p) => p.group === group);
  if (!pane && group !== 'price') return null;
  const top = Math.round(pane?.top ?? 0);
  const next = panes.filter((p) => !p.over && Math.round(p.top) > top + 1).map((p) => Math.round(p.top));
  return { top, bottom: Math.min(height - TIME_AXIS, ...next), apart: group !== 'price' && !pane?.over };
}

// ---------------------------------------------------------------- the names and the scale

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface Words extends Place {
  /** Where the plot begins and how wide it is; how wide the scale beside it is, and where it begins on its own canvas. */
  left: number;
  plot: number;
  room: number;
  side: number;
  axisLeft: boolean;
  /** Pixels kept clear of the names in the pane's top corner, for a button there. */
  corner: number;
  dpr: number;
  font: string;
  bg: string;
  text: string;
  decimals: number;
  /** The scale's figures: `y, value` each. */
  ticks: readonly (readonly [y: number, value: number])[];
  names: readonly { y: number; value: number; name: string; color: number; faint: boolean }[];
}

/** The coins' names at their lines' ends and the per cents on the scale, `strip` its canvas: both drawn on in CSS pixels. */
export function writeWords(ctx: Ctx, strip: Ctx, w: Words): void {
  const { dpr, plot, side, room } = w;
  ctx.font = strip.font = `11px ${w.font}`;
  ctx.textBaseline = strip.textBaseline = 'alphabetic';
  const cap = ctx.measureText('0').actualBoundingBoxAscent;
  /** The baseline that puts figures and capitals in the middle of `y`, on the screen's own pixels. */
  const base = (y: number) => Math.round((y + cap / 2) * dpr) / dpr;
  const middle = side + room / 2;
  if (w.apart) {
    strip.textAlign = 'center';
    strip.fillStyle = w.text;
    // A figure under a coin's tag is left out.
    for (const [y, value] of w.ticks) if (!w.names.some((n) => Math.abs(n.y - y) < 13)) strip.fillText(percent(value, w.decimals), middle, base(y));
  }
  // Over the candles the scale is theirs: there a name says its per cent beside it.
  for (const { y, value: v, name, color, faint } of w.names) {
    const value = percent(v, Math.max(1, w.decimals));
    const own = `#${color.toString(16).padStart(6, '0')}`;
    const said = w.apart ? name : `${name} ${value}`;
    ctx.globalAlpha = strip.globalAlpha = faint ? 0.45 : 1;
    ctx.textAlign = w.axisLeft ? 'left' : 'right';
    const at = w.axisLeft ? w.left + 5 : w.left + plot - (w.apart && y < w.top + 32 ? 5 + w.corner : 5);
    const wide = ctx.measureText(said).width;
    ctx.fillStyle = w.bg;
    ctx.fillRect(w.axisLeft ? at - 3 : at - wide - 3, y - 6.5, wide + 6, 13);
    ctx.fillStyle = own;
    ctx.fillText(said, at, base(y));
    if (w.apart) {
      strip.textAlign = 'center';
      strip.fillStyle = own;
      strip.fillRect(side + 2, y - 6.5, room - 4, 13);
      strip.fillStyle = pale(color) ? '#111' : '#fff';
      strip.fillText(value, middle, base(y));
    }
    ctx.globalAlpha = strip.globalAlpha = 1;
  }
}

// ---------------------------------------------------------------- the scale by hand

export interface Steered {
  box: HTMLElement;
  /** Where the engine's price scale begins, in CSS pixels; 0 before its first frame. */
  axis(): number;
  axisLeft(): boolean;
  panes(): readonly (Place & { key: string })[];
  /** Whether a press is panning the chart now. */
  panning(): boolean;
  /** The share of a wheel's way a frame of so many ms takes, null for none yet; undefined where it is taken at once. */
  glide?(ms: number | null): number | undefined;
  /** A press took hold of the scale. */
  held(): void;
  /** A pane's scale to `by` times its range, 0 to fit its lines again; its lines `down` as many pixels. */
  stretch(key: string, by: number): void;
  slide(key: string, down: number): void;
}

/**
 * The lines' own scale dragged, wheeled and fitted: the engine's under it is an empty pane's, and hears none of it.
 * Their pane is the engine's to pan; on a scale set by hand its lines go up and down with the press. Until the call given back.
 */
export function steerScale(s: Steered): () => void {
  const { box } = s;
  const paneAt = (e: MouseEvent) => {
    const axis = s.axis();
    // A press held is the box's, and the double-click it ends in; anything else in the box is a button or a menu.
    if (axis <= 0 || (e.target !== box && (e.target as Element).tagName !== 'CANVAS')) return null;
    const r = box.getBoundingClientRect();
    const [x, y] = [e.clientX - r.left, e.clientY - r.top];
    const pane = s.panes().find((p) => p.apart && y > p.top + EDGE && y < p.bottom - EDGE);
    return pane ? { key: pane.key, scale: s.axisLeft() ? x < r.width - axis : x >= axis } : null;
  };
  let held: { key: string; scale: boolean; pointer: number; y: number } | null = null;
  const press = (e: PointerEvent) => {
    // A press of the same pointer while one is held: its lift was never heard, and this is a new one.
    const at = e.button === 0 && (!held || held.pointer === e.pointerId) ? paneAt(e) : null;
    if (!at) return;
    held = { ...at, pointer: e.pointerId, y: e.clientY };
    if (!at.scale) return;
    e.stopPropagation();
    // A menu left open closes on it all the same (lib/dismiss).
    dispatchEvent(new PointerEvent('pointerdown', e));
    s.held();
    try {
      box.setPointerCapture(e.pointerId);
    } catch {
      // Already lifted.
    }
  };
  const drag = (e: PointerEvent) => {
    if (held?.pointer !== e.pointerId) return;
    if (held.scale) e.stopPropagation();
    // A pan begins some pixels on from the press, and takes in all of them then, as the chart's own does.
    else if (!s.panning()) return;
    const down = e.clientY - held.y;
    held.y = e.clientY;
    if (down === 0) return;
    if (held.scale) s.stretch(held.key, Math.exp(down * DRAGGED));
    else s.slide(held.key, down);
  };
  const lift = (e: PointerEvent) => {
    if (held?.pointer !== e.pointerId) return;
    if (held.scale) e.stopPropagation();
    held = null;
  };
  const fit = (e: MouseEvent) => {
    const at = paneAt(e);
    if (!at?.scale) return;
    e.stopPropagation();
    s.stretch(at.key, 0);
  };
  const way = { key: '', left: 0, frame: 0, at: 0 };
  const step = (now: number) => {
    const part = Math.abs(way.left) < 1 ? way.left : way.left * (s.glide?.(way.at ? now - way.at : null) ?? 1);
    way.left -= part;
    way.at = now;
    s.stretch(way.key, Math.exp(part * WHEELED));
    if (way.left !== 0) way.frame = requestAnimationFrame(step);
    else way.frame = way.at = 0;
  };
  const wheel = (e: WheelEvent) => {
    const at = paneAt(e);
    if (!at?.scale || e.deltaY === 0) return;
    e.preventDefault();
    e.stopPropagation();
    const down = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? box.clientHeight : 1);
    if (s.glide?.(null) === undefined || (Math.abs(down) < NOTCH && way.frame === 0)) return s.stretch(at.key, Math.exp(down * WHEELED));
    way.left = (way.key === at.key ? way.left : 0) + down;
    way.key = at.key;
    way.frame ||= requestAnimationFrame(step);
  };
  // Heard on the way down to the chart's canvas, before the chart's own listeners.
  const hears = [['pointerdown', press], ['pointermove', drag], ['pointerup', lift], ['pointercancel', lift], ['dblclick', fit], ['wheel', wheel]] as [string, EventListener][];
  for (const [kind, hear] of hears) box.addEventListener(kind, hear, { capture: true, passive: false });
  return () => {
    cancelAnimationFrame(way.frame);
    for (const [kind, hear] of hears) box.removeEventListener(kind, hear, true);
  };
}
