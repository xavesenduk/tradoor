// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

//! An API key on its way to the page that connects an account (Connect with
//! Bybit, Connect with Bitget), sealed so that only that page's trade worker
//! opens it: whoever carries the answer between them, Cloudflare first, reads
//! nothing of it. The worker makes a P-256 key pair for the one connection and
//! sends its public half (`web/src/trade/sealed.ts`); this server makes one
//! too, and what the two agree on (ECDH), through HKDF-SHA-256 with both public
//! halves and the exchange's name, is the AES-256-GCM key of this one answer.
//!
//! It does not guard against this server itself, which has the key in hand,
//! nor against someone who can change what passes and not only read it.

use aws_lc_rs::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use aws_lc_rs::agreement::{agree_ephemeral, EphemeralPrivateKey, UnparsedPublicKey, ECDH_P256};
use aws_lc_rs::hkdf::{Salt, HKDF_SHA256};
use aws_lc_rs::rand::SystemRandom;
use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use serde_json::{json, Value};

use crate::api::{ApiError, ApiResult};

/// What a page from before this server is told: it sent no public half.
const OLD_PAGE: &str = "This tradoor page is out of date: reload it, then connect again";

/// A seal for one answer to one page.
pub struct Seal {
    key: LessSafeKey,
    public: Vec<u8>,
}

impl Seal {
    /// To the page's public half, as it came: made before the exchange is asked for a key, so that none is made for a
    /// page that could not open it.
    pub fn to(page: &str, exchange: &str) -> ApiResult<Seal> {
        if page.is_empty() {
            return Err(ApiError::bad_request(OLD_PAGE));
        }
        Seal::agreed(page, exchange).ok_or_else(|| ApiError::bad_request("not a public key to seal an API key to"))
    }

    fn agreed(page: &str, exchange: &str) -> Option<Seal> {
        // Uncompressed: 4, then both coordinates.
        let page = STANDARD.decode(page).ok().filter(|p| p.len() == 65 && p[0] == 4)?;
        let mine = EphemeralPrivateKey::generate(&ECDH_P256, &SystemRandom::new()).ok()?;
        let public = mine.compute_public_key().ok()?.as_ref().to_vec();
        let key = agree_ephemeral(mine, UnparsedPublicKey::new(&ECDH_P256, &page), (), |shared| {
            let info: [&[u8]; 4] = [b"tradoor connect ", exchange.as_bytes(), &page, &public];
            let prk = Salt::new(HKDF_SHA256, &[]).extract(shared);
            prk.expand(&info, &AES_256_GCM).map(|okm| LessSafeKey::new(UnboundKey::from(okm))).map_err(|_| ())
        })
        .ok()?;
        Some(Seal { key, public })
    }

    /// The answer: this server's public half and the sealed text. The key seals this once, so its nonce may be zeros.
    pub fn close(self, what: &Value) -> ApiResult<Value> {
        let mut data = what.to_string().into_bytes();
        self.key
            .seal_in_place_append_tag(Nonce::assume_unique_for_key([0; 12]), Aad::empty(), &mut data)
            .map_err(|_| ApiError(axum::http::StatusCode::INTERNAL_SERVER_ERROR, "the API key could not be sealed".into()))?;
        Ok(json!({ "sealed": { "key": STANDARD.encode(&self.public), "data": STANDARD.encode(&data) } }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use aws_lc_rs::agreement::{agree, PrivateKey};

    /// A page's own opening of an answer, as web/src/trade/sealed.ts does it.
    fn opened(mine: &PrivateKey, exchange: &str, answer: &Value) -> Option<Value> {
        let part = |k: &str| STANDARD.decode(answer["sealed"][k].as_str().unwrap()).unwrap();
        let (theirs, mut data, page) = (part("key"), part("data"), mine.compute_public_key().unwrap());
        let key = agree(mine, UnparsedPublicKey::new(&ECDH_P256, &theirs), (), |shared| {
            let info: [&[u8]; 4] = [b"tradoor connect ", exchange.as_bytes(), page.as_ref(), &theirs];
            let prk = Salt::new(HKDF_SHA256, &[]).extract(shared);
            prk.expand(&info, &AES_256_GCM).map(|okm| LessSafeKey::new(UnboundKey::from(okm))).map_err(|_| ())
        })
        .unwrap();
        let text = key.open_in_place(Nonce::assume_unique_for_key([0; 12]), Aad::empty(), &mut data).ok()?;
        serde_json::from_slice(text).ok()
    }

    fn page() -> (PrivateKey, String) {
        let mine = PrivateKey::generate(&ECDH_P256).unwrap();
        let public = STANDARD.encode(mine.compute_public_key().unwrap().as_ref());
        (mine, public)
    }

    #[test]
    fn only_the_page_it_is_for_opens_it() {
        let (mine, public) = page();
        let key = json!({ "api_key": "bg_1", "api_secret": "hush", "passphrase": "p" });
        let answer = Seal::to(&public, "bitget").ok().unwrap().close(&key).ok().unwrap();
        let said = answer.to_string();
        assert!(!said.contains("bg_1") && !said.contains("hush") && !said.contains("api_secret"), "{said}");
        assert_eq!(opened(&mine, "bitget", &answer), Some(key.clone()));
        assert_eq!(opened(&page().0, "bitget", &answer), None, "another page's key");
        assert_eq!(opened(&mine, "bybit", &answer), None, "another exchange's answer");
        let again = Seal::to(&public, "bitget").ok().unwrap().close(&key).ok().unwrap();
        assert_ne!(answer, again, "a key pair of this server's for each answer");
    }

    #[test]
    fn what_is_no_public_key_is_refused() {
        let (_, public) = page();
        let mut off = STANDARD.decode(&public).unwrap();
        off[64] ^= 1;
        for bad in ["not base64!", "AAAA", &STANDARD.encode([4u8; 65]), &STANDARD.encode(off)] {
            assert!(Seal::to(bad, "bitget").is_err(), "{bad}");
        }
        assert_eq!(Seal::to("", "bitget").err().unwrap().1, OLD_PAGE);
    }

    /// Prints an answer sealed to `PAGE`, for the browser's own test of it (web/src/trade/sealed.test.ts).
    #[test]
    #[ignore = "makes the browser test's example: PAGE=<its public half> cargo test ... -- --ignored --nocapture an_answer"]
    fn an_answer() {
        let key = json!({ "api_key": "bg_example", "api_secret": "a secret, + and /", "passphrase": "pass" });
        println!("{}", Seal::to(&std::env::var("PAGE").unwrap(), "bitget").ok().unwrap().close(&key).ok().unwrap());
    }
}
