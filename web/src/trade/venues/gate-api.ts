// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** Where Gate is, and how it knows a request for an account's: for `../core/gate.ts`. */
import { PARTNER } from '../partner';
import type { Network } from '../protocol';
import { hmac512hex, sha512hex, type Creds } from './rest';

/** Its REST, and its two sockets: the perpetuals', and spot's. */
export const GATE: Record<Network, { rest: string; ws: string; spot: string }> = {
  mainnet: { rest: 'https://api.gateio.ws', ws: 'wss://fx-ws.gateio.ws/v4/ws/usdt', spot: 'wss://api.gateio.ws/ws/v4/' },
  testnet: { rest: 'https://api-testnet.gateapi.io', ws: 'wss://ws-testnet.gate.com/v4/ws/futures/usdt', spot: 'wss://ws-testnet.gate.com/v4/ws/spot' },
};

/** Gate counts time in seconds. */
export const secs = (ms: number): number => Math.floor(ms / 1000);

/** A WebSocket API request's signature: event, channel, the request as it goes and the time, a line each. */
export const apiSignText = (channel: string, param: string, time: number): string => `api\n${channel}\n${param}\n${time}`;
/** A REST request's: method, path, query, the body's SHA-512 and the time, a line each. */
export const restSignText = async (method: string, path: string, query: string, body: string, time: number): Promise<string> => `${method}\n${path}\n${query}\n${await sha512hex(body)}\n${time}`;

export async function signedHeaders(c: Creds, time: number, method: string, path: string, query: string, body: string): Promise<Record<string, string>> {
  return { KEY: c.k, Timestamp: String(time), SIGN: await hmac512hex(c.s, await restSignText(method, path, query, body, time)) };
}

/** A login. The perpetuals' signs its parameters, which are none; spot's leaves their line empty. */
export async function login(kind: 'futures' | 'spot', c: Creds, time: number): Promise<object> {
  const channel = `${kind}.login`;
  const signature = await hmac512hex(c.s, apiSignText(channel, kind === 'spot' ? '' : '{}', time));
  return { time, channel, event: 'api', payload: { req_id: 'login', timestamp: String(time), api_key: c.k, signature, ...(kind === 'spot' ? {} : { req_param: {} }) } };
}

/** An order sent, moved or cancelled over a socket: `param` goes as it was signed. */
export async function asked(id: string, channel: string, param: string, c: Creds, time: number): Promise<string> {
  const signature = await hmac512hex(c.s, apiSignText(channel, param, time));
  const from = channel.endsWith('.order_place') ? `,"req_header":${JSON.stringify({ 'X-Gate-Channel-Id': PARTNER.gate })}` : '';
  return `{"time":${time},"channel":${JSON.stringify(channel)},"event":"api","payload":{"req_id":${JSON.stringify(id)},"timestamp":"${time}","api_key":${JSON.stringify(c.k)},"signature":"${signature}","req_param":${param}${from}}}`;
}

/** What a socket tells of an account, each asked for with a signature of its own. */
export function follows(kind: 'futures' | 'spot', uid: string, c: Creds, time: number): Promise<object[]> {
  const of: [string, string[]?][] = kind === 'spot' ? [['orders', ['!all']], ['usertrades', ['!all']], ['balances']] : [['orders', [uid, '!all']], ['usertrades', [uid, '!all']], ['positions', [uid, '!all']], ['balances', [uid]], ['autoorders', [uid, '!all']]];
  return Promise.all(
    of.map(async ([what, payload]) => {
      const channel = `${kind}.${what}`;
      return { time, channel, event: 'subscribe', ...(payload ? { payload } : {}), auth: { method: 'api_key', KEY: c.k, SIGN: await hmac512hex(c.s, `channel=${channel}&event=subscribe&time=${time}`) } };
    }),
  );
}
