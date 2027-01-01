// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** A pasted Bybit key in the trade worker: one made for Tradoor Terminal is good from tradoor's server alone, and is kept as bound to it. */
import { assertEquals } from 'jsr:@std/assert';
import { connect } from './connect.ts';
import { BYBIT } from './core/bybit.ts';
import { compiled } from './core/checks.ts';
import { tried } from './core/hub.ts';
import { BYBIT_SITES, type BybitSite } from './bybit-sites.ts';
import type { AccountRef } from './protocol.ts';
import type { Env } from './venues/common.ts';

const GOOD = { retCode: 0, result: { uta: 1, readOnly: 0, permissions: { ContractTrade: ['Order', 'Position'], Wallet: [] }, ips: ['203.0.113.7'] } };
const ELSEWHERE = { retCode: 10010, retMsg: 'Unmatched IP' };

/** Bybit's answer to this browser, and to tradoor's server; what was asked, and what was kept. */
async function run(here: unknown, there: unknown, site?: BybitSite) {
  const asked: string[] = [];
  const hosts: string[] = [];
  const kept: Omit<AccountRef, 'id' | 'created'>[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    const relayed = url.startsWith('/api/trade/bybit');
    if (!url.includes('/market/')) {
      asked.push(relayed ? 'server' : 'Bybit');
      hosts.push(relayed ? `server for ${JSON.parse(String(init?.body)).site}` : new URL(url).host);
    }
    return Promise.resolve(Response.json(url.includes('/market/') ? { time: Date.now() } : relayed ? there : here));
  }) as typeof fetch;
  try {
    const env = { say() {}, activity: () => () => {}, secret: async () => null, auth: () => ({}) } as unknown as Env;
    const no = await connect(
      { tried: (_, network, key, bound, on) => tried(BYBIT, compiled(), network, env, key, bound, on), keep: (ref) => (kept.push(ref), Promise.resolve(null)), auth: () => ({}) },
      'bybit',
      'mainnet',
      'Mine',
      { k: 'by_1', s: 's' },
      false,
      site,
    );
    return { no, asked, bound: kept.map((r) => r.bound === true), hosts, sites: kept.map((r) => r.site) };
  } finally {
    globalThis.fetch = real;
  }
}

const said = ({ no, asked, bound }: Awaited<ReturnType<typeof run>>) => ({ no, asked, bound });

Deno.test("a key made for Tradoor Terminal is tried through tradoor's server, and kept as bound to it", async () => {
  assertEquals(said(await run(ELSEWHERE, GOOD)), { no: null, asked: ['Bybit', 'server'], bound: [true] });
});

Deno.test('a key good from this browser never goes through the server', async () => {
  assertEquals(said(await run(GOOD, ELSEWHERE)), { no: null, asked: ['Bybit'], bound: [false] });
});

Deno.test('a key bound to some other address is refused in words, and not kept', async () => {
  assertEquals(said(await run(ELSEWHERE, ELSEWHERE)), { no: 'This API key is bound to another IP address: on Bybit, take its IP addresses off', asked: ['Bybit', 'server'], bound: [] });
});

Deno.test("a key of a country's site is tried there, straight and through the server, and kept with it", async () => {
  for (const site of Object.keys(BYBIT_SITES) as BybitSite[]) {
    const host = `api.${BYBIT_SITES[site].domain}`;
    const a = await run(GOOD, ELSEWHERE, site);
    assertEquals([a.no, a.hosts, a.sites], [null, [host], [site]]);
    const b = await run(ELSEWHERE, GOOD, site);
    assertEquals([b.no, b.hosts, b.sites, b.bound], [null, [host, `server for ${site}`], [site], [true]]);
  }
  const plain = await run(ELSEWHERE, GOOD);
  assertEquals([plain.hosts, plain.sites], [['api.bybit.com', 'server for undefined'], [undefined]]);
});

Deno.test('a key Bybit does not know says to look at the site as well', async () => {
  const { no, sites } = await run({ retCode: 10003, retMsg: 'API key is invalid.' }, GOOD);
  assertEquals([no, sites], ['Bybit does not know this API key: check it is whole, and that the Bybit site chosen is the one it was made on', []]);
});

Deno.test("an account's own sockets open on its site, and name it to the server", async () => {
  for (const site of [undefined, 'id'] as const) {
    const opened: unknown[] = [];
    const hub = { network: 'mainnet', env: {}, reach: { socket: (url: string, by: { site?: string }) => (opened.push([url, by.site]), Promise.reject(new Error('enough'))) } };
    const way = () => ({ link() {}, up() {}, down() {}, hear() {} });
    const lines = BYBIT.lines({ hub, ref: { site }, line: way } as never) as unknown as { o: { open: () => Promise<unknown> } }[];
    for (const l of lines) await l.o.open().catch(() => {});
    const host = site ? 'stream.bybit.id' : 'stream.bybit.com';
    assertEquals(opened, [[`wss://${host}/v5/trade`, site], [`wss://${host}/v5/private`, site]]);
  }
});
