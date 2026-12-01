//! First-run install of the Salesforce CLI with Salesforce's own signed installer.

use crate::sf::SfError;
use std::io::Write;
use std::path::{Path, PathBuf};

const BASE: &str = "https://developer.salesforce.com/media/salesforce-cli/sf/channels/stable/";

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

/// Downloads the installer into a fresh temp folder. Blocking; run off the main thread.
pub fn download() -> Result<PathBuf, SfError> {
    let file = installer_file().ok_or_else(unsupported)?;
    let dir = std::env::temp_dir().join(format!("sfdesk-install-{}", std::process::id()));
    std::fs::create_dir_all(&dir)?;
    let dest = dir.join(file);
    let mut resp = crate::net::agent(None)
        .get(&format!("{BASE}{file}"))
        .call()
        .map_err(|e| SfError::Invalid(format!("Download failed: {}.", crate::net::why(&e))))?;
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

/// Checks that the installer is signed by Salesforce before it runs.
pub fn verify(path: &Path) -> Result<(), SfError> {
    #[cfg(target_os = "macos")]
    {
        let out = std::process::Command::new("/usr/sbin/pkgutil")
            .arg("--check-signature")
            .arg(path)
            .output()?;
        let text = String::from_utf8_lossy(&out.stdout);
        if out.status.success() && text.contains("signed") && text.contains("Salesforce") {
            return Ok(());
        }
        return Err(SfError::Invalid(
            "The installer isn't signed by Salesforce, so it was not opened.".into(),
        ));
    }
    #[cfg(windows)]
    {
        let script = "$s = Get-AuthenticodeSignature -LiteralPath $env:SFDESK_FILE; \"$($s.Status)|$($s.SignerCertificate.Subject)\"";
        let out = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env("SFDESK_FILE", path)
            .output()?;
        let text = String::from_utf8_lossy(&out.stdout);
        if text.trim_start().starts_with("Valid|") && text.contains("Salesforce") {
            return Ok(());
        }
        return Err(SfError::Invalid(
            "The installer isn't signed by Salesforce, so it was not opened.".into(),
        ));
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
    fn picks_an_installer_for_each_supported_system() {
        let file = installer_file();
        match std::env::consts::OS {
            "macos" => assert!(file.is_some_and(|f| f.ends_with(".pkg"))),
            "windows" => assert!(file.is_some_and(|f| f.ends_with(".exe"))),
            _ => assert!(file.is_none()),
        }
    }
}
