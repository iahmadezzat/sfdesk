//! The app icon picked in Settings. The installed app always carries the default
//! icon (in Finder, Stage Manager, the Start menu and the installer). This swaps the
//! Dock and ⌘Tab icon on macOS, and the window and taskbar icon on Windows and Linux,
//! while sfDesk runs.

use tauri::{AppHandle, Runtime};

pub const DEFAULT: &str = "orgs";
pub const CHOICES: [&str; 2] = ["orgs", "sf"];

/// macOS draws Dock icons with room around the rounded square, so these keep it.
#[cfg(target_os = "macos")]
fn png(choice: &str) -> &'static [u8] {
    match choice {
        "sf" => include_bytes!("../icons/choices/sf-mac.png"),
        _ => include_bytes!("../icons/choices/orgs-mac.png"),
    }
}

/// Taskbar icons fill their square, so these are cropped to the rounded square.
#[cfg(not(target_os = "macos"))]
fn png(choice: &str) -> &'static [u8] {
    match choice {
        "sf" => include_bytes!("../icons/choices/sf.png"),
        _ => include_bytes!("../icons/choices/orgs.png"),
    }
}

/// Shows the chosen icon. If that fails, the current icon simply stays.
pub fn apply<R: Runtime>(app: &AppHandle<R>, choice: &str) {
    let bytes = png(choice);
    #[cfg(target_os = "macos")]
    {
        let _ = app.run_on_main_thread(move || set_dock_icon(bytes));
    }
    #[cfg(not(target_os = "macos"))]
    {
        use tauri::Manager;
        if let Some(image) = decode(bytes) {
            for window in app.webview_windows().values() {
                let _ = window.set_icon(image.clone());
            }
        }
    }
}

#[cfg(target_os = "macos")]
fn set_dock_icon(bytes: &'static [u8]) {
    use objc2::{AnyThread, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::NSData;

    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let data = NSData::with_bytes(bytes);
    let Some(image) = NSImage::initWithData(NSImage::alloc(), &data) else {
        return;
    };
    // SAFETY: this runs on the main thread, and the image is a real one, not nil.
    unsafe { NSApplication::sharedApplication(mtm).setApplicationIconImage(Some(&image)) };
}

/// The bundled icons are 8-bit RGBA PNGs, which is what a window icon takes.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn decode(bytes: &[u8]) -> Option<tauri::image::Image<'static>> {
    let mut reader = png::Decoder::new(std::io::Cursor::new(bytes))
        .read_info()
        .ok()?;
    let mut buf = vec![0; reader.output_buffer_size()?];
    let info = reader.next_frame(&mut buf).ok()?;
    if info.color_type != png::ColorType::Rgba || info.bit_depth != png::BitDepth::Eight {
        return None;
    }
    buf.truncate(info.line_size * info.height as usize);
    Some(tauri::image::Image::new_owned(buf, info.width, info.height))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_icons_decode() {
        let all: [&[u8]; 4] = [
            include_bytes!("../icons/choices/orgs.png"),
            include_bytes!("../icons/choices/sf.png"),
            include_bytes!("../icons/choices/orgs-mac.png"),
            include_bytes!("../icons/choices/sf-mac.png"),
        ];
        for bytes in all {
            let image = decode(bytes).expect("an RGBA PNG");
            assert_eq!(image.width(), image.height());
            assert_eq!(
                image.rgba().len(),
                (image.width() * image.height() * 4) as usize
            );
        }
        for choice in CHOICES {
            assert!(!png(choice).is_empty());
        }
    }
}
