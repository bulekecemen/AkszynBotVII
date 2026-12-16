//! Verifikasi signature webhook SekaliPay (sha256(ref_id:invoice:status:secret)).
//! Dipakai bila worker dijalankan sebagai penerima webhook; di mode default webhook diterima Node.

use sha2::{Digest, Sha256};

pub fn verify_signature(ref_id: &str, invoice: &str, status: &str, secret: &str, received: &str) -> bool {
    if secret.is_empty() || received.is_empty() {
        return false;
    }
    let raw = format!("{ref_id}:{invoice}:{status}:{secret}");
    let expected = hex::encode(Sha256::digest(raw.as_bytes()));
    constant_time_eq(expected.as_bytes(), received.as_bytes())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}
