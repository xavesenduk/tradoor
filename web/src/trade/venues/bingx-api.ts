// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** Where BingX is, and how it knows a request for an account's: for `../core/bingx.ts`. */
import type { Network } from '../protocol';
import { hmac256hex, type Creds } from './rest';

export const HOSTS: Record<Network, { rest: string; streams: string; spotStreams: string }> = {
  mainnet: { rest: 'https://open-api.bingx.com', streams: 'wss://open-api-swap.bingx.com/swap-market', spotStreams: 'wss://open-api-ws.bingx.com/market' },
  // Its demo trades made-up dollars, VST, on perpetuals alone, with the same keys as the real one.
  testnet: { rest: 'https://open-api-vst.bingx.com', streams: 'wss://vst-open-api-ws.bingx.com/swap-market', spotStreams: '' },
};

/** Its perpetuals ping in a word, its spot in JSON; either answers ours the same way, which times the line. */
export const PING = { ping: { every: 15_000, text: 'Ping', pong: (raw: string) => raw === 'Pong' }, pong: (raw: string) => (raw === 'Ping' ? 'Pong' : undefined) };
export const SPOT_PING = { ping: { every: 15_000, text: '{"ping":"td","time":"td"}', pong: (_: string, m: any) => m?.pong === 'td' }, pong: (_: string, m: any) => (m?.ping ? { pong: m.ping, time: m.time } : undefined) };

/** It was asked for a kind of request too often, and takes none of it for a while. */
export const BUSY = new Set(['100410', '109429']);
/** When BingX takes a kind of request again: it says so to the millisecond, or it is five minutes for one asked too often. */
export const freeAt = (code: string, msg: string): number => {
  const at = Number(/\d{13}/.exec(msg)?.[0]);
  return at > Date.now() ? at : Date.now() + (code === '100410' ? 300_000 : 60_000);
};

export type Params = Record<string, string | number | undefined>;

/** A request's parameters, sorted and signed as they read; each value is encoded only after, on its way. */
export async function signedQuery(c: Creds, params: Params, at: number): Promise<string> {
  const given: Params = { ...params, timestamp: at };
  const all = Object.entries(given).flatMap(([k, v]): [string, string | number][] => (v === undefined || v === '' ? [] : [[k, v]])).sort(([a], [b]) => (a < b ? -1 : 1));
  const sign = await hmac256hex(c.s, all.map(([k, v]) => `${k}=${v}`).join('&'));
  return `${all.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}&signature=${sign}`;
}
