// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Lighter, as all of tradoor that talks to it needs it: where it is, how it is
 * read and sent what is signed, and tradoor's own names for orders there. The
 * signer is in `lighter-signer.ts`.
 */
import { LIGHTER_TAG } from './counted';
import type { Network } from './protocol';

export const LIGHTER: Record<Network, { http: string; ws: string; chain: number; app: string }> = {
  mainnet: { http: 'https://mainnet.zklighter.elliot.ai', ws: 'wss://mainnet.zklighter.elliot.ai/stream', chain: 304, app: 'https://app.lighter.xyz' },
  testnet: { http: 'https://api.testnet.lighter.xyz', ws: 'wss://api.testnet.lighter.xyz/stream', chain: 300, app: 'https://testnet.app.lighter.xyz' },
};

/** The API key index tradoor takes unless told otherwise: one of its own, so no other app's key is replaced. */
export const TRADOOR_KEY_INDEX = 128;

/** An auth token is good for so long, seconds: Lighter takes none of eight hours or more. */
export const PASS_S = 7 * 3600;

/** A transaction as the signer gives it back. */
export interface Tx {
  txType: number;
  txInfo: string;
}

const answer = (res: Response): Promise<any> => res.json().catch(() => ({ code: res.status, message: `Lighter answered ${res.status}` }));

/** A read of its REST; its refusal thrown in words. */
export async function lighterGet(network: Network, path: string, auth?: string): Promise<any> {
  const body = await answer(await fetch(`${LIGHTER[network].http}${path}`, auth ? { headers: { Authorization: auth } } : {}));
  if (body.code && body.code !== 200) throw new Error(body.message ?? `Lighter answered ${body.code}`);
  return body;
}

/** Transactions as its REST takes them: one, or several as a batch. */
export const lighterForm = (txs: Tx[]): string =>
  (txs.length === 1 ? new URLSearchParams({ tx_type: String(txs[0]!.txType), tx_info: txs[0]!.txInfo }) : new URLSearchParams({ tx_types: JSON.stringify(txs.map((t) => t.txType)), tx_infos: JSON.stringify(txs.map((t) => t.txInfo)) })).toString();
export const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

/** Sends signed transactions; the refusal in words, or null. */
export async function lighterSend(network: Network, txs: Tx[]): Promise<{ error: string | null; hash?: string }> {
  const r = await answer(await fetch(`${LIGHTER[network].http}/api/v1/${txs.length === 1 ? 'sendTx' : 'sendTxBatch'}`, { method: 'POST', headers: FORM, body: lighterForm(txs) }));
  return r.code === 200 ? { error: null, hash: r.tx_hash } : { error: r.message ?? `Refused (${r.code})` };
}
