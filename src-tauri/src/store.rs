//! Whether this copy came from the Microsoft Store. Windows keeps Store (MSIX)
//! packages under a WindowsApps folder that only the Store may change, and the
//! Store updates them itself, so the app's own updater stays out of the way.

/// True when the running executable sits in a WindowsApps folder.
#[tauri::command]
pub fn app_from_store() -> bool {
    cfg!(windows)
        && std::env::current_exe()
            .map(|p| in_windows_apps(&p.to_string_lossy()))
            .unwrap_or(false)
}

/// Program Files\WindowsApps by default; another drive's WindowsApps when the
/// app was moved there in Settings.
fn in_windows_apps(path: &str) -> bool {
    path.to_ascii_lowercase()
        .replace('/', "\\")
        .split('\\')
        .any(|part| part == "windowsapps")
}

#[cfg(test)]
mod tests {
    use super::in_windows_apps;

    #[test]
    fn knows_store_installs_by_their_folder() {
        assert!(in_windows_apps(
            r"C:\Program Files\WindowsApps\AhmadEzzat.sfDesk_1.0.0.0_x64__c05kf61cg8z54\sfDesk.exe"
        ));
        assert!(in_windows_apps(
            r"D:\WindowsApps\AhmadEzzat.sfDesk_1.0.0.0_arm64__c05kf61cg8z54\sfDesk.exe"
        ));
        // The NSIS setup installs per user; the MSI into Program Files.
        assert!(!in_windows_apps(
            r"C:\Users\ahmad\AppData\Local\sfDesk\sfDesk.exe"
        ));
        assert!(!in_windows_apps(r"C:\Program Files\sfDesk\sfDesk.exe"));
        assert!(!in_windows_apps(r"C:\Tools\WindowsAppsBackup\sfDesk.exe"));
    }
}
