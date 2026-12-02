//! Restarting sfDesk after an update.
//!
//! Tauri's own restart opens a second copy of the app on macOS (`open -n`) while
//! this one is still running. The Dock gives that copy an icon of its own, next to
//! the one kept in the Dock, and both stay after the old copy quits. So on macOS
//! sfDesk starts its own executable as a small helper that waits for this process
//! to end, then opens the app bundle the way Finder does. The helper exits before
//! it touches anything on screen, so it never shows in the Dock.

use tauri::AppHandle;

/// Starts the executable as the helper. Kept out of the way of any real option.
#[cfg(target_os = "macos")]
const HELPER: &str = "--sfdesk-reopen-after";

/// How long the helper waits for the old copy to quit before opening the app anyway.
#[cfg(target_os = "macos")]
const WAIT: std::time::Duration = std::time::Duration::from_secs(30);

/// Restarts the app on its newly installed version.
#[tauri::command]
pub fn app_relaunch(app: AppHandle) {
    #[cfg(target_os = "macos")]
    match spawn_helper() {
        Ok(()) => {
            app.exit(0);
            return;
        }
        Err(e) => eprintln!("sfDesk: reopening through a helper failed ({e}), restarting directly"),
    }
    app.restart();
}

/// The `.app` folder an executable at `.../Name.app/Contents/MacOS/name` belongs to.
#[cfg(any(target_os = "macos", test))]
fn bundle_of(exe: &std::path::Path) -> Option<std::path::PathBuf> {
    let macos = exe.parent()?;
    let contents = macos.parent()?;
    let bundle = contents.parent()?;
    let named = |p: &std::path::Path, name: &str| p.file_name().is_some_and(|n| n == name);
    let is_app = bundle.extension().is_some_and(|e| e == "app");
    (named(macos, "MacOS") && named(contents, "Contents") && is_app).then(|| bundle.to_path_buf())
}

#[cfg(target_os = "macos")]
fn spawn_helper() -> std::io::Result<()> {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};

    let exe = std::env::current_exe()?;
    // A development build isn't in a bundle: Tauri's restart is fine there.
    if bundle_of(&exe).is_none() {
        return Err(std::io::Error::other("not running from an app bundle"));
    }
    Command::new(&exe)
        .arg(HELPER)
        .arg(std::process::id().to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        // Its own process group, so it outlives this process.
        .process_group(0)
        .spawn()
        .map(|_| ())
}

/// When this process was started as the helper: waits for the old copy to quit,
/// opens the bundle this executable is in, and exits. Otherwise returns.
#[cfg(target_os = "macos")]
pub fn run_helper_if_asked() {
    let args: Vec<std::ffi::OsString> = std::env::args_os().collect();
    if args.get(1).is_none_or(|a| a != HELPER) {
        return;
    }
    let old = args
        .get(2)
        .and_then(|a| a.to_str())
        .and_then(|a| a.parse::<u32>().ok());
    // The old copy started this helper, so it is the parent until it quits, and
    // then launchd takes the helper over.
    let started = std::time::Instant::now();
    while old == Some(std::os::unix::process::parent_id()) && started.elapsed() < WAIT {
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    // Only ever the bundle this executable is in, never a path from the arguments.
    let code = match std::env::current_exe().ok().as_deref().and_then(bundle_of) {
        Some(bundle) => match std::process::Command::new("/usr/bin/open")
            .arg(bundle)
            .status()
        {
            Ok(s) if s.success() => 0,
            _ => 1,
        },
        None => 1,
    };
    std::process::exit(code);
}

#[cfg(test)]
mod tests {
    use super::bundle_of;
    use std::path::{Path, PathBuf};

    #[test]
    fn finds_the_app_bundle() {
        assert_eq!(
            bundle_of(Path::new("/Applications/sfDesk.app/Contents/MacOS/sfdesk")),
            Some(PathBuf::from("/Applications/sfDesk.app"))
        );
        assert_eq!(
            bundle_of(Path::new("/Users/me/sfdesk/src-tauri/target/debug/sfdesk")),
            None
        );
        assert_eq!(
            bundle_of(Path::new("/Applications/sfDesk/Contents/MacOS/sfdesk")),
            None
        );
        assert_eq!(bundle_of(Path::new("/x/Contents/MacOS")), None);
    }
}
