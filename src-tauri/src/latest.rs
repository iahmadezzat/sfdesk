//! The newest version of the Salesforce CLI, asked where the update comes from.
//!
//! `sf update stable` reads a small file on Salesforce's download site, so that
//! is what sfDesk reads for a CLI from Salesforce's installer. An npm install is
//! updated by npm, so its version comes from the npm registry. Some networks
//! block npm but not Salesforce (seen 2026-12-22): asking npm for both would
//! hide an update that works there.

use crate::install::BASE;
use crate::net::{agent, Site, NPM, SALESFORCE};
use crate::sf::SfError;
use serde_json::Value;
use std::time::Duration;

const NPM_LATEST: &str = "https://registry.npmjs.org/@salesforce/cli/latest";
const FAILED: &str = "Couldn't check for a new version.";

/// The file `sf update stable` reads on this kind of computer, or None where
/// Salesforce doesn't keep one up to date.
fn manifest(os: &str, arch: &str) -> Option<String> {
    let os = match os {
        "macos" => "darwin",
        "windows" => "win32",
        "linux" => "linux",
        _ => return None,
    };
    let arch = match arch {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        _ => return None,
    };
    Some(format!("{BASE}sf-{os}-{arch}-buildmanifest"))
}

/// Which site to ask, and the address of the answer.
fn source(npm: bool, os: &str, arch: &str) -> (Site, String) {
    match manifest(os, arch) {
        Some(url) if !npm => (SALESFORCE, url),
        _ => (NPM, NPM_LATEST.into()),
    }
}

/// Both answers are JSON with the version in `version`.
fn read(site: Site, text: &str) -> Result<String, SfError> {
    let v: Value = serde_json::from_str(text)
        .map_err(|e| site.unreadable(FAILED, format!("not JSON: {e}")))?;
    v.get("version")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| site.unreadable(FAILED, "no version in the answer".into()))
}

/// Asks for the newest version. Blocking; run off the main thread.
pub fn version(npm: bool) -> Result<String, SfError> {
    let (site, url) = source(npm, std::env::consts::OS, std::env::consts::ARCH);
    let text = agent(Some(Duration::from_secs(20)))
        .get(&url)
        .call()
        .and_then(|mut r| r.body_mut().read_to_string())
        .map_err(|e| site.failed(FAILED, &e))?;
    read(site, &text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asks_where_the_update_comes_from() {
        let (site, url) = source(false, "macos", "aarch64");
        assert_eq!(site, SALESFORCE);
        assert_eq!(
            url,
            "https://developer.salesforce.com/media/salesforce-cli/sf/channels/stable/sf-darwin-arm64-buildmanifest"
        );
        assert!(source(false, "windows", "x86_64")
            .1
            .ends_with("/sf-win32-x64-buildmanifest"));
        assert!(source(false, "linux", "x86_64")
            .1
            .ends_with("/sf-linux-x64-buildmanifest"));
        assert_eq!(source(true, "macos", "aarch64"), (NPM, NPM_LATEST.into()));
    }

    #[test]
    fn asks_npm_where_salesforce_has_no_current_version() {
        // sf-linux-arm-buildmanifest exists, but stays at an old version.
        assert_eq!(source(false, "linux", "arm").0, NPM);
        assert_eq!(source(false, "freebsd", "x86_64").0, NPM);
    }

    #[test]
    fn site_names_match_the_addresses() {
        for npm in [true, false] {
            let (site, url) = source(npm, "macos", "aarch64");
            assert!(url.starts_with(&format!("https://{}/", site.host)), "{url}");
        }
    }

    #[test]
    fn reads_the_version() {
        let text = r#"{"baseDir":"sf","sha":"fae5504","version":"2.162.7"}"#;
        assert_eq!(read(SALESFORCE, text).unwrap(), "2.162.7");
    }

    #[test]
    fn a_page_in_place_of_the_answer_reads_as_a_blocked_site() {
        for text in ["<html>Application Blocked</html>", "{}"] {
            match read(NPM, text) {
                Err(SfError::Network { message, detail }) => {
                    assert!(
                        message.starts_with(
                            "Couldn't check for a new version. This network may be blocking npm."
                        ),
                        "{message}"
                    );
                    assert!(!detail.is_empty());
                }
                other => panic!("{other:?}"),
            }
        }
    }
}
