// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Hyperliquid's order API: where it is, how an action the order core wrote is
 * signed by the trading key, and the message the owner's wallet signs once to
 * approve that key. As hyperliquid-python-sdk does it (utils/signing.py,
 * exchange.py), whose test vectors hyperliquid.test.ts checks.
 *
 * Nothing here holds a key or reaches the network; the trade worker does both.
 */
import { pack, type Packable } from './msgpack';
import type { Network } from './protocol';
import { fromHex, toHex, type Signature, type Signer } from './signer';

export const API: Record<Network, { http: string; ws: string; app: string }> = {
  mainnet: { http: 'https://api.hyperliquid.xyz', ws: 'wss://api.hyperliquid.xyz/ws', app: 'https://app.hyperliquid.xyz' },
  testnet: { http: 'https://api.hyperliquid-testnet.xyz', ws: 'wss://api.hyperliquid-testnet.xyz/ws', app: 'https://app.hyperliquid-testnet.xyz' },
};

/** Nonces: the time in milliseconds, never the same twice, never going back. */
export class Nonces {
  private last = 0;
  next(): number {
    this.last = Math.max(Date.now(), this.last + 1);
    return this.last;
  }
}

/** A number in hex without its leading zeros, as `to_hex` writes `r` and `s`. */
const word = (b: Uint8Array) => `0x${toHex(b).replace(/^0+(?=.)/, '')}`;

export interface Signed {
  action: Packable;
  nonce: number;
  signature: { r: string; s: string; v: number };
  vaultAddress: string | null;
  expiresAfter: number | null;
}

/** The body `/exchange` takes for an action signed with the trading key. */
export function signAction(signer: Signer, key: Uint8Array, action: Packable, nonce: number, network: Network, vault: string | null = null, expiresAfter: number | null = null): Signed {
  const sig = signer.hyperliquid(pack(action), nonce, vault ? fromHex(vault) : null, expiresAfter, network === 'mainnet', key);
  if (!sig) throw new Error('The trading key is not a key');
  return { action, nonce, signature: { r: word(sig.r), s: word(sig.s), v: sig.v }, vaultAddress: vault, expiresAfter };
}

/** A wallet's 65-byte signature, `0x` r s v, as the API takes it. */
export function splitSignature(hex: string): Signature & { hex: { r: string; s: string; v: number } } {
  const b = fromHex(hex);
  if (b.length !== 65) throw new Error('The wallet gave no signature');
  const v = b[64]! < 27 ? b[64]! + 27 : b[64]!;
  return { r: b.slice(0, 32), s: b.slice(32, 64), v, hex: { r: word(b.slice(0, 32)), s: word(b.slice(32, 64)), v } };
}

/**
 * The message the owner's wallet signs to approve a trading key (EIP-712,
 * `eth_signTypedData_v4`), and the action sent with that signature. The
 * domain's chain is the wallet's own: wallets refuse any other. A name gives
 * the key one of the three named places, and `valid_until` after it an expiry;
 * approving the same name again replaces the key it had.
 */
export function approveAgent(o: { network: Network; walletChain: number; agent: string; name: string; validUntil?: number; nonce: number }) {
  const agentName = o.validUntil ? `${o.name} valid_until ${o.validUntil}` : o.name;
  const hyperliquidChain = o.network === 'mainnet' ? 'Mainnet' : 'Testnet';
  const message = { hyperliquidChain, agentAddress: o.agent.toLowerCase(), agentName, nonce: o.nonce };
  const typed = {
    domain: { name: 'HyperliquidSignTransaction', version: '1', chainId: o.walletChain, verifyingContract: '0x0000000000000000000000000000000000000000' },
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' },
      ],
      'HyperliquidTransaction:ApproveAgent': [
        { name: 'hyperliquidChain', type: 'string' },
        { name: 'agentAddress', type: 'address' },
        { name: 'agentName', type: 'string' },
        { name: 'nonce', type: 'uint64' },
      ],
    },
    primaryType: 'HyperliquidTransaction:ApproveAgent',
    message,
  };
  const action = { type: 'approveAgent', signatureChainId: `0x${o.walletChain.toString(16)}`, hyperliquidChain, agentAddress: message.agentAddress, agentName, nonce: o.nonce };
  return { typed, action };
}
