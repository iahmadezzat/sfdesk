//! First-run install of the Salesforce CLI with Salesforce's own signed installer.

use crate::sf::SfError;
use std::io::Write;
use std::path::{Path, PathBuf};

/// Where Salesforce publishes its installers and the newest version of the CLI.
pub const BASE: &str = "https://developer.salesforce.com/media/salesforce-cli/sf/channels/stable/";

/// The installer file for this computer, or None where there is no installer (Linux).
pub fn installer_file() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Some("sf-arm64.pkg"),
        ("macos", _) => Some("sf-x64.pkg"),
        ("windows", "aarch64") => Some("sf-arm64.exe"),
        ("windows", _) => Some("sf-x64.exe"),
        _ => None,
    }
}

fn unsupported() -> SfError {
    SfError::Invalid("There is no Salesforce installer for this system. Install the CLI with npm: npm install -g @salesforce/cli".into())
}

/// Where the installer goes: a fresh temp folder, or for the Microsoft Store copy
/// one in Downloads. Windows keeps a Store app's writes to AppData inside the
/// package, where the installer's elevated process may not see them. Temp came
/// out shared on the Windows CI runner (2026-12-28), but Downloads is outside
/// AppData on every Windows version the Store copy supports.
fn download_dir(from_store: bool, temp: &Path, profile: Option<&Path>) -> PathBuf {
    let name = format!("sfdesk-install-{}", std::process::id());
    match profile {
        Some(home) if from_store => home.join("Downloads").join(name),
        _ => temp.join(name),
    }
}

/// Downloads the installer into a fresh folder. Blocking; run off the main thread.
pub fn download() -> Result<PathBuf, SfError> {
    let file = installer_file().ok_or_else(unsupported)?;
    let profile = std::env::var_os("USERPROFILE").map(PathBuf::from);
    let dir = download_dir(
        crate::store::app_from_store(),
        &std::env::temp_dir(),
        profile.as_deref(),
    );
    std::fs::create_dir_all(&dir)?;
    let dest = dir.join(file);
    let mut resp = crate::net::agent(None)
        .get(&format!("{BASE}{file}"))
        .call()
        .map_err(|e| crate::net::SALESFORCE.failed("The download failed.", &e))?;
    let mut reader = resp
        .body_mut()
        .with_config()
        .limit(1024 * 1024 * 1024)
        .reader();
    let mut out = std::fs::File::create(&dest)?;
    std::io::copy(&mut reader, &mut out)?;
    out.flush()?;
    Ok(dest)
}

/// The names Salesforce signs its installers with, compared without case or
/// punctuation. The macOS installer is signed "salesforce.com" (checked on the
/// real sf-arm64.pkg, 2026-12-01); the company was "salesforce.com, inc." until
/// 2022 and is "Salesforce, Inc." now.
// Only macOS and Windows have installers; Linux builds use these in tests alone.
#[cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
const SIGNERS: [&str; 3] = ["salesforcecom", "salesforce inc", "salesforcecom inc"];

/// Salesforce's Apple Developer team, which signs its macOS installers.
#[cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
const APPLE_TEAM: &str = "62J96EUJ9N";

#[cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
fn is_salesforce(name: &str) -> bool {
    let plain: String = name
        .chars()
        .filter(|c| !matches!(c, '.' | ','))
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    SIGNERS.contains(&plain.as_str())
}

/// Reads `pkgutil --check-signature`: the package must carry an Apple Developer
/// ID signature, and the certificate it is signed with (the first in the chain)
/// must be Salesforce's own "Developer ID Installer: <name> (62J96EUJ9N)". A
/// certificate further up the chain, or a name that only contains "Salesforce",
/// isn't enough. Returns the signer, for the error, when it isn't Salesforce.
#[cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
pub fn mac_signer(text: &str) -> Result<(), String> {
    if !text.contains("signed by a developer certificate issued by Apple for distribution") {
        return Err("not signed with an Apple Developer ID".into());
    }
    let leaf = text
        .lines()
        .map(str::trim)
        .find_map(|l| l.strip_prefix("1. "))
        .ok_or("no signing certificate")?;
    let ok = leaf
        .strip_prefix("Developer ID Installer: ")
        .and_then(|rest| rest.strip_suffix(')'))
        .and_then(|rest| rest.rsplit_once(" ("))
        .is_some_and(|(name, team)| is_salesforce(name) && team == APPLE_TEAM);
    if ok {
        Ok(())
    } else {
        Err(leaf.to_owned())
    }
}

/// Reads "<status>|<signer's common name>" from Get-AuthenticodeSignature: the
/// signature must be valid (whole file, trusted chain) and the certificate's
/// common name exactly Salesforce's.
#[cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
pub fn windows_signer(text: &str) -> Result<(), String> {
    let (status, name) = text.trim().split_once('|').ok_or("no signature")?;
    if status != "Valid" {
        return Err(format!("signature status {status}"));
    }
    if is_salesforce(name) {
        Ok(())
    } else {
        Err(name.to_owned())
    }
}

#[cfg(any(target_os = "macos", windows))]
fn not_salesforce(why: &str) -> SfError {
    SfError::Invalid(format!(
        "The installer isn't signed by Salesforce ({why}), so it was not opened."
    ))
}

