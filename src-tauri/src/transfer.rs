//! The connections file, for moving connections to another computer.
//!
//! A file holds either a plain list (alias, username, sign-in address, type), which
//! is safe to share, or the same list with each connection's sign-in, locked with a
//! password. A locked file is sealed with XChaCha20-Poly1305 under a key that
//! Argon2id derives from the password, and nothing in it is readable without the
//! password, not even the usernames.

use crate::sf::{self, SfError};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chacha20poly1305::aead::{Aead, Payload};
use chacha20poly1305::{KeyInit, XChaCha20Poly1305, XNonce};
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, Zeroizing};

const FORMAT: &str = "sfdesk-connections";
const VERSION: u32 = 1;
const KDF: &str = "argon2id";
const CIPHER: &str = "xchacha20poly1305";

/// Shortest password for a locked file, in characters.
pub const MIN_PASSWORD: usize = 12;
/// Largest file sfDesk reads, and most connections in one.
pub const MAX_FILE: usize = 5 * 1024 * 1024;
pub const MAX_CONNECTIONS: usize = 1000;
/// Longest sign-in sfDesk accepts. Real ones are a few hundred characters.
const MAX_SIGN_IN: usize = 4096;

const KINDS: &[&str] = &["prod", "dev", "sandbox", "scratch"];

/// How hard turning a password into a key is: memory in KiB, passes and lanes.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cost {
    pub memory_kib: u32,
    pub passes: u32,
    pub lanes: u32,
}

/// What sfDesk writes: 64 MiB and three passes, about half a second on a laptop.
pub const EXPORT_COST: Cost = Cost {
    memory_kib: 64 * 1024,
    passes: 3,
    lanes: 1,
};

/// The most a file may ask for, so a crafted file can't exhaust memory or time.
const MAX_COST: Cost = Cost {
    memory_kib: 256 * 1024,
    passes: 16,
    lanes: 8,
};

/// One connection as the file lists it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub username: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alias: Option<String>,
    pub instance_url: String,
    #[serde(default = "default_kind")]
    pub kind: String,
}

fn default_kind() -> String {
    "prod".into()
}

impl Connection {
    /// The connection with every field checked, or None when the username or the
    /// address isn't usable. A bad alias or type is dropped rather than refused.
    pub fn checked(self) -> Option<Self> {
        let username = sf::check_target(&self.username).ok()?;
        if !username.contains('@') {
            return None;
        }
        let instance_url = sf::check_instance_url(&self.instance_url).ok()?;
        let alias = self.alias.and_then(|a| sf::check_alias(&a).ok());
        let kind = if KINDS.contains(&self.kind.as_str()) {
            self.kind
        } else {
            default_kind()
        };
        Some(Self {
            username,
            alias,
            instance_url,
            kind,
        })
    }
}

/// A connection and, from a locked file, its sign-in (an sfdx auth URL).
#[derive(Clone)]
pub struct Entry {
    pub connection: Connection,
    pub sign_in: Option<Zeroizing<String>>,
}

/// A sign-in as `sf org display --verbose` prints it: `force://…@host`. The host
/// must be a Salesforce one, so a file can't point sf somewhere else.
pub fn check_sign_in(s: &str) -> Option<Zeroizing<String>> {
    let ok = s.starts_with("force://")
        && s.len() <= MAX_SIGN_IN
        && s.chars().all(|c| c.is_ascii_graphic());
    let host = s.rsplit_once('@')?.1;
    let host = host.strip_prefix("https://").unwrap_or(host);
    if ok && sf::check_instance_url(&format!("https://{host}")).is_ok() {
        Some(Zeroizing::new(s.to_owned()))
    } else {
        None
    }
}

