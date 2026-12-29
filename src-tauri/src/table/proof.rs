//! Which host this is, and which time it has been started: how a device
//! tells the table it sat at from another one, and a restart from being
//! sent away.
//!
//! `run` is new each time hosting starts. `table` stays the same for one
//! host and one campaign. Both are public (`GET /api/table`), so on their
//! own they prove nothing. `GET /api/host-proof?nonce=…` signs them, with
//! bytes the asking device has just made up, using the host's own key.
//!
//! This stops another machine from posing as the table later. It cannot
//! stop one that relays between the two on an unencrypted network.

use base64::prelude::*;
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::identity::{self, HostKey};

/// What every signed proof starts with, so the signature means nothing
/// anywhere else.
const PREFIX: &[u8] = b"campaign-forge host-proof v1\n";
const TABLE_PREFIX: &[u8] = b"campaign-forge table v1\n";

pub type Nonce = [u8; 32];

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// `run` and `table` are both 32 lower-case hex digits.
fn is_id(text: &str) -> bool {
    text.len() == 32 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// Fresh bytes for a host to sign, and how they go in the address.
pub fn new_nonce() -> (Nonce, String) {
    let mut nonce = [0; 32];
    OsRng.fill_bytes(&mut nonce);
    (nonce, hex(&nonce))
}

/// The nonce from the address: exactly 64 hex digits.
pub fn parse_nonce(text: &str) -> Option<Nonce> {
    if text.len() != 64 || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut nonce = [0; 32];
    for (byte, at) in nonce.iter_mut().zip((0..64).step_by(2)) {
        *byte = u8::from_str_radix(&text[at..at + 2], 16).ok()?;
    }
    Some(nonce)
}

/// The hosting side: its key and this run.
pub struct HostIdentity {
    key: HostKey,
    run: String,
}

impl HostIdentity {
    /// Hosting starts now, as the holder of `key`.
    pub fn new(key: HostKey) -> Self {
        Self {
            key,
            run: uuid::Uuid::new_v4().simple().to_string(),
        }
    }

    pub fn run(&self) -> &str {
        &self.run
    }

    /// The ID of this host's table for `campaign`.
    pub fn table(&self, campaign: &str) -> String {
        let mut digest = Sha256::new();
        digest.update(TABLE_PREFIX);
        digest.update(self.key.public_key());
        digest.update(campaign.as_bytes());
        hex(&digest.finalize()[..16])
    }

    pub fn prove(&self, campaign: &str, nonce: &Nonce) -> HostProof {
        let table = self.table(campaign);
        HostProof {
            public_key: BASE64_STANDARD.encode(self.key.public_key()),
            signature: self.key.sign_b64(&message(&table, &self.run, nonce)),
            table,
            run: self.run.clone(),
        }
    }
}

fn message(table: &str, run: &str, nonce: &Nonce) -> Vec<u8> {
    [
        PREFIX,
        table.as_bytes(),
        b"\n",
        run.as_bytes(),
        b"\n",
        nonce,
    ]
    .concat()
}

/// The host's answer. Worth nothing until [`HostProof::signed`] says so.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostProof {
    pub public_key: String,
    pub table: String,
    pub run: String,
    pub signature: String,
}

impl HostProof {
    /// Whether the holder of `public_key` signed this for `nonce`. The
    /// caller still has to compare the key with the one it remembers.
    pub fn signed(&self, nonce: &Nonce) -> bool {
        is_id(&self.table)
            && is_id(&self.run)
            && identity::verify(
                &self.public_key,
                &message(&self.table, &self.run, nonce),
                &self.signature,
            )
            .is_some()
    }

    /// Whether this is the table remembered by `key` and `table`.
    pub fn is_from(&self, key: &str, table: &str) -> bool {
        self.public_key == key && self.table == table
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::identity::DeviceKey;

    #[test]
    fn a_table_is_one_host_and_one_campaign_and_a_run_is_one_start() {
        let host = HostIdentity::new(HostKey::temporary());
        assert!(is_id(host.run()) && is_id(&host.table("one")));
        assert_eq!(host.table("one"), host.table("one"));
        assert_ne!(host.table("one"), host.table("two"));
        let other = HostIdentity::new(HostKey::temporary());
        assert_ne!(host.table("one"), other.table("one"));
        assert_ne!(host.run(), other.run());
    }

    #[test]
    fn a_proof_holds_only_for_its_own_nonce_run_and_table() {
        let host = HostIdentity::new(HostKey::temporary());
        let (nonce, text) = new_nonce();
        assert_eq!(parse_nonce(&text), Some(nonce));
        let proof = host.prove("one", &nonce);
        assert!(proof.signed(&nonce));
        assert!(proof.is_from(&proof.public_key, &host.table("one")));
        assert!(!proof.is_from(&proof.public_key, &host.table("two")));
        assert!(!proof.signed(&new_nonce().0));
        let other = HostIdentity::new(HostKey::temporary());
        for forged in [
            HostProof {
                run: other.run().to_owned(),
                ..proof.clone()
            },
            HostProof {
                table: host.table("two"),
                ..proof.clone()
            },
            HostProof {
                public_key: other.prove("one", &nonce).public_key,
                ..proof.clone()
            },
        ] {
            assert!(!forged.signed(&nonce));
        }
    }

    #[test]
    fn a_device_key_cannot_make_a_host_proof() {
        let host = HostIdentity::new(HostKey::temporary());
        let device = DeviceKey::temporary();
        let (nonce, _) = new_nonce();
        let real = host.prove("one", &nonce);
        let signature = device.sign_b64(&message(&real.table, &real.run, &nonce));
        // Under the host's name the signature fails, and under its own the
        // key is not the one the device remembers.
        let posing = HostProof {
            signature: signature.clone(),
            ..real.clone()
        };
        assert!(!posing.signed(&nonce));
        let own = HostProof {
            public_key: device.public_key_b64(),
            signature,
            ..real.clone()
        };
        assert!(!own.is_from(&real.public_key, &real.table));
    }

    #[test]
    fn only_a_whole_nonce_is_read() {
        for bad in ["", "ab", &"g".repeat(64), &"a".repeat(63), &"é".repeat(32)] {
            assert_eq!(parse_nonce(bad), None);
        }
    }
}
