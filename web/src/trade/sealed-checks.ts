// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** For the tests alone: a pretend server's answer, sealed to a page's lock as bins/server/src/sealed.rs seals it. */
export async function sealedTo(lock: string, exchange: string, what: unknown) {
  const P256 = { name: 'ECDH', namedCurve: 'P-256' };
  const theirs = Uint8Array.from(atob(lock), (c) => c.charCodeAt(0));
  const pair = (await crypto.subtle.generateKey(P256, false, ['deriveBits'])) as CryptoKeyPair;
  const mine = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', theirs, P256, false, []) }, pair.privateKey, 256);
  const info = new Uint8Array([...new TextEncoder().encode(`tradoor connect ${exchange}`), ...theirs, ...mine]);
  const aes = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info }, await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']), { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: new Uint8Array(12) }, aes, new TextEncoder().encode(JSON.stringify(what))));
  const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
  return { sealed: { key: b64(mine), data: b64(data) } };
}
