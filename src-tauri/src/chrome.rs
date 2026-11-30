// The window's own controls. On macOS the close, minimize and zoom buttons sit
// over the page (the title bar is transparent), so the sidebar and the page titles
// line up with wherever macOS actually drew them.

use serde::Serialize;

/// Where the macOS window buttons are, in the page's coordinates: the left edge of
/// the close button, the right edge of the zoom button, and their vertical center.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowButtons {
    pub left: f64,
    pub right: f64,
    pub center_y: f64,
}

/// Measures the window buttons. None on Windows, and on macOS when they're hidden
/// (full screen) or can't be found.
pub async fn window_buttons(window: tauri::WebviewWindow) -> Option<WindowButtons> {
    measure(window).await
}

#[cfg(target_os = "macos")]
async fn measure(window: tauri::WebviewWindow) -> Option<WindowButtons> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let w = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(appkit_measure(&w));
        })
        .ok()?;
    rx.await.ok().flatten()
}

#[cfg(not(target_os = "macos"))]
async fn measure(_window: tauri::WebviewWindow) -> Option<WindowButtons> {
    None
}

#[cfg(target_os = "macos")]
fn appkit_measure(window: &tauri::WebviewWindow) -> Option<WindowButtons> {
    use objc2_app_kit::{NSWindow, NSWindowButton};

    let ptr = window.ns_window().ok()? as *const NSWindow;
    // SAFETY: Tauri hands back this window's live NSWindow, and this runs on the
    // main thread, where AppKit objects may be used.
    let ns = unsafe { ptr.as_ref() }?;
    let close = ns.standardWindowButton(NSWindowButton::CloseButton)?;
    let zoom = ns.standardWindowButton(NSWindowButton::ZoomButton)?;
    if close.isHidden() {
        return None;
    }
    // Window coordinates start at the bottom left; the page's start at the top left.
    let c = close.convertRect_toView(close.bounds(), None);
    let z = zoom.convertRect_toView(zoom.bounds(), None);
    let height = ns.frame().size.height;
    Some(WindowButtons {
        left: c.origin.x,
        right: z.origin.x + z.size.width,
        center_y: height - (c.origin.y + c.size.height / 2.0),
    })
}
