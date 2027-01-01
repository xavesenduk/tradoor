// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** Where Binance is, perpetuals and spot, and how it knows a request for an account's: for `../core/binance.ts`. */
import type { Network } from '../protocol';
import { ed25519b64, hmac256hex, type Creds } from './rest';

export const HOSTS: Record<Network, { rest: string; orders: string; streams: string; spot: string; spotOrders: string; spotStreams: string }> = {
  mainnet: { rest: 'https://fapi.binance.com', orders: 'wss://ws-fapi.binance.com/ws-fapi/v1', streams: 'wss://fstream.binance.com', spot: 'https://api.binance.com', spotOrders: 'wss://ws-api.binance.com/ws-api/v3', spotStreams: 'wss://stream.binance.com:9443/ws' },
  testnet: { rest: 'https://demo-fapi.binance.com', orders: 'wss://testnet.binancefuture.com/ws-fapi/v1', streams: 'wss://demo-fstream.binance.com', spot: 'https://demo-api.binance.com', spotOrders: 'wss://demo-ws-api.binance.com/ws-api/v3', spotStreams: 'wss://demo-stream.binance.com/ws' },
};

export type Params = Record<string, string | number | undefined>;

const given = (p: Params) => Object.entries(p).filter((e): e is [string, string | number] => e[1] !== undefined && e[1] !== '');
/** HMAC with the key's secret, or Ed25519 where the key is a pair its owner made. */
const sign = (c: Creds, text: string): Promise<string> => (c.s.includes('PRIVATE KEY') ? ed25519b64 : hmac256hex)(c.s, text);

/** A socket request's parameters, signed: sorted, as Binance puts them together itself. */
export async function signedParams(c: Creds, params: Params, at: number): Promise<Record<string, string | number>> {
  const all = given({ ...params, apiKey: c.k, timestamp: at }).sort(([a], [b]) => (a < b ? -1 : 1));
  return { ...Object.fromEntries(all), signature: await sign(c, all.map(([k, v]) => `${k}=${v}`).join('&')) };
}

/** A REST request's query, signed as it is sent. */
export async function signedQuery(c: Creds, params: Params, at: number): Promise<string> {
  const q = given({ ...params, timestamp: at }).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  return `${q}&signature=${encodeURIComponent(await sign(c, q))}`;
}

/** The WebSocket APIs' own ping, answered with nothing. */
export const PING = { every: 15_000, text: '{"id":"ping","method":"ping"}', pong: (_: string, m: any) => m?.id === 'ping' };
/** Its streams have none: asked what they are subscribed to, they answer all the same. */
export const STREAM_PING = { every: 15_000, text: '{"method":"LIST_SUBSCRIPTIONS","id":1}', pong: (_: string, m: any) => m?.id === 1 && Array.isArray(m.result) };
