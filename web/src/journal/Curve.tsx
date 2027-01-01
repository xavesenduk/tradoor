// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The running total, drawn: one point a trade, evenly apart, green above zero
 * and red only under it, its shade gone where it meets zero. A stretch of days
 * without a trade takes no room, and a busy one is not squeezed into a corner.
 */
import { createMemo, createUniqueId, For, type JSX } from 'solid-js';
import { smoothPath, type Point } from './curve';

export interface CurveShape {
  /** Where each trade stands, in per cent of the plot. */
  points: Point[];
  y: (v: number) => number;
  lo: number;
  hi: number;
}

/** `totals` from nothing, after each trade, over the values from `lo` to `hi`. */
export function curveShape(totals: readonly number[], lo = Math.min(0, ...totals), hi = Math.max(0, ...totals)): CurveShape {
  const y = (v: number) => (hi > lo ? (1 - (v - lo) / (hi - lo)) * 100 : 50);
  return { points: totals.map((v, i) => ({ x: ((i + 1) / totals.length) * 100, y: y(v) })), y, lo, hi };
}

/** Its line, its shade and the dot at its end; `ticks` as lines behind it, `children` over it. */
export function Curve(props: { shape: CurveShape; ticks?: readonly number[]; end?: boolean; children?: JSX.Element }) {
  const id = createUniqueId();
  const zero = () => props.shape.y(0);
  const line = createMemo(() => smoothPath([{ x: 0, y: zero() }, ...props.shape.points]));
  const last = () => props.shape.points[props.shape.points.length - 1] ?? { x: 0, y: zero() };
  return (
    <>
      <svg class="jv-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          {/* Turned over at zero, and thinned away on the way to it from either side. */}
          <linearGradient id={`${id}f`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2="100">
            <stop offset="0" class="up" stop-opacity="0.24" />
            <stop offset={zero() / 100} class="up" stop-opacity="0" />
            <stop offset={zero() / 100} class="down" stop-opacity="0" />
            <stop offset="1" class="down" stop-opacity="0.32" />
          </linearGradient>
          <clipPath id={`${id}u`}>
            <rect x="-5" y="-20" width="110" height={zero() + 20} />
          </clipPath>
          <clipPath id={`${id}d`}>
            <rect x="-5" y={zero()} width="110" height={120 - zero()} />
          </clipPath>
        </defs>
        <For each={props.ticks ?? []}>{(v) => <line x1="0" x2="100" y1={props.shape.y(v)} y2={props.shape.y(v)} class="jv-grid" classList={{ zero: v === 0 }} vector-effect="non-scaling-stroke" />}</For>
        <path d={`${line()}L100,${zero()}L0,${zero()}Z`} fill={`url(#${id}f)`} />
        <path d={line()} class="jv-line" clip-path={`url(#${id}u)`} vector-effect="non-scaling-stroke" />
        <path d={line()} class="jv-line down" clip-path={`url(#${id}d)`} vector-effect="non-scaling-stroke" />
      </svg>
      {props.end !== false && <i class="jv-dot" classList={{ down: last().y > zero() + 0.01 }} style={{ left: `${last().x}%`, top: `${last().y}%` }} />}
      {props.children}
    </>
  );
}
