//! HMAC-SHA256 stream tokens — mirrors backend/src/stream/index.ts.
//!
//! Token = base64url("<titleId>|<file>|<subject>|<expUnix>") + "." + base64url(HMAC)

use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64U;
use base64::Engine;
use hmac::{Hmac, Mac};
use sha2::Sha256;

type HmacSha256 = Hmac<Sha256>;

fn b64u(data: &[u8]) -> String {
    B64U.encode(data)
}

fn b64u_decode(s: &str) -> Option<Vec<u8>> {
    B64U.decode(s).ok()
}

fn hmac_b64u(secret: &[u8], msg: &[u8]) -> String {
    let mut mac = HmacSha256::new_from_slice(secret).expect("HMAC accepts any key length");
    mac.update(msg);
    let out = mac.finalize().into_bytes();
    b64u(&out)
}

pub fn sign_stream_token(secret: &str, title_id: &str, file: &str, subject: &str, expires_at_unix: u64) -> String {
    let payload = format!("{title_id}|{file}|{subject}|{expires_at_unix}");
    let p = b64u(payload.as_bytes());
    let sig = hmac_b64u(secret.as_bytes(), p.as_bytes());
    format!("{p}.{sig}")
}

pub fn verify_stream_token(secret: &str, token: &str, now_unix: u64) -> Option<(String, String, String)> {
    let (p, sig) = token.split_once('.')?;
    let expected = hmac_b64u(secret.as_bytes(), p.as_bytes());
    if sig.len() != expected.len() {
        return None;
    }
    let diff: u8 = sig
        .bytes()
        .zip(expected.bytes())
        .map(|(a, b)| a ^ b)
        .fold(0u8, |acc, x| acc | x);
    if diff != 0 {
        return None;
    }
    let payload = String::from_utf8(b64u_decode(p)?).ok()?;
    let mut parts = payload.split('|');
    let title_id = parts.next()?.to_string();
    let file = parts.next()?.to_string();
    let subject = parts.next()?.to_string();
    let exp: u64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || exp < now_unix {
        return None;
    }
    Some((title_id, file, subject))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_and_expiry() {
        let t = sign_stream_token("s3cret", "tid", "movie.mp4", "user-1", 2_000_000_000);
        let (tid, file, sub) = verify_stream_token("s3cret", &t, 1_999_999_999).unwrap();
        assert_eq!((tid.as_str(), file.as_str(), sub.as_str()), ("tid", "movie.mp4", "user-1"));
        assert!(verify_stream_token("s3cret", &t, 2_000_000_001).is_none());
        assert!(verify_stream_token("wrong", &t, 1_999_999_999).is_none());
    }
}
