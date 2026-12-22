//! The newest version of the Salesforce CLI, asked where the update comes from.
//!
//! `sf update stable` reads a small file on Salesforce's download site, so that
//! is what sfDesk reads for a CLI from Salesforce's installer. An npm install is
//! updated by npm, so its version comes from the npm registry. Some networks
//! block npm but not Salesforce (seen 2026-12-22): asking npm for both would
//! hide an update that works there. npm has the same version, so it is asked
//! when Salesforce's site doesn't answer.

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

/// Asks the site the update comes from. When that is Salesforce's and it doesn't
/// answer, npm is asked too; if neither answers, the error is about Salesforce's,
/// which is the one the update needs.
fn newest(
    npm: bool,
    os: &str,
    arch: &str,
    ask: impl Fn(Site, &str) -> Result<String, SfError>,
) -> Result<String, SfError> {
    match manifest(os, arch) {
        Some(url) if !npm => ask(SALESFORCE, &url).or_else(|e| ask(NPM, NPM_LATEST).map_err(|_| e)),
        _ => ask(NPM, NPM_LATEST),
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

fn ask(site: Site, url: &str) -> Result<String, SfError> {
    let text = agent(Some(Duration::from_secs(20)))
        .get(url)
        .call()
        .and_then(|mut r| r.body_mut().read_to_string())
        .map_err(|e| site.failed(FAILED, &e))?;
    read(site, &text)
}

/// Asks for the newest version. Blocking; run off the main thread.
pub fn version(npm: bool) -> Result<String, SfError> {
    newest(npm, std::env::consts::OS, std::env::consts::ARCH, ask)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The addresses asked, in order, when the sites in `down` don't answer,
    /// and what came of it.
    fn asked(
        npm: bool,
        os: &str,
        arch: &str,
        down: &[Site],
    ) -> (Vec<String>, Result<String, SfError>) {
        let urls = std::cell::RefCell::new(Vec::new());
        let result = newest(npm, os, arch, |site, url| {
            assert!(url.starts_with(&format!("https://{}/", site.host)), "{url}");
            urls.borrow_mut().push(url.to_owned());
            if down.contains(&site) {
                Err(site.unreadable(FAILED, "down".into()))
            } else {
                Ok("2.162.7".into())
            }
        });
        (urls.into_inner(), result)
    }

    #[test]
    fn asks_where_the_update_comes_from() {
        for (os, arch, file) in [
            ("macos", "aarch64", "sf-darwin-arm64-buildmanifest"),
            ("windows", "x86_64", "sf-win32-x64-buildmanifest"),
            ("linux", "x86_64", "sf-linux-x64-buildmanifest"),
        ] {
            let (urls, result) = asked(false, os, arch, &[NPM]);
            assert_eq!(
                urls,
                [format!(
                    "https://developer.salesforce.com/media/salesforce-cli/sf/channels/stable/{file}"
                )]
            );
            assert_eq!(result.unwrap(), "2.162.7");
        }
        let (urls, _) = asked(true, "macos", "aarch64", &[]);
        assert_eq!(urls, [NPM_LATEST]);
    }

    #[test]
    fn asks_npm_when_salesforce_does_not_answer() {
        let (urls, result) = asked(false, "macos", "aarch64", &[SALESFORCE]);
        assert_eq!(urls.len(), 2);
        assert_eq!(urls[1], NPM_LATEST);
        assert_eq!(result.unwrap(), "2.162.7");
    }

    #[test]
    fn the_error_is_about_the_site_the_update_needs() {
        let (_, result) = asked(false, "macos", "aarch64", &[SALESFORCE, NPM]);
        let message = result.unwrap_err().to_string();
        assert!(message.contains("developer.salesforce.com"), "{message}");
        let (urls, result) = asked(true, "macos", "aarch64", &[NPM]);
        assert_eq!(urls, [NPM_LATEST]);
        let message = result.unwrap_err().to_string();
        assert!(message.contains("registry.npmjs.org"), "{message}");
    }

    #[test]
    fn asks_npm_where_salesforce_has_no_current_version() {
        // sf-linux-arm-buildmanifest exists, but stays at an old version.
        for (os, arch) in [("linux", "arm"), ("freebsd", "x86_64")] {
            assert_eq!(asked(false, os, arch, &[]).0, [NPM_LATEST]);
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
