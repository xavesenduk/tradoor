// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * A table drawn on a chart: its words kept as one label, a tab between cells and a line for each row. Laid out here
 * for both sides, the page that says how large it is and the engine's file that draws it (engine/stickers.ts).
 */
export const TABLE_FONT = 12;
/** The cells' letters, the same on both sides. */
export const tableFont = (size = TABLE_FONT): string => `${size}px 'JetBrains Mono', ui-monospace, monospace`;
const ROW = 24;
const PAD = 8;
const LEAST = 44;
export const MAX_COLS = 12;
export const MAX_ROWS = 40;

/** Its rows, each as long as the longest: a cell not written is empty. */
export function tableCells(label: string | null): string[][] {
  const rows = (label ?? '').split('\n').slice(0, MAX_ROWS).map((r) => r.split('\t').slice(0, MAX_COLS));
  const wide = Math.max(1, ...rows.map((r) => r.length));
  return rows.map((r) => Array.from({ length: wide }, (_, i) => r[i] ?? ''));
}

export interface TableShape {
  cells: string[][];
  /** Each column's width, and the whole's width and height, in CSS pixels at its own size. */
  cols: number[];
  w: number;
  h: number;
  row: number;
  pad: number;
}

/** `measure` tells how wide some words are in `tableFont()`. */
export function tableShape(label: string | null, measure: (text: string) => number): TableShape {
  const cells = tableCells(label);
  const cols = cells[0]!.map((_, i) => Math.max(LEAST, Math.ceil(Math.max(...cells.map((r) => measure(r[i]!)))) + 2 * PAD));
  return { cells, cols, w: cols.reduce((a, b) => a + b, 0), h: cells.length * ROW, row: ROW, pad: PAD };
}
