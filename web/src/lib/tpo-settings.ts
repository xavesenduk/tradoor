// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * TPO settings as a chart keeps them: only what differs from the defaults —
 * colours left to the theme — which are listed here and are the
 * engine's defaults too. The dialog's layout
 * — tabs, names, hints — is in tpo-schema, loaded with it.
 */

export type TpoSettings = Record<string, string>;

const flag = (on: boolean) => (on ? '1' : '0');

/** Four sessions to start from, in UTC: start–end and a colour each. */
export const DEFAULT_SESSIONS = '0000-0600#e3cd2a,0600-1200#c8202e,1200-2000#2f5bd8,2000-0000#2aa12a';

/** A colour left to the theme: worked out from its three TPO colours and its candles'. */
const THEMED = '';

export const TPO_DEFAULTS: Readonly<Record<string, string>> = {
  // General
  rowTicks: '0',
  profileColor: THEMED,
  blockMode: 'brightness',
  heatLow: '#d32f2f',
  heatHigh: '#ffd54f',
  highlight: flag(true),
  startColor: THEMED,
  endColor: THEMED,
  hideText: flag(false),
  letters: flag(false),
  spacing: '5',
  // Session
  sessions: DEFAULT_SESSIONS,
  sessionHeader: flag(false),
  // Point of control
  poc: flag(true),
  pocWidth: '2',
  pocColor: THEMED,
  pocRayColor: THEMED,
  nakedPoc: flag(false),
  pocScale: flag(true),
  // Value area
  vaPct: '70',
  vaColor: THEMED,
  vaRays: flag(true),
  vaRayColor: THEMED,
  nakedVa: flag(false),
  fillVa: flag(false),
  fillVaColor: THEMED,
  // Single prints
  singlePrints: flag(false),
  singlePrintColor: THEMED,
  singlePrintRayColor: THEMED,
  nakedSinglePrints: flag(true),
  // Poor high, poor low
  poor: flag(false),
  poorColor: THEMED,
  nakedPoor: flag(false),
  // Initial balance
  ib: flag(false),
  ibColor: THEMED,
  ibCandles: '2',
  ibTargets: flag(true),
  // Labels
  tailLabels: flag(false),
  spLabels: flag(true),
  pocTag: flag(false),
  // Header stats
  stats: flag(false),
  statShape: flag(true),
  statRange: flag(true),
  statOpen: flag(true),
  // Day type
  dayType: flag(false),
  dayExt: '0.1',
  dayTrend: '2.5',
  dayNarrow: '0.6',
  // Volume profile
  vp: flag(false),
  vpBuy: THEMED,
  vpSell: THEMED,
  vpColor: THEMED,
  vpMode: 'standard',
  vpOrigin: 'right',
  vpWidth: '1',
  vpVaRays: flag(false),
  vpVaColor: THEMED,
  vpNakedVa: flag(false),
  vpVaPct: '70',
  vpLabels: flag(true),
  vpLabelColor: THEMED,
  vpPoc: flag(false),
  vpPocColor: THEMED,
  vpNakedPoc: flag(false),
  vpHideText: flag(false),
  vpBinFilter: '0',
};

/** The value in force: the chart's own, or the default. */
export const tpoValue = (settings: TpoSettings | undefined, key: string): string => settings?.[key] ?? TPO_DEFAULTS[key] ?? '';

/** What the engine is sent: known keys only, `key=value;key=value`. */
export function serializeTpo(settings: TpoSettings | undefined): string {
  return Object.entries(settings ?? {})
    .filter(([key, value]) => key in TPO_DEFAULTS && !/[;=]/.test(value))
    .map(([key, value]) => `${key}=${value}`)
    .join(';');
}
