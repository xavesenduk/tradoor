// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** The exchanges the order core runs, as `venues/index.ts` loads them: each has a module of its own, fetched and compiled once. */
import binance from '../../wasm/order/order-binance.wasm?url';
import bingx from '../../wasm/order/order-bingx.wasm?url';
import bitget from '../../wasm/order/order-bitget.wasm?url';
import bitunix from '../../wasm/order/order-bitunix.wasm?url';
import bybit from '../../wasm/order/order-bybit.wasm?url';
import gate from '../../wasm/order/order-gate.wasm?url';
import hl from '../../wasm/order/order-hyperliquid.wasm?url';
import lt from '../../wasm/order/order-lighter.wasm?url';
import okx from '../../wasm/order/order-okx.wasm?url';
import type { Venue } from '../protocol';
import type { VenueDeps, VenueModule } from '../venues/index';
import { BINANCE } from './binance';
import { BINGX } from './bingx';
import { BITGET } from './bitget';
import { BITUNIX } from './bitunix';
import { BYBIT } from './bybit';
import { GATE } from './gate';
import { CoreConn, CoreHub, tried, type Exchange } from './hub';
import { hyperliquid } from './hyperliquid';
import { lighter } from './lighter';
import { compiled } from './module';
import { OKX } from './okx';

function on(url: string, own: Exchange | ((deps: VenueDeps) => Exchange)): VenueModule {
  let core: Promise<WebAssembly.Module> | undefined;
  const load = () => (core ??= compiled(url).catch((e) => ((core = undefined), Promise.reject(e))));
  const module: VenueModule = { hub: (network, env, deps) => new CoreHub(typeof own === 'function' ? own(deps) : own, network, env, load), conn: (ref, hub) => new CoreConn(ref, hub as CoreHub) };
  // Those of a wallet are asked for by the worker, and need none of it.
  return typeof own === 'function' ? module : { ...module, tried: async (network, env, key, bound, site) => tried(own, await load(), network, env, key, bound, site) };
}

export const EXCHANGES: Record<Exclude<Venue, 'paper'>, VenueModule> = {
  binance: on(binance, BINANCE),
  bingx: on(bingx, BINGX),
  bitget: on(bitget, BITGET),
  bitunix: on(bitunix, BITUNIX),
  bybit: on(bybit, BYBIT),
  gate: on(gate, GATE),
  hyperliquid: on(hl, (d) => hyperliquid(d.hlSigner)),
  lighter: on(lt, (d) => lighter(d.lighterSigner)),
  okx: on(okx, OKX),
};
