// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** A chart table's cells to type in, as it is placed (Stamps.tsx) and in its settings. Cells copied from a spreadsheet are pasted over those from the one pasted into. */
import { Index } from 'solid-js';
import { tl, tlf } from '../lib/i18n';
import { MAX_COLS, MAX_ROWS, tableCells, tableFont, tableShape } from '../lib/table-shape';
import './stamps.css';

/** A table's first cells, and the most its words may come to, as the server has it. */
export const NEW_TABLE = '\t\t\n\t\t\n\t\t';
const MOST_WORDS = 5_000;

export const tableLabel = (cells: string[][]): string => cells.map((r) => r.join('\t')).join('\n');

/** `block`, a spreadsheet's cells as it copies them, laid over `cells` from one of them on: wider and longer as it needs, as far as a table goes. */
export function pasted(cells: string[][], row: number, col: number, block: string): string[][] {
  const put = block.replace(/\r/g, '').replace(/\n$/, '').split('\n').map((r) => r.split('\t'));
  const rows = Math.min(MAX_ROWS, Math.max(cells.length, row + put.length));
  const cols = Math.min(MAX_COLS, Math.max(cells[0]!.length, col + Math.max(...put.map((r) => r.length))));
  return Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_, j) => put[i - row]?.[j - col] ?? cells[i]?.[j] ?? ''));
}

let ruler: CanvasRenderingContext2D | null = null;
const measure = (text: string): number => {
  ruler ??= document.createElement('canvas').getContext('2d')!;
  ruler.font = tableFont();
  return ruler.measureText(text).width;
};
/** How wide a table stands and how tall for its width; its words as large as they were where it is one changed. */
export function tableFit(label: string, was?: { label: string | null; size: number }): { size: number; ratio: number } {
  const shape = tableShape(label, measure);
  const scale = was ? was.size / tableShape(was.label, measure).w : 1;
  return { size: Math.round(shape.w * scale), ratio: Number((shape.h / shape.w).toFixed(4)) };
}

export function TableGrid(props: { label: string; onChange(label: string): void }) {
  const cells = () => tableCells(props.label);
  const give = (next: string[][]) => {
    const label = tableLabel(next);
    if (label.length <= MOST_WORDS) props.onChange(label);
  };
  const edit = (row: number, col: number, words: string) => give(cells().map((r, i) => (i === row ? r.map((c, j) => (j === col ? words : c)) : r)));
  const cols = () => cells()[0]!.length;
  return (
    <div class="cellgrid">
      <div class="cellgrid-cells" style={{ 'grid-template-columns': `repeat(${cols()}, minmax(72px, 1fr))` }}>
        <Index each={cells()}>
          {(row, i) => (
            <Index each={row()}>
              {(cell, j) => (
                <input
                  value={cell()}
                  aria-label={tlf('Row {0}, column {1}', i + 1, j + 1)}
                  onInput={(e) => {
                    edit(i, j, e.currentTarget.value);
                    // Past what a table's words may come to it stays as it was, here too.
                    if (e.currentTarget.value !== cell()) e.currentTarget.value = cell();
                  }}
                  onPaste={(e) => {
                    const block = e.clipboardData?.getData('text/plain') ?? '';
                    if (!/[\t\n]/.test(block.trimEnd())) return;
                    e.preventDefault();
                    give(pasted(cells(), i, j, block));
                  }}
                />
              )}
            </Index>
          )}
        </Index>
      </div>
      <div class="cellgrid-acts">
        <button type="button" class="dbtn" disabled={cells().length >= MAX_ROWS} onClick={() => give([...cells(), cells()[0]!.map(() => '')])}>
          {tl('Add row')}
        </button>
        <button type="button" class="dbtn" disabled={cells().length < 2} onClick={() => give(cells().slice(0, -1))}>
          {tl('Remove row')}
        </button>
        <button type="button" class="dbtn" disabled={cols() >= MAX_COLS} onClick={() => give(cells().map((r) => [...r, '']))}>
          {tl('Add column')}
        </button>
        <button type="button" class="dbtn" disabled={cols() < 2} onClick={() => give(cells().map((r) => r.slice(0, -1)))}>
          {tl('Remove column')}
        </button>
      </div>
    </div>
  );
}
