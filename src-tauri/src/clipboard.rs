//! Copying a secret from the core, so it never passes through the window.
//!
//! Everything else the app copies is text the window already shows, and the
//! window copies that itself.

use crate::commands::{join_err, R};
use crate::sf::SfError;
use std::sync::Mutex;

/// Kept while the app runs: on Linux the copying program serves its text to the
/// others, so dropping this right after a copy would lose the text.
static CLIPBOARD: Mutex<Option<arboard::Clipboard>> = Mutex::new(None);

/// Puts `text` on the clipboard and asks the system to keep it out of clipboard
/// histories and off the user's other devices.
pub async fn copy_secret(text: String) -> R<()> {
    // Another program can hold the clipboard for a moment, so this may wait.
    tauri::async_runtime::spawn_blocking(move || write(text))
        .await
        .map_err(join_err)?
        .map_err(|e| SfError::Invalid(format!("The clipboard isn't available ({e}).")))
}

fn write(text: String) -> Result<(), arboard::Error> {
    let mut slot = CLIPBOARD.lock().unwrap_or_else(|e| e.into_inner());
    let clipboard = match slot.take() {
        Some(c) => c,
        None => arboard::Clipboard::new()?,
    };
    private(slot.insert(clipboard).set()).text(text)
}

#[cfg(target_os = "macos")]
fn private(set: arboard::Set<'_>) -> arboard::Set<'_> {
    use arboard::SetExtApple;
    set.exclude_from_history()
}

#[cfg(windows)]
fn private(set: arboard::Set<'_>) -> arboard::Set<'_> {
    use arboard::SetExtWindows;
    set.exclude_from_cloud().exclude_from_history()
}

#[cfg(not(any(target_os = "macos", windows)))]
fn private(set: arboard::Set<'_>) -> arboard::Set<'_> {
    use arboard::SetExtLinux;
    set.exclude_from_history()
}