pub fn check_password(p: &str) -> Result<(), SfError> {
    if p.chars().count() < MIN_PASSWORD {
        return Err(SfError::Invalid(format!(
            "Use a password of at least {MIN_PASSWORD} characters."
        )));
    }
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct File {
    format: String,
    version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    connections: Option<Vec<Connection>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    locked: Option<Locked>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Locked {
    kdf: String,
    cost: Cost,
    salt: String,
    cipher: String,
    nonce: String,
    data: String,
}

/// What a locked file holds once opened.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Sealed {
    connections: Vec<SealedEntry>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SealedEntry {
    #[serde(flatten)]
    connection: Connection,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sign_in: Option<String>,
}

fn not_ours() -> SfError {
    SfError::Invalid("This isn't an sfDesk connections file.".into())
}

fn wrong_password() -> SfError {
    SfError::Invalid("That password doesn't open this file.".into())
}

fn internal(e: impl std::fmt::Display) -> SfError {
    SfError::Invalid(format!("Couldn't lock the file: {e}"))
}

/// The header fields a locked file is bound to, so changing any of them breaks it.
fn header(cost: Cost) -> String {
    format!(
        "{FORMAT}/{VERSION}/{KDF}/{}/{}/{}/{CIPHER}",
        cost.memory_kib, cost.passes, cost.lanes
    )
}

fn derive_key(password: &str, salt: &[u8], cost: Cost) -> Result<Zeroizing<[u8; 32]>, SfError> {
    let params =
        Params::new(cost.memory_kib, cost.passes, cost.lanes, Some(32)).map_err(|_| not_ours())?;
    let mut key = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(password.as_bytes(), salt, &mut *key)
        .map_err(|_| not_ours())?;
    Ok(key)
}

/// A plain list, safe to share: no sign-ins.
pub fn list_file(connections: &[Connection]) -> Result<String, SfError> {
    let file = File {
        format: FORMAT.into(),
        version: VERSION,
        connections: Some(connections.to_vec()),
        locked: None,
    };
    serde_json::to_string_pretty(&file).map_err(internal)
}

/// The list with sign-ins, locked with `password`.
pub fn locked_file(entries: &[Entry], password: &str, cost: Cost) -> Result<String, SfError> {
    check_password(password)?;
    let mut sealed = Sealed {
        connections: entries
            .iter()
            .map(|e| SealedEntry {
                connection: e.connection.clone(),
                sign_in: e.sign_in.as_ref().map(|s| s.to_string()),
            })
            .collect(),
    };
    let plain = serde_json::to_vec(&sealed).map(Zeroizing::new);
    for e in &mut sealed.connections {
        if let Some(s) = e.sign_in.as_mut() {
            s.zeroize();
        }
    }
    let plain = plain.map_err(internal)?;

    let mut salt = [0u8; 16];
    let mut nonce = [0u8; 24];
    getrandom::fill(&mut salt).map_err(internal)?;
    getrandom::fill(&mut nonce).map_err(internal)?;
    let key = derive_key(password, &salt, cost)?;
    let cipher = XChaCha20Poly1305::new_from_slice(&key[..]).map_err(internal)?;
    let aad = header(cost);
    let data = cipher
        .encrypt(
            &XNonce::from(nonce),
            Payload {
                msg: &plain,
                aad: aad.as_bytes(),
            },
        )
        .map_err(internal)?;

    let file = File {
        format: FORMAT.into(),
        version: VERSION,
        connections: None,
        locked: Some(Locked {
            kdf: KDF.into(),
            cost,
            salt: B64.encode(salt),
            cipher: CIPHER.into(),
            nonce: B64.encode(nonce),
            data: B64.encode(data),
        }),
    };
    serde_json::to_string_pretty(&file).map_err(internal)
}

/// What a file holds. A locked file opened without a password has `locked` set
/// and no entries.
pub struct Opened {
    pub locked: bool,
    pub entries: Vec<Entry>,
}

/// Reads a connections file. Entries that aren't usable are left out.
pub fn open(text: &str, password: Option<&str>) -> Result<Opened, SfError> {
    if text.len() > MAX_FILE {
        return Err(SfError::Invalid(
            "This file is too big to be an sfDesk connections file.".into(),
        ));
    }
    let file: File = serde_json::from_str(text).map_err(|_| not_ours())?;
    if file.format != FORMAT {
        return Err(not_ours());
    }
    if file.version > VERSION {
        return Err(SfError::Invalid(
            "This file was made by a newer sfDesk. Update sfDesk, then try again.".into(),
        ));
    }

    let entries = match (file.locked, file.connections) {
        (Some(locked), _) => {
            let Some(password) = password else {
                return Ok(Opened {
                    locked: true,
                    entries: vec![],
                });
            };
            unlock(&locked, password)?
        }
        (None, Some(list)) => list
            .into_iter()
            .map(|connection| Entry {
                connection,
                sign_in: None,
            })
            .collect(),
        (None, None) => return Err(not_ours()),
    };

    let mut seen = std::collections::HashSet::new();
    let entries = entries
        .into_iter()
        .filter_map(|e| {
            let connection = e.connection.checked()?;
            seen.insert(connection.username.clone()).then_some(Entry {
                connection,
                sign_in: e.sign_in,
            })
        })
        .take(MAX_CONNECTIONS)
        .collect();
    Ok(Opened {
        locked: password.is_some(),
        entries,
    })
}

fn unlock(locked: &Locked, password: &str) -> Result<Vec<Entry>, SfError> {
    let c = locked.cost;
    let in_range = locked.kdf == KDF
        && locked.cipher == CIPHER
        && (1..=MAX_COST.lanes).contains(&c.lanes)
        && (1..=MAX_COST.passes).contains(&c.passes)
        && (8 * c.lanes..=MAX_COST.memory_kib).contains(&c.memory_kib);
    if !in_range {
        return Err(not_ours());
    }
    let salt = B64.decode(&locked.salt).map_err(|_| not_ours())?;
    let nonce: [u8; 24] = B64
        .decode(&locked.nonce)
        .ok()
        .and_then(|n| n.try_into().ok())
        .ok_or_else(not_ours)?;
    let data = B64.decode(&locked.data).map_err(|_| not_ours())?;

    let key = derive_key(password, &salt, c)?;
    let cipher = XChaCha20Poly1305::new_from_slice(&key[..]).map_err(|_| not_ours())?;
    let aad = header(c);
    let plain = Zeroizing::new(
        cipher
            .decrypt(
                &XNonce::from(nonce),
                Payload {
                    msg: &data,
                    aad: aad.as_bytes(),
                },
            )
            .map_err(|_| wrong_password())?,
    );
    let sealed: Sealed = serde_json::from_slice(&plain).map_err(|_| not_ours())?;
    Ok(sealed
        .connections
        .into_iter()
        .map(|e| {
            let sign_in = e.sign_in.map(Zeroizing::new);
            Entry {
                connection: e.connection,
                sign_in: sign_in.and_then(|s| check_sign_in(&s)),
            }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Cheap enough for debug-build tests.
    const TEST_COST: Cost = Cost {
        memory_kib: 64,
        passes: 1,
        lanes: 1,
    };
    const PASSWORD: &str = "correct horse battery";
    const SIGN_IN: &str = "force://PlatformCLI::5Aep861abc.def@acme.my.salesforce.com";

    fn conn(user: &str, alias: Option<&str>) -> Connection {
        Connection {
            username: user.into(),
            alias: alias.map(Into::into),
            instance_url: "https://acme.my.salesforce.com".into(),
            kind: "prod".into(),
        }
    }

    fn entries() -> Vec<Entry> {
        vec![
            Entry {
                connection: conn("ahmad@acme.com", Some("acme-prod")),
                sign_in: Some(Zeroizing::new(SIGN_IN.into())),
            },
            Entry {
                connection: conn("ci@acme.com.uat", None),
                sign_in: None,
            },
        ]
    }

    #[test]
    fn a_list_round_trips_without_sign_ins() {
        let text = list_file(&[conn("ahmad@acme.com", Some("acme-prod"))]).unwrap();
        assert!(text.contains("\"sfdesk-connections\""));
        let opened = open(&text, None).unwrap();
        assert!(!opened.locked);
        assert_eq!(opened.entries.len(), 1);
        assert_eq!(
            opened.entries[0].connection.alias.as_deref(),
            Some("acme-prod")
        );
        assert!(opened.entries[0].sign_in.is_none());
    }

    #[test]
    fn a_locked_file_round_trips() {
        let text = locked_file(&entries(), PASSWORD, TEST_COST).unwrap();
        // Nothing readable without the password.
        assert!(!text.contains("acme"));
        assert!(!text.contains("force://"));

        let shut = open(&text, None).unwrap();
        assert!(shut.locked);
        assert!(shut.entries.is_empty());

        let opened = open(&text, Some(PASSWORD)).unwrap();
        assert_eq!(opened.entries.len(), 2);
        assert_eq!(
            opened.entries[0].sign_in.as_deref().map(String::as_str),
            Some(SIGN_IN)
        );
        assert!(opened.entries[1].sign_in.is_none());
    }

    #[test]
    fn a_wrong_password_or_a_changed_file_fails() {
        let text = locked_file(&entries(), PASSWORD, TEST_COST).unwrap();
        let e = open(&text, Some("correct horse battery!")).err().unwrap();
        assert_eq!(e.to_string(), "That password doesn't open this file.");

        // A changed byte in the data.
        let mut file: serde_json::Value = serde_json::from_str(&text).unwrap();
        let data = file["locked"]["data"].as_str().unwrap().to_owned();
        let mut raw = B64.decode(data).unwrap();
        raw[3] ^= 1;
        file["locked"]["data"] = B64.encode(raw).into();
        assert!(open(&file.to_string(), Some(PASSWORD)).is_err());

        // A changed cost is part of what the data is bound to.
        let mut file: serde_json::Value = serde_json::from_str(&text).unwrap();
        file["locked"]["cost"]["passes"] = 2.into();
        assert!(open(&file.to_string(), Some(PASSWORD)).is_err());
    }

    #[test]
    fn refuses_short_passwords_and_costly_files() {
        assert!(locked_file(&entries(), "short", TEST_COST).is_err());
        let text = locked_file(&entries(), PASSWORD, TEST_COST).unwrap();
        let mut file: serde_json::Value = serde_json::from_str(&text).unwrap();
        file["locked"]["cost"]["memoryKib"] = (4u32 * 1024 * 1024).into();
        let e = open(&file.to_string(), Some(PASSWORD)).err().unwrap();
        assert_eq!(e.to_string(), "This isn't an sfDesk connections file.");
    }

    #[test]
    fn refuses_files_that_arent_ours() {
        assert!(open("not json", None).is_err());
        assert!(open(r#"{"format":"other","version":1,"connections":[]}"#, None).is_err());
        let newer = r#"{"format":"sfdesk-connections","version":9,"connections":[]}"#;
        assert!(open(newer, None)
            .err()
            .unwrap()
            .to_string()
            .contains("newer sfDesk"));
    }

    #[test]
    fn leaves_out_unusable_and_repeated_entries() {
        let text = r#"{"format":"sfdesk-connections","version":1,"connections":[
            {"username":"a@acme.com","alias":"bad alias!","instanceUrl":"https://acme.my.salesforce.com","kind":"weird"},
            {"username":"a@acme.com","instanceUrl":"https://acme.my.salesforce.com"},
            {"username":"b@acme.com","instanceUrl":"https://evil.example.com"},
            {"username":"--help","instanceUrl":"https://acme.my.salesforce.com"}
        ]}"#;
        let opened = open(text, None).unwrap();
        assert_eq!(opened.entries.len(), 1);
        let c = &opened.entries[0].connection;
        assert_eq!(c.alias, None);
        assert_eq!(c.kind, "prod");
    }

    #[test]
    fn checks_sign_ins() {
        assert!(check_sign_in(SIGN_IN).is_some());
        assert!(check_sign_in("force://id:secret:token@https://acme.my.salesforce.com").is_some());
        assert!(check_sign_in("force://id::token@evil.example.com").is_none());
        assert!(check_sign_in("https://acme.my.salesforce.com").is_none());
        assert!(check_sign_in("force://id::tok en@acme.my.salesforce.com").is_none());
    }
}
