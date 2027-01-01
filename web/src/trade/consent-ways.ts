// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The exchanges whose own page connects them here, with no key to paste: the
 * server says which, for whoever asks. Its last answer is kept in this
 * browser and shown at once, so nothing moves when the new one comes.
 */
import { createSignal } from 'solid-js';
import { atHome } from '../lib/home';
import { authHeaders, session } from '../lib/owner';
import { readPref, writePref } from '../lib/prefs';
import { readSetup, type OauthSetup } from './bybit-oauth';

const ASKED = ['bybit', 'bitget'] as const;
type Asked = (typeof ASKED)[number];

/** What was kept; before any answer, all of them on tradoor's own site, and none on a server run elsewhere (local mode), which has no partner's keys. */
export const readWays = (kept: string | null, home = atHome()): readonly Asked[] => ASKED.filter((v) => (kept === null ? home : kept.split(',').includes(v)));

/** Whether an answer offers it: null where the server did not say, which changes nothing. A guest is refused (403) what is set up. */
export function offers(status: number | null, guest: boolean): boolean | null {
  if (status === null || status === 429 || status >= 500) return null;
  return (status >= 200 && status < 300) || (guest && status === 403);
}

const keptAs = (guest: boolean) => (guest ? 'consentWaysGuest' : 'consentWays');
const [ways, setWays] = createSignal<readonly Asked[]>(readWays(readPref(keptAs(!session()))));
const [setup, setSetup] = createSignal<OauthSetup | null>(null);
const [asking, setAsking] = createSignal(false);
let turn = 0;

/** The exchanges that connect by their own page, as last known. */
export const consentWays = (): readonly string[] => ways();
/** What Connect with Bybit needs, once the server has said. */
export const bybitSetup = setup;
/** Whether an answer is still on its way. */
export const askingWays = asking;

/** Asks the server again, for the account signed in now. */
export async function askConsentWays(): Promise<void> {
  const mine = ++turn;
  const guest = !session();
  setWays(readWays(readPref(keptAs(guest))));
  setSetup(null);
  setAsking(true);
  const said = await Promise.all(
    ASKED.map(async (v) => {
      const res = await fetch(`/api/oauth/${v}`, { headers: authHeaders() }).catch(() => null);
      const yes = offers(res?.status ?? null, guest);
      if (v !== 'bybit' || !res?.ok) return yes;
      const s = readSetup(await res.json().catch(() => null));
      if (mine === turn) setSetup(s);
      return !!s;
    }),
  );
  if (mine !== turn) return;
  const now = ASKED.filter((v, i) => said[i] ?? ways().includes(v));
  setAsking(false);
  if (now.join() !== ways().join()) setWays(now);
  if (said.some((s) => s !== null)) writePref(keptAs(guest), now.join());
}
