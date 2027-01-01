// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Who hears where a chart stands after each frame its engine draws. The engine
 * tells one port a chart; where the Spaghetti Chart and the order book heatmap
 * are both on, the first hears it and passes it on to the other's port.
 */
import { createSignal } from 'solid-js';

type Take = (port: MessagePort | null) => void;

const [takers, setTakers] = createSignal<ReadonlyMap<string, Take>>(new Map());

/** The layer that passes a chart's view on, where one is on it. */
export const passesOn = (chart: string): Take | undefined => takers().get(chart);

/** This layer passes `chart`'s view on, until what is given back is called. */
export function passOn(chart: string, take: Take): () => void {
  setTakers((t) => new Map(t).set(chart, take));
  return () => setTakers((t) => new Map([...t].filter(([c]) => c !== chart)));
}
