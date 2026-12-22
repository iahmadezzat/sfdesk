//! Copying a secret from the core, so it never passes through the window.
//!
//! Everything else the app copies is text the window already shows, and the
//! window copies that itself.

use crate::commands::{join_err, R};
use crate::sf::SfError;

/// Puts `text` on the clipboard and asks the system to keep it out of clipboard
/// histories and off the person's other devices.
pub async fn copy_secret(text: String) -> R<()> {
    // Another program can hold the clipboard for a moment, so this may wait.
    tauri::async_runtime::spawn_blocking(move || system::write(&text))
        .await
        .map_err(join_err)?
        .map_err(|e| SfError::Invalid(format!("The clipboard isn't available ({e}).")))
}

#[cfg(target_os = "macos")]
mod system {
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::{msg_send, ClassType};
    use objc2_app_kit::{NSPasteboard, NSPasteboardContentsOptions, NSPasteboardTypeString};
    use objc2_foundation::{ns_string, NSString};

    pub fn write(text: &str) -> Result<(), &'static str> {
        autoreleasepool(|_| {
            // AppKit's binding says this is never nil, but it is when macOS's
            // pasteboard service can't be reached.
            // SAFETY: a class method without arguments that returns an object or nil.
            let board: Option<Retained<NSPasteboard>> =
                unsafe { msg_send![NSPasteboard::class(), generalPasteboard] };
            let board = board.ok_or("macOS didn't answer")?;
            fill(&board, text)
        })
    }

    /// `CurrentHostOnly` keeps the text off Universal Clipboard, which would
    /// offer it on the person's other Apple devices. The concealed type is what
    /// clipboard managers look for to skip passwords (nspasteboard.org).
    pub(super) fn fill(board: &NSPasteboard, text: &str) -> Result<(), &'static str> {
        board.prepareForNewContentsWithOptions(NSPasteboardContentsOptions::CurrentHostOnly);
        // SAFETY: AppKit's own constant.
        let plain = unsafe { NSPasteboardTypeString };
        if !board.setString_forType(&NSString::from_str(text), plain) {
            return Err("macOS refused the text");
        }
        board.setString_forType(ns_string!(""), ns_string!("org.nspasteboard.ConcealedType"));
        Ok(())
    }
}

#[cfg(not(target_os = "macos"))]
mod system {
    use std::sync::Mutex;

    /// Kept while the app runs: on Linux the copying program serves its text to
    /// the others, so dropping this right after a copy would lose the text.
    static CLIPBOARD: Mutex<Option<arboard::Clipboard>> = Mutex::new(None);

    pub fn write(text: &str) -> Result<(), arboard::Error> {
        let mut slot = CLIPBOARD.lock().unwrap_or_else(|e| e.into_inner());
        let clipboard = match slot.take() {
            Some(c) => c,
            None => arboard::Clipboard::new()?,
        };
        private(slot.insert(clipboard).set()).text(text)
    }

    #[cfg(windows)]
    fn private(set: arboard::Set<'_>) -> arboard::Set<'_> {
        use arboard::SetExtWindows;
        set.exclude_from_cloud().exclude_from_history()
    }

    #[cfg(not(windows))]
    fn private(set: arboard::Set<'_>) -> arboard::Set<'_> {
        use arboard::SetExtLinux;
        set.exclude_from_history()
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
    use objc2_foundation::ns_string;

    /// On a pasteboard of its own, so running the tests leaves the clipboard alone.
    #[test]
    fn marks_the_text_as_a_secret() {
        let board = NSPasteboard::pasteboardWithUniqueName();
        super::system::fill(&board, "first").unwrap();
        super::system::fill(&board, "https://acme.my.salesforce.com/?otp=x").unwrap();
        let text = board.stringForType(unsafe { NSPasteboardTypeString });
        assert_eq!(
            text.map(|t| t.to_string()).as_deref(),
            Some("https://acme.my.salesforce.com/?otp=x")
        );
        let concealed = board.stringForType(ns_string!("org.nspasteboard.ConcealedType"));
        assert_eq!(concealed.map(|t| t.to_string()).as_deref(), Some(""));
    }
}
