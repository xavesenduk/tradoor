// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The minutes whose taker flow ran hard, for the charts to mark.
 *
 * Kept for the page rather than for one chart: two charts on the same market
 * ask once between them, and a chart mounted afresh — a tab switched away from
 * and back — draws what the page already knows instead of an empty chart
 * waiting on a request.
 */
import { createStore } from 'solid-js/store';
import { api, type FlowMinute } from './api';

/** How often a market's marks are asked for again while a chart shows it. */
const POLL_MS = 15_000;
/** Single orders are marked as they come. */
const ORDERS_MS = 5_000;

const [marks, setMarks] = createStore<Record<string, FlowMinute[]>>({});
/** What the page knows of the minutes `query` marks (lib/flow `flowQuery`), the hardest first; empty until it has asked. */
export const flowMarks = (query: string): FlowMinute[] => marks[query] ?? [];

interface Watcher {
  readers: number;
  timer: ReturnType<typeof setInterval>;
}

const watchers = new Map<string, Watcher>();

async function read(query: string): Promise<void> {
  try {
    const { minutes } = await api.flowMinutes(query);
    setMarks(query, minutes.sort((a, b) => Math.abs(b.deltaUsd) - Math.abs(a.deltaUsd)));
  } catch {
    // A server that follows no flow simply has none to mark.
  }
}

/** Follow the marks of `query` until the returned function is called. */
export function watchFlowMarks(query: string): () => void {
  const held = watchers.get(query);
  if (held) {
    held.readers += 1;
  } else {
    void read(query);
    watchers.set(query, { readers: 1, timer: setInterval(() => void read(query), query.startsWith('o') ? ORDERS_MS : POLL_MS) });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const watcher = watchers.get(query);
    if (!watcher) return;
    watcher.readers -= 1;
    if (watcher.readers > 0) return;
    clearInterval(watcher.timer);
    watchers.delete(query);
  };
}
