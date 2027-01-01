// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Each chart's studies as its engine last listed them (id, label, lines), for
 * what outside the chart offers them: the alert form's rule lines.
 */
import { createSignal } from 'solid-js';
import type { StudyMeta } from '../engine/protocol';

const [lists, setLists] = createSignal<Record<string, StudyMeta[]>>({});

export const chartStudies = (panelId: string): StudyMeta[] => lists()[panelId] ?? [];

export function publishStudies(panelId: string, list: StudyMeta[]): void {
  setLists((all) => ({ ...all, [panelId]: list }));
}