/// Checks that the installer is signed by Salesforce before it runs.
pub fn verify(path: &Path) -> Result<(), SfError> {
    #[cfg(target_os = "macos")]
    {
        let out = std::process::Command::new("/usr/sbin/pkgutil")
            .arg("--check-signature")
            .arg(path)
            .output()?;
        if !out.status.success() {
            return Err(not_salesforce("unsigned"));
        }
        return mac_signer(&String::from_utf8_lossy(&out.stdout)).map_err(|w| not_salesforce(&w));
    }
    #[cfg(windows)]
    {
        // SimpleName is the certificate's common name, unquoted.
        let script = "$s = Get-AuthenticodeSignature -LiteralPath $env:SFDESK_FILE; $n = if ($s.SignerCertificate) { $s.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) } else { '' }; \"$($s.Status)|$n\"";
        let out = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env("SFDESK_FILE", path)
            .output()?;
        return windows_signer(&String::from_utf8_lossy(&out.stdout))
            .map_err(|w| not_salesforce(&w));
    }
    #[allow(unreachable_code)]
    {
        let _ = path;
        Err(unsupported())
    }
}

/// Opens the installer and waits until it closes. macOS asks for a password and
/// Windows asks for permission; both are the operating system's own prompts.
pub fn run(path: &Path) -> Result<(), SfError> {
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("/usr/bin/open")
            .arg("-W")
            .arg(path)
            .status()?;
        if status.success() {
            return Ok(());
        }
        return Err(SfError::Invalid(
            "The installer closed before it finished.".into(),
        ));
    }
    #[cfg(windows)]
    {
        // Start-Process goes through ShellExecute, which shows the UAC prompt the
        // installer asks for; a plain CreateProcess would fail with "elevation required".
        let status = std::process::Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Start-Process -FilePath $env:SFDESK_FILE -Wait",
            ])
            .env("SFDESK_FILE", path)
            .status()?;
        if status.success() {
            return Ok(());
        }
        return Err(SfError::Invalid(
            "The installer closed before it finished.".into(),
        ));
    }
    #[allow(unreachable_code)]
    {
        let _ = path;
        Err(unsupported())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_store_copy_downloads_outside_appdata() {
        let temp = Path::new(r"C:\Users\a\AppData\Local\Temp");
        let home = Path::new(r"C:\Users\a");
        let store = download_dir(true, temp, Some(home));
        assert!(store.starts_with(home.join("Downloads")), "{store:?}");
        assert!(download_dir(false, temp, Some(home)).starts_with(temp));
        assert!(download_dir(true, temp, None).starts_with(temp));
    }

    /// Runs on the macOS and Windows CI machines: a file that isn't a signed
    /// Salesforce installer must never be opened.
    #[cfg(any(target_os = "macos", windows))]
    #[test]
    fn refuses_unsigned_installers() {
        let dir = std::env::temp_dir().join(format!("sfdesk-verify-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join(installer_file().unwrap());
        std::fs::write(&file, b"not a real installer").unwrap();
        let checked = verify(&file);
        let _ = std::fs::remove_dir_all(&dir);
        assert!(checked.is_err());
    }

    #[test]
    fn accepts_only_salesforce_as_the_mac_signer() {
        let out = |leaf: &str| {
            format!(
                "Package \"sf-arm64.pkg\":\n   Status: signed by a developer certificate issued by Apple for distribution\n   Notarization: trusted by the Apple notary service\n   Certificate Chain:\n    1. {leaf}\n       Expires: 2030-01-01\n    2. Developer ID Certification Authority\n    3. Apple Root CA\n"
            )
        };
        // The real line, from pkgutil on sf-arm64.pkg (2026-12-01).
        assert!(mac_signer(&out("Developer ID Installer: salesforce.com (62J96EUJ9N)")).is_ok());
        assert!(mac_signer(&out(
            "Developer ID Installer: Salesforce, Inc. (62J96EUJ9N)"
        ))
        .is_ok());
        for leaf in [
            "Developer ID Installer: Salesforce Fans LLC (62J96EUJ9N)",
            "Developer ID Installer: Not Salesforce, Inc. (62J96EUJ9N)",
            "Developer ID Application: salesforce.com (62J96EUJ9N)",
            // Salesforce's name, another team.
            "Developer ID Installer: salesforce.com (AB12CD34EF)",
            "Developer ID Installer: Salesforce, Inc. (short)",
            "Developer ID Installer: Salesforce, Inc.",
        ] {
            assert_eq!(mac_signer(&out(leaf)), Err(leaf.to_owned()), "{leaf}");
        }
        // Self-signed: pkgutil names it, but Apple didn't issue it.
        let own = out("Developer ID Installer: salesforce.com (62J96EUJ9N)").replace(
            "a developer certificate issued by Apple for distribution",
            "a certificate trusted by Mac OS X",
        );
        assert!(mac_signer(&own).is_err());
        assert!(mac_signer("Package \"x.pkg\":\n   Status: no signature\n").is_err());
    }

    #[test]
    fn accepts_only_salesforce_as_the_windows_signer() {
        assert!(windows_signer("Valid|Salesforce, Inc.\r\n").is_ok());
        assert!(windows_signer("Valid|salesforce.com, inc.").is_ok());
        assert!(windows_signer("HashMismatch|Salesforce, Inc.").is_err());
        assert!(windows_signer("NotSigned|").is_err());
        assert_eq!(
            windows_signer("Valid|Salesforce Tools Ltd"),
            Err("Salesforce Tools Ltd".into())
        );
        assert!(windows_signer("Valid|Evil Corp (Salesforce, Inc.)").is_err());
        assert!(windows_signer("").is_err());
    }

    #[test]
    fn picks_an_installer_for_each_supported_system() {
        let file = installer_file();
        match std::env::consts::OS {
            "macos" => assert!(file.is_some_and(|f| f.ends_with(".pkg"))),
            "windows" => assert!(file.is_some_and(|f| f.ends_with(".exe"))),
            _ => assert!(file.is_none()),
        }
    }
}
