// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * An API key an exchange made for tradoor (Connect with Bybit, Connect with
 * Bitget) comes from tradoor's server sealed to the trade worker that waits
 * for it, so that nothing between the two reads it. The worker makes a P-256
 * key pair for the one connection, whose private half no script can read out,
 * and sends the public half with its question; the server's half is in
 * `bins/server/src/sealed.rs`, which says how the two agree on the key.
 */
const P256 = { name: 'ECDH', namedCurve: 'P-256' };
const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

export interface Lock {
  /** The public half, for the server to seal to. */
  lock: string;
  /** What the server sealed to it, or null where it does not open. */
  open: (sealed: unknown) => Promise<Record<string, unknown> | null>;
}

/** A lock for one connection to one exchange. */
export const newLock = async (exchange: string) => lockOf((await crypto.subtle.generateKey(P256, false, ['deriveBits'])) as CryptoKeyPair, exchange);

/** The lock of a key pair. */
export async function lockOf(pair: CryptoKeyPair, exchange: string): Promise<Lock> {
  const mine = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return {
    lock: btoa(String.fromCharCode(...mine)),
    async open(sealed) {
      try {
        const { key, data } = sealed as { key: string; data: string };
        const theirs = bytes(key);
        const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', theirs, P256, false, []) }, pair.privateKey, 256);
        const info = new Uint8Array([...new TextEncoder().encode(`tradoor connect ${exchange}`), ...mine, ...theirs]);
        const from = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
        const aes = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info }, from, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
        // The key seals one answer alone, so its nonce is zeros.
        const text = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(12) }, aes, bytes(data)));
        try {
          return JSON.parse(new TextDecoder().decode(text));
        } finally {
          text.fill(0);
        }
      } catch {
        return null;
      }
    },
  };
}
